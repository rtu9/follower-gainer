import pg from "pg";
import { loadConfig } from "../config.ts";
import { postgresOptions } from "../postgres-options.ts";
import { processTenantPublishing } from "../tenant-worker.ts";
import { runSyndicationTick } from "../syndication-service.ts";
import { parseSyndicationPolicies } from "../syndication.ts";
import { parseTrendSources } from "../trends.ts";

export async function runScheduledSyndication(env: NodeJS.ProcessEnv = process.env) {
  if (env.SYNDICATION_ENABLED === "false") return { status: "disabled" } as const;
  if (
    env.SYNDICATION_ENABLED !== "true" ||
    env.TENANT_PUBLISHING_ONLY !== "true" ||
    env.APP_ENV !== "production" ||
    !env.SYNDICATION_DATABASE_URL
  ) throw new Error("syndication_timer_requires_explicit_configuration");
  const sources = parseTrendSources(env.TREND_SOURCES_JSON);
  const policies = parseSyndicationPolicies(env.SYNDICATION_POLICIES_JSON, sources);
  if (!policies.length) throw new Error("syndication_timer_requires_approved_sources");
  const pool = new pg.Pool({ ...postgresOptions(env.SYNDICATION_DATABASE_URL, true), max: 1 });
  try {
    return { status: "processed", ...await runSyndicationTick(pool, sources, policies) } as const;
  } finally {
    await pool.end();
  }
}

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
