-- Opaque hint metadata remains readable only to the bounded owner-definer
-- functions across tenants. Runtime API/worker/runner roles must not own
-- these tables, be superusers or have BYPASSRLS. The table owner intentionally
-- bypasses RLS for discovery only; content, accounts and rules remain FORCE RLS.
BEGIN;
ALTER TABLE fg_syndication_hints ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fg_syndication_hints
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
ALTER TABLE fg_tenant_schedule_hints ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fg_tenant_schedule_hints
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
COMMIT;
