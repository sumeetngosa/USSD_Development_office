import { after, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  DEFAULT_FEE_KWACHA,
  MAX_AMOUNT_KWACHA,
  MAX_MERCHANT_ATTEMPTS,
  PAYMENT_PROMPT_DELAY_MS,
} from '@/lib/constants';
import { getAdminClient } from '@/lib/db/client';
import { countFailedMerchantAttempts } from '@/lib/security/rate-limit';
import { getClientIp, isGatewayIp } from '@/lib/security/gateway-verify';
import {
  amountPrompt,
  amountTooLargeMenu,
  cancelledMenu,
  confirmationMenu,
  invalidOptionMenu,
  merchantPrompt,
  paymentSuccessMenu,
  serviceErrorMenu,
  statusReferencePrompt,
  statusUnavailableMenu,
  tooManyAttemptsMenu,
  tooManySessionsMenu,
  welcomeMenu,
} from '@/lib/ussd/menus';
import { loadActiveMerchant } from '@/lib/ussd/merchants';
import { normaliseDial, parseDirectDial } from '@/lib/ussd/parser';
import { initiatePayment } from '@/lib/ussd/payment';
import {
  countActiveSessions,
  createSession,
  isExpired,
  isReplay,
  latestEvent,
  loadSession,
  recordEvent,
  saveSession,
} from '@/lib/ussd/session';
import { checkPaymentStatus } from '@/lib/ussd/status';
import { createTxnRef } from '@/lib/ussd/txn-ref';
import {
  gatewayRequestSchema,
  parseAmount,
  parseMerchantCode,
  parseTransactionReference,
  UssdValidationError,
} from '@/lib/ussd/validation';
import { maskMsisdn } from '@/lib/utils/phone';
import type { UssdRequest, UssdResponse, UssdSession, UssdStep } from '@/types/ussd';

/**
 * Ontech gateway callback (§6.1, §8).
 *
 * Order matters and mirrors the security rules: source IP first (§9.1), then
 * Zod validation (§9.3), then msisdn binding (§9.2), replay detection (§9.5),
 * lazy expiry and the per-msisdn session cap (§9.6). Every processed request
 * writes one `ussd_events` row; replays reuse the stored response and write
 * nothing.
 */

export const runtime = 'nodejs';
// §6.6: the HTTP response is sent before the TessaPay call, so the gateway's
// 10s requirement is met with headroom. The larger budget covers only the
// post-response task: PAYMENT_PROMPT_DELAY_MS (5s) + the payment's 5s timeout.
export const maxDuration = 15;

/** §9.6: at most three concurrent sessions per MSISDN. */
const MAX_ACTIVE_SESSIONS = 3;

function ussdJson(response: UssdResponse): NextResponse {
  return NextResponse.json(response, { status: 200 });
}

function errorJson(error: 'forbidden' | 'invalid_json' | 'invalid_request', status: number) {
  return NextResponse.json({ error }, { status });
}

/**
 * §9.10: log only the session id, step and masked msisdn. The full number and
 * raw user_input never reach a log line.
 */
function logProcessed(message: string, request: UssdRequest, step: UssdStep | null): void {
  console.info(
    `[ussd/callback] ${message} session_id=${request.session_id} step=${step ?? 'none'} msisdn=${maskMsisdn(request.msisdn)}`,
  );
}

function logFailure(message: string, request: UssdRequest, step: UssdStep | null): void {
  console.error(
    `[ussd/callback] ${message} session_id=${request.session_id} step=${step ?? 'none'} msisdn=${maskMsisdn(request.msisdn)}`,
  );
}

/** §6.6: delay used only by the post-response payment task. */
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * §6.3: a dial with more than two `*` segments is a direct-dial request.
 * Normalise the optional leading `*` first, so `*388*149` counts as the bare
 * menu dial rather than a two-segment direct dial.
 */
function deriveEntryPath(userInput: string): UssdSession['entry_path'] {
  return normaliseDial(userInput).split('*').length > 2 ? 'direct' : 'menu';
}

interface StartedSession {
  session: UssdSession;
  response: UssdResponse;
  step: UssdStep;
}

/**
 * Creates (or, on a new dial, re-creates) the session from the dial. A valid
 * direct dial lands on the §6.5 confirmation with the merchant stored; an
 * over-cap amount keeps the merchant and parks the session on the Phase 3
 * amount step; a malformed dial gets the plain welcome (it is an opening dial);
 * an unknown/inactive merchant keeps the invalid-option welcome.
 *
 * `saveWelcomeSession` preserves the Phase 1 difference between a fresh
 * session (created, then saved) and a reset one (createSession already wrote
 * the row with explicit nulls).
 */
async function startFromDial(
  client: SupabaseClient,
  request: UssdRequest,
  saveWelcomeSession: boolean,
): Promise<StartedSession> {
  const dial = parseDirectDial(request.user_input);

  if (dial.kind === 'menu') {
    const created = await createSession(client, {
      session_id: request.session_id,
      msisdn: request.msisdn,
      entry_path: 'menu',
    });
    const response: UssdResponse = {
      response_string: welcomeMenu(),
      continue_session: true,
    };
    const session = saveWelcomeSession ? await saveSession(client, created) : created;
    return { session, response, step: 'welcome' };
  }

  if (dial.kind === 'invalid') {
    if (dial.reason === 'amount_too_large') {
      // §9.8: keep the merchant so Phase 3 can re-prompt for the amount.
      const created = await createSession(client, {
        session_id: request.session_id,
        msisdn: request.msisdn,
        entry_path: 'menu',
      });
      const session = await saveSession(client, {
        ...created,
        step: 'amount',
        merchant_code: dial.merchantCode,
      });
      const response: UssdResponse = {
        response_string: amountTooLargeMenu(),
        continue_session: true,
      };
      return { session, response, step: 'amount' };
    }

    // §6.4: this is the opening dial of a fresh or reset session, so an
    // unrecognised dial gets the plain welcome screen — not the §6.8
    // invalid-option notice. Any other prefix is treated as a menu dial.
    const created = await createSession(client, {
      session_id: request.session_id,
      msisdn: request.msisdn,
      entry_path: deriveEntryPath(request.user_input),
    });
    const response: UssdResponse = {
      response_string: welcomeMenu(),
      continue_session: true,
    };
    const session = saveWelcomeSession ? await saveSession(client, created) : created;
    return { session, response, step: 'welcome' };
  }

  // §6.3: the merchant must exist and be active. The parser validated the
  // shape only; this is the only DB lookup on the dial path.
  const merchant = await loadActiveMerchant(client, dial.merchantCode);
  if (merchant === null) {
    const created = await createSession(client, {
      session_id: request.session_id,
      msisdn: request.msisdn,
      entry_path: 'direct',
    });
    const response: UssdResponse = {
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    };
    const session = saveWelcomeSession ? await saveSession(client, created) : created;
    return { session, response, step: 'welcome' };
  }

  const created = await createSession(client, {
    session_id: request.session_id,
    msisdn: request.msisdn,
    entry_path: 'direct',
  });
  const session = await saveSession(client, {
    ...created,
    step: 'confirm',
    merchant_code: dial.merchantCode,
    amount: dial.amount,
  });
  const response: UssdResponse = {
    response_string: confirmationMenu({
      merchantName: merchant.name,
      merchantCode: dial.merchantCode,
      amount: Number(dial.amount),
    }),
    continue_session: true,
  };
  return { session, response, step: 'confirm' };
}

/**
 * §9.8: `parseAmount` rejects an over-cap amount, so the caller uses this to
 * tell "too large" (keep the amount step and say so) from "not an amount"
 * (re-show the plain prompt). Same rule as the direct-dial parser.
 */
function isAmountAboveCap(value: string): boolean {
  return /^\d+$/.test(value) && Number(value) > MAX_AMOUNT_KWACHA;
}

/**
 * Persist the resulting session and write exactly one `ussd_events` row for
 * the request.
 *
 * `eventStep` is the step the input was received at; by default the event
 * records the resulting step. Two call sites override it: the welcome→merchant
 * prompt passes `welcome` (the session moves to `merchant`), so only actual
 * merchant-code entries are recorded as `merchant` and count toward §9.9; the
 * amount→merchant bounce passes `amount`, because that request entered an
 * amount rather than a code and must not consume one of the five tries.
 */
async function finishRequest(
  client: SupabaseClient,
  request: UssdRequest,
  session: UssdSession,
  response: UssdResponse,
  message: string,
  eventStep?: UssdStep,
): Promise<NextResponse> {
  const saved = await saveSession(client, session);
  await recordEvent(client, {
    session_id: saved.session_id,
    msisdn: saved.msisdn,
    step: eventStep ?? saved.step,
    user_input: request.user_input,
    response_string: response.response_string,
    continue_session: response.continue_session,
  });
  logProcessed(message, request, saved.step);
  return ussdJson(response);
}

/** §6.4 step 1: pay, check status or exit. */
async function handleWelcome(
  client: SupabaseClient,
  request: UssdRequest,
  session: UssdSession,
): Promise<NextResponse> {
  if (request.user_input === '1') {
    const response: UssdResponse = {
      response_string: merchantPrompt(),
      continue_session: true,
    };
    return finishRequest(
      client,
      request,
      { ...session, step: 'merchant' },
      response,
      'Opened merchant prompt.',
      // The prompt belongs to the welcome choice, not to a merchant-code try.
      'welcome',
    );
  }

  if (request.user_input === '2') {
    const response: UssdResponse = {
      response_string: statusReferencePrompt(),
      continue_session: true,
    };
    return finishRequest(
      client,
      request,
      { ...session, step: 'status_ref' },
      response,
      'Opened status reference prompt.',
    );
  }

  if (request.user_input === '0') {
    const response: UssdResponse = {
      response_string: cancelledMenu(),
      continue_session: false,
    };
    return finishRequest(
      client,
      request,
      { ...session, step: 'complete' },
      response,
      'Closed session on exit.',
    );
  }

  const response: UssdResponse = {
    response_string: invalidOptionMenu(welcomeMenu()),
    continue_session: true,
  };
  return finishRequest(client, request, session, response, 'Invalid option at welcome.');
}

/**
 * §6.4 step 2 / §9.9: validate the merchant code and enforce the five-failed-
 * tries limit. A rejected code stays on the merchant step so the subscriber
 * can retry; the event written below is what the rate limit counts.
 */
async function handleMerchant(
  client: SupabaseClient,
  request: UssdRequest,
  session: UssdSession,
): Promise<NextResponse> {
  const failedAttempts = await countFailedMerchantAttempts(
    client,
    session.session_id,
    session.created_at,
  );

  if (failedAttempts >= MAX_MERCHANT_ATTEMPTS) {
    const response: UssdResponse = {
      response_string: tooManyAttemptsMenu(),
      continue_session: false,
    };
    return finishRequest(
      client,
      request,
      { ...session, step: 'complete' },
      response,
      'Closed session after too many merchant attempts.',
    );
  }

  let merchantCode: string | null = null;
  try {
    merchantCode = parseMerchantCode(request.user_input);
  } catch (error) {
    if (!(error instanceof UssdValidationError)) {
      throw error;
    }
  }

  if (merchantCode === null) {
    const response: UssdResponse = {
      response_string: invalidOptionMenu(merchantPrompt()),
      continue_session: true,
    };
    return finishRequest(client, request, session, response, 'Rejected malformed merchant code.');
  }

  // §6.3: the code must exist in `merchants` and be active.
  const merchant = await loadActiveMerchant(client, merchantCode);
  if (merchant === null) {
    const response: UssdResponse = {
      response_string: invalidOptionMenu(merchantPrompt()),
      continue_session: true,
    };
    return finishRequest(
      client,
      request,
      session,
      response,
      'Rejected unknown or inactive merchant.',
    );
  }

  const response: UssdResponse = {
    response_string: amountPrompt(),
    continue_session: true,
  };
  return finishRequest(
    client,
    request,
    { ...session, step: 'amount', merchant_code: merchantCode },
    response,
    'Accepted merchant code.',
  );
}

/** §6.4 step 3 / §9.8: validate the amount, then show §6.5 confirmation. */
async function handleAmount(
  client: SupabaseClient,
  request: UssdRequest,
  session: UssdSession,
): Promise<NextResponse> {
  let amount: string | null = null;
  try {
    amount = parseAmount(request.user_input);
  } catch (error) {
    if (!(error instanceof UssdValidationError)) {
      throw error;
    }
  }

  if (amount !== null) {
    const merchantCode = session.merchant_code;
    const merchant =
      merchantCode !== undefined ? await loadActiveMerchant(client, merchantCode) : null;

    if (merchant === null || merchantCode === undefined) {
      const response: UssdResponse = {
        response_string: invalidOptionMenu(merchantPrompt()),
        continue_session: true,
      };
      return finishRequest(
        client,
        request,
        { ...session, step: 'merchant' },
        response,
        'Stored merchant is missing or inactive.',
        // §9.9 exception: this request entered an amount, not a code, so its
        // event stays on `amount` and the bounce does not count as a try.
        'amount',
      );
    }

    const response: UssdResponse = {
      response_string: confirmationMenu({
        merchantName: merchant.name,
        merchantCode,
        amount: Number(amount),
      }),
      continue_session: true,
    };
    return finishRequest(
      client,
      request,
      { ...session, step: 'confirm', amount },
      response,
      'Accepted amount.',
    );
  }

  if (isAmountAboveCap(request.user_input)) {
    const response: UssdResponse = {
      response_string: amountTooLargeMenu(),
      continue_session: true,
    };
    return finishRequest(client, request, session, response, 'Rejected an amount above the cap.');
  }

  const response: UssdResponse = {
    response_string: invalidOptionMenu(amountPrompt()),
    continue_session: true,
  };
  return finishRequest(client, request, session, response, 'Rejected invalid amount.');
}

/**
 * §6.4 step 4 / §6.5 / §6.6: confirm, change the amount or cancel.
 *
 * Only `1` starts the TessaPay payment for the total the subscriber saw: the
 * stored amount is the merchant amount, so the fixed fee is added here. The
 * success screen (with the reference) and `continue_session: false` are
 * returned immediately so the USSD session closes; TessaPay is called from a
 * post-response task after a short delay, because the MNO rejects the
 * mobile-money prompt while the session is still open. Any other input is an
 * invalid choice (§6.8) and re-shows the confirmation.
 */
async function handleConfirm(
  client: SupabaseClient,
  request: UssdRequest,
  session: UssdSession,
): Promise<NextResponse> {
  if (request.user_input === '2') {
    const response: UssdResponse = {
      response_string: amountPrompt(),
      continue_session: true,
    };
    return finishRequest(
      client,
      request,
      { ...session, step: 'amount' },
      response,
      'Returned to the amount step.',
    );
  }

  if (request.user_input === '0') {
    const response: UssdResponse = {
      response_string: cancelledMenu(),
      continue_session: false,
    };
    return finishRequest(
      client,
      request,
      { ...session, step: 'complete' },
      response,
      'Closed session on cancel.',
    );
  }

  // '1' and anything else: re-read the merchant so the screen shows current
  // details. If the stored context is gone, fall back to the welcome screen.
  const merchantCode = session.merchant_code;
  const merchant =
    merchantCode !== undefined ? await loadActiveMerchant(client, merchantCode) : null;

  if (merchant === null || merchantCode === undefined || session.amount === undefined) {
    const response: UssdResponse = {
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    };
    // The screen is the welcome menu, so move the session there too: otherwise
    // the visible options would not match the next handler.
    return finishRequest(
      client,
      request,
      { ...session, step: 'welcome' },
      response,
      'Confirmation context is missing.',
    );
  }

  // §6.8: only `1` confirms. A stray `3`/`*` must never charge the subscriber.
  if (request.user_input !== '1') {
    const response: UssdResponse = {
      response_string: invalidOptionMenu(
        confirmationMenu({
          merchantName: merchant.name,
          merchantCode,
          amount: Number(session.amount),
        }),
      ),
      continue_session: true,
    };
    return finishRequest(client, request, session, response, 'Invalid option at confirm.');
  }

  // §6.6: `amount` is the merchant amount; the §6.5 screen showed the total,
  // so the fixed fee is part of what is charged.
  const amount = Number(session.amount) + DEFAULT_FEE_KWACHA;
  // The reference the subscriber sees is also the `metadata.txn` sent to
  // TessaPay, so a successful prompt can be reconciled with this screen.
  const txn = createTxnRef();

  const response: UssdResponse = {
    response_string: paymentSuccessMenu(txn),
    continue_session: false,
  };
  // Persist the terminal session and its event first: if that fails the route
  // returns the service-error screen and no payment is ever triggered. The
  // response is then returned only after `after` is registered, so the task
  // starts once the gateway has torn the USSD session down.
  const answered = await finishRequest(
    client,
    request,
    { ...session, step: 'complete', txn_ref: txn },
    response,
    'Payment initiated.',
  );

  // §6.6: answer first and end the session. TessaPay pushes the mobile-money
  // PIN prompt, and the MNO blocks that push while the USSD session is open, so
  // the payment is scheduled for after this response has torn the session down.
  after(async () => {
    try {
      await wait(PAYMENT_PROMPT_DELAY_MS);
      const payment = await initiatePayment({
        amount,
        phonenumber: session.msisdn,
        // §6.6: TessaPay needs the merchant code as `metadata.UserId`.
        merchantCode,
        txn,
      });

      if (payment.kind === 'ok') {
        if (payment.reference !== txn) {
          // TessaPay's reference is authoritative when it differs from the one
          // shown; keep it so the status path and support can find the payment.
          await saveSession(client, {
            ...session,
            step: 'complete',
            txn_ref: payment.reference,
          });
        }
        return;
      }

      // `initiatePayment` already logged the reason; the subscriber gets no
      // prompt and redials, which is the existing failure UX.
      logProcessed('Post-response payment failed.', request, 'complete');
    } catch {
      // This task runs outside the request, so it must never throw.
      logFailure('Post-response payment task failed.', request, 'complete');
    }
  });

  return answered;
}

/**
 * §6.7 / §12: the status API is stubbed for Phase 3. A valid reference reaches
 * `checkPaymentStatus` (which makes no network call) and ends on the
 * "not available yet" terminal screen.
 */
async function handleStatusReference(
  client: SupabaseClient,
  request: UssdRequest,
  session: UssdSession,
): Promise<NextResponse> {
  let reference: string | null = null;
  try {
    reference = parseTransactionReference(request.user_input);
  } catch (error) {
    if (!(error instanceof UssdValidationError)) {
      throw error;
    }
  }

  if (reference === null) {
    const response: UssdResponse = {
      response_string: invalidOptionMenu(statusReferencePrompt()),
      continue_session: true,
    };
    return finishRequest(
      client,
      request,
      session,
      response,
      'Rejected invalid transaction reference.',
    );
  }

  await checkPaymentStatus(reference);

  const response: UssdResponse = {
    response_string: statusUnavailableMenu(),
    continue_session: false,
  };
  return finishRequest(
    client,
    request,
    { ...session, step: 'complete' },
    response,
    'Status check unavailable.',
  );
}

async function continueSession(
  client: SupabaseClient,
  request: UssdRequest,
  session: UssdSession,
): Promise<NextResponse> {
  switch (session.step) {
    case 'welcome':
      return handleWelcome(client, request, session);
    case 'merchant':
      return handleMerchant(client, request, session);
    case 'amount':
      return handleAmount(client, request, session);
    case 'confirm':
      return handleConfirm(client, request, session);
    case 'status_ref':
      return handleStatusReference(client, request, session);
    default: {
      // `complete` (or any future terminal step): re-show welcome with the
      // invalid-option notice, matching the Phase 1 behaviour.
      const response: UssdResponse = {
        response_string: invalidOptionMenu(welcomeMenu()),
        continue_session: true,
      };
      return finishRequest(
        client,
        request,
        session,
        response,
        'Rejected input for an unimplemented step.',
      );
    }
  }
}

async function processRequest(request: UssdRequest): Promise<NextResponse> {
  const client = getAdminClient();

  // §9.2: a session id never changes owner mid-flow.
  const stored = await loadSession(client, request.session_id);
  if (stored !== null && stored.msisdn !== request.msisdn) {
    logFailure('Rejected session/msisdn mismatch.', request, stored.step);
    return errorJson('forbidden', 403);
  }

  // §9.5: an identical user_input for this session is a gateway replay. Return
  // the stored answer without touching the session or writing another event.
  const latest = await latestEvent(client, request.session_id);
  if (isReplay(latest, request.user_input)) {
    const replayed: UssdResponse = {
      response_string: latest?.response_string ?? '',
      continue_session: latest?.continue_session ?? false,
    };
    logProcessed('Replayed request; returning stored response.', request, stored?.step ?? null);
    return ussdJson(replayed);
  }

  // §6.2: lazy expiry. An expired session is treated as absent; the create
  // path below replaces it.
  const session = stored !== null && !isExpired(stored) ? stored : null;

  if (session === null) {
    // §9.6: cap concurrent sessions per MSISDN before creating anything.
    const activeSessions = await countActiveSessions(client, request.msisdn);
    if (activeSessions >= MAX_ACTIVE_SESSIONS) {
      logProcessed('Rejected request: too many active sessions.', request, null);
      return ussdJson({ response_string: tooManySessionsMenu(), continue_session: false });
    }
  }

  // A fresh session and a new dial on an existing session both start over from
  // the dial. Re-creating through createSession (rather than upserting the old
  // object) writes stale flow fields (merchant_code, amount, account_number,
  // txn_ref) back as explicit nulls.
  if (session === null || request.is_new_request) {
    const started = await startFromDial(client, request, session === null);
    await recordEvent(client, {
      session_id: started.session.session_id,
      msisdn: started.session.msisdn,
      step: started.step,
      user_input: request.user_input,
      response_string: started.response.response_string,
      continue_session: started.response.continue_session,
    });
    logProcessed(
      session === null ? 'Created session.' : 'Reset session on new dial.',
      request,
      started.step,
    );
    return ussdJson(started.response);
  }

  // The session is live and not a new dial: advance the §6.4 state machine.
  return continueSession(client, request, session);
}

export async function POST(request: Request): Promise<NextResponse> {
  // §9.1: verify the gateway source before reading anything else.
  const ip = getClientIp(request);
  if (!isGatewayIp(ip)) {
    console.warn('[ussd/callback] Rejected request from a non-gateway source.');
    return errorJson('forbidden', 403);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    console.warn('[ussd/callback] Rejected request with invalid JSON.');
    return errorJson('invalid_json', 400);
  }

  // §9.3: nothing below this line sees an unvalidated field.
  const parsed = gatewayRequestSchema.safeParse(body);
  if (!parsed.success) {
    console.warn('[ussd/callback] Rejected request with an invalid payload.');
    return errorJson('invalid_request', 400);
  }

  try {
    return await processRequest(parsed.data);
  } catch {
    // §9.12: answer gracefully instead of letting the gateway time out.
    logFailure('Request failed with an unexpected error.', parsed.data, null);
    return ussdJson({ response_string: serviceErrorMenu(), continue_session: true });
  }
}
