import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import {
  countActiveSessions,
  createSession,
  hashInput,
  isExpired,
  isReplay,
  latestEvent,
  loadSession,
  recordEvent,
  saveSession,
} from '@/lib/ussd/session';
import type { UssdSession } from '@/types/ussd';

interface Call {
  method: string;
  args: unknown[];
}

interface MockOptions {
  data?: unknown;
  error?: unknown;
  count?: number | null;
}

function createMockClient(options: MockOptions = {}) {
  const calls: Call[] = [];
  const builder: Record<string, unknown> = {};

  for (const method of ['select', 'eq', 'gte', 'neq', 'order', 'limit', 'upsert', 'insert']) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return builder;
    };
  }

  builder.maybeSingle = async () => ({
    data: options.data ?? null,
    error: options.error ?? null,
  });

  builder.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({
      data: options.data ?? null,
      error: options.error ?? null,
      count: options.count ?? null,
    }).then(resolve);

  const from = vi.fn((table: string) => {
    calls.push({ method: 'from', args: [table] });
    return builder;
  });

  return { client: { from } as unknown as SupabaseClient, calls, from };
}

function callsOf(calls: Call[], method: string): unknown[][] {
  return calls.filter((call) => call.method === method).map((call) => call.args);
}

const baseSession: UssdSession = {
  session_id: 'session-1',
  msisdn: '260971234567',
  step: 'welcome',
  entry_path: 'menu',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

describe('isExpired', () => {
  it('is active at exactly the TTL boundary', () => {
    const now = new Date('2026-01-01T00:05:00.000Z');
    expect(isExpired(baseSession, now)).toBe(false);
  });

  it('expires once older than the TTL', () => {
    const now = new Date('2026-01-01T00:05:00.001Z');
    expect(isExpired(baseSession, now)).toBe(true);
  });

  it('fails closed on an unparseable timestamp', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    expect(isExpired({ ...baseSession, updated_at: 'not-a-date' }, now)).toBe(true);
  });
});

describe('loadSession', () => {
  it('maps nullable columns to the shared type', async () => {
    const { client, calls } = createMockClient({
      data: {
        session_id: 'session-1',
        msisdn: '260971234567',
        step: 'merchant',
        entry_path: 'direct',
        merchant_code: '4521',
        amount: null,
        account_number: null,
        txn_ref: 'TP123456',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:01:00.000Z',
      },
    });

    const session = await loadSession(client, 'session-1');

    expect(session).toEqual({
      session_id: 'session-1',
      msisdn: '260971234567',
      step: 'merchant',
      entry_path: 'direct',
      merchant_code: '4521',
      txn_ref: 'TP123456',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:01:00.000Z',
    });
    expect(callsOf(calls, 'from')).toEqual([['ussd_sessions']]);
    expect(callsOf(calls, 'eq')).toEqual([['session_id', 'session-1']]);
  });

  it('returns null when the session does not exist', async () => {
    const { client } = createMockClient({ data: null });
    await expect(loadSession(client, 'missing')).resolves.toBeNull();
  });

  it('throws a generic error without session data on a DB failure', async () => {
    const { client } = createMockClient({ error: { message: 'boom' } });
    await expect(loadSession(client, 'session-1')).rejects.toThrow('Failed to load USSD session.');
  });
});

describe('createSession', () => {
  it('starts at welcome and upserts the row', async () => {
    const { client, calls } = createMockClient();

    const session = await createSession(client, {
      session_id: 'session-1',
      msisdn: '260971234567',
      entry_path: 'menu',
    });

    expect(session.step).toBe('welcome');
    expect(session.entry_path).toBe('menu');
    expect(new Date(session.created_at).toISOString()).toBe(session.created_at);
    expect(session.updated_at).toBe(session.created_at);

    const [payload, options] = callsOf(calls, 'upsert')[0];
    expect(payload).toEqual({
      ...session,
      merchant_code: null,
      amount: null,
      account_number: null,
      txn_ref: null,
    });
    expect(options).toEqual({ onConflict: 'session_id' });
  });

  it('writes explicit nulls so an upsert cannot merge stale optional columns', async () => {
    const { client, calls } = createMockClient();

    await createSession(client, {
      session_id: 'session-1',
      msisdn: '260971234567',
      entry_path: 'direct',
    });

    const [payload] = callsOf(calls, 'upsert')[0];
    expect(payload).toMatchObject({
      merchant_code: null,
      amount: null,
      account_number: null,
      txn_ref: null,
    });
  });
});

describe('saveSession', () => {
  it('bumps updated_at and preserves the rest of the session', async () => {
    const { client, calls } = createMockClient();
    const session: UssdSession = {
      ...baseSession,
      step: 'amount',
      amount: '250',
      updated_at: '2020-01-01T00:00:00.000Z',
    };

    const saved = await saveSession(client, session);

    expect(saved).toEqual({
      ...session,
      updated_at: saved.updated_at,
    });
    expect(saved.updated_at).not.toBe(session.updated_at);
    expect(Date.parse(saved.updated_at)).not.toBeNaN();
    expect(callsOf(calls, 'upsert')[0][0]).toEqual(saved);
  });
});

describe('countActiveSessions', () => {
  it('counts rows updated within the TTL for the msisdn, excluding completed sessions', async () => {
    const { client, calls } = createMockClient({ count: 2 });
    const now = new Date('2026-01-01T00:05:00.000Z');

    const count = await countActiveSessions(client, '260971234567', now);

    expect(count).toBe(2);
    expect(callsOf(calls, 'select')).toEqual([['session_id', { count: 'exact', head: true }]]);
    expect(callsOf(calls, 'eq')).toEqual([['msisdn', '260971234567']]);
    expect(callsOf(calls, 'gte')).toEqual([['updated_at', '2026-01-01T00:00:00.000Z']]);
    expect(callsOf(calls, 'neq')).toEqual([['step', 'complete']]);
  });

  it('excludes completed sessions from the count (neq step complete)', async () => {
    const { client, calls } = createMockClient({ count: 1 });
    const now = new Date('2026-01-01T00:05:00.000Z');

    await countActiveSessions(client, '260971234567', now);

    // The mock is not a real database: assert the query itself carries the
    // filter, in addition to the TTL and msisdn bounds.
    expect(callsOf(calls, 'from')).toEqual([['ussd_sessions']]);
    expect(callsOf(calls, 'eq')).toEqual([['msisdn', '260971234567']]);
    expect(callsOf(calls, 'gte')).toEqual([['updated_at', '2026-01-01T00:00:00.000Z']]);
    expect(callsOf(calls, 'neq')).toEqual([['step', 'complete']]);
  });

  it('returns 0 when the count is unavailable', async () => {
    const { client } = createMockClient({ count: null });
    await expect(countActiveSessions(client, '260971234567')).resolves.toBe(0);
  });
});

describe('recordEvent', () => {
  it('inserts the event without id or created_at', async () => {
    const { client, calls } = createMockClient();

    await recordEvent(client, {
      session_id: 'session-1',
      msisdn: '260971234567',
      step: 'welcome',
      user_input: '1',
      response_string: 'Pick a merchant',
      continue_session: true,
    });

    expect(callsOf(calls, 'from')).toEqual([['ussd_events']]);
    expect(callsOf(calls, 'insert')).toEqual([
      [
        {
          session_id: 'session-1',
          msisdn: '260971234567',
          step: 'welcome',
          user_input: '1',
          response_string: 'Pick a merchant',
          continue_session: true,
        },
      ],
    ]);
  });
});

describe('latestEvent', () => {
  it('orders by created_at then id and maps nullable columns', async () => {
    const { client, calls } = createMockClient({
      data: {
        id: 7,
        session_id: 'session-1',
        msisdn: '260971234567',
        step: 'welcome',
        user_input: null,
        response_string: null,
        continue_session: null,
        created_at: '2026-01-01T00:00:01.000Z',
      },
    });

    const event = await latestEvent(client, 'session-1');

    expect(event).toEqual({
      id: 7,
      session_id: 'session-1',
      msisdn: '260971234567',
      step: 'welcome',
      user_input: '',
      response_string: '',
      continue_session: false,
      created_at: '2026-01-01T00:00:01.000Z',
    });
    expect(callsOf(calls, 'order')).toEqual([
      ['created_at', { ascending: false }],
      ['id', { ascending: false }],
    ]);
    expect(callsOf(calls, 'limit')).toEqual([[1]]);
  });

  it('returns null when there is no event', async () => {
    const { client } = createMockClient({ data: null });
    await expect(latestEvent(client, 'session-1')).resolves.toBeNull();
  });
});

describe('hashInput', () => {
  it('returns the SHA-256 hex digest', () => {
    expect(hashInput('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hashInput('1')).toHaveLength(64);
    expect(hashInput('1')).not.toBe(hashInput('2'));
  });
});

describe('isReplay', () => {
  const latest = {
    id: 1,
    session_id: 'session-1',
    msisdn: '260971234567',
    step: 'confirm' as const,
    user_input: '1',
    response_string: 'Payment initiated',
    continue_session: false,
    created_at: '2026-01-01T00:00:01.000Z',
  };

  it('is false when there is no previous event', () => {
    expect(isReplay(null, '1')).toBe(false);
  });

  it('detects a repeated input against the latest event', () => {
    expect(isReplay(latest, '1')).toBe(true);
  });

  it('does not flag a different input', () => {
    expect(isReplay(latest, '2')).toBe(false);
  });
});
