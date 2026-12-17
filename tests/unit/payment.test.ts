import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

beforeEach(() => {
  process.env.TESSAPAY_API_URL = API_URL;
  process.env.TESSAPAY_API_KEY = API_KEY;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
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

  it('returns failed without a request when the URL is missing', async () => {
    delete process.env.TESSAPAY_API_URL;

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns failed without a request when the API key is missing', async () => {
    delete process.env.TESSAPAY_API_KEY;

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns failed for a non-2xx response', async () => {
    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }, { ok: false, status: 500 }));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
  });

  it('returns failed when the response has no Ref', async () => {
    fetchMock.mockResolvedValue(responseWith({}));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
  });

  it('returns failed when Ref is not a non-empty string', async () => {
    fetchMock.mockResolvedValue(responseWith({ Ref: '   ' }));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });

    fetchMock.mockResolvedValue(responseWith({ Ref: 42 }));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
  });

  it('returns failed when the response body cannot be read', async () => {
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
  });

  it('returns failed instead of throwing on a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('network down'));

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
  });

  it('returns failed instead of throwing when the request times out', async () => {
    const timeoutError = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    fetchMock.mockRejectedValue(timeoutError);

    await expect(initiatePayment({ amount: 260, phonenumber: MSISDN })).resolves.toEqual({
      kind: 'failed',
    });
  });

  it('never logs the API key, phonenumber or payload', async () => {
    const infoSpy = vi.spyOn(console, 'info');
    const warnSpy = vi.spyOn(console, 'warn');
    const errorSpy = vi.spyOn(console, 'error');
    const logSpy = vi.spyOn(console, 'log');

    fetchMock.mockResolvedValue(responseWith({ Ref: 'TP123456' }));
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    fetchMock.mockResolvedValue(responseWith({}, { ok: false, status: 500 }));
    await initiatePayment({ amount: 260, phonenumber: MSISDN });

    for (const spy of [infoSpy, warnSpy, errorSpy, logSpy]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
