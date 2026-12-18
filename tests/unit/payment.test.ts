import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

// `server-only` throws outside a React Server Component context; Next.js
// enforces the guard in the real app, so the unit test stubs it out.
vi.mock('server-only', () => ({}));

vi.mock('@/lib/ussd/txn-ref', () => ({
  createTxnRef: vi.fn(() => 'txn-fixed'),
}));

import { initiatePayment } from '@/lib/ussd/payment';
import { createTxnRef } from '@/lib/ussd/txn-ref';

const API_URL = 'https://api.tessapay.com';
const API_KEY = 'test-secret-key';
const MSISDN = '260971234567';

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
  it('posts the exact §6.6 payload and returns the TessaPay reference', async () => {
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));

    const result = await initiatePayment({ amount: 260, phonenumber: MSISDN });

    expect(result).toEqual({ kind: 'ok', reference: 'TP123456' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(createTxnRef).toHaveBeenCalledTimes(1);

    const [url, init] = firstCall();
    expect(url).toBe(`${API_URL}/payussd`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    });

    expect(JSON.parse(init.body ?? '')).toEqual({
      amount: 260,
      phonenumber: MSISDN,
      currency: 'ZMW',
      metadata: { AppId: 'USSD_API', txn: 'txn-fixed' },
    });
  });

  it('logs nothing on a successful payment', async () => {
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));

    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('sends the request with a 5s abort timeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));

    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    expect(timeoutSpy).toHaveBeenCalledWith(5000);
    expect(firstCall()[1].signal).toBeInstanceOf(AbortSignal);
  });

  it('normalises trailing slashes on the base URL', async () => {
    process.env.TESSAPAY_API_URL = `${API_URL}///`;
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));

    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    expect(firstCall()[0]).toBe(`${API_URL}/payussd`);
  });

  it('does not double the path when the env already holds the full endpoint', async () => {
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));

    process.env.TESSAPAY_API_URL = `${API_URL}/payussd`;
    await initiatePayment({ amount: 260, phonenumber: MSISDN });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_URL}/payussd`);

    process.env.TESSAPAY_API_URL = `${API_URL}/payussd/`;
    await initiatePayment({ amount: 260, phonenumber: MSISDN });
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`${API_URL}/payussd`);
  });

  it('trims whitespace around env values before use', async () => {
    process.env.TESSAPAY_API_URL = `  ${API_URL}  `;
    process.env.TESSAPAY_API_KEY = `  ${API_KEY}  `;
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));

    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    const [url, init] = firstCall();
    expect(url).toBe(`${API_URL}/payussd`);
    expect(init.headers?.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs reason=missing_config config=missing_url and fails without a request', async () => {
    delete process.env.TESSAPAY_API_URL;

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_url',
    ]);
  });

  it('logs reason=missing_config config=missing_key and fails without a request', async () => {
    delete process.env.TESSAPAY_API_KEY;

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_key',
    ]);
  });

  it('logs reason=missing_config config=missing_both when both are absent', async () => {
    delete process.env.TESSAPAY_API_URL;
    delete process.env.TESSAPAY_API_KEY;

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_both',
    ]);
  });

  it('treats blank env values as missing config without logging the values', async () => {
    process.env.TESSAPAY_API_URL = '   ';
    process.env.TESSAPAY_API_KEY = '   ';

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=missing_config config=missing_both',
    ]);
  });

  it('logs reason=http_error with the status for a non-2xx response', async () => {
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }, { ok: false, status: 500 }));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=http_error status=500 config=present',
    ]);
  });

  it('logs the status for a 401 without exposing the key', async () => {
    fetchMock.mockResolvedValue(responseWith({ error: 'unauthorized' }, { ok: false, status: 401 }));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=http_error status=401 config=present',
    ]);
  });

  it('logs reason=invalid_response with sorted keys only when the response has no Ref', async () => {
    fetchMock.mockResolvedValue(responseWith({ status: 'success', message: 'pending' }));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=invalid_response keys=message,status config=present',
    ]);
  });

  it('does not log response values for invalid_response', async () => {
    fetchMock.mockResolvedValue(responseWith({ Ref: 42, secret: 'do-not-log' }));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    const [line] = warnLines();
    expect(line).toBe(
      '[ussd/payment] Payment failed reason=invalid_response keys=Ref,secret config=present',
    );
    expect(line).not.toContain('do-not-log');
  });

  it('logs reason=invalid_response keys=none for an empty object', async () => {
    fetchMock.mockResolvedValue(responseWith({}));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=invalid_response keys=none config=present',
    ]);
  });

  it.each([
    ['a whitespace-only Ref', { Ref: '   ' }],
    ['a non-string Ref', { Ref: 42 }],
    ['a non-object body', 'TP123456'],
  ])('logs reason=invalid_response for %s', async (_label, body) => {
    fetchMock.mockResolvedValue(responseWith(body));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual([
      `[ussd/payment] Payment failed reason=invalid_response keys=${
        typeof body === 'object' && body !== null ? 'Ref' : 'none'
      } config=present`,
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

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual([
      '[ussd/payment] Payment failed reason=unreadable_body config=present',
    ]);
  });

  it('logs reason=network for a network error without throwing', async () => {
    fetchMock.mockRejectedValue(new TypeError('network down'));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual(['[ussd/payment] Payment failed reason=network config=present']);
  });

  it('logs reason=timeout for a TimeoutError without throwing', async () => {
    const timeoutError = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    fetchMock.mockRejectedValue(timeoutError);

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual(['[ussd/payment] Payment failed reason=timeout config=present']);
  });

  it('logs reason=timeout for an AbortError without throwing', async () => {
    const abortError = Object.assign(new Error('aborted'), { name: 'AbortError' });
    fetchMock.mockRejectedValue(abortError);

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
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

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(warnLines()).toEqual(['[ussd/payment] Payment failed reason=timeout config=present']);
  });

  it('never logs the API key, phonenumber or payload values', async () => {
    const logged: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(...args);
      });
    }

    // Exercise the success path and every failure path that can reach a log.
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    fetchMock.mockResolvedValue(responseWith({ message: 'declined' }, { ok: false, status: 500 }));
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    fetchMock.mockResolvedValue(responseWith({ status: 'pending' }));
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('invalid json');
      },
    } as unknown as Response);
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    fetchMock.mockRejectedValue(new TypeError('network down'));
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    fetchMock.mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    delete process.env.TESSAPAY_API_URL;
    delete process.env.TESSAPAY_API_KEY;
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    expect(logged.length).toBeGreaterThan(0);
    const output = logged.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join('\n');

    expect(output).not.toContain(API_KEY);
    expect(output).not.toContain(`Bearer ${API_KEY}`);
    expect(output).not.toContain(MSISDN);
    expect(output).not.toContain('txn-fixed');
    expect(output).not.toContain('"amount":260');
    expect(output).not.toContain('declined');
    expect(output).not.toContain('pending');
  });
});
