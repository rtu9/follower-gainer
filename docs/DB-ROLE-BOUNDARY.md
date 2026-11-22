# Database principal separation

Do not run the Follower Gainer API with the migration owner/superuser
credential. Create three separate PostgreSQL LOGIN roles using your trusted
provisioner, each `NOSUPERUSER NOBYPASSRLS` and not owner of the tenant
tables:

- API role: resolve official Better Auth organization IDs, inspect server-side
  tenant memberships, manage encrypted account grants, OAuth states, scoped
  jobs, audit, and update due-time hints. It cannot read worker quota counters
  or invoke the global due-tenant enumeration function.
- Worker role: bounded due-tenant enumeration, claim/acknowledge tenant jobs,
  inspect only RLS-scoped encrypted grants, write quota reservations and
  update hint rows. It cannot alter organization mappings or memberships.
- Provisioning role: separate credentials for audited, administrator-approved
  first owner enrollment. It cannot run the regular publishing worker.

`db/grants.example.sql` is a parameterized **manual grant script**, not an
automatic production migration. Execute only after a DBA has reviewed the
complete schema, role privileges, proxy/network placement and backup policy.

The schedule hint table intentionally contains only tenant UUIDs and next
due timestamps and is not RLS-controlled. Do not grant normal application
users SELECT against it or expose raw SQL query endpoints. `fg_due_tenants`
is for the trusted worker role only.
