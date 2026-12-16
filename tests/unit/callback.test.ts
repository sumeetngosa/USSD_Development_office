import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/client', () => ({
  getAdminClient: vi.fn(),
}));

vi.mock('@/lib/ussd/session', () => ({
  loadSession: vi.fn(),
  latestEvent: vi.fn(),
  isReplay: vi.fn(),
  isExpired: vi.fn(),
  countActiveSessions: vi.fn(),
  createSession: vi.fn(),
  saveSession: vi.fn(),
  recordEvent: vi.fn(),
}));

vi.mock('@/lib/ussd/merchants', () => ({
  loadActiveMerchant: vi.fn(),
}));

import { POST } from '@/app/api/ussd/callback/route';
import { getAdminClient } from '@/lib/db/client';
import {
  amountTooLargeMenu,
  cancelledMenu,
  confirmationMenu,
  invalidOptionMenu,
  serviceErrorMenu,
  tooManySessionsMenu,
  welcomeMenu,
} from '@/lib/ussd/menus';
import { loadActiveMerchant } from '@/lib/ussd/merchants';
import {
  countActiveSessions,
  createSession,
  isExpired,
  isReplay,
  latestEvent,
  loadSession,
  recordEvent,
  saveSession,
  type UssdEvent,
} from '@/lib/ussd/session';
import type { UssdSession } from '@/types/ussd';

const ALLOWED_IP = '203.0.113.9';
const BLOCKED_IP = '198.51.100.7';
const MSISDN = '260971234567';
const MASKED_MSISDN = '26097****567';

const baseSession: UssdSession = {
  session_id: 'session-1',
  msisdn: MSISDN,
  step: 'welcome',
  entry_path: 'menu',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const validBody = {
  session_id: 'session-1',
  msisdn: MSISDN,
  user_input: '113*149',
  is_new_request: true,
};

const mockClient = {} as SupabaseClient;

function callbackRequest(body: unknown, ip = ALLOWED_IP): Request {
  return new Request('https://example.test/api/ussd/callback', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function post(body: unknown, ip = ALLOWED_IP) {
  const response = await POST(callbackRequest(body, ip));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function expectUssdResponse(body: Record<string, unknown>) {
  expect(typeof body.response_string).toBe('string');
  expect(typeof body.continue_session).toBe('boolean');
}

function sessionWith(overrides: Partial<UssdSession> = {}): UssdSession {
  return { ...baseSession, ...overrides };
}

function eventWith(overrides: Partial<UssdEvent> = {}): UssdEvent {
  return {
    id: 1,
    session_id: 'session-1',
    msisdn: MSISDN,
    step: 'welcome',
    user_input: '113*149',
    response_string: 'stored response',
    continue_session: false,
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  process.env.ONTECH_GATEWAY_IPS = '203.0.113.0/24';
  delete process.env.USSD_ALLOW_UNVERIFIED_GATEWAY;

  vi.mocked(getAdminClient).mockReturnValue(mockClient);
  vi.mocked(loadSession).mockResolvedValue(null);
  vi.mocked(latestEvent).mockResolvedValue(null);
  vi.mocked(isReplay).mockReturnValue(false);
  vi.mocked(isExpired).mockReturnValue(false);
  vi.mocked(countActiveSessions).mockResolvedValue(0);
  vi.mocked(createSession).mockImplementation(async (_client, input) =>
    sessionWith({
      session_id: input.session_id,
      msisdn: input.msisdn,
      entry_path: input.entry_path,
    }),
  );
  vi.mocked(saveSession).mockImplementation(async (_client, session) => session);
  vi.mocked(recordEvent).mockResolvedValue(undefined);
  vi.mocked(loadActiveMerchant).mockResolvedValue(null);

  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.ONTECH_GATEWAY_IPS;
  delete process.env.USSD_ALLOW_UNVERIFIED_GATEWAY;
  vi.restoreAllMocks();
});

describe('source verification (§9.1)', () => {
  it('rejects a non-gateway IP with 403 before touching the database', async () => {
    const result = await post(validBody, BLOCKED_IP);

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: 'forbidden' });
    expect(getAdminClient).not.toHaveBeenCalled();
    expect(loadSession).not.toHaveBeenCalled();
  });
});

describe('request validation (§9.3)', () => {
  it('rejects invalid JSON with 400', async () => {
    const result = await post('{not json');

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'invalid_json' });
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it('rejects a payload that fails the Zod schema with 400', async () => {
    const result = await post({ ...validBody, msisdn: '12345' });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'invalid_request' });
    expect(getAdminClient).not.toHaveBeenCalled();
  });
});

describe('session binding (§9.2)', () => {
  it('rejects a request whose msisdn does not match the stored session', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith({ msisdn: '260979999999' }));

    const result = await post(validBody);

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: 'forbidden' });
    expect(saveSession).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
  });
});

describe('new sessions', () => {
  it('creates a menu session and welcomes the subscriber', async () => {
    const result = await post(validBody);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    expectUssdResponse(result.body);
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'menu',
    });
    expect(saveSession).toHaveBeenCalled();
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({
        session_id: 'session-1',
        msisdn: MSISDN,
        step: 'welcome',
        user_input: '113*149',
        response_string: welcomeMenu(),
        continue_session: true,
      }),
    );
  });

  it('replaces an expired session with a fresh welcome session', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());
    vi.mocked(isExpired).mockReturnValue(true);

    const result = await post({ ...validBody, is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    expect(isExpired).toHaveBeenCalledWith(baseSession);
    expect(createSession).toHaveBeenCalled();
  });

  it('refuses a fourth concurrent session for the same msisdn (§9.6)', async () => {
    vi.mocked(countActiveSessions).mockResolvedValue(3);

    const result = await post(validBody);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: tooManySessionsMenu(),
      continue_session: false,
    });
    expectUssdResponse(result.body);
    expect(createSession).not.toHaveBeenCalled();
    expect(saveSession).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
  });
});

describe('direct dial (§6.3, §6.5)', () => {
  const directInput = '113*149*4521*250';

  it('returns the confirmation screen and saves a confirm-step session', async () => {
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });

    const result = await post({ ...validBody, user_input: directInput, is_new_request: true });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: confirmationMenu({
        merchantName: 'ABC Wholesale',
        merchantCode: '4521',
        amount: 250,
      }),
      continue_session: true,
    });
    expectUssdResponse(result.body);

    const menu = String(result.body.response_string);
    expect(menu).toContain('ABC Wholesale');
    expect(menu).toContain('K250');
    expect(menu).toContain('Fee: K10');
    expect(menu).toContain('Total: K260');
    expect(menu).toContain('1. Confirm');
    expect(menu).toContain('2. Change amount');
    expect(menu).toContain('0. Cancel');

    expect(loadActiveMerchant).toHaveBeenCalledWith(mockClient, '4521');
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'direct',
    });
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({
        step: 'confirm',
        merchant_code: '4521',
        amount: '250',
        entry_path: 'direct',
      }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({
        step: 'confirm',
        user_input: directInput,
        response_string: result.body.response_string,
        continue_session: true,
      }),
    );
  });

  it('resets an existing session to the new direct dial without stale fields', async () => {
    vi.mocked(loadSession).mockResolvedValue(
      sessionWith({
        step: 'confirm',
        merchant_code: '9999',
        amount: '111',
        account_number: '1234567890',
        txn_ref: 'TPOLD',
      }),
    );
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });

    const result = await post({ ...validBody, user_input: directInput, is_new_request: true });

    expect(result.status).toBe(200);
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'direct',
    });

    const saved = vi.mocked(saveSession).mock.calls[0]?.[1] as UssdSession;
    expect(saved).toMatchObject({
      step: 'confirm',
      merchant_code: '4521',
      amount: '250',
    });
    expect(saved.account_number).toBeUndefined();
    expect(saved.txn_ref).toBeUndefined();
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'confirm', user_input: directInput }),
    );
  });

  it('re-shows the invalid-option welcome for an unknown or inactive merchant', async () => {
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);

    const result = await post({ ...validBody, user_input: directInput, is_new_request: true });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    });
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'direct',
    });
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: directInput }),
    );
  });

  it('keeps the merchant and parks the amount step when the amount is over the cap', async () => {
    const result = await post({
      ...validBody,
      user_input: '113*149*4521*1000000',
      is_new_request: true,
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: amountTooLargeMenu(),
      continue_session: true,
    });
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'menu',
    });
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', merchant_code: '4521' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', continue_session: true }),
    );
  });

  it('re-shows the invalid-option welcome for a malformed direct dial', async () => {
    const result = await post({
      ...validBody,
      user_input: '113*149*45*250',
      is_new_request: true,
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    });
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'direct',
    });
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: '113*149*45*250' }),
    );
  });

  it('leaves the plain menu dial on the welcome screen', async () => {
    const result = await post({ ...validBody, user_input: '113*149', is_new_request: true });

    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ entry_path: 'menu' }),
    );
  });
});

describe('replays (§9.5)', () => {
  it('returns the stored response without writing an event or saving', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());
    vi.mocked(latestEvent).mockResolvedValue(
      eventWith({ user_input: '113*149', response_string: welcomeMenu(), continue_session: true }),
    );
    vi.mocked(isReplay).mockReturnValue(true);

    const result = await post({ ...validBody, is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    expect(isReplay).toHaveBeenCalledWith(
      expect.objectContaining({ user_input: '113*149' }),
      '113*149',
    );
    expect(saveSession).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
  });
});

describe('welcome step', () => {
  it('closes the session when the subscriber dials 0', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());

    const result = await post({ ...validBody, user_input: '0', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: cancelledMenu(), continue_session: false });
    expectUssdResponse(result.body);
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', user_input: '0', continue_session: false }),
    );
  });

  it('re-shows welcome with invalid option for 1 in Phase 1', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    });
    expectUssdResponse(result.body);
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: '1', continue_session: true }),
    );
  });

  it('re-shows welcome with invalid option for an unimplemented step', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith({ step: 'confirm' }));

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });

    expect(result.body).toEqual({
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    });
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'confirm', user_input: '1' }),
    );
  });

  it('re-creates an existing session on a new dial so stale flow fields are cleared', async () => {
    vi.mocked(loadSession).mockResolvedValue(
      sessionWith({
        step: 'amount',
        merchant_code: '4521',
        amount: '250',
        account_number: '1234567890',
        txn_ref: 'TP123456',
      }),
    );

    const result = await post({ ...validBody, user_input: '113*149', is_new_request: true });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    // createSession writes merchant_code/amount/account_number/txn_ref as nulls;
    // the old saveSession path would have carried them into the new dial.
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'menu',
    });
    expect(saveSession).not.toHaveBeenCalled();
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: '113*149' }),
    );
  });
});

describe('failure handling (§9.12) and logging (§9.10)', () => {
  it('returns the service error menu when the session store throws', async () => {
    vi.mocked(loadSession).mockRejectedValue(new Error('database down'));

    const result = await post(validBody);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: serviceErrorMenu(), continue_session: true });
    expectUssdResponse(result.body);
  });

  it('logs only the masked msisdn', async () => {
    const infoSpy = vi.mocked(console.info);
    vi.mocked(loadSession).mockRejectedValue(new Error('database down'));

    await post(validBody);

    const logged = [...vi.mocked(console.error).mock.calls, ...infoSpy.mock.calls]
      .flat()
      .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
      .join('\n');

    expect(logged).toContain(MASKED_MSISDN);
    expect(logged).not.toContain(MSISDN);
  });
});
