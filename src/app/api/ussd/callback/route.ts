import { NextResponse } from 'next/server';

import { getAdminClient } from '@/lib/db/client';
import { getClientIp, isGatewayIp } from '@/lib/security/gateway-verify';
import { invalidOptionMenu, welcomeMenu } from '@/lib/ussd/menus';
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
import { gatewayRequestSchema } from '@/lib/ussd/validation';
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
// §9.12: leave 2s of the gateway's 10s budget as headroom.
export const maxDuration = 8;

/** §9.6: at most three concurrent sessions per MSISDN. */
const MAX_ACTIVE_SESSIONS = 3;

/**
 * Screens that menus.ts does not yet own. Kept as functions here so no call
 * site writes copy inline; move them to menus.ts once that module grows them.
 */
function cancelled(): string {
  return 'Session ended.';
}

function tooManySessions(): string {
  return 'Too many active sessions. Please try again later.';
}

function serviceError(): string {
  return 'Service unavailable. Please try again.';
}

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

/** §6.3: a dial with more than two `*` segments is a direct-dial request. */
function deriveEntryPath(userInput: string): UssdSession['entry_path'] {
  return userInput.split('*').length > 2 ? 'direct' : 'menu';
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
      return ussdJson({ response_string: tooManySessions(), continue_session: false });
    }

    const created = await createSession(client, {
      session_id: request.session_id,
      msisdn: request.msisdn,
      entry_path: deriveEntryPath(request.user_input),
    });
    const response: UssdResponse = {
      response_string: welcomeMenu(),
      continue_session: true,
    };
    const saved = await saveSession(client, created);
    await recordEvent(client, {
      session_id: saved.session_id,
      msisdn: saved.msisdn,
      step: 'welcome',
      user_input: request.user_input,
      response_string: response.response_string,
      continue_session: response.continue_session,
    });
    logProcessed('Created session.', request, 'welcome');
    return ussdJson(response);
  }

  // A new dial on an existing session resets it: the subscriber starts over.
  if (request.is_new_request) {
    const resetSession: UssdSession = { ...session, step: 'welcome' };
    const response: UssdResponse = {
      response_string: welcomeMenu(),
      continue_session: true,
    };
    const saved = await saveSession(client, resetSession);
    await recordEvent(client, {
      session_id: saved.session_id,
      msisdn: saved.msisdn,
      step: 'welcome',
      user_input: request.user_input,
      response_string: response.response_string,
      continue_session: response.continue_session,
    });
    logProcessed('Reset session on new dial.', request, 'welcome');
    return ussdJson(response);
  }

  // Phase 1 implements the welcome step only. Merchant, amount, confirm and
  // status screens arrive in Phases 2-3; until then they re-show welcome.
  if (session.step !== 'welcome') {
    const response: UssdResponse = {
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    };
    const saved = await saveSession(client, session);
    await recordEvent(client, {
      session_id: saved.session_id,
      msisdn: saved.msisdn,
      step: session.step,
      user_input: request.user_input,
      response_string: response.response_string,
      continue_session: response.continue_session,
    });
    logProcessed('Rejected input for an unimplemented step.', request, session.step);
    return ussdJson(response);
  }

  if (request.user_input === '0') {
    const completedSession: UssdSession = { ...session, step: 'complete' };
    const response: UssdResponse = {
      response_string: cancelled(),
      continue_session: false,
    };
    const saved = await saveSession(client, completedSession);
    await recordEvent(client, {
      session_id: saved.session_id,
      msisdn: saved.msisdn,
      step: 'complete',
      user_input: request.user_input,
      response_string: response.response_string,
      continue_session: response.continue_session,
    });
    logProcessed('Closed session on exit.', request, 'complete');
    return ussdJson(response);
  }

  // '1', '2' and any other value are not implemented in Phase 1. §6.8 asks
  // for the invalid-option screen, which re-shows welcome.
  const response: UssdResponse = {
    response_string: invalidOptionMenu(welcomeMenu()),
    continue_session: true,
  };
  const saved = await saveSession(client, session);
  await recordEvent(client, {
    session_id: saved.session_id,
    msisdn: saved.msisdn,
    step: session.step,
    user_input: request.user_input,
    response_string: response.response_string,
    continue_session: response.continue_session,
  });
  logProcessed('Invalid option at welcome.', request, session.step);
  return ussdJson(response);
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
    return ussdJson({ response_string: serviceError(), continue_session: true });
  }
}
