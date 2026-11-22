-- Migration 003: due-time scheduler fairness and account-scoped daily quotas.
-- Requires 002_tenant_publishing.sql. Back up and apply with migration role.
ALTER TABLE fg_tenant_schedule_hints
  ADD COLUMN IF NOT EXISTS next_due timestamptz;
UPDATE fg_tenant_schedule_hints AS h
SET next_due = (
  SELECT min(greatest(j.scheduled_at,j.next_attempt_at))
  FROM fg_tenant_jobs AS j
  WHERE j.tenant_id=h.tenant_id AND j.status='queued'
);
DELETE FROM fg_tenant_schedule_hints WHERE next_due IS NULL;
ALTER TABLE fg_tenant_schedule_hints
  ALTER COLUMN next_due SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fg_due_hints
  ON fg_tenant_schedule_hints(next_due,tenant_id);

ALTER TABLE fg_accounts
  ADD COLUMN IF NOT EXISTS daily_send_limit integer NOT NULL DEFAULT 3
    CHECK(daily_send_limit BETWEEN 1 AND 30);
CREATE TABLE IF NOT EXISTS fg_daily_send_quotas (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  utc_day date NOT NULL,
  reserved integer NOT NULL DEFAULT 0 CHECK(reserved BETWEEN 0 AND 30),
  PRIMARY KEY(tenant_id,account_id,utc_day),
  FOREIGN KEY(tenant_id,account_id)
    REFERENCES fg_accounts(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE fg_daily_send_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE fg_daily_send_quotas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fg_daily_send_quotas;
CREATE POLICY tenant_isolation ON fg_daily_send_quotas
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);

CREATE OR REPLACE FUNCTION fg_due_tenants(max_tenants integer)
RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,public
AS $fn$
  SELECT h.tenant_id
  FROM public.fg_tenant_schedule_hints h
  WHERE h.next_due<=now()
  ORDER BY h.next_due,h.tenant_id
  LIMIT least(greatest(max_tenants,1),20)
$fn$;
REVOKE ALL ON FUNCTION fg_due_tenants(integer) FROM PUBLIC;
