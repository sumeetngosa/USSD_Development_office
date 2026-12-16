import type { SupabaseClient } from '@supabase/supabase-js';

/** Internal merchant shape for the USSD flows; not part of the shared contract. */
export interface Merchant {
  id: string;
  name: string;
}

/** Columns selected from `merchants`; only the two the flows need. */
interface MerchantRow {
  id: string;
  name: string;
}

const MERCHANT_TABLE = 'merchants';

/**
 * §6.3: a direct-dial merchant code must exist in the database and be active.
 * Filtering on `is_active` here means callers cannot accidentally treat an
 * inactive merchant as valid. Missing and inactive both return `null`.
 */
export async function loadActiveMerchant(
  client: SupabaseClient,
  merchantCode: string,
): Promise<Merchant | null> {
  const { data, error } = await client
    .from(MERCHANT_TABLE)
    .select('id, name')
    .eq('id', merchantCode)
    .eq('is_active', true)
    .maybeSingle();

  if (error) {
    throw new Error('Failed to load merchant.');
  }

  if (!data) {
    return null;
  }

  const row = data as MerchantRow;
  return { id: row.id, name: row.name };
}
