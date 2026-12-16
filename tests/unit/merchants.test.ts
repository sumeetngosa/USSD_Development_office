import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { loadActiveMerchant } from '@/lib/ussd/merchants';

interface Call {
  method: string;
  args: unknown[];
}

interface MockOptions {
  data?: unknown;
  error?: unknown;
}

function createMockClient(options: MockOptions = {}) {
  const calls: Call[] = [];
  const builder: Record<string, unknown> = {};

  for (const method of ['select', 'eq']) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return builder;
    };
  }

  builder.maybeSingle = vi.fn(async () => {
    calls.push({ method: 'maybeSingle', args: [] });
    return { data: options.data ?? null, error: options.error ?? null };
  });

  const from = vi.fn((table: string) => {
    calls.push({ method: 'from', args: [table] });
    return builder;
  });

  return { client: { from } as unknown as SupabaseClient, calls, from };
}

function callsOf(calls: Call[], method: string): unknown[][] {
  return calls.filter((call) => call.method === method).map((call) => call.args);
}

describe('loadActiveMerchant', () => {
  it('queries merchants by id and is_active', async () => {
    const { client, calls } = createMockClient({
      data: { id: '4521', name: 'ABC Wholesale' },
    });

    await loadActiveMerchant(client, '4521');

    expect(callsOf(calls, 'from')).toEqual([['merchants']]);
    expect(callsOf(calls, 'select')).toEqual([['id, name']]);
    expect(callsOf(calls, 'eq')).toEqual([
      ['id', '4521'],
      ['is_active', true],
    ]);
    expect(callsOf(calls, 'maybeSingle')).toHaveLength(1);
  });

  it('maps the row to { id, name } and drops any other columns', async () => {
    const { client } = createMockClient({
      data: {
        id: '5721',
        name: 'Kabwe Grocers',
        is_active: true,
        created_at: '2026-01-01T00:00:00.000Z',
      },
    });

    await expect(loadActiveMerchant(client, '5721')).resolves.toEqual({
      id: '5721',
      name: 'Kabwe Grocers',
    });
  });

  it('returns null when no active merchant matches (missing or inactive)', async () => {
    const { client } = createMockClient({ data: null });

    await expect(loadActiveMerchant(client, '9999')).resolves.toBeNull();
  });

  it('throws a typed error when the database query fails', async () => {
    const { client } = createMockClient({ error: { message: 'db down' } });

    await expect(loadActiveMerchant(client, '4521')).rejects.toThrow('Failed to load merchant.');
  });
});
