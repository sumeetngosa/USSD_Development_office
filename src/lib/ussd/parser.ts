import { MAX_AMOUNT_KWACHA, TESSAPAY_USSD_PREFIX } from '@/lib/constants';
import { parseAmount, parseMerchantCode, UssdValidationError } from '@/lib/ussd/validation';

/**
 * Direct-dial parser (§6.3). Pure: it never touches the database, so the caller
 * owns merchant-existence checks. Structural problems, a bad merchant code and
 * a zero/non-numeric amount are all `malformed`; only a numeric amount above
 * the cap gets its own reason so the caller can keep the merchant context
 * (§9.8). One optional leading `*` and one optional trailing `#` are
 * normalised away before the prefix is matched.
 */

export interface DirectDial {
  merchantCode: string;
  amount: string;
}

export type DirectDialResult =
  | { kind: 'menu' }
  | ({ kind: 'direct' } & DirectDial)
  | { kind: 'invalid'; reason: 'malformed' }
  | { kind: 'invalid'; reason: 'amount_too_large'; merchantCode: string };

/** Numeric and over the §9.8 cap; used only to classify an amount failure. */
function isAmountAboveCap(value: string): boolean {
  return /^\d+$/.test(value) && Number(value) > MAX_AMOUNT_KWACHA;
}

/**
 * A gateway may forward the `*` the subscriber sees on the phone. Strip exactly
 * one optional leading `*` so `*388*149` and `388*149` are the same dial. The
 * prefix match below still has to succeed, so no second prefix is accepted;
 * a second leading `*` stays malformed.
 */
export function normaliseDial(userInput: string): string {
  return userInput.startsWith('*') ? userInput.slice(1) : userInput;
}

export function parseDirectDial(userInput: string): DirectDialResult {
  // One optional leading `*` (the gateway may include the phone's star), then
  // one optional trailing `#` (the gateway may append the closing marker).
  const normalised = normaliseDial(userInput);
  const dial = normalised.endsWith('#') ? normalised.slice(0, -1) : normalised;

  // Only the exact menu dial is not this parser's business; any other dial
  // that is not the gateway prefix plus a payload is malformed.
  if (dial === TESSAPAY_USSD_PREFIX) {
    return { kind: 'menu' };
  }

  const prefix = `${TESSAPAY_USSD_PREFIX}*`;
  if (!dial.startsWith(prefix)) {
    return { kind: 'invalid', reason: 'malformed' };
  }

  const payload = dial.slice(prefix.length).split('*');
  if (payload.length !== 2) {
    return { kind: 'invalid', reason: 'malformed' };
  }

  const [merchantCode, amount] = payload;

  // Merchant first: a bad code is malformed even when the amount is also bad.
  try {
    parseMerchantCode(merchantCode);
  } catch (error) {
    if (error instanceof UssdValidationError) {
      return { kind: 'invalid', reason: 'malformed' };
    }
    throw error;
  }

  try {
    const validAmount = parseAmount(amount);
    return { kind: 'direct', merchantCode, amount: validAmount };
  } catch (error) {
    if (!(error instanceof UssdValidationError)) {
      throw error;
    }
    if (isAmountAboveCap(amount)) {
      return { kind: 'invalid', reason: 'amount_too_large', merchantCode };
    }
    return { kind: 'invalid', reason: 'malformed' };
  }
}
