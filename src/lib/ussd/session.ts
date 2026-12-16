import { createHash } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import { SESSION_TTL_SECONDS } from '@/lib/constants';
import type { UssdSession, UssdStep } from '@/types/ussd';

/**
 * Internal `ussd_events` row. Deliberately not part of the shared contract:
 * only the session store and the callback route need it.
 */
export interface UssdEvent {
  id?: number;
  session_id: string;
  msisdn: string;
  step: UssdStep;
  user_input: string;
  response_string: string;
  continue_session: boolean;
  created_at: string;
}

/** Raw shape returned by Supabase for `ussd_sessions` (nullable columns). */
interface SessionRow {
  session_id: string;
  msisdn: string;
  step: string;
  entry_path: string;
  merchant_code: string | null;
  amount: string | null;
  account_number: string | null;
  txn_ref: string | null;
  created_at: string;
  updated_at: string;
}

/** Raw shape returned by Supabase for `ussd_events`. */
interface EventRow {
  id: number;
  session_id: string;
  msisdn: string;
  step: string;
  user_input: string | null;
  response_string: string | null;
  continue_session: boolean | null;
  created_at: string;
}

const SESSION_TABLE = 'ussd_sessions';
const EVENT_TABLE = 'ussd_events';
const TTL_MS = SESSION_TTL_SECONDS * 1000;

function nowIso(): string {
  return new Date().toISOString();
}

function mapSessionRow(row: SessionRow): UssdSession {
  return {
    session_id: row.session_id,
    msisdn: row.msisdn,
    step: row.step as UssdStep,
    entry_path: row.entry_path as UssdSession['entry_path'],
    ...(row.merchant_code !== null ? { merchant_code: row.merchant_code } : {}),
    ...(row.amount !== null ? { amount: row.amount } : {}),
    ...(row.account_number !== null ? { account_number: row.account_number } : {}),
    ...(row.txn_ref !== null ? { txn_ref: row.txn_ref } : {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapEventRow(row: EventRow): UssdEvent {
  return {
    id: row.id,
    session_id: row.session_id,
    msisdn: row.msisdn,
    step: row.step as UssdStep,
    user_input: row.user_input ?? '',
    response_string: row.response_string ?? '',
    continue_session: row.continue_session ?? false,
    created_at: row.created_at,
  };
}

/**
 * Lazy TTL check: a session is expired once `updated_at` is strictly older than
 * `SESSION_TTL_SECONDS`. Exactly at the boundary it is still active, matching
 * `countActiveSessions` ("within the TTL"). A corrupt timestamp fails closed.
 */
export function isExpired(session: UssdSession, now: Date = new Date()): boolean {
  const updatedAt = Date.parse(session.updated_at);
  if (Number.isNaN(updatedAt)) {
    return true;
  }
  return now.getTime() - updatedAt > TTL_MS;
}

export async function loadSession(
  client: SupabaseClient,
  sessionId: string,
): Promise<UssdSession | null> {
  const { data, error } = await client
    .from(SESSION_TABLE)
    .select('*')
    .eq('session_id', sessionId)
    .maybeSingle();

  if (error) {
    throw new Error('Failed to load USSD session.');
  }

  if (!data) {
    return null;
  }

  return mapSessionRow(data as SessionRow);
}

export async function createSession(
  client: SupabaseClient,
  input: { session_id: string; msisdn: string; entry_path: 'direct' | 'menu' },
): Promise<UssdSession> {
  const timestamp = nowIso();
  const session: UssdSession = {
    session_id: input.session_id,
    msisdn: input.msisdn,
    step: 'welcome',
    entry_path: input.entry_path,
    created_at: timestamp,
    updated_at: timestamp,
  };

  // A single-row upsert is PostgREST merge-duplicates: omitted columns keep the
  // old row's values. Write explicit nulls so re-creating a session (expired or
  // reset by a new dial) cannot carry merchant/amount/account/txn_ref forward.
  const payload: SessionRow = {
    ...session,
    merchant_code: null,
    amount: null,
    account_number: null,
    txn_ref: null,
  };

  const { error } = await client.from(SESSION_TABLE).upsert(payload, { onConflict: 'session_id' });

  if (error) {
    throw new Error('Failed to create USSD session.');
  }

  return session;
}

export async function saveSession(
  client: SupabaseClient,
  session: UssdSession,
): Promise<UssdSession> {
  const updated: UssdSession = { ...session, updated_at: nowIso() };

  const { error } = await client.from(SESSION_TABLE).upsert(updated, { onConflict: 'session_id' });

  if (error) {
    throw new Error('Failed to save USSD session.');
  }

  return updated;
}

export async function countActiveSessions(
  client: SupabaseClient,
  msisdn: string,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - TTL_MS).toISOString();

  // §9.6 caps *concurrent* sessions: a completed session is no longer open, so
  // it must not consume one of the subscriber's three slots.
  const { count, error } = await client
    .from(SESSION_TABLE)
    .select('session_id', { count: 'exact', head: true })
    .eq('msisdn', msisdn)
    .gte('updated_at', cutoff)
    .neq('step', 'complete');

  if (error) {
    throw new Error('Failed to count active USSD sessions.');
  }

  return count ?? 0;
}

export async function recordEvent(
  client: SupabaseClient,
  event: Omit<UssdEvent, 'id' | 'created_at'>,
): Promise<void> {
  const { error } = await client.from(EVENT_TABLE).insert({
    session_id: event.session_id,
    msisdn: event.msisdn,
    step: event.step,
    user_input: event.user_input,
    response_string: event.response_string,
    continue_session: event.continue_session,
  });

  if (error) {
    throw new Error('Failed to record USSD event.');
  }
}

export async function latestEvent(
  client: SupabaseClient,
  sessionId: string,
): Promise<UssdEvent | null> {
  const { data, error } = await client
    .from(EVENT_TABLE)
    .select('*')
    .eq('session_id', sessionId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error('Failed to load latest USSD event.');
  }

  if (!data) {
    return null;
  }

  return mapEventRow(data as EventRow);
}

export function hashInput(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * The event log stores raw input (no hash column), so replay detection hashes
 * the submitted input and compares it with the session's most recent event.
 */
export function isReplay(latest: UssdEvent | null, userInput: string): boolean {
  if (latest === null) {
    return false;
  }
  return hashInput(userInput) === hashInput(latest.user_input);
}
