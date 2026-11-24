import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { requestJson, UpstreamError } from "../src/http-client.ts";

test("an upstream redirect cannot replay a publish request", async (t) => {
  const paths: string[] = [];
  const provider = createServer((req, res) => {
    paths.push(req.url ?? "");
    req.resume();
    if (req.url === "/publish") res.writeHead(307, { location: "/duplicate" });
    else res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  t.after(() => new Promise<void>((resolve) => provider.close(() => resolve())));
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const address = provider.address();
  assert.ok(address && typeof address !== "string");
  await assert.rejects(
    requestJson(`http://127.0.0.1:${address.port}/publish`, {
      method: "POST",
      body: "{}",
    }, { timeoutMs: 1000 }),
    { name: "UpstreamError", retriable: false }
  );
  assert.deepEqual(paths, ["/publish"]);
});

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
