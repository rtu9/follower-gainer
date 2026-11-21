-- Apply with a dedicated migration role before starting the production worker.
-- The current service is single-operator; multi-tenant account management
-- requires additional membership tables and an authenticated session boundary.
CREATE TABLE IF NOT EXISTS publish_jobs (
 id uuid PRIMARY KEY,
 idempotency_key text NOT NULL UNIQUE,
 payload_hash text NOT NULL CHECK(length(payload_hash)=64),
 payload_json jsonb NOT NULL,
 status text NOT NULL CHECK(status IN('queued','processing','published','failed')),
 scheduled_at bigint NOT NULL,next_attempt_at bigint NOT NULL,
 attempt_count integer NOT NULL DEFAULT 0,
 result_json jsonb,last_error text,
 created_at bigint NOT NULL,updated_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS publish_jobs_due ON publish_jobs(status,next_attempt_at,scheduled_at);
CREATE INDEX IF NOT EXISTS publish_jobs_recent ON publish_jobs(created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS publish_reconciliations (
 job_id uuid PRIMARY KEY REFERENCES publish_jobs(id),
 platform_post_id text NOT NULL,confirmed_at bigint NOT NULL
);
