-- Migration 004: tenant owner-controlled publishing pause.
-- Apply only after 001-003 with a dedicated migration owner.
CREATE TABLE IF NOT EXISTS fg_tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES fg_tenants(id) ON DELETE RESTRICT,
  publishing_paused boolean NOT NULL DEFAULT false,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fg_tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE fg_tenant_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fg_tenant_settings;
CREATE POLICY tenant_isolation ON fg_tenant_settings
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);

CREATE OR REPLACE FUNCTION fg_due_tenants(max_tenants integer)
RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,public
AS $fn$
 SELECT h.tenant_id FROM public.fg_tenant_schedule_hints h
 LEFT JOIN public.fg_tenant_settings s ON s.tenant_id=h.tenant_id
 WHERE h.next_due <= now() AND COALESCE(s.publishing_paused,false)=false
 ORDER BY h.next_due,h.tenant_id
 LIMIT least(greatest(max_tenants,1),20)
$fn$;
REVOKE ALL ON FUNCTION fg_due_tenants(integer) FROM PUBLIC;
