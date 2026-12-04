import test from "node:test";
import assert from "node:assert/strict";
import type { Job } from "../src/types.ts";
import { requestJson } from "../src/http-client.ts";
import { createLinkedInAdapter } from "../src/platforms/linkedin.ts";
import { verifyBetterAuth, type TenantPool } from "../src/tenant-publishing.ts";

const bytes = (value: string) => new TextEncoder().encode(value);
function upstream(chunks: Uint8Array[], status = 200, headers: Record<string, string> = {}) {
  let reads = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  return { response: new Response(body, { status, headers }), reads: () => reads, cancelled: () => cancelled };
}
const request = (response: Response, retrySafe = false) => requestJson("https://example.test", { method: "POST" }, { timeoutMs: 1000, retrySafe, fetchImpl: async () => response });

test("Better Auth responses over the session budget are discarded before tenant lookups", async () => {
  const unusedPool: TenantPool = {
    async query() { throw new Error("unexpected tenant lookup"); },
    async connect() { throw new Error("unexpected database access"); },
  };
  const r = upstream([bytes("é".repeat(4097)), bytes("unused")], 200, {
    "content-type": "application/json",
  });
  assert.equal(await verifyBetterAuth(
    { headers: { cookie: "session=fixture" } },
    "https://identity.example.test",
    unusedPool,
    async () => r.response,
  ), null);
  assert.equal(r.reads(), 1);
  assert.equal(r.cancelled(), true);
});

test("oversized chunked success is cancelled without reading the rest or retrying a write", async () => {
  const r = upstream([bytes('"' + 'é'.repeat(524288)), bytes('"')]);
  await assert.rejects(request(r.response), { name: "UpstreamError", retriable: false });
  assert.equal(r.reads(), 1);
  assert.equal(r.cancelled(), true);
});
test("oversized advertised success is rejected before reading", async () => {
  const r = upstream([bytes('{}')], 200, { "content-length": "1048577" });
  await assert.rejects(request(r.response), { name: "UpstreamError", retriable: false });
  assert.equal(r.reads(), 0);
  assert.equal(r.cancelled(), true);
});
test("error bodies are discarded without changing status and retry classification", async () => {
  for (const [status, safe, retriable] of [[429, false, true], [503, false, false], [503, true, true]] as const) {
    const r = upstream([bytes('sensitive provider error')], status);
    await assert.rejects(request(r.response, safe), { name: "UpstreamError", status, retriable });
    assert.equal(r.reads(), 0);
    assert.equal(r.cancelled(), true);
  }
});
test("bounded JSON preserves split UTF-8 and existing empty or non-JSON semantics", async () => {
  const data = bytes('{"id":"é"}');
  const split = data.indexOf(0xc3) + 1;
  const r = upstream([data.slice(0, split), data.slice(split)]);
  assert.deepEqual(await request(r.response), { id: "é" });
  assert.equal(r.cancelled(), false);
  assert.equal(await request(new Response(null, { status: 204 })), null);
  assert.equal(await request(new Response('not JSON')), null);
});
test("LinkedIn discards unread success and error bodies without replaying writes", async () => {
  for (const status of [201, 429, 503]) {
    const r = upstream([bytes('unneeded body')], status, { "x-restli-id": "urn:li:share:123" });
    const adapter = createLinkedInAdapter({ apiBaseUrl: "https://api.linkedin.com", apiVersion: "202611", authorUrn: "urn:li:person:test", accessToken: "test-only", requestTimeoutMs: 1000 }, async () => r.response);
    const post = { platform: "linkedin" as const, text: "Test only", media: [], scheduledAt: null };
    const job: Job = { id: "job-1", idempotencyKey: "test-key", payloadHash: "test-hash", post, status: "processing", scheduledAtMs: 0, nextAttemptAtMs: 0, attemptCount: 1, result: null, lastError: null, createdAtMs: 0, updatedAtMs: 0 };
    if (status === 201) assert.equal((await adapter.publish(post, job)).platformPostId, "urn:li:share:123");
    else await assert.rejects(adapter.publish(post, job), { name: "UpstreamError", status, retriable: false });
    assert.equal(r.reads(), 0);
    assert.equal(r.cancelled(), true);
  }
});
