import type { Platform } from "../src/types.ts";
import type { PublishStore as StoreType } from "../src/store.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createHttpServer } from "../src/server.ts";
import { PublishStore } from "../src/store.ts";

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
