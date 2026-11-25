-- Apply after 001-004 with the migration owner, during an offline upgrade
-- before starting the updated API/worker. Rebuild only derived due hints.
-- Keep forced tenant RLS; the bounded discovery function needs no RLS join.
BEGIN;
CREATE OR REPLACE FUNCTION fg_due_tenants(max_tenants integer)
RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog,public
AS $fn$
 SELECT h.tenant_id FROM public.fg_tenant_schedule_hints h
 WHERE h.next_due <= now()
 ORDER BY h.next_due,h.tenant_id
 LIMIT least(greatest(max_tenants,1),20)
$fn$;
REVOKE ALL ON FUNCTION fg_due_tenants(integer) FROM PUBLIC;

DO $repair$
DECLARE
  t uuid;
  saved_tenant text := current_setting('app.tenant_id',true);
  due timestamptz;
BEGIN
  -- Only operator-provisioned tenant mappings are enumerated. Each read
  -- runs in the matching tenant context, including with FORCE RLS enabled.
  FOR t IN SELECT tenant_id FROM public.fg_auth_organizations ORDER BY tenant_id LOOP
    PERFORM set_config('app.tenant_id',t::text,true);
    PERFORM pg_advisory_xact_lock(hashtextextended('fg-schedule:'||t::text,0));
    SELECT min(next_due) INTO due FROM (
      SELECT greatest(j.scheduled_at,j.next_attempt_at) AS next_due
      FROM public.fg_tenant_jobs j WHERE j.tenant_id=t AND j.status='queued'
        AND NOT EXISTS (SELECT 1 FROM public.fg_tenant_settings s
          WHERE s.tenant_id=t AND s.publishing_paused=true)
      UNION ALL
      SELECT j.updated_at + interval '10 minutes' AS next_due
      FROM public.fg_tenant_jobs j WHERE j.tenant_id=t AND j.status='processing'
    ) AS pending;
    IF due IS NULL THEN
      UPDATE public.fg_tenant_schedule_hints SET next_due='infinity'::timestamptz
        WHERE tenant_id=t;
    ELSE
      INSERT INTO public.fg_tenant_schedule_hints(tenant_id,next_due)
        VALUES(t,due) ON CONFLICT(tenant_id) DO UPDATE SET next_due=EXCLUDED.next_due;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id',coalesce(saved_tenant,''),true);
END $repair$;
COMMIT;
