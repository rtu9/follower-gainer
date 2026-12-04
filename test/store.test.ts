import type { Post } from "../src/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { IdempotencyConflictError, PublishStore } from "../src/store.ts";

function samplePost(text = "hello"): Post {
  return {
    platform: "x",
    text,
    media: [],
    scheduledAt: "2026-09-30T00:00:00.000Z"
  };
}

test("concurrent connections converge on one idempotent job", async () => {
  const directory = mkdtempSync(join(tmpdir(), "publish-race-"));
  const filename = join(directory, "jobs.sqlite");
  const initial = new PublishStore(filename);
  initial.close();
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { PublishStore } = await import(workerData.module);
      const store = new PublishStore(workerData.filename);
      parentPort.postMessage({ ready: true });
      Atomics.wait(new Int32Array(workerData.gate), 0, 0);
      const result = store.enqueue('same-key', workerData.post, 1000);
      store.close();
      parentPort.postMessage({ result });
    })().catch(error => { throw error; });`;
  const workers = Array.from({ length: 8 }, () => new Worker(source, {
    eval: true,
    workerData: { filename, gate: gate.buffer, post: samplePost(), module: new URL("../src/store.ts", import.meta.url).href }
  }));
  try {
    const results = workers.map(worker => new Promise<{ created: boolean; job: { id: string } }>((resolve, reject) => {
      worker.on("message", message => {
        if (message.ready) {
          (worker as Worker & { ready?: boolean }).ready = true;
          if (workers.every(w => (w as Worker & { ready?: boolean }).ready)) {
            Atomics.store(gate, 0, 1);
            Atomics.notify(gate, 0);
          }
        } else resolve(message.result);
      });
      worker.on("error", reject);
    }));
    const values = await Promise.all(results);
    assert.equal(values.filter(value => value.created).length, 1);
    assert.equal(new Set(values.map(value => value.job.id)).size, 1);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test("same idempotency key and payload returns the same job", () => {
  const store = new PublishStore(":memory:");
  try {
    const first = store.enqueue("request-123", samplePost(), 1000);
    const second = store.enqueue("request-123", samplePost(), 2000);

    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.job.id, first.job.id);
  } finally {
    store.close();
  }
});

test("same idempotency key cannot be reused for another payload", () => {
  const store = new PublishStore(":memory:");
  try {
    store.enqueue("request-123", samplePost("one"), 1000);
    assert.throws(
      () => store.enqueue("request-123", samplePost("two"), 1000),
      IdempotencyConflictError
    );
  } finally {
    store.close();
  }
});

test("claim, reschedule, and publish preserve attempt state", () => {
  const store = new PublishStore(":memory:");
  try {
    const { job } = store.enqueue("request-123", samplePost(), 1000);
    const claimed = store.claimNext(Date.parse(job.post.scheduledAt!));

    assert.equal(claimed?.status, "processing");
    assert.equal(claimed?.attemptCount, 1);

    const retryAt = Date.parse(job.post.scheduledAt!) + 5000;
    store.reschedule(job.id, "temporary failure", retryAt, retryAt - 1);
    assert.equal(store.getById(job.id)!.status, "queued");
    assert.equal(store.claimNext(retryAt - 1), null);

    const secondClaim = store.claimNext(retryAt);
    assert.equal(secondClaim?.attemptCount, 2);

    store.markPublished(job.id, { platformPostId: "abc" }, retryAt + 1);
    const published = store.getById(job.id);
    assert.equal(published?.status, "published");
    assert.equal(published?.result?.platformPostId, "abc");
  } finally {
    store.close();
  }
});

test("interrupted processing is failed for reconciliation rather than retried", () => {
  const store = new PublishStore(":memory:");
  try {
    const { job } = store.enqueue("request-123", samplePost(), 1000);
    store.claimNext(Date.parse(job.post.scheduledAt!));
    const recovered = store.recoverStaleProcessing(
      Date.parse(job.post.scheduledAt!) + 1,
      Date.parse(job.post.scheduledAt!) + 1000
    );

    assert.equal(recovered, 1);
    const interrupted = store.getById(job.id);
    assert.equal(interrupted?.status, "failed");
    assert.ok(interrupted.lastError);
    assert.match(interrupted.lastError, /check the platform/);
    assert.equal(store.claimNext(Date.parse(job.post.scheduledAt!) + 2000), null);
  } finally {
    store.close();
  }
});

test("bounded recent job listing filters state without exposing the content in the API", () => {
  const store = new PublishStore(":memory:");
  try {
    const first = store.enqueue("list-request-001", samplePost("one"), 1000);
    const second = store.enqueue("list-request-002", samplePost("two"), 2000);
    store.markFailed(first.job.id, "Remote outcome unclear", 3000);
    assert.deepEqual(store.listRecent(1).map(j => j.id), [second.job.id]);
    assert.deepEqual(store.listRecent(10, "failed").map(j => j.id), [first.job.id]);
    assert.throws(() => store.listRecent(101), /limit/);
  } finally { store.close(); }
});

test("explicit reconciliation only accepts failed jobs and is idempotent", () => {
  const store = new PublishStore(":memory:");
  try {
    const { job } = store.enqueue("reconcile-request-001", samplePost(), 1000);
    assert.throws(() => store.reconcilePublished(job.id, "post-123"), /current state/);
    store.markFailed(job.id, "Publishing was interrupted", 2000);
    assert.throws(() => store.reconcilePublished(job.id, "bad id"), /invalid_platform_post_id/);
    const confirmed = store.reconcilePublished(job.id, "urn:li:share:123456", 3000);
    assert.equal(confirmed?.status, "published");
    assert.equal(confirmed?.result?.platformPostId, "urn:li:share:123456");
    assert.equal(confirmed?.result?.reconciled, true);
    assert.equal(store.reconcilePublished(job.id, "urn:li:share:123456")?.id, job.id);
    assert.throws(() => store.reconcilePublished(job.id, "post-different"), /current state/);
    assert.equal(store.reconcilePublished("00000000-0000-4000-8000-000000000000", "post-123"), null);
    assert.equal(store.claimNext(4000), null);
  } finally { store.close(); }
});

test("publishing summary exposes only persisted service counts, never imagined analytics", () => {
  const store = new PublishStore(":memory:");
  try {
    const first = store.enqueue("summary-req-001", samplePost(), 1000);
    store.enqueue("summary-req-002", samplePost("another"), 2000);
    store.markFailed(first.job.id, "uncertain", 3000);
    const summary = store.publishingSummary();
    assert.equal(summary.total, 2);
    assert.deepEqual(summary.byStatus, {
      queued: 1, processing: 0, published: 0, failed: 1
    });
    assert.equal(summary.byPlatform.x, 2);
    assert.equal(JSON.stringify(summary).includes("followerCount"), false);
  } finally { store.close(); }
});
