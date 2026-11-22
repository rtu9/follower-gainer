-- Migration 002: separately isolated multi-user publishing product.
-- Apply as a migration owner to an independently backed-up PostgreSQL
-- database. API and worker roles must not be table owners or BYPASSRLS.
-- Legacy publish_jobs are preserved for the existing operator console.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS fg_tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fg_auth_organizations (
  auth_org_id text PRIMARY KEY CHECK (length(auth_org_id) BETWEEN 1 AND 512),
  tenant_id uuid NOT NULL UNIQUE REFERENCES fg_tenants(id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS fg_members (
  tenant_id uuid NOT NULL REFERENCES fg_tenants(id) ON DELETE RESTRICT,
  auth_user_id text NOT NULL CHECK (length(auth_user_id) BETWEEN 1 AND 512),
  role text NOT NULL CHECK(role IN ('owner','admin','editor','viewer')),
  PRIMARY KEY (tenant_id,auth_user_id)
);
CREATE TABLE IF NOT EXISTS fg_accounts (
  tenant_id uuid NOT NULL REFERENCES fg_tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  platform text NOT NULL CHECK(platform IN ('x','linkedin','instagram')),
  remote_subject text NOT NULL CHECK(length(remote_subject) BETWEEN 1 AND 256),
  display_label text NOT NULL CHECK(length(display_label) BETWEEN 1 AND 256),
  author_urn text,
  instagram_account_id text,
  token_ciphertext bytea NOT NULL,
  token_iv bytea NOT NULL CHECK(octet_length(token_iv)=12),
  token_tag bytea NOT NULL CHECK(octet_length(token_tag)=16),
  token_expires_at timestamptz,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,platform,remote_subject)
);
CREATE TABLE IF NOT EXISTS fg_tenant_jobs (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  created_by text NOT NULL,
  idempotency_key text NOT NULL CHECK(length(idempotency_key) BETWEEN 8 AND 128),
  payload_hash text NOT NULL CHECK(length(payload_hash)=64),
  post_json jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK(status IN ('queued','processing','published','failed','cancelled')),
  scheduled_at timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  result_json jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,account_id,idempotency_key),
  FOREIGN KEY(tenant_id,account_id) REFERENCES fg_accounts(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_fg_tenant_due
  ON fg_tenant_jobs(tenant_id,next_attempt_at,created_at)
  WHERE status='queued';
CREATE INDEX IF NOT EXISTS idx_fg_tenant_history
  ON fg_tenant_jobs(tenant_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS fg_tenant_audit (
  tenant_id uuid NOT NULL REFERENCES fg_tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_user_id text,
  action text NOT NULL,
  target_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id)
);

-- One-time OAuth state, hashed at rest; prevents cross-account CSRF or reuse.
CREATE TABLE IF NOT EXISTS fg_oauth_states (
  tenant_id uuid NOT NULL REFERENCES fg_tenants(id) ON DELETE RESTRICT,
  state_sha256 bytea NOT NULL CHECK(octet_length(state_sha256)=32),
  auth_user_id text NOT NULL,
  platform text NOT NULL CHECK(platform IN ('x','linkedin','instagram')),
  verifier_ciphertext bytea,
  verifier_iv bytea,
  verifier_tag bytea,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,state_sha256)
);

DO $guard$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY[
    'fg_tenants','fg_members','fg_accounts','fg_tenant_jobs',
    'fg_tenant_audit','fg_oauth_states'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I',name);
    IF name='fg_tenants' THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I USING (id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid)', name
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid)', name
      );
    END IF;
  END LOOP;
END $guard$;

-- Organization mapping must be SELECT-only to the runtime role; the
-- separately privileged provisioning role performs the initial insert.
-- Do not permit public users to write fg_auth_organizations.
-- A minimal non-RLS schedule-hint table contains opaque tenant UUIDs only,
-- never identities, credentials or publishing content. This avoids disabling
-- FORCE RLS merely for worker discovery. The application gets INSERT-only;
-- a separately trusted worker gets bounded SELECT via the function below.
CREATE TABLE IF NOT EXISTS fg_tenant_schedule_hints (
  tenant_id uuid PRIMARY KEY REFERENCES fg_tenants(id) ON DELETE CASCADE
);
INSERT INTO fg_tenant_schedule_hints(tenant_id)
 SELECT DISTINCT tenant_id FROM fg_tenant_jobs WHERE status='queued'
 ON CONFLICT DO NOTHING;
REVOKE ALL ON fg_tenant_schedule_hints FROM PUBLIC;

CREATE OR REPLACE FUNCTION fg_due_tenants(max_tenants integer)
RETURNS TABLE(tenant_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT h.tenant_id
    FROM public.fg_tenant_schedule_hints h
    ORDER BY h.tenant_id LIMIT LEAST(GREATEST(max_tenants,1),20)
$fn$;
-- Give EXECUTE to a dedicated worker role only, not PUBLIC.
REVOKE ALL ON FUNCTION fg_due_tenants(integer) FROM PUBLIC;
