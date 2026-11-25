-- Additive, offline upgrade after 001-005. No rules are enabled by default.
BEGIN;
CREATE TABLE IF NOT EXISTS fg_syndication_rules (
  tenant_id uuid PRIMARY KEY REFERENCES fg_tenants(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL,
  interval_minutes integer NOT NULL CHECK(interval_minutes BETWEEN 15 AND 1440),
  max_per_account integer NOT NULL CHECK(max_per_account BETWEEN 1 AND 3),
  actor_user_id text NOT NULL,
  policy_digest text NOT NULL CHECK(policy_digest ~ '^[a-f0-9]{64}$'),
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fg_syndication_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE fg_syndication_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fg_syndication_rules
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
-- Only opaque scheduling metadata is visible across tenants to the trusted runner.
CREATE TABLE IF NOT EXISTS fg_syndication_hints (
  tenant_id uuid PRIMARY KEY REFERENCES fg_tenants(id) ON DELETE RESTRICT,
  next_due timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fg_syndication_due ON fg_syndication_hints(next_due,tenant_id);
CREATE FUNCTION fg_due_syndication_tenants(max_tenants integer)
RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public
AS $fn$
  SELECT h.tenant_id FROM public.fg_syndication_hints h WHERE h.next_due<=now()
  ORDER BY h.next_due,h.tenant_id LIMIT least(greatest(max_tenants,1),20)
$fn$;
REVOKE ALL ON fg_syndication_rules,fg_syndication_hints FROM PUBLIC;
REVOKE ALL ON FUNCTION fg_due_syndication_tenants(integer) FROM PUBLIC;
COMMIT;
