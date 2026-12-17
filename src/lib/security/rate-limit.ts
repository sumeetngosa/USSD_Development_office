import type { SupabaseClient } from '@supabase/supabase-js';

const EVENT_TABLE = 'ussd_events';

/**
 * §9.9: how many failed merchant-code entries this session has made.
 *
 * Every `step = 'merchant'` event is a failed entry: the callback records
 * each prompt under the step the choice was made at (the welcome→merchant
 * prompt is recorded as `welcome`), so no opening event needs to be
 * subtracted. `since` is the session's `created_at`: a new dial re-creates
 * the session with a fresh timestamp and therefore starts from zero attempts.
 *
 * The caller compares the result with `MAX_MERCHANT_ATTEMPTS`. Nothing here
 * logs the session id or any input.
 */
export async function countFailedMerchantAttempts(
  client: SupabaseClient,
  sessionId: string,
  since: string,
): Promise<number> {
  const { count, error } = await client
    .from(EVENT_TABLE)
    .select('id', { count: 'exact', head: true })
    .eq('session_id', sessionId)
    .eq('step', 'merchant')
    .gte('created_at', since);

  if (error) {
    throw new Error('Failed to count merchant attempts.');
  }

  return count ?? 0;
}
