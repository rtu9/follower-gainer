import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class IdempotencyConflictError extends Error {
  constructor() {
    super("Idempotency key was already used for a different post");
    this.name = "IdempotencyConflictError";
  }
}

function payloadJson(post) {
  return JSON.stringify(post);
}

function payloadHash(post) {
  return createHash("sha256").update(payloadJson(post)).digest("hex");
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    payloadHash: row.payload_hash,
    post: JSON.parse(row.payload_json),
    status: row.status,
    scheduledAtMs: row.scheduled_at,
    nextAttemptAtMs: row.next_attempt_at,
    attemptCount: row.attempt_count,
    result: row.result_json ? JSON.parse(row.result_json) : null,
    lastError: row.last_error || null,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at
  };
}

export class PublishStore {
  constructor(filename) {
    if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true });

    this.db = new DatabaseSync(filename);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS publish_jobs (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','processing','published','failed')),
        scheduled_at INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        result_json TEXT,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS publish_jobs_due
      ON publish_jobs(status, next_attempt_at, scheduled_at);
    `);
  }

  ping() {
    return this.db.prepare("SELECT 1 AS ok").get().ok === 1;
  }

  enqueue(idempotencyKey, post, now = Date.now()) {
    const hash = payloadHash(post);
    const existing = this.db
      .prepare("SELECT * FROM publish_jobs WHERE idempotency_key = ?")
      .get(idempotencyKey);

    if (existing) {
      if (existing.payload_hash !== hash) throw new IdempotencyConflictError();
      return { job: mapRow(existing), created: false };
    }

    const id = randomUUID();
    const requestedAt = post.scheduledAt === null ? now : Date.parse(post.scheduledAt);
    const scheduledAt = Math.max(requestedAt, now);

    this.db.prepare(`
      INSERT INTO publish_jobs (
        id, idempotency_key, payload_hash, payload_json, status,
        scheduled_at, next_attempt_at, attempt_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'queued', ?, ?, 0, ?, ?)
    `).run(
      id,
      idempotencyKey,
      hash,
      payloadJson(post),
      scheduledAt,
      scheduledAt,
      now,
      now
    );

    return { job: this.getById(id), created: true };
  }

  getById(id) {
    return mapRow(this.db.prepare("SELECT * FROM publish_jobs WHERE id = ?").get(id));
  }

  claimNext(now = Date.now()) {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.db.prepare(`
        SELECT * FROM publish_jobs
        WHERE status = 'queued'
          AND scheduled_at <= ?
          AND next_attempt_at <= ?
        ORDER BY next_attempt_at ASC, created_at ASC
        LIMIT 1
      `).get(now, now);

      if (!row) {
        this.db.exec("COMMIT;");
        return null;
      }

      this.db.prepare(`
        UPDATE publish_jobs
        SET status = 'processing', attempt_count = attempt_count + 1, updated_at = ?
        WHERE id = ?
      `).run(now, row.id);
      this.db.exec("COMMIT;");
      return this.getById(row.id);
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
  }

  markPublished(id, result, now = Date.now()) {
    this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'published', result_json = ?, last_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(JSON.stringify(result), now, id);
    return this.getById(id);
  }

  reschedule(id, message, nextAttemptAt, now = Date.now()) {
    this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'queued', last_error = ?, next_attempt_at = ?, updated_at = ?
      WHERE id = ?
    `).run(message, nextAttemptAt, now, id);
    return this.getById(id);
  }

  markFailed(id, message, now = Date.now()) {
    this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'failed', last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(message, now, id);
    return this.getById(id);
  }

  recoverStaleProcessing(cutoffMs, now = Date.now()) {
    const result = this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'failed', updated_at = ?,
          last_error = 'Publishing was interrupted; check the platform before attempting another post.'
      WHERE status = 'processing' AND updated_at < ?
    `).run(now, cutoffMs);
    return Number(result.changes);
  }

  close() {
    this.db.close();
  }
}
