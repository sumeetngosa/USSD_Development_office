-- Initial USSD schema (project.md §7): merchants, ussd_sessions, ussd_events.
-- New tables — product-owner review required before merge.
-- No secret (including the service-role key) belongs in a migration.

-- Merchants registered in TessaPay.
create table public.merchants (
  id              text primary key,        -- e.g. "4521"
  name            text not null,           -- "ABC Wholesale"
  is_active       boolean default true,
  created_at      timestamptz default now()
);

-- USSD session persistence (survives serverless cold starts).
create table public.ussd_sessions (
  session_id      text primary key,        -- from gateway
  msisdn          text not null,           -- subscriber phone
  step            text not null,           -- 'welcome' | 'merchant' | 'amount' | 'confirm' | 'status_ref' | 'complete'
  entry_path      text not null,           -- 'direct' | 'menu'
  merchant_code   text references public.merchants(id),
  amount          text,                    -- stored as string to preserve leading zeros
  account_number  text,
  txn_ref         text,                    -- TessaPay reference after payment
  created_at      timestamptz default now(),
  updated_at      timestamptz default now()
);

-- Audit log for all USSD interactions.
create table public.ussd_events (
  id               bigserial primary key,
  session_id       text not null references public.ussd_sessions(session_id),
  msisdn           text not null,
  step             text not null,
  user_input       text,
  response_string  text,
  continue_session boolean,
  created_at       timestamptz default now()
);

-- Indexes for the session store's lookup paths (src/lib/ussd/session.ts):
--   countActiveSessions(msisdn, cutoff) -> eq msisdn, gte updated_at
--   latestEvent(session_id)             -> eq session_id, order created_at/id desc
-- The events index is leftmost-prefixed on session_id, so it also serves any
-- plain lookup by session_id.
create index ussd_sessions_msisdn_updated_at_idx
  on public.ussd_sessions (msisdn, updated_at desc);

create index ussd_events_session_latest_idx
  on public.ussd_events (session_id, created_at desc, id desc);

-- Row Level Security (project.md §7 Access Control).
-- The app and the (out-of-scope) admin routes connect with the service-role
-- key, which bypasses RLS; the policies below record the operations §7 allows.
-- anon and authenticated have no policies, so both read and write nothing.
alter table public.merchants enable row level security;
alter table public.ussd_sessions enable row level security;
alter table public.ussd_events enable row level security;

-- merchants: SELECT for the app; INSERT/UPDATE admin-only.
create policy merchants_select on public.merchants
  for select to service_role using (true);

create policy merchants_insert on public.merchants
  for insert to service_role with check (true);

create policy merchants_update on public.merchants
  for update to service_role using (true) with check (true);

-- ussd_sessions: the app owns all sessions (SELECT/INSERT/UPDATE).
create policy ussd_sessions_select on public.ussd_sessions
  for select to service_role using (true);

create policy ussd_sessions_insert on public.ussd_sessions
  for insert to service_role with check (true);

create policy ussd_sessions_update on public.ussd_sessions
  for update to service_role using (true) with check (true);

-- ussd_events: INSERT for the app; SELECT admin-only.
create policy ussd_events_insert on public.ussd_events
  for insert to service_role with check (true);

create policy ussd_events_select on public.ussd_events
  for select to service_role using (true);
