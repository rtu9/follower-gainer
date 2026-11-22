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
