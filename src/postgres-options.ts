import type { PoolClient } from "pg";

const tlsParameters = new Set(["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert"]);

export function postgresOptions(raw: string,production=process.env.APP_ENV==="production") {
  let url: URL;
  try { url=new URL(raw); } catch { throw Error("invalid_postgres_url"); }
  if (!["postgres:","postgresql:"].includes(url.protocol) ||
      !url.hostname || !url.username || !url.password ||
      !url.pathname || url.pathname==="/" || url.hash)
    throw Error("invalid_postgres_url");
  const local=["localhost","127.0.0.1","[::1]"].includes(url.hostname.toLowerCase());
  if (production && local) throw Error("production_postgres_must_be_remote");
  for (const [name] of url.searchParams) {
    if (!tlsParameters.has(name) || url.searchParams.getAll(name).length !== 1)
      throw Error("unsupported_postgres_connection_parameter");
  }
  // Enforce the application's verified TLS policy for remote connections.
  url.search = "";
  return { connectionString:url.toString(),ssl:local?false:{rejectUnauthorized:true},
    max:10,connectionTimeoutMillis:5000,idleTimeoutMillis:30000,
    statement_timeout:15000,application_name:"follower-gainer" };
}


export async function assertTenantDatabaseRole(client: Pick<PoolClient, "query">) {
  const result = await client.query<{ safe: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM pg_roles
      WHERE (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
        AND (rolname IN (current_user, session_user) OR pg_has_role(oid, 'MEMBER'))
    )
    AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
    AND row_security_active('public.fg_accounts')
    AND row_security_active('public.fg_tenant_jobs')
    AND row_security_active('public.fg_tenant_settings') AS safe
  `);
  if (result.rows[0]?.safe !== true) throw new Error("unsafe_tenant_database_role");
}

export function tenantPostgresOptions(url: string, max = 10) {
  return {
    ...postgresOptions(url, true),
    max,
    verify: (client: PoolClient, done: (error?: Error) => void) => {
      void assertTenantDatabaseRole(client).then(() => done(), () => {
        done(new Error("tenant_database_role_verification_failed"));
      });
    },
  };
}
