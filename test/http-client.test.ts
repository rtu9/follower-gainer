import assert from "node:assert/strict";
import test from "node:test";
import { requestJson, UpstreamError } from "../src/http-client.ts";

function response(status: number): Response {
  return new Response(JSON.stringify({ error: "upstream" }), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("rate limits are retryable", async () => {
  await assert.rejects(
    () =>
      requestJson(
        "https://example.test",
        { method: "POST" },
        {
          timeoutMs: 1000,
          fetchImpl: async () => response(429)
        }
      ),
    (error) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.status, 429);
      assert.equal(error.retriable, true);
      return true;
    }
  );
});

test("write-side server errors are not retried by default", async () => {
  await assert.rejects(
    () =>
      requestJson(
        "https://example.test",
        { method: "POST" },
        {
          timeoutMs: 1000,
          fetchImpl: async () => response(503)
        }
      ),
    (error) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.status, 503);
      assert.equal(error.retriable, false);
      return true;
    }
  );
});

test("explicitly retry-safe requests may retry server errors", async () => {
  await assert.rejects(
    () =>
      requestJson(
        "https://example.test",
        { method: "GET" },
        {
          timeoutMs: 1000,
          retrySafe: true,
          fetchImpl: async () => response(503)
        }
      ),
    (error) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.retriable, true);
      return true;
    }
  );
});

test("network failures on writes are treated as ambiguous and terminal", async () => {
  await assert.rejects(
    () =>
      requestJson(
        "https://example.test",
        { method: "POST" },
        {
          timeoutMs: 1000,
          fetchImpl: async () => {
            throw new Error("connection reset");
          }
        }
      ),
    (error) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.retriable, false);
      return true;
    }
  );
});
