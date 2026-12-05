# Credential-independent engineering monitor — 24 November 2026

This is a durable evidence record for the shared three-product hourly monitor,
not a declaration of production readiness. The latest user instruction requires
substantive engineering per iteration, no CI or deployment until explicitly
authorized, and self-pause only after FOUR consecutive independently qualifying
no-justified-source-change reviews.

## Manual immediate execution of the hourly monitor

Automation: Engineering Repo Continuation
Monitoring mode: hourly condition watch; manual trigger executed inline in the
active chat rather than claiming an independently completed cloud worker run.
GitHub account: private imxade repositories.
Affected working branch: `feat/pre-ci-product-completion`.

| Repository | Starting feature SHA | Code feature SHA after this run |
| --- | --- | --- |
| imxade/profily | f99b054c33e2bfdeeacdde93e3c6706e4ef22085 | unchanged |
| imxade/follower-gainer | 1bce2db713c4dd5f31d69e8fcb9c620cb00f3ca3 | da9d5fa535ea12931ac6dbcd5303a44d5715e230 |
| imxade/gatherlane | ae5a3bdd0503c25011127dc8c7894b4ba3a4ca80 | ead3e5c3e29228473b8a85f20c7a990030075ad5 |

### Confirmed code changes

1. **Follower Gainer** `da9d5fa5`: recover a crashed worker even
   when the tenant has *no other queued jobs*. Prior due hints only considered
   queued work, so a `processing` job could become invisible after its
   provider-write outcome became uncertain. The scheduler now includes the
   deadline `updated_at + interval '10 minutes'` for processing jobs, and
   acknowledgment recomputes the due hint while holding the same tenant
   advisory transaction lock used by enqueue and claim. Remote writes are
   **never** automatically replayed. New focused tests cover deadline,
   empty-queue deletion, tenant RLS SQL scope and acknowledgment scheduling.

2. **Gatherlane** `ead3e5c3`: bound every signed S3 PUT, GET and DELETE with
   a configured timeout (default 12 seconds; allowable 50–30000 ms) and keep
   the abort signal attached while a private GET response body streams.
   The prior provider call could hang while the intake transaction held a
   PostgreSQL lock. Added deadline and invalid-configuration tests.
   This is a hardening measure; it does not replace end-to-end S3/RLS testing.

3. **Profily**: inspected relevant owner-authority, scheduler-setting and
   Gmail ledger changes; no commit made during this manual iteration.

### Executed validation (not CI)

- Node v22.16.0, isolated test copy corresponding to new
  `src/scheduler-due.ts` and three focused `test/scheduler-due.test.ts`
  assertions, run with:
  `node --experimental-strip-types --disable-warning=ExperimentalWarning --test scheduler-due.test.ts`
  **PASS 3/3**.
- `tsc --strict --noEmit --target ES2022 --module nodenext --moduleResolution nodenext scheduler-due.ts`
  **PASS** on the isolated helper.
- The *complete* Follower Gainer project test suite, Gatherlane storage
  tests, actual PostgreSQL integration/SQL execution, npm install, Docker,
  browser/mobile and production builds were **NOT RUN** in this manual
  execution; no Docker daemon, checkout/network access or live provider
  credentials was available in its execution container.
- Rechecked GitHub after code commits: zero Actions runs on each feature
  branch; default branch SHAs unchanged. No CI, workflow dispatch, PR
  creation, merge, cloud deployment, payment, email or social publishing.

### Continuing tasks and gates

- Obtain a local authorized checkout and dependency cache; run complete
  strict TypeScript, test and build suites at exact feature SHAs.
- Run Follower Gainer migrations 001–004 against disposable PostgreSQL with
  realistic tenant RLS, scheduler hint/crash/ack conflicts, quota and stale
  claim tests; keep provider execution mocked until permission is granted.
- Run Gatherlane S3 abort/stream tests against an actual compatible emulator
  with ClamAV and 001–009 migrations, including failure after COMMIT.
- Evaluate SWA CLI + Functions local host, Floci-AZ and optional AWS
  scheduler/queue analog tests without equating emulation to hosted Azure.
- Profily Gmail/Google live OAuth, real mail, external cloud deployment,
  physical-device acceptance and CI remain explicitly on hold.

**Shared consecutive fully reviewed no-justified-code-change count: 0 / 4**.
Code changes were justified and made in this iteration. A blocked or
incomplete check is not grounds to increment this count. Subsequent runs
must update this handoff with actual exact new head SHAs and evidence,
resetting to zero after substantive code changes.

## 2026-11-24 — 21:20 IST, bounded social publishing responses

Starting feature SHAs: Follower Gainer cafc2a2de36ff5e3bfc3f64342174aaec233623f, Profily f99b054c33e2bfdeeacdde93e3c6706e4ef22085, Gatherlane e0b871ce0d08864e75fbbe755d8b49a5002cfda7. Follower Gainer ending SHA is the commit containing this entry; no other branch edits in this slice. Feature/default comparisons: Follower Gainer +40/-0, Profily +13/-6, Gatherlane +38/-0 before this change. Three non-truncated feature trees contain no tracked JS/JSX/MJS/CJS. All three feature Actions queries returned zero runs. Follower Gainer CI workflow triggers only master pushes and master PR events, and no open PR from this feature branch was returned; PR #4 remains a separate open prototype. No CI triggered, no real provider calls.

Defects: requestJson previously buffered unbounded provider error/success bodies, delaying rejection and permitting excess memory; LinkedIn header-based receipts left body streams unread. Production fix in src/http-client.ts and src/platforms/linkedin.ts: 1 MiB streaming UTF-8 byte limit for JSON (explicit engineering choice, not provider guarantee), discard unused error/success bodies, preserve status/retry classification and redirect refusal. New test/provider-response.test.ts exercises oversize chunked/declared sizes, status classifications, split UTF-8, non-JSON/empty response, LinkedIn success/error cancellation. No new publishing capability enabled.

Executed on Node 22.16.0 in isolated local copies: node --experimental-strip-types --disable-warning=ExperimentalWarning --test test/provider-response.test.ts initially 1 passed/4 failed with exact original production blobs 0a801b0418716e427bf1bd1e78d3287c3a3b8fbc and b5c29f3a17b29c44841039dc5b3bb273606fcd5a; after fix 5/5 passed. node --experimental-strip-types --disable-warning=ExperimentalWarning --test test/*.test.ts passed 10/10 in this two-test-file subset including five reconstructed preexisting HTTP cases (their local copy hash ad42e182dca98a92f975e1ef2822bedcafffc948 differs from remote 305e605d345d7c34e5d09ee1af83a14d7fe08809, so not exact-source evidence for those five). Changed tested blobs: b2fb346245320c71946e67337f1c718d2ae21a08, be50619c3ce8eac65c65ec8a7c9b85f3ed751cd6, f64fb462a5ca00e1f30c26e84188f0aea2168d48 respectively. tsc --strict --noEmit --target ES2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --typeRoots /opt/nvm/versions/node/v22.16.0/lib/node_modules/ts-node/node_modules/@types src/http-client.ts src/platforms/linkedin.ts test/provider-response.test.ts test/http-client.test.ts passed (TS 5.8.3, exact types.ts, isolated TrendSource type stub; not full project check).

Blockers: code review not comprehensive; pause recovery is still suppressed by fg_due_tenants and early return in claimTenantJob; requires an integrated migration/hint/worker change and actual PostgreSQL validation. Local tooling: node -v v22.16.0; tsc -v 5.8.3; command -v docker psql and getent hosts github.com registry.npmjs.org yielded no results. Node24/dependencies, full lint/build/test, migrations/RLS/concurrency, physical browser/device, actual verified Better Auth organizations, social OAuth and receipts, Azure emulation/deployment remain unverified. CI explicitly held. Next: address paused-tenant recovery without enabling new claims; check grant/SQL role boundaries and receipt validation, then reconcile Profily divergence; full local suites when possible. Shared consecutive comprehensive no-justified-change count: 0/4; actual product and regression code changed.

## 2026-11-25 — 05:46 IST, recover uncertain publishing attempts during pause

Starting feature SHAs: Profily f99b054c33e2bfdeeacdde93e3c6706e4ef22085; Follower Gainer b31331ea0a041f67a23621c0960a01e90a1ce25c; Gatherlane e0b871ce0d08864e75fbbe755d8b49a5002cfda7. Follower Gainer ending SHA is the commit containing this entry; others unchanged by this iteration. Default ref reads: Profily e6f8b1e2ebdde691d16652cf8e9a0ae8f7a8b2c7, Follower Gainer 689ffec8fcdf9f0ee856f8d8f1946e2522739a04, Gatherlane 33b449ff93a97ba1db8f87553501b421b8778841. Feature/default compare reported +13/-6, +41/-0, +38/-0 respectively. All feature Actions queries returned zero; repository-wide latest 30 runs per repo showed no active runs. No open PR from this feature branch; Follower #4 is still separate. Existing Follower CI workflow only matches master pushes and master PR events.

Defect: migration 004 discovery excluded paused tenants and worker returned before stale-claim recovery. Pause must prevent new provider writes but not reconciliation. Source changes: src/scheduler-due.ts excludes paused queued jobs while retaining processing deadlines and sets idle existing hints to infinity without new privileges; src/tenant-worker.ts recovers stale claims at or beyond ten minutes before checking pause, then returns without claim/quota/provider calls; src/tenant-publishing.ts recomputes hint atomically under the existing tenant lock on pause/resume, enqueue and disconnect. Add migration 005_paused_recovery.sql to replace discovery with bounded hints-only lookup and repair provisioned tenants' hints in their RLS context during reviewed offline upgrade. No live migration executed. Update grant guidance, multi-tenant docs and regression tests. Design decision: retain idle derived hint rows with infinity rather than giving API DELETE privilege; no bypass of RLS or new provider permission. No automatic remote retry.

Executed locally on Node 22.16.0, TypeScript 5.8.3: exact original source blobs scheduler-due 3ca08edc2d367e919fe652fd7b5688cddbbc28f6, tenant-publishing c6af67c10bca23b9d412def7f07f829bf02d07b8, tenant-worker 2ab54c21ec732135b8891be717299802e7ff0b8b, types 727f24d284809eb04b45a1e29402a433a5a645f9. In an isolated local copy with SQL recording mocks and deliberately throwing provider adapter stubs (no calls), node --experimental-strip-types --disable-warning=ExperimentalWarning --test test/pause-recovery.test.ts before changes 0/7 passed, after 7/7 passed. Added existing scheduler and tenant-publishing tests (original blobs 73b8400bed0c914fc65375ee7d2814168ee65b0f and dba80e03970c946a4711c387b2051a19357f40b5); node --experimental-strip-types --disable-warning=ExperimentalWarning --test test/*.test.ts passed 16/16 in the three-file subset. Focused tsc --strict --noEmit --target ES2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --typeRoots /opt/nvm/versions/node/v22.16.0/lib/node_modules/ts-node/node_modules/@types src/scheduler-due.ts src/tenant-publishing.ts src/tenant-worker.ts test/pause-recovery.test.ts passed, using stub provider adapters and TrendSource type only, not full-project typecheck. Changed locally tested blobs: scheduler b8d15fef3ef4218c58a8635a58e77de8324f8ce1, publishing 810c97d00455ba1949d25d1cddc85bfc77448486, worker e4de0652a78c5661f44e94a70004f5e641ec1b8c, pause tests 4d10010452d3a2c32d06ae9485eb8e64329ee2b8, scheduler tests ee9c430c07abc0c21d85c1f280c2fc5ff184f693. Migration source blob 3570a0b7105c9599675b581beb0bb1fff8209725 not executed. No assertion of actual SQL semantics, concurrent DB behavior or provider success from mocks.

Blockers: code review across all three incomplete; Profily divergence and Gatherlane notification/role boundaries remain. Local tooling: node -v v22.16.0, tsc -v 5.8.3; command -v docker psql postgres and getent hosts github.com registry.npmjs.org returned no paths/addresses. Full dependency install/lint/build/Node24 suite and PostgreSQL disposable migration/RLS/privileges/race tests not executed. CI, deployments and physical devices held; actual Better Auth/social OAuth/provider receipts, Azure stack, real storage/scanning/notifications and backup/restore unverified. Next: execute migration 005 with actual separate migration/API/worker roles on disposable PostgreSQL, exercise paused/active two-tenant fairness and concurrent pause/claim/recovery/ack, verify old missing hints are rebuilt; continue remaining app slices. Shared comprehensive no-justified-change streak: 0/4. Substantive source/test work, not qualifying no-change review.

## 2026-11-25 — deterministic trend ranking

Manual session; schedule disabled by user, not recreated. Start feature 7d3e2be6afd1c9cac700a968cbc2b52e8ad3bac5; Profily start f99b054c33e2bfdeeacdde93e3c6706e4ef22085, end 73709a85e2fe332014e63fc057c56f95bc36f451; Gatherlane not modified or reviewed in this narrowed session. Follower end SHA is the commit containing this entry. Change src/trends.ts and test/trends.test.ts: rank valid candidates before deduplication; normalize URL host while preserving case-sensitive paths, queries and fragments; reject invalid date, nonfinite/negative engagement and unsafe destinations; stable ties independent of feed order. No AI, publishing, provider API calls or new branch created. Existing data discovery module remains read-only.

Exact source/test original Git blob hashes 97e053bafd2f051cb64325d86854b90d76b1a44c and d0189d0126ab68bd604930157085bd1af1b8b725 confirmed in isolated /tmp/follower-review. Node v22.16.0: node --experimental-strip-types --disable-warning=ExperimentalWarning --test test/trends.test.ts before 4/8 passed (4 new regressions failed), after 8/8 passed. tsc --strict --noEmit --target ES2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --typeRoots /opt/nvm/versions/node/v22.16.0/lib/node_modules/ts-node/node_modules/@types src/trends.ts test/trends.test.ts exited 0 (TS 5.8.3; no transitive stubs). Changed tested blob hashes 1719de11a7f318bd5cb3b8fd5ed9335206351596 and 08d4d6446005d3a934de9ddc025be51b19fbadc9. Tests use only deterministic inputs/stub DNS and fetch; no live provider validation. Code gates: PostgreSQL migration 005, full project checks, tenant publishing integration and official trend feed capabilities remain; local tooling Node24, Docker, psql and external DNS unavailable; CI/physical devices/provider/deployment explicitly held. Shared no-change count stays 0/4; not a comprehensive completion review. Proposed separate no-AI syndication branch must retain tenant isolation and idempotency, use authorized sources/rights and provider-supported publishing, not blind-copy third-party posts or assume access to all platforms' trending APIs.

## 2026-12-04 tenant publishing candidate

This integration combines the tenant publishing and opt-in syndication work at `f754014` with the current `master` SQLite idempotency fix. The default-branch README entry describes the earlier SQLite baseline. This branch already contains a Better Auth session boundary, PostgreSQL tenant publishing, membership, pause/resume, provider account grants and durable reconciliation. Retain the permission checks and review the complete candidate before changing the default branch.

Node 24 validation passed with 111 tests and one isolated PostgreSQL case intentionally skipped by the standard runner. The separate disposable PostgreSQL 16 Alpine runner then passed that case with separate roles, atomic fanout, duplicate prevention, pause and tenant isolation. The runner now waits for TCP readiness and uses a pinned image digest. These checks did not contact live social providers.

The older `feat/azure-stateless-typescript` branch remains available for reference. Reconcile its Functions and frontend approach with this candidate's tenant API and worker, exercise authenticated onboarding and activity in a browser, and validate Terraform and serverless scheduling. Live provider permissions, Azure identity and subscription access, and controlled-account acceptance remain open.

### 2026-12-04 Azure Functions candidate

`npm run package:timer` builds an upload directory at `dist/azure-timer`. The compiled Azure entrypoint hosts the same tenant workspace, API and OAuth callbacks as the standalone router. The Azure adapter forwards the bounded request stream and uses the existing session and Origin checks. The timer uses the separate PostgreSQL worker role, one bounded invocation, and the existing durable claims and reconciliation. The standalone server is unnecessary for these entrypoints.

`infra/azure-timer` declares a Linux Consumption Function App and host storage in an explicitly selected existing resource group. Provisioning leaves publishing disabled. Keep Terraform state in an approved protected backend. Review the actual subscription, region, state and resource plan before apply. Publish only the generated artifact. Set the application, Better Auth origin, OAuth, and worker settings through the approved app secret configuration. Set `TENANT_TIMER_MAX_TENANTS`, and enable `TENANT_PUBLISHING_ENABLED` only after the controlled acceptance checks. After provisioning, manage scheduler app settings through the same protected configuration because Terraform preserves existing app settings.

The provider-backed Terraform schema validation and mocked disabled Consumption plan passed locally. The package loaded under Node 22 and the Azure request adapter passed its local tests. Node module loading ran outside a Functions host. Live Functions scheduling, browser onboarding through the identity ingress, social authorization, exact callback registration and a controlled write with the actual worker role remain acceptance gates. The opt-in syndication branch still needs a serverless wake-up if that capability is enabled.

### 2026-12-04 workspace browser acceptance

`npm run test:workspace:postgres` provisions disposable PostgreSQL and exercises the workspace in Chromium at desktop and mobile widths with isolated Better Auth and social account fixtures. It verifies the anonymous gate, new-member empty state, scheduled queue entry, pause/resume and activity isolation. The first real form submission surfaced a browser Origin problem: the page's no-referrer policy produced a null Origin. The workspace now uses a same-origin referrer policy while preserving the exact-origin mutation check. Account controls have an explicit label, and the activity table scrolls within the narrow viewport. Better Auth session bodies are bounded before membership queries. The test does not connect or publish to any social platform.

The same package now has a separate opt-in syndication timer. It admits jobs only for approved source policies and uses the dedicated syndication database role. Publishing remains a separate durable worker pass. Both timers start disabled and use the configured wake-up schedule.

### 2026-12-04 stack compatibility

The current workspace uses server-rendered TypeScript and the Azure Functions HTTP boundary. It has no Next.js App Router dependency for vinext to replace. The opted-in syndication rules and publishing worker are deterministic, so an Eve agent is unnecessary for their operation.

The Azure tenant API and timer pool now reject elevated database roles and require active RLS. The disposable PostgreSQL suite used distinct API, syndication and publishing worker logins. It exercised a confirmed fixture receipt, an ambiguous write held for reconciliation, quota reservation and no replay. A fresh database restored from the SQL archive retained publishing jobs and tenant isolation under the API role. The production dependency audit reported no known advisories. Managed PostgreSQL access, backups and recovery objectives still need live acceptance.

The unauthenticated workspace now links to the configured same-origin sign-in page when `BETTER_AUTH_SIGN_IN_PATH` is set. Route that path through the same public ingress as `/workspace`; the identity service must issue the cookie scoped to that ingress. Chromium followed this link through an isolated fixture and completed the new-member empty state, scheduling and pause/resume checks. The production identity and OAuth callback still need hosted acceptance.

### 2026-12-05 packaged Functions and database connection policy

Azure Functions Core Tools 4.17.0 with Node 22 loaded the generated Consumption package. Both timers fired on the isolated test schedule using Floci storage and returned disabled, and the workspace returned 503 without its required services. This verifies the packaged trigger registration and safe disabled state. It uses no live provider or deployed Azure resources.

The runtime PostgreSQL URL now rejects query overrides of the host, login, TLS and session policy, while remote connections enforce verified TLS. Validation, package generation and the runtime audit passed. The dedicated PostgreSQL suites passed with separate roles, backup/restore and desktop/mobile workspace onboarding, scheduling and pause/resume. Verify the exact managed database roles, configured identity ingress, deployed timer schedule and authorized provider callbacks before enabling publishing.

### 2026-12-05 credential-free journey retest

The existing publishing and workspace suites passed again with a disposable PostgreSQL instance. The suites ran in separate fixture datasets. They exercised the real restricted database roles, a controlled publishing adapter, ambiguous-write isolation, and desktop/mobile onboarding, scheduling, pause and resume through an isolated identity fixture. The candidate remains on Azure Functions and approved social credentials and deployed trigger evidence remain the live gates.
