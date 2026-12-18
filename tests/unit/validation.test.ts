import { describe, expect, it } from 'vitest';

import { MAX_AMOUNT_KWACHA } from '@/lib/constants';
import {
  amountSchema,
  confirmSelectionSchema,
  gatewayRequestSchema,
  merchantCodeSchema,
  menuSelectionSchema,
  parseAmount,
  parseConfirmSelection,
  parseGatewayRequest,
  parseMenuSelection,
  parseMerchantCode,
  parseTransactionReference,
  parseUserInput,
  transactionReferenceSchema,
  UssdValidationError,
} from '@/lib/ussd/validation';

const validGatewayRequest = {
  session_id: 'sess-123',
  msisdn: '260971234567',
  user_input: '388*149',
  is_new_request: true,
};

describe('gateway request schema', () => {
  it('accepts the Ontech callback payload', () => {
    const result = gatewayRequestSchema.safeParse(validGatewayRequest);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(validGatewayRequest);
    }
  });

  it('accepts an empty user_input for a fresh dial', () => {
    expect(gatewayRequestSchema.safeParse({ ...validGatewayRequest, user_input: '' }).success).toBe(
      true,
    );
  });

  it.each([
    ['missing session_id', { ...validGatewayRequest, session_id: undefined }],
    ['empty session_id', { ...validGatewayRequest, session_id: '' }],
    ['session_id with whitespace', { ...validGatewayRequest, session_id: 'sess 123' }],
    ['short msisdn', { ...validGatewayRequest, msisdn: '26097123456' }],
    ['msisdn without country code', { ...validGatewayRequest, msisdn: '0971234567' }],
    ['msisdn with letters', { ...validGatewayRequest, msisdn: '26097123456a' }],
    ['numeric msisdn', { ...validGatewayRequest, msisdn: 260971234567 }],
    ['user_input with a space', { ...validGatewayRequest, user_input: '1 2' }],
    ['user_input with SQL', { ...validGatewayRequest, user_input: "'; DROP TABLE merchants; --" }],
    ['user_input over 64 chars', { ...validGatewayRequest, user_input: '1'.repeat(65) }],
    ['string is_new_request', { ...validGatewayRequest, is_new_request: 'true' }],
    ['missing is_new_request', { ...validGatewayRequest, is_new_request: undefined }],
    ['non-object payload', 'not json'],
    ['null payload', null],
  ])('rejects %s', (_label, payload) => {
    expect(gatewayRequestSchema.safeParse(payload).success).toBe(false);
  });

  it('throws a typed error with the failing field and issues', () => {
    expect(() => parseGatewayRequest({ ...validGatewayRequest, msisdn: '123' })).toThrow(
      UssdValidationError,
    );

    try {
      parseGatewayRequest({ ...validGatewayRequest, msisdn: '123' });
      expect.unreachable('parseGatewayRequest should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(UssdValidationError);
      const validationError = error as UssdValidationError;
      expect(validationError.name).toBe('UssdValidationError');
      expect(validationError.field).toBe('gateway request');
      expect(validationError.issues.length).toBeGreaterThan(0);
    }
  });

  it('returns a typed gateway request when valid', () => {
    expect(parseGatewayRequest(validGatewayRequest)).toEqual(validGatewayRequest);
  });
});

describe('raw user_input', () => {
  it('passes through only digits, * and #', () => {
    expect(parseUserInput('388*149*4521*250')).toBe('388*149*4521*250');
  });

  it('rejects anything else before business logic sees it', () => {
    expect(() => parseUserInput('388*149; select 1')).toThrow(UssdValidationError);
  });
});

describe('menu selection schema', () => {
  it.each(['0', '1', '2'])('accepts %s', (selection) => {
    expect(menuSelectionSchema.safeParse(selection).success).toBe(true);
    expect(parseMenuSelection(selection)).toBe(selection);
  });

  it.each(['3', '', ' 1', 1, null])('rejects %j', (selection) => {
    expect(menuSelectionSchema.safeParse(selection).success).toBe(false);
    expect(() => parseMenuSelection(selection)).toThrow(UssdValidationError);
  });
});

describe('confirm selection schema', () => {
  it.each(['1', '2', '0'])('accepts %s', (selection) => {
    expect(confirmSelectionSchema.safeParse(selection).success).toBe(true);
    expect(parseConfirmSelection(selection)).toBe(selection);
  });

  it.each(['3', 'confirm', '', 1])('rejects %j', (selection) => {
    expect(confirmSelectionSchema.safeParse(selection).success).toBe(false);
  });
});

describe('merchant code schema', () => {
  it('accepts exactly four digits', () => {
    expect(parseMerchantCode('4521')).toBe('4521');
    expect(parseMerchantCode('0001')).toBe('0001');
  });

  it.each(['452', '45211', 'abcd', '45 21', '', 4521])('rejects %j', (code) => {
    expect(merchantCodeSchema.safeParse(code).success).toBe(false);
    expect(() => parseMerchantCode(code)).toThrow(UssdValidationError);
  });
});

describe('amount schema', () => {
  it.each(['1', '250', String(MAX_AMOUNT_KWACHA)])('accepts %s', (amount) => {
    expect(amountSchema.safeParse(amount).success).toBe(true);
    expect(parseAmount(amount)).toBe(amount);
  });

  it.each(['0', '-1', '10.5', 'abc', '', ' 25', String(MAX_AMOUNT_KWACHA + 1), '9999999'])(
    'rejects %j',
    (amount) => {
      expect(amountSchema.safeParse(amount).success).toBe(false);
      expect(() => parseAmount(amount)).toThrow(UssdValidationError);
    },
  );

  it('rejects an amount above MAX_AMOUNT_KWACHA with the typed error', () => {
    try {
      parseAmount(String(MAX_AMOUNT_KWACHA + 1));
      expect.unreachable('parseAmount should have thrown');
    } catch (error) {
      const validationError = error as UssdValidationError;
      expect(validationError.field).toBe('amount');
      expect(validationError.issues.some((issue) => issue.message === 'Amount too large.')).toBe(
        true,
      );
    }
  });
});

describe('transaction reference schema', () => {
  it('accepts a TessaPay reference', () => {
    expect(parseTransactionReference('TP123456')).toBe('TP123456');
    expect(parseTransactionReference(' TP-123456 ')).toBe('TP-123456');
  });

  it.each(['', 'TP 123456', 'TP/123', 'x'.repeat(33)])('rejects %j', (reference) => {
    expect(transactionReferenceSchema.safeParse(reference).success).toBe(false);
    expect(() => parseTransactionReference(reference)).toThrow(UssdValidationError);
  });
});
