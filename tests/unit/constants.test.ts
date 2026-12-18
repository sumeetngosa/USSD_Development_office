import { describe, expect, it } from 'vitest';

import {
  APP_NAME,
  COUNTRY_CODE,
  CURRENCY,
  DEFAULT_FEE_KWACHA,
  MAX_AMOUNT_KWACHA,
  PAYMENT_PROMPT_DELAY_MS,
  SESSION_TTL_SECONDS,
  TESSAPAY_USSD_PREFIX,
  USSD_CODE,
} from '@/lib/constants';

describe('app constants', () => {
  it('names the app in one place', () => {
    expect(APP_NAME).toBeTruthy();
  });

  it('exposes the gateway subscriber entry code', () => {
    expect(USSD_CODE).toBe('*388*149#');
    expect(TESSAPAY_USSD_PREFIX).toBe('388*149');
  });

  it('locks the payment limits and session lifetime', () => {
    expect(CURRENCY).toBe('ZMW');
    expect(COUNTRY_CODE).toBe('260');
    expect(DEFAULT_FEE_KWACHA).toBe(10);
    expect(MAX_AMOUNT_KWACHA).toBe(999999);
    expect(SESSION_TTL_SECONDS).toBe(300);
  });

  it('waits 5s after the USSD response before triggering the payment prompt', () => {
    expect(PAYMENT_PROMPT_DELAY_MS).toBe(5000);
  });
});
