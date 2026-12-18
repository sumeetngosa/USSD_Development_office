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

vi.mock('@/lib/security/rate-limit', () => ({
  countFailedMerchantAttempts: vi.fn(),
}));

vi.mock('@/lib/ussd/status', () => ({
  checkPaymentStatus: vi.fn(),
}));

vi.mock('@/lib/ussd/payment', () => ({
  initiatePayment: vi.fn(),
}));

vi.mock('@/lib/ussd/txn-ref', () => ({
  createTxnRef: vi.fn(() => 'txn-fixed'),
}));

// Next's `after()` needs a request scope; capture the task instead and run it
// explicitly in the tests that need to observe the post-response payment.
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>();
  return { ...actual, after: vi.fn() };
});

import { after } from 'next/server';

import { POST } from '@/app/api/ussd/callback/route';
import { PAYMENT_PROMPT_DELAY_MS } from '@/lib/constants';
import { getAdminClient } from '@/lib/db/client';
import { countFailedMerchantAttempts } from '@/lib/security/rate-limit';
import {
  amountPrompt,
  amountTooLargeMenu,
  cancelledMenu,
  confirmationMenu,
  invalidOptionMenu,
  merchantPrompt,
  paymentSuccessMenu,
  serviceErrorMenu,
  statusReferencePrompt,
  statusUnavailableMenu,
  tooManyAttemptsMenu,
  tooManySessionsMenu,
  welcomeMenu,
} from '@/lib/ussd/menus';
import { loadActiveMerchant } from '@/lib/ussd/merchants';
import { initiatePayment } from '@/lib/ussd/payment';
import { createTxnRef } from '@/lib/ussd/txn-ref';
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
import { checkPaymentStatus } from '@/lib/ussd/status';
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
  user_input: '388*149',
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

/** An `after()` callback as the route registers it. */
type CapturedAfterTask = () => unknown | Promise<unknown>;

/** Capture `after()` tasks so a test controls when the payment runs. */
function captureAfterTasks(): CapturedAfterTask[] {
  const tasks: CapturedAfterTask[] = [];
  vi.mocked(after).mockImplementation((task) => {
    if (typeof task === 'function') {
      tasks.push(task);
    }
  });
  return tasks;
}

/** Run a captured task with the 5s prompt delay stubbed by fake timers. */
async function runAfterTask(
  task: CapturedAfterTask,
  advanceMs = PAYMENT_PROMPT_DELAY_MS,
): Promise<void> {
  vi.useFakeTimers();
  try {
    const running = Promise.resolve(task());
    await vi.advanceTimersByTimeAsync(advanceMs);
    await running;
  } finally {
    vi.useRealTimers();
  }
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
    user_input: '388*149',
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
  vi.mocked(countFailedMerchantAttempts).mockResolvedValue(0);
  vi.mocked(checkPaymentStatus).mockResolvedValue({ kind: 'unavailable' });
  vi.mocked(initiatePayment).mockResolvedValue({ kind: 'ok', reference: 'TP123456' });
  vi.mocked(createTxnRef).mockReturnValue('txn-fixed');
  // Every path except the confirm's `1` must not schedule post-response work.
  vi.mocked(after).mockImplementation(() => {});

  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.ONTECH_GATEWAY_IPS;
  delete process.env.USSD_ALLOW_UNVERIFIED_GATEWAY;
  vi.useRealTimers();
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
        user_input: '388*149',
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
  const directInput = '388*149*4521*250';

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
      user_input: '388*149*4521*1000000',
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

  it('shows exactly the plain welcome for a malformed first dial', async () => {
    const result = await post({
      ...validBody,
      user_input: '388*149*45*250',
      is_new_request: true,
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: welcomeMenu(),
      continue_session: true,
    });
    // The opening screen must not carry the §6.8 invalid-option notice.
    expect(result.body.response_string).not.toContain('Invalid option');
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'direct',
    });
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: '388*149*45*250' }),
    );
  });

  it('leaves the plain menu dial on the welcome screen', async () => {
    const result = await post({ ...validBody, user_input: '388*149', is_new_request: true });

    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ entry_path: 'menu' }),
    );
  });

  it('accepts one optional leading * and keeps a bare dial on the menu entry path', async () => {
    const result = await post({ ...validBody, user_input: '*388*149', is_new_request: true });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'menu',
    });
  });

  it('accepts a leading-star direct dial through to confirmation', async () => {
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });

    const result = await post({
      ...validBody,
      user_input: '*388*149*4521*250',
      is_new_request: true,
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: confirmationMenu({
        merchantName: 'ABC Wholesale',
        merchantCode: '4521',
        amount: 250,
      }),
      continue_session: true,
    });
    expect(createSession).toHaveBeenCalledWith(mockClient, {
      session_id: 'session-1',
      msisdn: MSISDN,
      entry_path: 'direct',
    });
  });

  it.each(['113*149', '*113*149'])(
    'treats the previous 113*149 first dial (%s) as a plain welcome, never a direct dial',
    async (userInput) => {
      const result = await post({ ...validBody, user_input: userInput, is_new_request: true });

      expect(result.status).toBe(200);
      expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
      expect(result.body.response_string).not.toContain('Invalid option');
      expect(loadActiveMerchant).not.toHaveBeenCalled();
      expect(createSession).toHaveBeenCalledWith(mockClient, {
        session_id: 'session-1',
        msisdn: MSISDN,
        entry_path: 'menu',
      });
    },
  );

  it.each(['113*149*4521*250', '*113*149*4521*250'])(
    'rejects a 113*149 direct dial (%s) without starting a payment',
    async (userInput) => {
      const result = await post({ ...validBody, user_input: userInput, is_new_request: true });

      expect(result.status).toBe(200);
      expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
      expect(loadActiveMerchant).not.toHaveBeenCalled();
      expect(initiatePayment).not.toHaveBeenCalled();
    },
  );
});

describe('replays (§9.5)', () => {
  it('returns the stored response without writing an event or saving', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());
    vi.mocked(latestEvent).mockResolvedValue(
      eventWith({ user_input: '388*149', response_string: welcomeMenu(), continue_session: true }),
    );
    vi.mocked(isReplay).mockReturnValue(true);

    const result = await post({ ...validBody, is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: welcomeMenu(), continue_session: true });
    expect(isReplay).toHaveBeenCalledWith(
      expect.objectContaining({ user_input: '388*149' }),
      '388*149',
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

  it('opens the merchant step for option 1', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: merchantPrompt(), continue_session: true });
    expectUssdResponse(result.body);
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'merchant' }),
    );
    // The prompt is recorded at the step the input was received at, so it is
    // not counted as a failed merchant-code entry (§9.9).
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: '1', continue_session: true }),
    );
  });

  it('opens the status reference step for option 2', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());

    const result = await post({ ...validBody, user_input: '2', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: statusReferencePrompt(),
      continue_session: true,
    });
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'status_ref' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'status_ref', user_input: '2' }),
    );
  });

  it('re-shows welcome with invalid option for any other choice', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith());

    const result = await post({ ...validBody, user_input: '5', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    });
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: '5', continue_session: true }),
    );
  });

  it('re-shows welcome with invalid option for a terminal session step', async () => {
    vi.mocked(loadSession).mockResolvedValue(sessionWith({ step: 'complete' }));

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });

    expect(result.body).toEqual({
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    });
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', user_input: '1' }),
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

    const result = await post({ ...validBody, user_input: '388*149', is_new_request: true });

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
      expect.objectContaining({ step: 'welcome', user_input: '388*149' }),
    );
  });
});

describe('merchant step (§6.4, §9.9)', () => {
  const merchantSession = sessionWith({ step: 'merchant' });

  it('moves a known, active merchant to the amount step and stores the code', async () => {
    vi.mocked(loadSession).mockResolvedValue(merchantSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });

    const result = await post({ ...validBody, user_input: '4521', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: amountPrompt(), continue_session: true });
    expect(loadActiveMerchant).toHaveBeenCalledWith(mockClient, '4521');
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', merchant_code: '4521' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', user_input: '4521', continue_session: true }),
    );
  });

  it('re-prompts on a malformed merchant code without a lookup', async () => {
    vi.mocked(loadSession).mockResolvedValue(merchantSession);

    const result = await post({ ...validBody, user_input: '45', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(merchantPrompt()),
      continue_session: true,
    });
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'merchant' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'merchant', user_input: '45', continue_session: true }),
    );
  });

  it('re-prompts on an unknown or inactive merchant', async () => {
    vi.mocked(loadSession).mockResolvedValue(merchantSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);

    const result = await post({ ...validBody, user_input: '9999', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(merchantPrompt()),
      continue_session: true,
    });
    expect(loadActiveMerchant).toHaveBeenCalledWith(mockClient, '9999');
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'merchant' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'merchant', user_input: '9999' }),
    );
  });

  it('ends the session once five merchant attempts have failed', async () => {
    vi.mocked(loadSession).mockResolvedValue(merchantSession);
    vi.mocked(countFailedMerchantAttempts).mockResolvedValue(5);

    const result = await post({ ...validBody, user_input: '4521', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: tooManyAttemptsMenu(),
      continue_session: false,
    });
    expect(countFailedMerchantAttempts).toHaveBeenCalledWith(
      mockClient,
      merchantSession.session_id,
      merchantSession.created_at,
    );
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', user_input: '4521', continue_session: false }),
    );
  });
});

describe('amount step (§6.4, §6.5, §9.8)', () => {
  const amountSession = sessionWith({ step: 'amount', merchant_code: '4521' });

  it('shows the confirmation screen and moves to confirm for a valid amount', async () => {
    vi.mocked(loadSession).mockResolvedValue(amountSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });

    const result = await post({ ...validBody, user_input: '250', is_new_request: false });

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

    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'confirm', amount: '250', merchant_code: '4521' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'confirm', user_input: '250', continue_session: true }),
    );
  });

  it('re-prompts for a zero amount and stays on the amount step', async () => {
    vi.mocked(loadSession).mockResolvedValue(amountSession);

    const result = await post({ ...validBody, user_input: '0', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(amountPrompt()),
      continue_session: true,
    });
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', user_input: '0' }),
    );
  });

  it('shows the amount-too-large screen for an amount over the cap', async () => {
    vi.mocked(loadSession).mockResolvedValue(amountSession);

    const result = await post({ ...validBody, user_input: '1000000', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: amountTooLargeMenu(),
      continue_session: true,
    });
    expect(loadActiveMerchant).not.toHaveBeenCalled();
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', user_input: '1000000' }),
    );
  });

  it('returns to the merchant step when the stored merchant is gone', async () => {
    vi.mocked(loadSession).mockResolvedValue(amountSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);

    const result = await post({ ...validBody, user_input: '250', is_new_request: false });

    expect(result.body).toEqual({
      response_string: invalidOptionMenu(merchantPrompt()),
      continue_session: true,
    });
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'merchant' }),
    );
    // §9.9 exception: the input was an amount, so the bounce event stays on
    // `amount` and does not consume one of the merchant tries.
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', user_input: '250' }),
    );
  });
});

describe('confirm step (§6.4, §6.5, §6.6)', () => {
  const confirmSession = sessionWith({
    step: 'confirm',
    merchant_code: '4521',
    amount: '250',
  });

  it('returns to the amount step when the subscriber changes the amount', async () => {
    vi.mocked(loadSession).mockResolvedValue(confirmSession);

    const result = await post({ ...validBody, user_input: '2', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: amountPrompt(), continue_session: true });
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'amount', user_input: '2', continue_session: true }),
    );
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it('cancels the session when the subscriber chooses 0', async () => {
    vi.mocked(loadSession).mockResolvedValue(confirmSession);

    const result = await post({ ...validBody, user_input: '0', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: cancelledMenu(), continue_session: false });
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', user_input: '0', continue_session: false }),
    );
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it('returns the success screen and ends the session before the payment call', async () => {
    vi.mocked(loadSession).mockResolvedValue(confirmSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });
    const tasks = captureAfterTasks();

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });

    expect(result.status).toBe(200);
    // §6.6: the subscriber sees the reference and the session ends immediately,
    // before TessaPay has been called.
    expect(result.body).toEqual({
      response_string: paymentSuccessMenu('txn-fixed'),
      continue_session: false,
    });
    expect(initiatePayment).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    expect(tasks).toHaveLength(1);

    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', txn_ref: 'txn-fixed' }),
    );
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', user_input: '1', continue_session: false }),
    );
    expect(checkPaymentStatus).not.toHaveBeenCalled();

    // §6.6: the post-response task waits PAYMENT_PROMPT_DELAY_MS, then calls
    // TessaPay with the total and the same txn the subscriber saw.
    const task = tasks[0];
    expect(task).toBeDefined();
    vi.useFakeTimers();
    try {
      const running = Promise.resolve(task?.());
      await vi.advanceTimersByTimeAsync(PAYMENT_PROMPT_DELAY_MS - 1);
      expect(initiatePayment).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await running;
    } finally {
      vi.useRealTimers();
    }

    expect(initiatePayment).toHaveBeenCalledTimes(1);
    expect(initiatePayment).toHaveBeenCalledWith({
      amount: 260,
      phonenumber: MSISDN,
      merchantCode: '4521',
      txn: 'txn-fixed',
    });

    // Default mock reference differs from the shown txn, so the saved session
    // is updated to TessaPay's reference.
    expect(saveSession).toHaveBeenCalledTimes(2);
    expect(saveSession).toHaveBeenLastCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', txn_ref: 'TP123456' }),
    );
  });

  it('keeps the shown txn when TessaPay returns the same reference', async () => {
    vi.mocked(loadSession).mockResolvedValue(confirmSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });
    vi.mocked(initiatePayment).mockResolvedValue({ kind: 'ok', reference: 'txn-fixed' });
    const tasks = captureAfterTasks();

    await post({ ...validBody, user_input: '1', is_new_request: false });
    await runAfterTask(tasks[0] as CapturedAfterTask);

    expect(initiatePayment).toHaveBeenCalledTimes(1);
    // Only the confirm response saved the session; no second write is needed.
    expect(saveSession).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the post-response payment fails', async () => {
    vi.mocked(loadSession).mockResolvedValue(confirmSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });
    vi.mocked(initiatePayment).mockResolvedValue({ kind: 'failed' });
    const tasks = captureAfterTasks();

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });
    // The screen is the same success screen; the subscriber simply gets no
    // prompt and redials, which is the existing failure UX.
    expect(result.body).toEqual({
      response_string: paymentSuccessMenu('txn-fixed'),
      continue_session: false,
    });

    await expect(runAfterTask(tasks[0] as CapturedAfterTask)).resolves.toBeUndefined();
    expect(initiatePayment).toHaveBeenCalledTimes(1);
    expect(saveSession).toHaveBeenCalledTimes(1);
  });

  it('does not schedule the payment when the terminal save fails', async () => {
    vi.mocked(loadSession).mockResolvedValue(confirmSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });
    vi.mocked(saveSession).mockRejectedValueOnce(new Error('db down'));

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });

    // The route answers with the service error and never starts a payment the
    // subscriber was not shown a success screen for.
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ response_string: serviceErrorMenu(), continue_session: true });
    expect(after).not.toHaveBeenCalled();
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it.each(['5', '*'])(
    're-shows the confirmation for input %s without charging the subscriber',
    async (input) => {
      vi.mocked(loadSession).mockResolvedValue(confirmSession);
      vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });

      const result = await post({ ...validBody, user_input: input, is_new_request: false });

      expect(result.status).toBe(200);
      expect(result.body).toEqual({
        response_string: invalidOptionMenu(
          confirmationMenu({ merchantName: 'ABC Wholesale', merchantCode: '4521', amount: 250 }),
        ),
        continue_session: true,
      });
      expect(initiatePayment).not.toHaveBeenCalled();
      expect(saveSession).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({ step: 'confirm' }),
      );
      expect(recordEvent).toHaveBeenCalledTimes(1);
      expect(recordEvent).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({ step: 'confirm', user_input: input, continue_session: true }),
      );
    },
  );

  it('falls back to the invalid-option welcome when the merchant is gone', async () => {
    vi.mocked(loadSession).mockResolvedValue(confirmSession);
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);

    const result = await post({ ...validBody, user_input: '1', is_new_request: false });

    expect(result.body).toEqual({
      response_string: invalidOptionMenu(welcomeMenu()),
      continue_session: true,
    });
    expect(checkPaymentStatus).not.toHaveBeenCalled();
    expect(initiatePayment).not.toHaveBeenCalled();
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'welcome', user_input: '1' }),
    );
  });
});

describe('status reference step (§6.7)', () => {
  const statusSession = sessionWith({ step: 'status_ref' });

  it('re-prompts on an invalid transaction reference', async () => {
    vi.mocked(loadSession).mockResolvedValue(statusSession);

    const result = await post({ ...validBody, user_input: '#', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: invalidOptionMenu(statusReferencePrompt()),
      continue_session: true,
    });
    expect(checkPaymentStatus).not.toHaveBeenCalled();
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'status_ref' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'status_ref', user_input: '#' }),
    );
  });

  it('returns the Phase 3 status stub for a valid reference and ends the session', async () => {
    vi.mocked(loadSession).mockResolvedValue(statusSession);

    const result = await post({ ...validBody, user_input: '123456', is_new_request: false });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      response_string: statusUnavailableMenu(),
      continue_session: false,
    });
    expect(checkPaymentStatus).toHaveBeenCalledWith('123456');
    expect(saveSession).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete' }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ step: 'complete', user_input: '123456', continue_session: false }),
    );
  });
});

describe('menu flow end-to-end (§6.4)', () => {
  it('walks welcome → merchant → amount → confirm → change amount', async () => {
    let store: UssdSession | null = null;

    vi.mocked(createSession).mockImplementation(async (_client, input) => {
      store = sessionWith({
        session_id: input.session_id,
        msisdn: input.msisdn,
        entry_path: input.entry_path,
      });
      return store;
    });
    vi.mocked(saveSession).mockImplementation(async (_client, session) => {
      store = { ...session, updated_at: '2026-01-01T00:00:01.000Z' };
      return store;
    });
    vi.mocked(loadSession).mockImplementation(async () => store);
    vi.mocked(loadActiveMerchant).mockImplementation(async (_client, merchantCode) =>
      merchantCode === '4521' ? { id: '4521', name: 'ABC Wholesale' } : null,
    );

    const welcome = await post({ ...validBody, user_input: '388*149', is_new_request: true });
    expect(welcome.body).toEqual({ response_string: welcomeMenu(), continue_session: true });

    const merchant = await post({ ...validBody, user_input: '1', is_new_request: false });
    expect(merchant.body).toEqual({ response_string: merchantPrompt(), continue_session: true });

    const amount = await post({ ...validBody, user_input: '4521', is_new_request: false });
    expect(amount.body).toEqual({ response_string: amountPrompt(), continue_session: true });

    const confirm = await post({ ...validBody, user_input: '250', is_new_request: false });
    expect(confirm.body).toEqual({
      response_string: confirmationMenu({
        merchantName: 'ABC Wholesale',
        merchantCode: '4521',
        amount: 250,
      }),
      continue_session: true,
    });

    const change = await post({ ...validBody, user_input: '2', is_new_request: false });
    expect(change.body).toEqual({ response_string: amountPrompt(), continue_session: true });
    expect(store).toMatchObject({ step: 'amount', merchant_code: '4521', amount: '250' });
  });
});

interface RealCounterHarness {
  events: UssdEvent[];
  getStore: () => UssdSession | null;
  setStore: (session: UssdSession | null) => void;
}

/**
 * Wires the real `countFailedMerchantAttempts` to an in-memory `ussd_events`
 * table that the route's recordEvent mock fills. Everything else stays mocked
 * so the real route code path is exercised end-to-end.
 */
async function useRealMerchantCounter(): Promise<RealCounterHarness> {
  const { countFailedMerchantAttempts: realCountFailedMerchantAttempts } = await vi.importActual<
    typeof import('@/lib/security/rate-limit')
  >('@/lib/security/rate-limit');

  const events: UssdEvent[] = [];
  let store: UssdSession | null = null;
  let eventClock = 0;

  // Minimal PostgREST-shaped client for the real counter. It only needs the
  // `ussd_events` count query the helper builds.
  const eventClient = {
    from: (table: string) => {
      if (table !== 'ussd_events') {
        throw new Error(`Unexpected table: ${table}`);
      }

      const filters: Array<(row: UssdEvent) => boolean> = [];
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters.push((row) => (row as unknown as Record<string, unknown>)[column] === value);
          return query;
        },
        gte: (column: string, value: string) => {
          filters.push(
            (row) => String((row as unknown as Record<string, unknown>)[column]) >= value,
          );
          return query;
        },
        then: (
          onFulfilled: (value: { count: number; error: null }) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) =>
          Promise.resolve({
            count: events.filter((row) => filters.every((filter) => filter(row))).length,
            error: null as null,
          }).then(onFulfilled, onRejected),
      };
      return query;
    },
  } as unknown as SupabaseClient;

  vi.mocked(getAdminClient).mockReturnValue(eventClient);
  // These tests exercise the real helper, not the module mock.
  vi.mocked(countFailedMerchantAttempts).mockImplementation(realCountFailedMerchantAttempts);
  vi.mocked(loadSession).mockImplementation(async () => store);
  vi.mocked(saveSession).mockImplementation(async (_client, session) => {
    store = session;
    return session;
  });
  vi.mocked(recordEvent).mockImplementation(async (_client, event) => {
    eventClock += 1;
    events.push({
      id: events.length + 1,
      ...event,
      created_at: new Date(
        Date.parse('2026-01-01T00:00:00.000Z') + eventClock * 1000,
      ).toISOString(),
    });
  });

  return {
    events,
    getStore: () => store,
    setStore: (session) => {
      store = session;
    },
  };
}

function merchantEventCount(events: UssdEvent[]): number {
  return events.filter((event) => event.step === 'merchant').length;
}

describe('merchant-attempt integration (§9.9)', () => {
  it('does not let the amount bounce consume a try after four failures', async () => {
    const harness = await useRealMerchantCounter();
    harness.setStore(sessionWith());
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);

    const prompt = await post({ ...validBody, user_input: '1', is_new_request: false });
    expect(prompt.body).toEqual({ response_string: merchantPrompt(), continue_session: true });
    // The welcome→merchant prompt is recorded at `welcome`, so it is not a try.
    expect(merchantEventCount(harness.events)).toBe(0);

    for (const code of ['1111', '2222', '3333', '4444']) {
      await post({ ...validBody, user_input: code, is_new_request: false });
    }
    expect(merchantEventCount(harness.events)).toBe(4);

    // A valid code is still accepted with four failures on the clock.
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });
    const accepted = await post({ ...validBody, user_input: '4521', is_new_request: false });
    expect(accepted.body).toEqual({ response_string: amountPrompt(), continue_session: true });
    expect(harness.getStore()).toMatchObject({ step: 'amount', merchant_code: '4521' });

    // The stored merchant goes inactive: a valid amount bounces to the
    // merchant step but is recorded on `amount`, not as a failed try.
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);
    const bounce = await post({ ...validBody, user_input: '250', is_new_request: false });
    expect(bounce.body).toEqual({
      response_string: invalidOptionMenu(merchantPrompt()),
      continue_session: true,
    });
    expect(harness.getStore()).toMatchObject({ step: 'merchant' });
    expect(harness.events[harness.events.length - 1]?.step).toBe('amount');
    expect(merchantEventCount(harness.events)).toBe(4);

    // Still only four failed tries, so the next valid code is accepted.
    vi.mocked(loadActiveMerchant).mockResolvedValue({ id: '4521', name: 'ABC Wholesale' });
    const retried = await post({ ...validBody, user_input: '4521', is_new_request: false });
    expect(retried.body).toEqual({ response_string: amountPrompt(), continue_session: true });
    expect(harness.getStore()).toMatchObject({ step: 'amount', merchant_code: '4521' });
  });

  it('ends on the sixth failed code after an over-cap direct dial bounces to merchant', async () => {
    const harness = await useRealMerchantCounter();
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);

    // §6.3: the over-cap dial lands on the amount step with the merchant
    // stored, and it has no welcome→merchant prompt event.
    const direct = await post({
      ...validBody,
      user_input: '388*149*9999*1000000',
      is_new_request: true,
    });
    expect(direct.body).toEqual({
      response_string: amountTooLargeMenu(),
      continue_session: true,
    });
    expect(harness.getStore()).toMatchObject({ step: 'amount', merchant_code: '9999' });

    const bounce = await post({ ...validBody, user_input: '250', is_new_request: false });
    expect(bounce.body).toEqual({
      response_string: invalidOptionMenu(merchantPrompt()),
      continue_session: true,
    });
    expect(harness.getStore()).toMatchObject({ step: 'merchant' });
    expect(merchantEventCount(harness.events)).toBe(0);

    for (const code of ['1111', '2222', '3333', '4444', '5555']) {
      await post({ ...validBody, user_input: code, is_new_request: false });
    }
    expect(merchantEventCount(harness.events)).toBe(5);

    const sixth = await post({ ...validBody, user_input: '6666', is_new_request: false });
    expect(sixth.body).toEqual({
      response_string: tooManyAttemptsMenu(),
      continue_session: false,
    });
    expect(harness.getStore()).toMatchObject({ step: 'complete' });
  });

  it('ends on the sixth failed code of a plain menu dial', async () => {
    const harness = await useRealMerchantCounter();
    vi.mocked(loadActiveMerchant).mockResolvedValue(null);

    const welcome = await post({ ...validBody, user_input: '388*149', is_new_request: true });
    expect(welcome.body).toEqual({ response_string: welcomeMenu(), continue_session: true });

    const prompt = await post({ ...validBody, user_input: '1', is_new_request: false });
    expect(prompt.body).toEqual({ response_string: merchantPrompt(), continue_session: true });
    expect(merchantEventCount(harness.events)).toBe(0);

    for (const code of ['1111', '2222', '3333', '4444', '5555']) {
      const failed = await post({ ...validBody, user_input: code, is_new_request: false });
      expect(failed.body).toEqual({
        response_string: invalidOptionMenu(merchantPrompt()),
        continue_session: true,
      });
    }
    expect(merchantEventCount(harness.events)).toBe(5);

    const sixth = await post({ ...validBody, user_input: '6666', is_new_request: false });
    expect(sixth.body).toEqual({
      response_string: tooManyAttemptsMenu(),
      continue_session: false,
    });
    expect(harness.getStore()).toMatchObject({ step: 'complete' });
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
