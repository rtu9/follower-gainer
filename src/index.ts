import { loadConfig } from "./config.ts";
import { createAdapters } from "./platforms/index.ts";
import { PublisherWorker } from "./publisher.ts";
import { createHttpServer } from "./server.ts";
import { PublishStore } from "./store.ts";
import { PgPublishStore, postgresOptions } from "./pg-store.ts";
import { createTenantRouter } from "./tenant-api.ts";
import { parseSyndicationPolicies, syndicationPolicyDigest } from "./syndication.ts";
import { runSyndicationTick } from "./syndication-service.ts";
import pg from "pg";
import { processTenantPublishing } from "./tenant-worker.ts";
import type { PublishingStore } from "./store-port.ts";

const config = loadConfig();
const syndicationPolicies = parseSyndicationPolicies(process.env.SYNDICATION_POLICIES_JSON,config.trendSources);
const syndicationDigest = syndicationPolicyDigest(config.trendSources,syndicationPolicies);
const store: PublishingStore = config.databaseUrl
  ? new PgPublishStore(config.databaseUrl)
  : new PublishStore(config.sqlitePath);
await store.ready?.();
const adapters = createAdapters(config);
const worker = new PublisherWorker({
  store,
  adapters,
  maxAttempts: config.maxPublishAttempts,
  retryBaseDelayMs: config.retryBaseDelayMs
});

// Only retire genuinely stale claims. Marking all processing rows as failed
// at startup would race with workers on OTHER healthy PostgreSQL replicas.
// A possibly accepted remote write is never automatically requeued.
const staleBefore = Date.now() - Math.max(2 * config.requestTimeoutMs, 60_000);
if (!config.tenantOnly) {
  await store.recoverStaleProcessing(staleBefore);
  worker.start(config.workerIntervalMs);
}

// Distinct verified-session tenant API. No untrusted browser-supplied user,
 // organization or token is accepted. Leave disabled until the identity
 // service and additive multi-tenant migration are provisioned.
const tenantAuthOrigin = process.env.BETTER_AUTH_SERVER_ORIGIN;
const publicOrigin = process.env.PUBLIC_ORIGIN;
const tenantPool = config.databaseUrl && tenantAuthOrigin && publicOrigin
  ? new pg.Pool(postgresOptions(config.databaseUrl)) : null;
if (tenantPool) {
  await tenantPool.query("SELECT id FROM fg_accounts LIMIT 0");
  await tenantPool.query("SELECT id FROM fg_tenant_jobs LIMIT 0");
}
if (config.tenantOnly && !tenantPool)
  throw Error("tenant_only_requires_database_and_better_auth");
const tenantRoute = tenantPool
  ? createTenantRouter({ pool: tenantPool, authOrigin: tenantAuthOrigin!,
      publicOrigin: publicOrigin!,
      signInPath: process.env.BETTER_AUTH_SIGN_IN_PATH || undefined,
      syndication:{policies:syndicationPolicies,digest:syndicationDigest},
      ...(process.env.ACCOUNT_ENCRYPTION_KEY ? {
        oauth: { tokenKey: process.env.ACCOUNT_ENCRYPTION_KEY,
          settings: {
            publicOrigin:publicOrigin!,
            xClientId:process.env.X_OAUTH_CLIENT_ID,
            xClientSecret:process.env.X_OAUTH_CLIENT_SECRET,
            linkedinClientId:process.env.LINKEDIN_OAUTH_CLIENT_ID,
            linkedinClientSecret:process.env.LINKEDIN_OAUTH_CLIENT_SECRET,
            metaClientId:process.env.META_OAUTH_CLIENT_ID,
            metaClientSecret:process.env.META_OAUTH_CLIENT_SECRET,
            metaVersion:process.env.META_GRAPH_VERSION,
          },
        },
      } : {}),
    })
  : undefined;

// Separate, explicitly authorized worker database credential. The worker
// role may execute the bounded fg_due_tenants() function and operate only
// through tenant-scoped RLS transactions.
const tenantWorkerEnabled = process.env.TENANT_PUBLISHING_ENABLED === "true";
if (tenantWorkerEnabled && (config.publishMode !== "live" || !tenantPool ||
    !process.env.WORKER_DATABASE_URL || !process.env.ACCOUNT_ENCRYPTION_KEY))
  throw Error("tenant_worker_requires_live_auth_database_and_encryption");
const tenantWorkerPool = tenantWorkerEnabled
  ? new pg.Pool(postgresOptions(process.env.WORKER_DATABASE_URL!))
  : null;
const tenantKey = process.env.ACCOUNT_ENCRYPTION_KEY;
let tenantTimer:NodeJS.Timeout|null=null;
if (tenantWorkerPool && tenantKey) {
  await tenantWorkerPool.query("SELECT 1 FROM fg_tenant_jobs LIMIT 0");
  const tick=async()=> {
    try {
      await processTenantPublishing(tenantWorkerPool,tenantKey,config);
    } catch {
      // Never log database credentials, tokens or tenant identifiers.
      console.error("tenant_worker_tick_failed");
    }
  };
  tenantTimer=setInterval(()=>{void tick();},config.workerIntervalMs);
  tenantTimer.unref();
}

// Explicit opt-in for an always-on development/standalone host. A serverless
// timer can use the one-shot script instead. Never enable both intentionally.
const syndicationEnabled=process.env.SYNDICATION_ENABLED==="true";
if(syndicationEnabled&&(!tenantPool||!process.env.SYNDICATION_DATABASE_URL||!syndicationPolicies.length))
  throw Error("syndication_runner_not_configured");
const syndicationPool=syndicationEnabled?new pg.Pool(postgresOptions(process.env.SYNDICATION_DATABASE_URL!)):null;
let syndicationTimer:NodeJS.Timeout|null=null;
if(syndicationPool){
  await syndicationPool.query("SELECT tenant_id FROM fg_due_syndication_tenants(1) LIMIT 0");
  let busy=false;
  syndicationTimer=setInterval(()=>{
    if(busy)return;
    busy=true;
    void runSyndicationTick(syndicationPool,config.trendSources,syndicationPolicies)
      .catch(()=>console.error("syndication_tick_failed")).finally(()=>{busy=false;});
  },60000);
  syndicationTimer.unref();
}
const server = createHttpServer({ config, store, worker, tenantRoute });

server.listen(config.port, "0.0.0.0", () => {
  console.info("server_started", {
    port: config.port,
    mode: config.publishMode,
    platforms: config.enabledPlatforms
  });
});

let shuttingDown = false;

function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info("shutdown_started", { signal });

  worker.stop();
  if(tenantTimer) clearInterval(tenantTimer);
  if(syndicationTimer) clearInterval(syndicationTimer);
  server.close(() => {
    void Promise.all([
      Promise.resolve(store.close()),
      tenantPool ? tenantPool.end() : Promise.resolve(),
      tenantWorkerPool ? tenantWorkerPool.end() : Promise.resolve(),
      syndicationPool ? syndicationPool.end() : Promise.resolve(),
    ]).finally(() => process.exit(0));
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
