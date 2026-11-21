import type { Job, Post } from "../src/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createInstagramAdapter } from "../src/platforms/instagram.ts";
import { createXAdapter } from "../src/platforms/x.ts";
import { UpstreamError } from "../src/http-client.ts";

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}


function jobFor(post: Post): Job {
  return {
    id: "adapter-test-job", idempotencyKey: "test-request", payloadHash: "fixture",
    post, status: "processing", scheduledAtMs: 0, nextAttemptAtMs: 0,
    attemptCount: 1, result: null, lastError: null, createdAtMs: 0, updatedAtMs: 0
  };
}

test("X adapter sends a text post with bearer auth", async () => {
  const calls: Array<{ url: string; options: { headers: { authorization: string }; body: string } }> = [];
  const fetchImpl = async (url: string | URL | Request, options?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), options: { headers: { authorization: new Headers(options?.headers).get("authorization") || "" }, body: String(options?.body ?? "") } });
    return jsonResponse({ data: { id: "x-123" } });
  };

  const adapter = createXAdapter(
    {
      apiBaseUrl: "https://api.x.test",
      accessToken: "secret-token",
      requestTimeoutMs: 1000
    },
    fetchImpl
  );

  const post: Post = { platform: "x", text: "hello", media: [], scheduledAt: null };
  const result = await adapter.publish(post, jobFor(post));
  assert.equal(result.platformPostId, "x-123");
  assert.equal(calls[0].url, "https://api.x.test/2/tweets");
  assert.equal(calls[0].options.headers.authorization, "Bearer secret-token");
  assert.deepEqual(JSON.parse(calls[0].options.body), { text: "hello" });
});

test("Instagram adapter creates and publishes an image container", async () => {
  const calls: Array<{ url: string; options: { headers: { authorization: string }; body: string } }> = [];
  const fetchImpl = async (url: string | URL | Request, options?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), options: { headers: { authorization: new Headers(options?.headers).get("authorization") || "" }, body: String(options?.body ?? "") } });
    if (calls.length === 1) return jsonResponse({ id: "container-1" });
    return jsonResponse({ id: "ig-123" });
  };

  const adapter = createInstagramAdapter(
    {
      apiBaseUrl: "https://graph.example.test",
      graphVersion: "v-test",
      accountId: "acct-1",
      accessToken: "ig-secret",
      requestTimeoutMs: 1000
    },
    fetchImpl
  );

  const post: Post = {
    platform: "instagram", text: "caption", scheduledAt: null,
    media: [{ type: "image", url: "https://cdn.example.test/photo.jpg", altText: "Accessible description" }]
  };
  const result = await adapter.publish(post, jobFor(post));

  assert.equal(result.platformPostId, "ig-123");
  assert.equal(
    calls[0].url,
    "https://graph.example.test/v-test/acct-1/media"
  );

  const createBody = new URLSearchParams(calls[0].options.body);
  assert.equal(createBody.get("image_url"), "https://cdn.example.test/photo.jpg");
  assert.equal(createBody.get("caption"), "caption");
  assert.equal(createBody.get("alt_text"), "Accessible description");

  assert.equal(
    calls[1].url,
    "https://graph.example.test/v-test/acct-1/media_publish"
  );
});

test("Instagram publish-step rate limit is not blindly retried after container creation", async () => {
  let requests = 0;
  const fetchImpl: typeof fetch = async () => {
    requests += 1;
    if (requests === 1) return jsonResponse({ id: "container-maybe-posted" });
    return jsonResponse({ error: "rate_limited" }, 429);
  };
  const adapter = createInstagramAdapter({
    apiBaseUrl: "https://graph.example.test",
    graphVersion: "v25.0",
    accountId: "account-1",
    accessToken: "test-token",
    requestTimeoutMs: 1000
  }, fetchImpl);
  const post: Post = {
    platform: "instagram",
    text: "single-image caption",
    media: [{ type: "image", url: "https://cdn.example.test/picture.png", altText: "picture" }],
    scheduledAt: null
  };

  await assert.rejects(
    () => adapter.publish(post, jobFor(post)),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.status, 429);
      assert.equal(error.retriable, false);
      assert.match(error.message, /manual reconciliation/);
      return true;
    }
  );
  assert.equal(requests, 2);
});
