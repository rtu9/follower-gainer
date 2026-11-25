-- Apply with the migration owner after 006 and grants.example.sql.
\if :{?api_role}
\else
  \quit 2
\endif
\if :{?syndication_role}
\else
  \quit 2
\endif
BEGIN;
SELECT format('GRANT USAGE ON SCHEMA public TO %I',:'syndication_role') \gexec
SELECT format('GRANT SELECT,INSERT,UPDATE ON fg_syndication_rules,fg_syndication_hints TO %I',:'api_role') \gexec
SELECT format('GRANT SELECT ON fg_syndication_rules,fg_tenant_settings,fg_members TO %I',:'syndication_role') \gexec
SELECT format('GRANT SELECT,UPDATE ON fg_syndication_hints TO %I',:'syndication_role') \gexec
SELECT format('GRANT SELECT (tenant_id,id,platform,enabled,token_expires_at,created_at) ON fg_accounts TO %I',:'syndication_role') \gexec
SELECT format('GRANT SELECT,INSERT ON fg_tenant_jobs TO %I',:'syndication_role') \gexec
SELECT format('GRANT SELECT,INSERT,UPDATE ON fg_tenant_schedule_hints TO %I',:'syndication_role') \gexec
SELECT format('GRANT INSERT ON fg_tenant_audit TO %I',:'syndication_role') \gexec
SELECT format('GRANT EXECUTE ON FUNCTION fg_due_syndication_tenants(integer) TO %I',:'syndication_role') \gexec
COMMIT;
