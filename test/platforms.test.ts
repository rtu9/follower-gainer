import assert from "node:assert/strict";
import test from "node:test";
import { createInstagramAdapter } from "../src/platforms/instagram.ts";
import { createXAdapter } from "../src/platforms/x.ts";

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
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

  const result = await adapter.publish({ text: "hello" });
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

  const result = await adapter.publish({
    text: "caption",
    media: [
      {
        url: "https://cdn.example.test/photo.jpg",
        altText: "Accessible description"
      }
    ]
  });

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
