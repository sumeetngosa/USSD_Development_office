import 'server-only';

import { CURRENCY } from '@/lib/constants';
import { toLocalMsisdn } from '@/lib/utils/phone';

/**
 * §6.6 payment initiation.
 *
 * The caller passes the total the subscriber pays in whole kwacha (merchant
 * amount + `DEFAULT_FEE_KWACHA`). Every failure mode — missing configuration,
 * network error, the 5s timeout, a non-2xx response, a declined payment or a
 * response without a reference — becomes `{ kind: 'failed' }`; this module
 * never throws.
 *
 * §9.4: the API key, the Authorization header, the payload, the phonenumber
 * and response body values are never logged. Failures emit one sanitized
 * `[ussd/payment] Payment failed ...` line so Vercel logs can tell the failure
 * modes apart without exposing secrets or PII.
 */

export type PaymentResult = { kind: 'ok'; reference: string } | { kind: 'failed' };

export interface PaymentInput {
  amount: number;
  phonenumber: string;
  /** The merchant code the subscriber entered; sent as TessaPay `metadata.UserId`. */
  merchantCode: string;
  /** The reference already shown to the subscriber; sent as `metadata.txn`. */
  txn: string;
}

type PaymentFailureReason =
  | 'missing_config'
  | 'http_error'
  | 'invalid_response'
  | 'unreadable_body'
  | 'timeout'
  | 'network'
  | 'declined';

type ConfigState = 'present' | 'missing_url' | 'missing_key' | 'missing_both';

const PAYMENT_PATH = '/payussd';
// §6.6: this call now runs after the callback has answered, inside the 15s
// function budget; 5s bounds it so the post-response task always finishes.
const PAYMENT_TIMEOUT_MS = 5000;

interface PaymentPayload {
  phoneNumber: string;
  amount: string;
  currency: string;
  metadata: {
    txn: string;
    UserId: string;
  };
}

interface FailureDetails {
  status?: number;
  keys?: string;
}

/**
 * Accept either the base URL or the full endpoint in `TESSAPAY_API_URL`:
 * trailing slashes are stripped, and `/payussd` is appended only when the
 * value does not already end with it.
 */
function paymentUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith(PAYMENT_PATH) ? trimmed : `${trimmed}${PAYMENT_PATH}`;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * §6.6: the working response has no `Ref`. Take the first non-empty string
 * from `transaction_id`, then `payment.transid`, then `payment.payment_id`.
 */
function extractReference(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }

  const direct = asNonEmptyString((body as { transaction_id?: unknown }).transaction_id);
  if (direct !== null) {
    return direct;
  }

  const payment = (body as { payment?: unknown }).payment;
  if (typeof payment !== 'object' || payment === null) {
    return null;
  }

  return (
    asNonEmptyString((payment as { transid?: unknown }).transid) ??
    asNonEmptyString((payment as { payment_id?: unknown }).payment_id)
  );
}

/** §6.6: `success === false` is TessaPay declining the payment. */
function isDeclined(body: unknown): boolean {
  return typeof body === 'object' && body !== null && (body as { success?: unknown }).success === false;
}

/** Report which credential is absent — never the value. */
function configState(hasUrl: boolean, hasKey: boolean): ConfigState {
  if (hasUrl && hasKey) {
    return 'present';
  }
  if (!hasUrl && !hasKey) {
    return 'missing_both';
  }
  return hasUrl ? 'missing_key' : 'missing_url';
}

/** `AbortSignal.timeout` throws a `TimeoutError`; some runtimes throw `AbortError`. */
function isTimeoutError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

/**
 * Emit exactly one sanitized failure line. The line carries the reason, the
 * HTTP status for `http_error`, the sorted top-level response keys for
 * `invalid_response`, and which credential is absent. It never carries a
 * value from the key, payload, phonenumber or response body.
 */
function logFailure(reason: PaymentFailureReason, config: ConfigState, details: FailureDetails = {}): void {
  const fields = [`[ussd/payment] Payment failed reason=${reason}`];
  if (details.status !== undefined) {
    fields.push(`status=${details.status}`);
  }
  if (details.keys !== undefined) {
    fields.push(`keys=${details.keys}`);
  }
  fields.push(`config=${config}`);
  console.warn(fields.join(' '));
}

/** Sorted top-level keys only — never their values. */
function topLevelKeys(body: unknown): string {
  if (typeof body !== 'object' || body === null) {
    return 'none';
  }
  const keys = Object.keys(body).sort();
  return keys.length === 0 ? 'none' : keys.join(',');
}

export async function initiatePayment(input: PaymentInput): Promise<PaymentResult> {
  // Trim before use: copy/pasted Vercel values often carry whitespace.
  const baseUrl = process.env.TESSAPAY_API_URL?.trim();
  const apiKey = process.env.TESSAPAY_API_KEY?.trim();
  const config = configState(Boolean(baseUrl), Boolean(apiKey));

  // Fail closed before touching the network; never log which value is missing.
  if (!baseUrl || !apiKey) {
    logFailure('missing_config', config);
    return { kind: 'failed' };
  }

  const payload: PaymentPayload = {
    phoneNumber: toLocalMsisdn(input.phonenumber),
    amount: String(input.amount),
    currency: CURRENCY,
    metadata: {
      txn: input.txn,
      UserId: input.merchantCode,
    },
  };

  try {
    const response = await fetch(paymentUrl(baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(PAYMENT_TIMEOUT_MS),
    });

    if (!response.ok) {
      logFailure('http_error', config, { status: response.status });
      return { kind: 'failed' };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (bodyError) {
      logFailure(isTimeoutError(bodyError) ? 'timeout' : 'unreadable_body', config);
      return { kind: 'failed' };
    }

    if (isDeclined(body)) {
      logFailure('declined', config);
      return { kind: 'failed' };
    }

    const reference = extractReference(body);
    if (reference === null) {
      logFailure('invalid_response', config, { keys: topLevelKeys(body) });
      return { kind: 'failed' };
    }

    return { kind: 'ok', reference };
  } catch (error) {
    // §9.12: distinguish the timeout from a network error rather than
    // classifying every throw as network.
    logFailure(isTimeoutError(error) ? 'timeout' : 'network', config);
    return { kind: 'failed' };
  }
}
