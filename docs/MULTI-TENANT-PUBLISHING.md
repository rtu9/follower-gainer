# Multi-user publishing schema

`002_tenant_publishing.sql` is additive to the existing `001_publishing.sql`
operator ledger. It does not migrate legacy single-operator jobs into tenant
jobs or authorize a production release. Apply with a dedicated migration role
after backup and review, and independently test a restore before deployment.

The `fg_auth_organizations` table maps a verified Better Auth active organization
ID (which can be opaque, not UUID) to an internal PostgreSQL tenant UUID.
The API can SELECT this mapping before a tenant transaction; only an approved
provisioning role can INSERT. All tenant tables use FORCE RLS and must be used
with `SET LOCAL app.tenant_id` within a single transaction. Do not give the
runtime role superuser, BYPASSRLS, table ownership or DDL permission.

The polling worker's `fg_due_tenants(integer)` function is SECURITY DEFINER.
Only the trusted worker role should have EXECUTE privileges; it returns a
bounded list of tenant UUIDs, never token data. Call it only from a trusted
server process, then operate inside each tenant's RLS transaction.

No social refresh/access tokens, cookies, or provider OAuth codes are stored
in plaintext SQL. `fg_accounts` accepts application-encrypted ciphertext
using a deployment-only 32-byte AES-256-GCM encryption key. A missing or
unapproved provider OAuth flow must block account activation, not accept a
client-supplied bearer token. Idempotency is unique per tenant AND account.

## Active tenant HTTP/worker integration (pre-CI branch)

`BETTER_AUTH_SERVER_ORIGIN` must be the trusted HTTPS Better Auth host
with a real organization/session store. `PUBLIC_ORIGIN` must be the exact
public HTTPS origin; cookie-bound mutations require a matching Origin header.
With both variables and `DATABASE_URL` set, `/workspace`, `/v1/me`,
`/v1/me/accounts`, and `/v1/me/posts` use signed Better Auth sessions,
tenant membership and forced RLS. No customer can pick another tenant or
account by passing a header/body identifier.

To enable tenant worker publishing, provision a distinct
`WORKER_DATABASE_URL`, a random 32-byte base64 `ACCOUNT_ENCRYPTION_KEY`,
`PUBLISH_MODE=live`, and `TENANT_PUBLISHING_ENABLED=true`.
Keep this disabled until genuine approved social OAuth grants, provider
publishing permissions and real environment acceptance are complete.

The worker claims one due job per tenant using PostgreSQL SKIP LOCKED and
a minimal non-RLS schedule-hint table. Each social API write occurs after the
claim commits. An uncertain outcome is terminal and must be independently
confirmed by an authorized owner/admin. Never automatically replay an
uncertain remote write.

The existing `/console` service-key operator workflow and legacy
`publish_jobs` remain separate. Do not expose it as a tenant user UI or
merge it with the newer `fg_tenant_jobs` database. Do not copy PR #4's
stateless publishing worker into the live queue: it has no persisted
cross-run reservation. Its permitted read-only trend discovery approach
has been adapted behind `/console/trends` and `/v1/trends`.

## OAuth account enrollment

The user workspace now exposes server-owned OAuth starts at
`POST /v1/me/oauth/{platform}/start` or the matching HTML form, with
callbacks at `GET /oauth/{platform}/callback`. The callback revalidates
the Better Auth session and tenant, consumes a hashed one-time state, and
exchanges the provider code server-side. For X, S256 PKCE verifier bytes
are encrypted in SQL. For LinkedIn, `openid profile w_member_social`
consent and the verified member URN are used. For Instagram, the
Facebook Login path lists eligible linked professional accounts and
persists their Page-token grants, never a consumer Instagram account.

The app registrations, approved redirect URLs and required publishing
scopes/products must be configured in provider dashboards. An OAuth
start fails closed without the provider's client ID/secret. Expired
access tokens currently require consent renewal; automatic refresh
should not be claimed until official provider refresh grants and
recovery testing are available.

Write endpoints under `/v1/me/*` require the signed Better Auth cookie
and exact same-origin POST. `/workspace` offers account connections,
disconnection, scheduling and explicit reconciliation. Provider access
tokens are encrypted at rest and never returned to the browser.

## Quota and fair queue scheduling

Apply `003_tenant_limits.sql` after `002_tenant_publishing.sql`.
A lightweight `fg_tenant_schedule_hints` table tracks the next due time,
not just a permanent tenant ID. Enqueue and claim share a per-tenant
transactional advisory lock so due-time hints cannot be replaced with an
older snapshot. The worker reserves a per-account/UTC-day quota atomically
through `fg_daily_send_quotas` (default three permitted sends per day)
before contacting any provider. Quota exhaustion defers the queued job
to the next UTC day. Accepted, uncertain and failed attempts retain their
reservation; none is silently released for retry.

## Tenant-only runtime

For the multi-user product set `TENANT_PUBLISHING_ONLY=true`,
`PUBLISH_MODE=live`, `DATABASE_URL`, `BETTER_AUTH_SERVER_ORIGIN`,
and `PUBLIC_ORIGIN`. No global `X_USER_ACCESS_TOKEN`,
`LINKEDIN_ACCESS_TOKEN`, `INSTAGRAM_ACCESS_TOKEN` or
`SERVICE_API_KEY` is necessary because legacy `/console` and
`/v1/posts` routes are disabled and their worker is not started.
User-linked OAuth account grants remain mandatory for actual publishing.
The feature-flagged tenant worker still requires `WORKER_DATABASE_URL`
and `ACCOUNT_ENCRYPTION_KEY`.

Tenant-only mode retains its legacy database health check until the
existing `001_publishing.sql` schema is formally retired. Do not drop
legacy tables or migrate existing operator data without a verified cutover.

## User pause and resume

Migration `004_tenant_pause.sql` adds a tenant-wide publishing pause.
Owner/admin may change it through `POST /v1/me/settings/pause` or the
`/workspace` form. Apply `005_paused_recovery.sql` after 001–004 in a reviewed offline upgrade before running the updated API/worker. The due hint excludes queued work while paused, but includes all processing recovery deadlines. Discovery reads only bounded non-RLS hints, and the worker rechecks pause under the same per-tenant advisory transaction lock used by pause/resume, enqueue, disconnect and acknowledgments. Idle existing hints use `infinity`, not additional API DELETE grants. Already submitted remote work cannot be undone. Queued jobs and encrypted provider accounts remain intact; the migration repairs derived hints for provisioned tenants without changing job states. Real PostgreSQL/RLS migration and concurrent-worker validation remain required.

## Crash recovery

On each due tenant pass, a processing job older than 10 minutes is moved
to `failed` with `remote_publish_uncertain_or_failed` and an audit row.
No API call is replayed. An authorized owner/admin may manually record the
exact independently verified social-post receipt. Normal provider grant
expiry and account revocation produce separate terminal codes and are not
eligible for manual “published” attestation.
