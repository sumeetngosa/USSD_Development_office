-- §6.3/§7: merchants the direct-dial path must resolve. Idempotent, so a
-- re-run or a database that already holds these rows is a no-op.
--
-- Data-only change: no schema, no secrets. The app reads these rows through
-- the service_role SELECT grant added in 20261216135553_grant_service_role.sql.
-- '9999' is deliberately inactive, to exercise the inactive-merchant path.

insert into public.merchants (id, name, is_active)
values
  ('4521', 'ABC Wholesale', true),
  ('5721', 'Kabwe Grocers', true),
  ('9999', 'Inactive Test Merchant', false)
on conflict (id) do nothing;
