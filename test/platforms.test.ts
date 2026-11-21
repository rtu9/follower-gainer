import type { Job, Post } from "../src/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createInstagramAdapter } from "../src/platforms/instagram.ts";
import { createXAdapter } from "../src/platforms/x.ts";
import { UpstreamError } from "../src/http-client.ts";
import { createLinkedInAdapter } from "../src/platforms/linkedin.ts";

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

test("LinkedIn text-only publishing requires confirmed X-RestLi-Id even with empty response body", async () => {
  const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
  const adapter = createLinkedInAdapter({
    apiBaseUrl: "https://api.linkedin.test", apiVersion: "202609",
    authorUrn: "urn:li:person:member123", accessToken: "member-token",
    requestTimeoutMs: 1000
  }, async (url, options) => {
    calls.push({
      url: String(url),
      headers: new Headers(options?.headers),
      body: JSON.parse(String(options?.body)) as Record<string, unknown>
    });
    return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:123456" } });
  });
  const post: Post = { platform: "linkedin", text: "professional update", media: [], scheduledAt: null };
  const result = await adapter.publish(post, jobFor(post));
  assert.equal(result.platformPostId, "urn:li:share:123456");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.linkedin.test/rest/posts");
  assert.equal(calls[0]!.headers.get("linkedin-version"), "202609");
  assert.equal(calls[0]!.headers.get("authorization"), "Bearer member-token");
  assert.equal(calls[0]!.headers.get("x-restli-protocol-version"), "2.0.0");
  assert.equal(calls[0]!.body.author, "urn:li:person:member123");
  assert.equal(calls[0]!.body.lifecycleState, "PUBLISHED");
});

test("LinkedIn errors and missing confirmation never allow blind retries", async () => {
  const config = {
    apiBaseUrl: "https://api.linkedin.test", apiVersion: "202609",
    authorUrn: "urn:li:person:member123", accessToken: "member-token",
    requestTimeoutMs: 1000
  };
  const post: Post = { platform: "linkedin", text: "professional update", media: [], scheduledAt: null };
  for (const response of [
    new Response(null, { status: 429 }),
    new Response(null, { status: 201 })
  ]) {
    const adapter = createLinkedInAdapter(config, async () => response);
    await assert.rejects(() => adapter.publish(post, jobFor(post)), (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.retriable, false);
      return true;
    });
  }
});
