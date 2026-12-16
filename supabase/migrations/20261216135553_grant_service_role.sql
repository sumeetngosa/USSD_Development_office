-- §7 Access Control: the app connects with the service-role key and needs
-- explicit table privileges. This project's Data API settings do not
-- automatically expose new tables — pg_default_acl gives service_role only
-- TRUNCATE/REFERENCES/TRIGGER/MAINTAIN — so the T05 tables return 42501
-- ("permission denied") without these grants. BYPASSRLS bypasses row policies,
-- not table privileges.
--
-- Additive follow-up to 20261216131428_initial_schema.sql (do not edit that
-- file). anon and authenticated intentionally receive nothing: §7 says they
-- read and write nothing, and withholding grants is stricter than RLS alone.

-- §7: SELECT for the app; INSERT/UPDATE for admin. No DELETE.
grant select, insert, update on public.merchants to service_role;

-- §7: the app owns all sessions (SELECT/INSERT/UPDATE).
grant select, insert, update on public.ussd_sessions to service_role;

-- §7: INSERT for the app; SELECT for admin. No UPDATE/DELETE.
grant select, insert on public.ussd_events to service_role;

-- ussd_events.id is BIGSERIAL; inserting advances this sequence as service_role.
grant usage, select on sequence public.ussd_events_id_seq to service_role;
