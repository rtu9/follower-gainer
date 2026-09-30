# Security

## Credentials

Never commit social-platform credentials, access tokens, service API keys, or populated `.env` files. The repository contains only `.env.example` placeholders.

Production secrets should be injected by the deployment platform's secret manager. Rotate a credential immediately if it is ever exposed.

## Service boundary

In live mode, `SERVICE_API_KEY` is mandatory. Keep the service behind TLS and, when possible, a private network or authenticated gateway. Health endpoints are intentionally unauthenticated; publishing and job-status endpoints are authenticated.

## Data

SQLite stores post payloads, including captions and media URLs. Treat the database as application data, back it up appropriately, and restrict filesystem access.

## Reporting

For this private repository, report suspected vulnerabilities directly to the repository owner rather than opening a public issue.
