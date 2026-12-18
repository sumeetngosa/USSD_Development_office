import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

// `server-only` throws outside a React Server Component context; Next.js
// enforces the guard in the real app, so the unit test stubs it out.
vi.mock('server-only', () => ({}));

import { initiatePayment } from '@/lib/ussd/payment';

const API_URL = 'https://api.tessapay.com';
const API_KEY = 'test-secret-key';
const MSISDN = '260971234567';
const LOCAL_MSISDN = '0971234567';
const MERCHANT_CODE = '4521';
const TXN = 'txn-abc123';

/** The working response shape the PO supplied (redacted example). */
const SUCCESS_BODY = {
  payment: {
    payment_id: 'TXN123',
    provider: 'USSDPAY',
    status: 'CREATED',
    transid: 'TXN123',
  },
  success: true,
  transaction_id: 'TXN123',
};

interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

function responseWith(body: unknown, options: { ok?: boolean; status?: number } = {}): Response {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

function pay(
  overrides: Partial<{ amount: number; phonenumber: string; merchantCode: string; txn: string }> = {},
) {
  return initiatePayment({
    amount: 260,
    phonenumber: MSISDN,
    merchantCode: MERCHANT_CODE,
    txn: TXN,
    ...overrides,
  });
}

const originalUrl = process.env.TESSAPAY_API_URL;
const originalKey = process.env.TESSAPAY_API_KEY;
let fetchMock: ReturnType<typeof vi.fn>;
let warnSpy: MockInstance;

/** The one sanitized failure line each failure path emits. */
function warnLines(): string[] {
  return warnSpy.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  process.env.TESSAPAY_API_URL = API_URL;
  process.env.TESSAPAY_API_KEY = API_KEY;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  if (originalUrl === undefined) {
    delete process.env.TESSAPAY_API_URL;
  } else {
    process.env.TESSAPAY_API_URL = originalUrl;
  }

  if (originalKey === undefined) {
    delete process.env.TESSAPAY_API_KEY;
  } else {
    process.env.TESSAPAY_API_KEY = originalKey;
  }
});

function firstCall(): [string, FetchInit] {
  return fetchMock.mock.calls[0] as [string, FetchInit];
}

describe('initiatePayment', () => {
  it('posts the exact TessaPay contract shape and returns transaction_id', async () => {
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    const result = await pay();

    expect(result).toEqual({ kind: 'ok', reference: 'TXN123' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = firstCall();
    expect(url).toBe(`${API_URL}/payussd`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    });

    // Pins the exact wire format: local phone, string amount, caller txn + UserId.
    expect(init.body).toBe(
      '{"phoneNumber":"0971234567","amount":"260","currency":"ZMW","metadata":{"txn":"txn-abc123","UserId":"4521"}}',
    );
    expect(JSON.parse(init.body ?? '')).toEqual({
      phoneNumber: LOCAL_MSISDN,
      amount: '260',
      currency: 'ZMW',
      metadata: { txn: TXN, UserId: MERCHANT_CODE },
    });
    // The old contract fields must not survive.
    expect(JSON.parse(init.body ?? '')).not.toHaveProperty('phonenumber');
    expect(JSON.parse(init.body ?? '')).not.toHaveProperty('amount', 260);
    expect(JSON.parse(init.body ?? '').metadata).not.toHaveProperty('AppId');
  });

  it('sends the merchant code as metadata.UserId', async () => {
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    await pay({ merchantCode: '9999' });

    expect(JSON.parse(firstCall()[1].body ?? '').metadata.UserId).toBe('9999');
  });

  it('sends the caller-supplied txn as metadata.txn', async () => {
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    await pay({ txn: 'txn-from-route' });

    expect(JSON.parse(firstCall()[1].body ?? '').metadata.txn).toBe('txn-from-route');
  });

  it('logs nothing on a successful payment', async () => {
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    await pay();

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('sends the request with a 5s abort timeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    await pay();

    expect(timeoutSpy).toHaveBeenCalledWith(5000);
    expect(firstCall()[1].signal).toBeInstanceOf(AbortSignal);
  });

  it('normalises trailing slashes on the base URL', async () => {
    process.env.TESSAPAY_API_URL = `${API_URL}///`;
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    await pay();

    expect(firstCall()[0]).toBe(`${API_URL}/payussd`);
  });

  it('does not double the path when the env already holds the full endpoint', async () => {
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    process.env.TESSAPAY_API_URL = `${API_URL}/payussd`;
    await pay();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_URL}/payussd`);

    process.env.TESSAPAY_API_URL = `${API_URL}/payussd/`;
    await pay();
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${API_URL}/payussd`);
  });

  it('trims whitespace around env values before use', async () => {
    process.env.TESSAPAY_API_URL = `  ${API_URL}  `;
    process.env.TESSAPAY_API_KEY = `  ${API_KEY}  `;
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));

    await pay();

    const [url, init] = firstCall();
    expect(url).toBe(`${API_URL}/payussd`);
    expect(init.headers?.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  describe('reference extraction', () => {
    it('prefers transaction_id', async () => {
      fetchMock.mockResolvedValue(
        responseWith({
          payment: { transid: 'FROM-TRANSID', payment_id: 'FROM-PAYMENT-ID' },
          success: true,
          transaction_id: 'TXN123',
        }),
      );

      await expect(pay()).resolves.toEqual({ kind: 'ok', reference: 'TXN123' });
    });

    it('falls back to payment.transid when transaction_id is absent', async () => {
      fetchMock.mockResolvedValue(
        responseWith({ payment: { transid: 'TXN456', payment_id: 'FROM-PAYMENT-ID' }, success: true }),
      );

      await expect(pay()).resolves.toEqual({ kind: 'ok', reference: 'TXN456' });
    });

    it('falls back to payment.payment_id when the earlier fields are absent', async () => {
      fetchMock.mockResolvedValue(
        responseWith({ payment: { payment_id: 'PAY789' }, success: true }),
      );

      await expect(pay()).resolves.toEqual({ kind: 'ok', reference: 'PAY789' });
    });

    it('ignores blank and non-string reference fields', async () => {
      fetchMock.mockResolvedValue(
        responseWith({
          payment: { payment_id: '   ', transid: 42 },
          success: true,
          transaction_id: '  ',
        }),
      );

      await expect(pay()).resolves.toEqual({ kind: 'failed' });
      expect(warnLines()).toEqual([
        '[ussd/payment] Payment failed reason=invalid_response keys=payment,success,transaction_id config=present',
      ]);
    });
  });

  it('logs reason=declined when success is false', async () => {
    fetchMock.mockResolvedValue(
      responseWith({ payment: { status: 'FAILED' }, success: false, transaction_id: 'TXN123' }),
    );

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=declined config=present',
    ]);
  });

  it('logs reason=missing_config config=missing_url and fails without a request', async () => {
    delete process.env.TESSAPAY_API_URL;

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_url',
    ]);
  });

  it('logs reason=missing_config config=missing_key and fails without a request', async () => {
    delete process.env.TESSAPAY_API_KEY;

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_key',
    ]);
  });

  it('logs reason=missing_config config=missing_both when both are absent', async () => {
    delete process.env.TESSAPAY_API_URL;
    delete process.env.TESSAPAY_API_KEY;

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_both',
    ]);
  });

  it('treats blank env values as missing config without logging the values', async () => {
    process.env.TESSAPAY_API_URL = '   ';
    process.env.TESSAPAY_API_KEY = '   ';

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_both',
    ]);
  });

  it('logs reason=http_error with the status for a non-2xx response', async () => {
    fetchMock.mockResolvedValue(responseWith({ message: 'bad request' }, { ok: false, status: 500 }));

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=http_error status=500 config=present',
    ]);
  });

  it('logs the status for a 400 without exposing the key or payload', async () => {
    fetchMock.mockResolvedValue(
      responseWith({ error: 'invalid phoneNumber' }, { ok: false, status: 400 }),
    );

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=http_error status=400 config=present',
    ]);
  });

  it('logs reason=invalid_response with sorted keys only when no reference is found', async () => {
    fetchMock.mockResolvedValue(responseWith({ status: 'success', message: 'pending' }));

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=invalid_response keys=message,status config=present',
    ]);
  });

  it('does not log response values for invalid_response', async () => {
    fetchMock.mockResolvedValue(
      responseWith({ transaction_id: 42, secret: 'do-not-log', success: true }),
    );

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    const [line] = warnLines();
    expect(line).toBe(
      '[ussd/payment] Payment failed reason=invalid_response keys=secret,success,transaction_id config=present',
    );
    expect(line).not.toContain('do-not-log');
  });

  it('logs reason=invalid_response keys=none for an empty object', async () => {
    fetchMock.mockResolvedValue(responseWith({}));

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=invalid_response keys=none config=present',
    ]);
  });

  it('logs reason=invalid_response keys=none for a non-object body', async () => {
    fetchMock.mockResolvedValue(responseWith('TXN123'));

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=invalid_response keys=none config=present',
    ]);
  });

  it('logs reason=unreadable_body when the response body cannot be read', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('invalid json');
      },
    } as unknown as Response);

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=unreadable_body config=present',
    ]);
  });

  it('logs reason=network for a network error without throwing', async () => {
    fetchMock.mockRejectedValue(new TypeError('network down'));

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual(['[ussd/payment] Payment failed reason=network config=present']);
  });

  it('logs reason=timeout for a TimeoutError without throwing', async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual(['[ussd/payment] Payment failed reason=timeout config=present']);
  });

  it('logs reason=timeout for an AbortError without throwing', async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual(['[ussd/payment] Payment failed reason=timeout config=present']);
  });

  it('logs reason=timeout when the body read itself is aborted', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
    } as unknown as Response);

    await expect(pay()).resolves.toEqual({ kind: 'failed' });
    expect(warnLines()).toEqual(['[ussd/payment] Payment failed reason=timeout config=present']);
  });

  it('never logs the API key, phonenumber or payload values', async () => {
    const logged: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(...args);
      });
    }

    // Success path and every failure path that can reach a log, including the
    // new declined path.
    fetchMock.mockResolvedValue(responseWith(SUCCESS_BODY));
    await pay();

    fetchMock.mockResolvedValue(
      responseWith({ message: 'response-value-1' }, { ok: false, status: 500 }),
    );
    await pay();

    fetchMock.mockResolvedValue(
      responseWith({ status: 'response-value-2', success: false }),
    );
    await pay();

    fetchMock.mockResolvedValue(responseWith({ status: 'response-value-3' }));
    await pay();

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('invalid json');
      },
    } as unknown as Response);
    await pay();

    fetchMock.mockRejectedValue(new TypeError('network down'));
    await pay();

    fetchMock.mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    await pay();

    delete process.env.TESSAPAY_API_URL;
    delete process.env.TESSAPAY_API_KEY;
    await pay();

    expect(logged.length).toBeGreaterThan(0);
    const output = logged
      .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
      .join('\n');

    expect(output).not.toContain(API_KEY);
    expect(output).not.toContain(`Bearer ${API_KEY}`);
    expect(output).not.toContain(MSISDN);
    expect(output).not.toContain(LOCAL_MSISDN);
    expect(output).not.toContain(MERCHANT_CODE);
    expect(output).not.toContain(TXN);
    expect(output).not.toContain('"amount":"260"');
    expect(output).not.toContain('response-value-1');
    expect(output).not.toContain('response-value-2');
    expect(output).not.toContain('response-value-3');
  });
});
