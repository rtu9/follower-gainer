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
