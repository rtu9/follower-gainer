import pg from "pg";
import { loadConfig } from "../config.ts";
import { postgresOptions } from "../postgres-options.ts";
import { processTenantPublishing } from "../tenant-worker.ts";

/** Run one bounded tenant-publishing pass without starting a web server. */
export async function runTenantPublishingTick(env: NodeJS.ProcessEnv = process.env) {
  if (env.TENANT_PUBLISHING_ENABLED === "false") return { status: "disabled" } as const;
  if (
    env.TENANT_PUBLISHING_ENABLED !== "true" ||
    env.TENANT_PUBLISHING_ONLY !== "true" ||
    env.PUBLISH_MODE !== "live" ||
    env.APP_ENV !== "production"
  ) throw new Error("tenant_timer_requires_explicit_live_configuration");

  const { WORKER_DATABASE_URL: workerUrl, ACCOUNT_ENCRYPTION_KEY: key } = env;
  if (!workerUrl || !key || Buffer.from(key, "base64").length !== 32)
    throw new Error("tenant_timer_worker_credentials_required");
  const maxTenants = Number(env.TENANT_TIMER_MAX_TENANTS);
  if (!Number.isInteger(maxTenants) || maxTenants < 1 || maxTenants > 100)
    throw new Error("tenant_timer_max_tenants_invalid");

  const config = loadConfig({ ...env, DATABASE_URL: workerUrl });
  const pool = new pg.Pool({ ...postgresOptions(workerUrl, true), max: 1 });
  try {
    const result = await processTenantPublishing(pool, key, config, { maxTenants });
    return { status: "processed", ...result } as const;
  } finally {
    await pool.end();
  }
}
