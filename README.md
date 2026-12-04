# Follower Gainer

A production-oriented publisher for **normal social-media posts**: text and feed-style media posts for networks such as X/Twitter, Instagram and LinkedIn.

This repository intentionally excludes YouTube, TikTok, short-form-video generation, and creator-platform content-generation workflows.

## Current platform support

| Platform | Text | Image | Scheduling |
| --- | --- | --- | --- |
| X/Twitter | Yes | Not yet | Yes |
| Instagram | Caption + one image | Yes | Yes |
| LinkedIn | Text only | Not yet | Yes |

X and LinkedIn media upload are intentionally rejected until their upload flows are implemented and tested. Instagram currently supports one remotely accessible HTTPS image per post, and supplied image alt text is forwarded to the publishing API. The adapter design is intentionally small so additional normal social networks can be added without changing the queue or API.

## Safety and reliability baseline

- publish mode must be explicitly configured; dry-run is restricted to test environments;
- live mode refuses to start without required platform credentials;
- live mode requires a service API bearer key of at least 32 characters;
- live mode refuses ephemeral in-memory SQLite storage;
- every publish request requires an idempotency key;
- jobs are persisted before publication;
- scheduled jobs survive process restarts;
- interrupted in-flight jobs require reconciliation against the platform and are not automatically repeated;
- Instagram two-step publishing never blindly retries a failed or rate-limited media_publish call after the media container is created;
- LinkedIn posts never automatically retry an ambiguous write and require a confirmed X-RestLi-Id response header;
- rate-limit responses can retry with bounded exponential backoff;
- ambiguous write failures such as network timeouts and generic server errors are not blindly retried, reducing duplicate-post risk on platforms without a documented write-idempotency key;
- immediate publish triggers are serialized so request bursts do not create unbounded concurrent platform writes;
- credentials are supplied only through environment variables;
- platform errors are sanitized before persistence/logging;
- local checks do not require social-platform secrets.

## Run locally

Node.js 24 or newer is required.

```bash
cp .env.example .env
set -a
. ./.env
set +a
npm start
```

The example config uses `APP_ENV=test` and `PUBLISH_MODE=dry-run`; it performs no external social-media writes and is for isolated testing only. Missing publish mode fails startup. Install development dependencies with `npm install` to run TypeScript type checking and the full test suite. Production now includes the pinned PostgreSQL driver; use `npm ci` to install from the committed lockfile.

Validate the repository with:

```bash
npm run validate
```

## API

Health and readiness endpoints are public:

```text
GET /healthz
GET /readyz
```

Publishing and job-status endpoints require `Authorization: Bearer <SERVICE_API_KEY>` when an API key is configured. A service API key is mandatory in live mode.

Create an immediate X text post:

```bash
curl -X POST http://localhost:3000/v1/posts \
  -H 'Authorization: Bearer replace-with-service-key' \
  -H 'Idempotency-Key: example-request-0001' \
  -H 'Content-Type: application/json' \
  -d '{"platform":"x","text":"Hello from the publisher"}'
```

Create a scheduled Instagram image post:

```json
{
  "platform": "instagram",
  "text": "Scheduled caption",
  "media": [
    {
      "url": "https://cdn.example.com/photo.jpg",
      "altText": "Description of the image"
    }
  ],
  "scheduledAt": "2026-10-01T12:00:00.000Z"
}
```

The create endpoint returns `202 Accepted` for a new job and a `Location` header pointing to:

```text
GET /v1/posts/{job-id}
```

Reusing the same `Idempotency-Key` with the same normalized post returns the existing job. Reusing it with different content returns `409 Conflict`.

## Live configuration

Copy `.env.example` only as a template. Never commit a populated environment file.

For X live mode, provide a user-context access token that is allowed to create posts:

```text
PUBLISH_MODE=live
SERVICE_API_KEY=<32+ random characters>
X_USER_ACCESS_TOKEN=...
```

For Instagram live mode, provide the account id, access token, and an explicit Graph API version:

```text
PUBLISH_MODE=live
SERVICE_API_KEY=<32+ random characters>
INSTAGRAM_ACCESS_TOKEN=...
INSTAGRAM_ACCOUNT_ID=...
META_GRAPH_VERSION=v25.0
```

The Graph API version is intentionally not hard-coded so an expired/stale platform version cannot silently remain in production.

For approved LinkedIn member or organization posting, explicitly configure the bearer token with the appropriate `w_member_social` or `w_organization_social` scope, an authorized author URN, and a currently supported marketing API version:

```text
PUBLISH_MODE=live
ENABLED_PLATFORMS=linkedin
SERVICE_API_KEY=<32+ random characters>
LINKEDIN_ACCESS_TOKEN=...
LINKEDIN_AUTHOR_URN=urn:li:person:member-id
LINKEDIN_VERSION=202609
```

LinkedIn API approval, role and version eligibility remain external release gates. The adapter only supports text posts and does not bypass LinkedIn permissions. It accepts a post as successful only when the Posts API returns an `X-RestLi-Id` header.

## Container

Build the same image that CI validates:

```bash
docker build -t follower-gainer .
docker run --rm -p 3000:3000 \
  -e APP_ENV=test \
  -e PUBLISH_MODE=dry-run \
  -v follower-gainer-data:/app/data \
  follower-gainer
```

The image runs as a non-root user and includes a readiness-based Docker health check. In production, configure the shared PostgreSQL `DATABASE_URL`. The SQLite data volume in the test example is only for isolated development.

### Durable PostgreSQL production deployment

Production mode (`APP_ENV=production`, `PUBLISH_MODE=live`) requires a shared PostgreSQL `DATABASE_URL`. Apply `db/migrations/001_publishing.sql` with a dedicated migration role before starting the service. PostgreSQL provides an atomic queue claim, cross-replica idempotency keys, failed-claim reconciliation, history, and accurate job totals. Keep database credentials, social tokens and the service API key in a secret manager; only connect to remote PostgreSQL with verified TLS.

SQLite remains a supported **single-instance development adapter**. Do not use separate SQLite files for multiple replicas or run multiple live workers against disconnected stores. Never automatically replay a job after an ambiguous remote publishing error.

The operator console is available at `/console`: sign in with the service API key, queue an approved post, inspect persisted activity, and manually attest a remote result after verifying the social platform. Its short-lived signed HTTP-only session is intentionally a **single-operator** mechanism. It is not Better Auth multi-user account management and does not manage per-user OAuth tokens.

The Dockerfile installs the pinned runtime dependencies with `npm ci --omit=dev`. For local Docker smoke runs, override `APP_ENV=test` and `PUBLISH_MODE=dry-run`; for production set `DATABASE_URL` and all authorized platform credentials. A separate Azure/Next.js feature branch is not automatically merged; multi-account OAuth and interactive user dashboards remain a separate integration requirement.

## CI and production boundary

Run the TypeScript-only source check, strict compiler type checking, and behavioral tests locally with `npm run validate`. These tests do not require social-platform secrets and do not create real social posts. GitHub Actions is not a required validation path.

CI cannot prove that a particular production X or Instagram account has valid credentials, permissions, quota, account eligibility, or currently supported platform configuration. The first live deployment should therefore perform a controlled credentialed smoke post on the intended accounts and confirm the result before enabling automated scheduling at volume. Do not put those credentials into the repository to perform that check.

See [SECURITY.md](SECURITY.md) for credential and data-handling guidance.

## TypeScript migration status

All first-party runtime modules, test modules, and repository validation scripts were converted from JavaScript to TypeScript on the dedicated migration branch. Node.js 24 executes erasable TypeScript directly, while `tsc` verifies strict types separately. The existing SQLite publishing semantics, per-request idempotency, fail-closed live configuration and reconciliation behavior are intentionally preserved. This migration is distinct from the unmerged Azure/Next.js feature branch and makes no claims about Azure deployment or provider acceptance. **Do not treat the migration as validated until strict typecheck, automated tests and a production-shaped container smoke have actually run and passed.**

## Separate no-AI syndication branch

See [the no-AI syndication implementation and acceptance gates](docs/NO-AI-SYNDICATION.md).
### 2026-12-04 engineering continuation

The SQLite enqueue operation now resolves simultaneous uses of an idempotency key through its unique constraint; eight concurrent connections returned one job in the local test suite. `npm run validate` passed (41 tests) on Node 24.22.3. This is a local SQLite result, not proof of a distributed PostgreSQL or deployed serverless implementation.

The [tenant publishing candidate](docs/PRE-CI-MONITOR-HANDOFF.md) adds the Better Auth workspace, PostgreSQL tenant roles, quotas, pause/resume, and an Azure Functions Consumption package with publishing and optional syndication timers. See the dated handoff for isolated test evidence and production acceptance steps. Review the intended Azure state before applying Terraform. Keep publishing disabled until the deployed identity, provider permissions and a controlled write are verified. Use provider receipts to reconcile ambiguous writes.
