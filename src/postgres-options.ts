export function postgresOptions(raw: string,production=process.env.APP_ENV==="production") {
  let url: URL;
  try { url=new URL(raw); } catch { throw Error("invalid_postgres_url"); }
  if (!["postgres:","postgresql:"].includes(url.protocol) ||
      !url.hostname || !url.username || !url.password || url.pathname==="/")
    throw Error("invalid_postgres_url");
  const local=["localhost","127.0.0.1","[::1]"].includes(url.hostname.toLowerCase());
  if (production && local) throw Error("production_postgres_must_be_remote");
  // Never inherit sslmode=no-verify from an untrusted DSN.
  for (const name of ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert"])
    url.searchParams.delete(name);
  return { connectionString:url.toString(),ssl:local?false:{rejectUnauthorized:true},
    max:10,connectionTimeoutMillis:5000,idleTimeoutMillis:30000,
    statement_timeout:15000,application_name:"follower-gainer" };
}
