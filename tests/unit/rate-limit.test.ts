import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { countFailedMerchantAttempts } from '@/lib/security/rate-limit';

interface Call {
  method: string;
  args: unknown[];
}

interface MockOptions {
  count?: number | null;
  error?: unknown;
}

function createMockClient(options: MockOptions = {}) {
  const calls: Call[] = [];
  const builder: Record<string, unknown> = {};

  for (const method of ['select', 'eq', 'gte']) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return builder;
    };
  }

  builder.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({
      count: options.count ?? null,
      error: options.error ?? null,
    }).then(resolve);

  const from = vi.fn((table: string) => {
    calls.push({ method: 'from', args: [table] });
    return builder;
  });

  return { client: { from } as unknown as SupabaseClient, calls };
}

function callsOf(calls: Call[], method: string): unknown[][] {
  return calls.filter((call) => call.method === method).map((call) => call.args);
}

const SESSION_ID = 'session-1';
const SINCE = '2026-01-01T00:00:00.000Z';

describe('countFailedMerchantAttempts', () => {
  it('counts merchant-step events for the session since the session was created', async () => {
    const { client, calls } = createMockClient({ count: 3 });

    await countFailedMerchantAttempts(client, SESSION_ID, SINCE);

    expect(callsOf(calls, 'from')).toEqual([['ussd_events']]);
    expect(callsOf(calls, 'select')).toEqual([['id', { count: 'exact', head: true }]]);
    expect(callsOf(calls, 'eq')).toEqual([
      ['session_id', SESSION_ID],
      ['step', 'merchant'],
    ]);
    expect(callsOf(calls, 'gte')).toEqual([['created_at', SINCE]]);
  });

  it('subtracts the opening merchant prompt from the count', async () => {
    const { client } = createMockClient({ count: 6 });

    await expect(countFailedMerchantAttempts(client, SESSION_ID, SINCE)).resolves.toBe(5);
  });

  it('treats the opening prompt alone as zero failed tries', async () => {
    const { client } = createMockClient({ count: 1 });

    await expect(countFailedMerchantAttempts(client, SESSION_ID, SINCE)).resolves.toBe(0);
  });

  it('clamps at zero when there are no merchant events', async () => {
    const { client } = createMockClient({ count: 0 });

    await expect(countFailedMerchantAttempts(client, SESSION_ID, SINCE)).resolves.toBe(0);
  });

  it('clamps at zero when the count is null', async () => {
    const { client } = createMockClient({ count: null });

    await expect(countFailedMerchantAttempts(client, SESSION_ID, SINCE)).resolves.toBe(0);
  });

  it('throws when the count query fails', async () => {
    const { client } = createMockClient({ error: { message: 'db down' } });

    await expect(countFailedMerchantAttempts(client, SESSION_ID, SINCE)).rejects.toThrow(
      'Failed to count merchant attempts.',
    );
  });
});
