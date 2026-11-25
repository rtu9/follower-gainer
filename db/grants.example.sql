-- Explicit PostgreSQL grants for Follower Gainer (operator-reviewed).
-- Apply with an authorized DBA after migrations 001-005. Substitute existing,
-- separately managed role names through psql -v (never create passwords here).
-- Example: psql -v api_role=fg_api -v worker_role=fg_worker
--   -v provisioning_role=fg_provision -f db/grants.example.sql
\if :{?api_role}
\else
  \echo 'Missing api_role'
  \quit 2
\endif
\if :{?worker_role}
\else
  \echo 'Missing worker_role'
  \quit 2
\endif
\if :{?provisioning_role}
\else
  \echo 'Missing provisioning_role'
  \quit 2
\endif
BEGIN;
REVOKE ALL ON fg_auth_organizations,fg_tenants,fg_members,
  fg_accounts,fg_tenant_jobs,fg_tenant_audit,fg_oauth_states,
  fg_tenant_schedule_hints,fg_daily_send_quotas FROM PUBLIC;
REVOKE ALL ON FUNCTION fg_due_tenants(integer) FROM PUBLIC;
-- PostgreSQL format(%I) escapes all role identifiers; no SQL interpolation.
SELECT format('GRANT USAGE ON SCHEMA public TO %I',:'api_role') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I',:'worker_role') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I',:'provisioning_role') \gexec

SELECT format('GRANT SELECT ON fg_auth_organizations TO %I',:'api_role') \gexec
SELECT format('GRANT SELECT ON fg_members TO %I',:'api_role') \gexec
SELECT format('GRANT SELECT,INSERT,UPDATE ON fg_accounts,fg_tenant_jobs,fg_tenant_settings TO %I',:'api_role') \gexec
SELECT format('GRANT SELECT,INSERT,DELETE ON fg_oauth_states TO %I',:'api_role') \gexec
SELECT format('GRANT SELECT,INSERT ON fg_tenant_audit TO %I',:'api_role') \gexec
SELECT format('GRANT SELECT,INSERT,UPDATE ON fg_tenant_schedule_hints TO %I',:'api_role') \gexec

SELECT format('GRANT SELECT,UPDATE ON fg_tenant_jobs TO %I',:'worker_role') \gexec
SELECT format('GRANT SELECT ON fg_accounts TO %I',:'worker_role') \gexec
SELECT format('GRANT SELECT ON fg_tenant_settings TO %I',:'worker_role') \gexec
SELECT format('GRANT SELECT,INSERT,UPDATE ON fg_daily_send_quotas TO %I',:'worker_role') \gexec
SELECT format('GRANT SELECT,INSERT,UPDATE,DELETE ON fg_tenant_schedule_hints TO %I',:'worker_role') \gexec
SELECT format('GRANT INSERT ON fg_tenant_audit TO %I',:'worker_role') \gexec
SELECT format('GRANT EXECUTE ON FUNCTION fg_due_tenants(integer) TO %I',:'worker_role') \gexec

SELECT format('GRANT SELECT,INSERT ON fg_tenants,fg_auth_organizations TO %I',:'provisioning_role') \gexec
SELECT format('GRANT SELECT,INSERT,UPDATE,DELETE ON fg_members TO %I',:'provisioning_role') \gexec
SELECT format('GRANT INSERT ON fg_tenant_audit TO %I',:'provisioning_role') \gexec
COMMIT;
