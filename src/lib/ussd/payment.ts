import 'server-only';

import { CURRENCY } from '@/lib/constants';
import { createTxnRef } from '@/lib/ussd/txn-ref';

/**
 * §6.6 payment initiation.
 *
 * The caller passes the total the subscriber pays in whole kwacha (merchant
 * amount + `DEFAULT_FEE_KWACHA`). Every failure mode — missing configuration,
 * network error, the 5s timeout, a non-2xx response or a response without a
 * `Ref` — becomes `{ kind: 'failed' }`; this module never throws.
 *
 * §9.4: the API key, the payload, the phonenumber and the response body are
 * never logged.
 */

export type PaymentResult = { kind: 'ok'; reference: string } | { kind: 'failed' };

export interface PaymentInput {
  amount: number;
  phonenumber: string;
}

const PAYMENT_PATH = '/payussd';
// §9.12: the callback function has 8s; leave room for the rest of the request.
const PAYMENT_TIMEOUT_MS = 5000;
const APP_ID = 'USSD_API';

interface PaymentPayload {
  amount: number;
  phonenumber: string;
  currency: string;
  metadata: {
    AppId: string;
    txn: string;
  };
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

/** §6.6: `Ref` (e.g. `TP123456`) is the only field this client needs. */
function extractReference(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }

  const reference = (body as { Ref?: unknown }).Ref;
  return typeof reference === 'string' && reference.trim() !== '' ? reference.trim() : null;
}

export async function initiatePayment(input: PaymentInput): Promise<PaymentResult> {
  const baseUrl = process.env.TESSAPAY_API_URL;
  const apiKey = process.env.TESSAPAY_API_KEY;

  // Fail closed before touching the network; never log which value is missing.
  if (!baseUrl || !apiKey) {
    return { kind: 'failed' };
  }

  const payload: PaymentPayload = {
    amount: input.amount,
    phonenumber: input.phonenumber,
    currency: CURRENCY,
    metadata: {
      AppId: APP_ID,
      txn: createTxnRef(),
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
      return { kind: 'failed' };
    }

    const reference = extractReference(await response.json());
    return reference === null ? { kind: 'failed' } : { kind: 'ok', reference };
  } catch {
    // Network errors, the timeout and an unreadable body are payment failures.
    return { kind: 'failed' };
  }
}
