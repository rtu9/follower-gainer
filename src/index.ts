import { loadConfig } from "./config.ts";
import { createAdapters } from "./platforms/index.ts";
import { PublisherWorker } from "./publisher.ts";
import { createHttpServer } from "./server.ts";
import { PublishStore } from "./store.ts";
import { PgPublishStore, postgresOptions } from "./pg-store.ts";
import { createTenantRouter } from "./tenant-api.ts";
import pg from "pg";
import type { PublishingStore } from "./store-port.ts";

const config = loadConfig();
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
await store.recoverStaleProcessing(staleBefore);
worker.start(config.workerIntervalMs);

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
const tenantRoute = tenantPool
  ? createTenantRouter({ pool: tenantPool, authOrigin: tenantAuthOrigin!,
      publicOrigin: publicOrigin! })
  : undefined;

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
  server.close(() => {
    void Promise.all([
      Promise.resolve(store.close()),
      tenantPool ? tenantPool.end() : Promise.resolve(),
    ]).finally(() => process.exit(0));
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
