import type { Job, JobStatus, Post, PublishResult } from "./types.ts";

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class ReconciliationConflictError extends Error {
  constructor() {
    super("Job cannot be reconciled as published in its current state");
    this.name = "ReconciliationConflictError";
  }
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("Idempotency key was already used for a different post");
    this.name = "IdempotencyConflictError";
  }
}

function payloadJson(post: Post): string {
  return JSON.stringify(post);
}

function payloadHash(post: Post): string {
  return createHash("sha256").update(payloadJson(post)).digest("hex");
}

type DatabaseRow = {
  id: string; idempotency_key: string; payload_hash: string; payload_json: string;
  status: JobStatus; scheduled_at: number; next_attempt_at: number;
  attempt_count: number; result_json: string | null; last_error: string | null;
  created_at: number; updated_at: number;
};

function mapRow(row: unknown): Job | null {
  if (!row) return null;
  const r = row as DatabaseRow;
  return {
    id: r.id,
    idempotencyKey: r.idempotency_key,
    payloadHash: r.payload_hash,
    post: JSON.parse(r.payload_json),
    status: r.status,
    scheduledAtMs: r.scheduled_at,
    nextAttemptAtMs: r.next_attempt_at,
    attemptCount: r.attempt_count,
    result: r.result_json ? JSON.parse(r.result_json) : null,
    lastError: r.last_error || null,
    createdAtMs: r.created_at,
    updatedAtMs: r.updated_at
  };
}

export class PublishStore {
  private readonly db: DatabaseSync;

  constructor(filename: string) {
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
      CREATE INDEX IF NOT EXISTS publish_jobs_recent
      ON publish_jobs(created_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS publish_reconciliations (
        job_id TEXT PRIMARY KEY REFERENCES publish_jobs(id),
        platform_post_id TEXT NOT NULL,
        confirmed_at INTEGER NOT NULL
      );
    `);
  }

  ping() {
    return this.db.prepare("SELECT 1 AS ok").get()?.ok === 1;
  }

  enqueue(idempotencyKey: string, post: Post, now = Date.now()): { job: Job; created: boolean } {
    const hash = payloadHash(post);
    const id = randomUUID();
    const requestedAt = post.scheduledAt === null ? now : Date.parse(post.scheduledAt);
    const scheduledAt = Math.max(requestedAt, now);

    const inserted = this.db.prepare(`
      INSERT INTO publish_jobs (
        id, idempotency_key, payload_hash, payload_json, status,
        scheduled_at, next_attempt_at, attempt_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'queued', ?, ?, 0, ?, ?)
      ON CONFLICT(idempotency_key) DO NOTHING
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

    if (Number(inserted.changes) === 1) return { job: this.getById(id)!, created: true };

    const existing = this.db
      .prepare("SELECT * FROM publish_jobs WHERE idempotency_key = ?")
      .get(idempotencyKey) as DatabaseRow;
    if (existing.payload_hash !== hash) throw new IdempotencyConflictError();
    return { job: mapRow(existing)!, created: false };
  }

  getById(id: string): Job | null {
    return mapRow(this.db.prepare("SELECT * FROM publish_jobs WHERE id = ?").get(id));
  }

  claimNext(now = Date.now()): Job | null {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.db.prepare(`
        SELECT * FROM publish_jobs
        WHERE status = 'queued'
          AND scheduled_at <= ?
          AND next_attempt_at <= ?
        ORDER BY next_attempt_at ASC, created_at ASC
        LIMIT 1
      `).get(now, now) as DatabaseRow | undefined;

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

  markPublished(id: string, result: PublishResult, now = Date.now()): Job {
    this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'published', result_json = ?, last_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(JSON.stringify(result), now, id);
    return this.getById(id)!;
  }

  reschedule(id: string, message: string, nextAttemptAt: number, now = Date.now()): Job {
    this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'queued', last_error = ?, next_attempt_at = ?, updated_at = ?
      WHERE id = ?
    `).run(message, nextAttemptAt, now, id);
    return this.getById(id)!;
  }

  markFailed(id: string, message: string, now = Date.now()): Job {
    this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'failed', last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(message, now, id);
    return this.getById(id)!;
  }

  recoverStaleProcessing(cutoffMs: number, now = Date.now()): number {
    const result = this.db.prepare(`
      UPDATE publish_jobs
      SET status = 'failed', updated_at = ?,
          last_error = 'Publishing was interrupted; check the platform before attempting another post.'
      WHERE status = 'processing' AND updated_at < ?
    `).run(now, cutoffMs);
    return Number(result.changes);
  }



  /**
   * Ground dashboard counters in persisted jobs, not guessed followers,
   * reach, engagement or provider analytics.
   */
  publishingSummary(): {
    total: number;
    byStatus: Record<JobStatus, number>;
    byPlatform: Record<string, number>;
  } {
    const byStatus: Record<JobStatus, number> = {
      queued: 0, processing: 0, published: 0, failed: 0
    };
    const byPlatform: Record<string, number> = Object.create(null);
    const statuses = this.db.prepare(
      "SELECT status, COUNT(*) AS count FROM publish_jobs GROUP BY status"
    ).all() as Array<{ status: JobStatus; count: number }>;
    for (const row of statuses) {
      if (Object.prototype.hasOwnProperty.call(byStatus, row.status)) {
        byStatus[row.status] = Number(row.count);
      }
    }
    const platforms = this.db.prepare(
      "SELECT json_extract(payload_json, '$.platform') AS platform, COUNT(*) AS count " +
      "FROM publish_jobs GROUP BY json_extract(payload_json, '$.platform')"
    ).all() as Array<{ platform: string | null; count: number }>;
    for (const row of platforms) {
      if (typeof row.platform === "string" && /^[a-z]+$/.test(row.platform)) {
        byPlatform[row.platform] = Number(row.count);
      }
    }
    const total = Object.values(byStatus).reduce((sum, count) => sum + count, 0);
    return { total, byStatus, byPlatform };
  }

  /** Bounded, newest-first job history for an authenticated service dashboard. */
  listRecent(limit: number, status?: JobStatus): Job[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("limit must be between 1 and 100");
    }
    const rows = status
      ? this.db.prepare(`
          SELECT * FROM publish_jobs WHERE status = ?
          ORDER BY created_at DESC, id DESC LIMIT ?
        `).all(status, limit)
      : this.db.prepare(`
          SELECT * FROM publish_jobs
          ORDER BY created_at DESC, id DESC LIMIT ?
        `).all(limit);
    return rows.map((row) => mapRow(row)!);
  }

  /**
   * An operator must independently verify the remote post before attesting
   * its ID. This never republishes content or requeues an uncertain write.
   * The state change and its audit record are committed atomically.
   */
  reconcilePublished(id: string, platformPostId: string, now = Date.now()): Job | null {
    if (typeof platformPostId !== "string" ||
        !/^[A-Za-z0-9_:-]{3,256}$/.test(platformPostId)) {
      throw new RangeError("invalid_platform_post_id");
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const previous = this.getById(id);
      if (!previous) {
        this.db.exec("COMMIT;");
        return null;
      }
      if (previous.status === "published" &&
          previous.result?.reconciled === true &&
          previous.result.platformPostId === platformPostId) {
        this.db.exec("COMMIT;");
        return previous;
      }
      if (previous.status !== "failed") throw new ReconciliationConflictError();
      const result: PublishResult = {
        platform: previous.post.platform,
        platformPostId,
        reconciled: true
      };
      const changed = this.db.prepare(`
        UPDATE publish_jobs SET status = 'published', result_json = ?,
          last_error = NULL, updated_at = ?
        WHERE id = ? AND status = 'failed'
      `).run(JSON.stringify(result), now, id);
      if (Number(changed.changes) !== 1) throw new ReconciliationConflictError();
      this.db.prepare(`
        INSERT INTO publish_reconciliations (job_id, platform_post_id, confirmed_at)
        VALUES (?, ?, ?)
      `).run(id, platformPostId, now);
      this.db.exec("COMMIT;");
      return this.getById(id);
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
