# Follower Gainer

A production-oriented publisher for **normal social-media posts**: text and feed-style media posts for networks such as X/Twitter and Instagram.

This repository intentionally excludes YouTube, TikTok, short-form-video generation, and creator-platform content-generation workflows.

## Current platform support

| Platform | Text | Image | Scheduling |
| --- | --- | --- | --- |
| X/Twitter | Yes | Not yet | Yes |
| Instagram | Caption + one image | Yes | Yes |

X media upload is intentionally rejected until its upload flow is implemented and tested. Instagram currently supports one remotely accessible HTTPS image per post. The adapter design is intentionally small so additional normal social networks can be added without changing the queue or API.

## Safety and reliability baseline

- dry-run mode is the default;
- live mode refuses to start without the required platform credentials;
- live mode requires an API bearer key;
- every publish request requires an idempotency key;
- jobs are persisted in SQLite before publication;
- scheduled jobs survive process restarts;
- interrupted in-flight jobs are recovered;
- retryable platform failures use bounded exponential backoff;
- credentials are supplied only through environment variables;
- platform errors are deliberately sanitized before persistence/logging;
- CI uses pinned GitHub Action commit SHAs and read-only repository permissions.

## Run locally

Node.js 24 or newer is required.

```bash
cp .env.example .env
set -a
. ./.env
set +a
npm start
```

The default `PUBLISH_MODE=dry-run` performs no external social-media writes. No package installation is required because the service has no runtime or test dependencies outside Node.js.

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

Publishing and job-status endpoints require `Authorization: Bearer <SERVICE_API_KEY>` when an API key is configured, which is mandatory in live mode.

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
SERVICE_API_KEY=...
X_USER_ACCESS_TOKEN=...
```

For Instagram live mode, provide the account id, access token, and an explicit Graph API version:

```text
PUBLISH_MODE=live
SERVICE_API_KEY=...
INSTAGRAM_ACCESS_TOKEN=...
INSTAGRAM_ACCOUNT_ID=...
META_GRAPH_VERSION=...
```

The Graph API version is intentionally not hard-coded so an expired/stale platform version cannot silently remain in production.

## Container

Build the same image that CI validates:

```bash
docker build -t follower-gainer .
docker run --rm -p 3000:3000 \
  -e PUBLISH_MODE=dry-run \
  -v follower-gainer-data:/app/data \
  follower-gainer
```

In production, mount durable storage at `/app/data` or set `SQLITE_PATH` to another persistent location.

### SQLite deployment constraint

The current queue is designed for a **single service replica** using one local SQLite database. Do not run multiple independent replicas against separate database files and expect global idempotency or scheduling guarantees. A future multi-replica deployment should replace the store with a shared transactional database/queue before horizontal scaling.

## CI

GitHub Actions validates syntax, behavioral tests, and the production container build on pushes and pull requests. Tests use dry-run/fake platform clients and therefore never need social-platform secrets.

See [SECURITY.md](SECURITY.md) for credential and data-handling guidance.
