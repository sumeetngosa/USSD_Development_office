import { afterEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside a React Server Component context; the guard is
// exercised by Next.js, so the unit test stubs it out.
vi.mock('server-only', () => ({}));

describe('getAdminClient', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('throws when Supabase env vars are missing', async () => {
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');

    const { getAdminClient } = await import('@/lib/db/client');

    expect(() => getAdminClient()).toThrow(/SUPABASE_URL/);
  });

  it('creates one reusable client when both env vars are set', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role-key');

    const { getAdminClient } = await import('@/lib/db/client');
    const client = getAdminClient();

    expect(typeof client.from).toBe('function');
    expect(getAdminClient()).toBe(client);
  });
});
