import { loadConfig } from "./config.ts";
import { createAdapters } from "./platforms/index.ts";
import { PublisherWorker } from "./publisher.ts";
import { createHttpServer } from "./server.ts";
import { PublishStore } from "./store.ts";

const config = loadConfig();
const store = new PublishStore(config.sqlitePath);
const adapters = createAdapters(config);
const worker = new PublisherWorker({
  store,
  adapters,
  maxAttempts: config.maxPublishAttempts,
  retryBaseDelayMs: config.retryBaseDelayMs
});

// This deployment supports a single replica. An interrupted write may already
// have succeeded remotely, so require reconciliation instead of retrying it.
store.recoverStaleProcessing(Date.now() + 1);
worker.start(config.workerIntervalMs);

const server = createHttpServer({ config, store, worker });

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
    store.close();
    process.exit(0);
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
