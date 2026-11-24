import type { PublisherAdapter } from "../src/types.ts";
import type { Post } from "../src/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { UpstreamError } from "../src/http-client.ts";
import { PublisherWorker } from "../src/publisher.ts";
import { PublishStore } from "../src/store.ts";

const silentLogger = {
  info() {},
  warn() {},
  error() {}
};

function post(): Post {
  return {
    platform: "x",
    text: "hello",
    media: [],
    scheduledAt: "2026-09-30T00:00:00.000Z"
  };
}

test("worker publishes a queued job", async () => {
  const store = new PublishStore(":memory:");
  try {
    const { job } = store.enqueue("request-123", post(), 1000);
    const adapters = new Map<string, PublisherAdapter>([
      ["x", { publish: async () => ({ platform: "x" as const, platformPostId: "42" }) }]
    ]);

    const worker = new PublisherWorker({
      store,
      adapters,
      maxAttempts: 3,
      retryBaseDelayMs: 100,
      logger: silentLogger
    });

    const processed = await worker.processOne(Date.parse(job.post.scheduledAt!));
    assert.equal(processed, true);
    assert.equal(store.getById(job.id)!.status, "published");
    assert.equal(store.getById(job.id)!.result?.platformPostId, "42");
  } finally {
    store.close();
  }
});

test("a lost local receipt leaves accepted publishing for reconciliation", async (t) => {
  const store = new PublishStore(":memory:");
  t.after(() => store.close());
  const { job } = store.enqueue("receipt-write-failure", post(), 1000);
  store.markPublished = () => { throw new Error("local receipt write failed"); };
  const worker = new PublisherWorker({
    store,
    adapters: new Map([["x", { publish: async () => ({ platform: "x", platformPostId: "42" }) }]]),
    maxAttempts: 3,
    retryBaseDelayMs: 100,
    logger: silentLogger
  });
  await assert.rejects(worker.processOne(job.scheduledAtMs), /local receipt write failed/);
  assert.equal(store.getById(job.id)?.status, "processing");
  assert.equal(store.claimNext(Date.now()), null);
});

test("retriable upstream failures are queued again", async () => {
  const store = new PublishStore(":memory:");
  try {
    const { job } = store.enqueue("request-123", post(), 1000);
    const adapters = new Map<string, PublisherAdapter>([
      [
        "x",
        {
          publish: async () => {
            throw new UpstreamError("temporary", { status: 429, retriable: true });
          }
        }
      ]
    ]);

    const worker = new PublisherWorker({
      store,
      adapters,
      maxAttempts: 3,
      retryBaseDelayMs: 100,
      logger: silentLogger
    });

    await worker.processOne(Date.parse(job.post.scheduledAt!));
    const retry = store.getById(job.id);
    assert.equal(retry?.status, "queued");
    assert.equal(retry?.attemptCount, 1);
    assert.equal(retry?.lastError, "temporary");
  } finally {
    store.close();
  }
});

test("non-retriable failures become terminal", async () => {
  const store = new PublishStore(":memory:");
  try {
    const { job } = store.enqueue("request-123", post(), 1000);
    const adapters = new Map<string, PublisherAdapter>([
      [
        "x",
        {
          publish: async () => {
            throw new UpstreamError("ambiguous failure", { status: 503, retriable: false });
          }
        }
      ]
    ]);

    const worker = new PublisherWorker({
      store,
      adapters,
      maxAttempts: 3,
      retryBaseDelayMs: 100,
      logger: silentLogger
    });

    await worker.processOne(Date.parse(job.post.scheduledAt!));
    assert.equal(store.getById(job.id)!.status, "failed");
  } finally {
    store.close();
  }
});

test("kick prevents concurrent publish operations", async () => {
  const store = new PublishStore(":memory:");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = () => resolve();
  });

  try {
    store.enqueue("request-123", post(), 1000);
    store.enqueue("request-456", post(), 1000);

    let calls = 0;
    const adapters = new Map<string, PublisherAdapter>([
      [
        "x",
        {
          publish: async () => {
            calls += 1;
            if (calls === 1) await gate;
            return { platform: "x" as const, platformPostId: String(calls) };
          }
        }
      ]
    ]);

    const worker = new PublisherWorker({
      store,
      adapters,
      maxAttempts: 3,
      retryBaseDelayMs: 100,
      logger: silentLogger
    });

    const first = worker.kick(Date.parse(post().scheduledAt!));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(await worker.kick(Date.parse(post().scheduledAt!)), false);
    assert.equal(calls, 1);

    release();
    assert.equal(await first, true);
    assert.equal(await worker.kick(Date.parse(post().scheduledAt!)), true);
    assert.equal(calls, 2);
  } finally {
    store.close();
  }
});
