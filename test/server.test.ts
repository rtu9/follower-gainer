import type { Platform } from "../src/types.ts";
import type { PublishStore as StoreType } from "../src/store.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createHttpServer } from "../src/server.ts";
import { PublishStore } from "../src/store.ts";
import { PublisherWorker } from "../src/publisher.ts";
import { createXAdapter } from "../src/platforms/x.ts";

async function listenLoopback(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return "http://127.0.0.1:" + address.port;
}

test("publishes through the HTTP API, real worker and loopback provider exactly once", async (t) => {
  const writes: Array<{ path?: string; authorization?: string; body: unknown }> = [];
  const upstream = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    writes.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: { id: "local-provider-receipt" } }));
  });
  t.after(() => new Promise<void>((resolve) => upstream.close(() => resolve())));
  const provider = await listenLoopback(upstream);
  const store = new PublishStore(":memory:");
  const worker = new PublisherWorker({
    store,
    adapters: new Map([["x", createXAdapter({
      apiBaseUrl: provider, accessToken: "local-test-token", requestTimeoutMs: 2000,
    })]]),
    maxAttempts: 2,
    retryBaseDelayMs: 100,
  });
  const app = createHttpServer({
    config: { publishMode: "live", enabledPlatforms: ["x"], serviceApiKey: "local-test-service-key" },
    store,
    worker,
  });
  t.after(async () => {
    await new Promise<void>((resolve) => app.close(() => resolve()));
    store.close();
  });
  const base = await listenLoopback(app);
  const auth = { authorization: "Bearer local-test-service-key" };
  const publish = () => fetch(base + "/v1/posts", {
    method: "POST",
    headers: { ...auth, "content-type": "application/json", "idempotency-key": "loopback-test" },
    body: JSON.stringify({ platform: "x", text: "Isolated publish" }),
  });
  const submitted = await publish();
  assert.equal(submitted.status, 202);
  const location = submitted.headers.get("location");
  assert.ok(location);
  let receipt: { status: string; result?: { platformPostId: string } } | undefined;
  for (let i = 0; i < 50; i++) {
    receipt = await (await fetch(base + location, { headers: auth })).json() as typeof receipt;
    if (receipt?.status === "published") break;
    await delay(25);
  }
  assert.equal(receipt?.status, "published");
  assert.equal(receipt?.result?.platformPostId, "local-provider-receipt");
  assert.equal((await publish()).status, 200);
  assert.deepEqual(writes, [{
    path: "/2/tweets", authorization: "Bearer local-test-token", body: { text: "Isolated publish" },
  }]);
});

async function withServer(run: (ctx: { base: string; store: StoreType }) => Promise<void>): Promise<void> {
  const store = new PublishStore(":memory:");
  const worker = { kick: async () => false };
  const config = {
    publishMode: "dry-run" as const,
    enabledPlatforms: ["x", "instagram"] as Platform[],
    serviceApiKey: "test-api-key"
  };
  const server = createHttpServer({ config, store, worker });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected TCP address");
  const base = "http://127.0.0.1:" + address.port;

  try {
    await run({ base, store });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  }
}

test("health endpoint is public and disables content sniffing", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(base + "/healthz");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await response.json(), { status: "ok" });
  });
});

test("publishing API requires authentication", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(base + "/v1/posts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-123"
      },
      body: JSON.stringify({ platform: "x", text: "hello" })
    });

    assert.equal(response.status, 401);
  });
});

test("creates and retrieves an idempotent queued post", async () => {
  await withServer(async ({ base }) => {
    const headers = {
      authorization: "Bearer test-api-key",
      "content-type": "application/json",
      "idempotency-key": "request-123"
    };

    const first = await fetch(base + "/v1/posts", {
      method: "POST",
      headers,
      body: JSON.stringify({ platform: "x", text: "hello" })
    });
    assert.equal(first.status, 202);
    const created = (await first.json()) as { id: string };

    const second = await fetch(base + "/v1/posts", {
      method: "POST",
      headers,
      body: JSON.stringify({ platform: "x", text: "hello" })
    });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).id, created.id);

    const status = await fetch(base + "/v1/posts/" + created.id, {
      headers: { authorization: "Bearer test-api-key" }
    });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).id, created.id);
  });
});

test("reusing an idempotency key for different content conflicts", async () => {
  await withServer(async ({ base }) => {
    const headers = {
      authorization: "Bearer test-api-key",
      "content-type": "application/json",
      "idempotency-key": "request-123"
    };

    await fetch(base + "/v1/posts", {
      method: "POST",
      headers,
      body: JSON.stringify({ platform: "x", text: "one" })
    });

    const conflict = await fetch(base + "/v1/posts", {
      method: "POST",
      headers,
      body: JSON.stringify({ platform: "x", text: "two" })
    });

    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error, "idempotency_conflict");
  });
});
