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

test("job history requires auth and exposes only bounded status metadata", async () => {
  await withServer(async ({ base, store }) => {
    const { job } = store.enqueue("history-request-01", {
      platform: "x", text: "private draft content", media: [], scheduledAt: null
    });
    const unauthorized = await fetch(base + "/v1/posts");
    assert.equal(unauthorized.status, 401);
    const response = await fetch(base + "/v1/posts?limit=1&status=queued", {
      headers: { authorization: "Bearer test-api-key" }
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { items: Array<{ id: string }> };
    assert.equal(payload.items.length, 1);
    assert.equal(payload.items[0]?.id, job.id);
    assert.equal(JSON.stringify(payload).includes("private draft content"), false);
    const invalid = await fetch(base + "/v1/posts?limit=100000", {
      headers: { authorization: "Bearer test-api-key" }
    });
    assert.equal(invalid.status, 400);
  });
});

test("only authenticated confirmed reconciliation marks an uncertain job published", async () => {
  await withServer(async ({ base, store }) => {
    const { job } = store.enqueue("reconcile-request-123", {
      platform: "x", text: "test post", media: [], scheduledAt: null
    });
    store.markFailed(job.id, "Uncertain social outcome");
    const url = base + "/v1/posts/" + job.id + "/reconcile";
    const jsonBody = JSON.stringify({ confirmed: true, platformPostId: "x-12345" });
    const unauthed = await fetch(url, { method: "POST", headers: {
      "content-type": "application/json"
    }, body: jsonBody });
    assert.equal(unauthed.status, 401);
    const invalid = await fetch(url, { method: "POST", headers: {
      authorization: "Bearer test-api-key", "content-type": "application/json"
    }, body: JSON.stringify({ platformPostId: "x-12345" }) });
    assert.equal(invalid.status, 422);
    const accepted = await fetch(url, { method: "POST", headers: {
      authorization: "Bearer test-api-key", "content-type": "application/json"
    }, body: jsonBody });
    assert.equal(accepted.status, 200);
    const payload = await accepted.json() as { status: string; result: { platformPostId: string } };
    assert.equal(payload.status, "published");
    assert.equal(payload.result.platformPostId, "x-12345");
    assert.equal(store.getById(job.id)?.status, "published");
    const repeated = await fetch(url, { method: "POST", headers: {
      authorization: "Bearer test-api-key", "content-type": "application/json"
    }, body: jsonBody });
    assert.equal(repeated.status, 200);
  });
});

test("publishing summary is authenticated, excludes post text and counts actual jobs", async () => {
  await withServer(async ({ base, store }) => {
    store.enqueue("summary-key-001", {
      platform: "x", text: "secret draft body",
      media: [], scheduledAt: null,
    });
    const anonymous = await fetch(base + "/v1/posts/summary");
    assert.equal(anonymous.status, 401);
    const response = await fetch(base + "/v1/posts/summary", {
      headers: { authorization: "Bearer test-api-key" }
    });
    assert.equal(response.status, 200);
    const result = await response.json() as { total: number; byStatus: { queued: number } };
    assert.equal(result.total, 1);
    assert.equal(result.byStatus.queued, 1);
    assert.equal(JSON.stringify(result).includes("secret draft body"), false);
  });
});

test("tenant-only runtime redirects the landing page and hides legacy APIs",async()=>{
  const store=new PublishStore(":memory:");
  const server=createHttpServer({
    config:{
      publishMode:"live",tenantOnly:true,enabledPlatforms:[],
      serviceApiKey:null,
    },
    store,worker:{kick:async()=>false},
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const url="http://127.0.0.1:"+address.port;
  try{
    const root=await fetch(url+"/",{redirect:"manual"});
    assert.equal(root.status,302);
    assert.equal(root.headers.get("location"),"/workspace");
    const old=await fetch(url+"/v1/posts");
    assert.equal(old.status,404);
    const console=await fetch(url+"/console");
    assert.equal(console.status,404);
    const tenant=await fetch(url+"/workspace");
    assert.equal(tenant.status,503);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    store.close();
  }
});
