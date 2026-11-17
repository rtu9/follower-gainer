# Follower Gainer — stateless Azure edition

A TypeScript/React social publishing experiment. Next.js static export runs on **Azure Static Web Apps Free**, and a **separate Azure Functions** app offers a protected manual endpoint and an optional UTC timer. There is no application database, Redis, queue, VPS, or persistent history.

## What works

- Discover content from all configured feeds, across all available regions with **no regional exclusion**. The default example is the global Hacker News Algolia JSON endpoint. This **does not** mean complete coverage of every country or social platform; add authorized feeds to expand coverage.
- Normalize, deduplicate *within an execution*, filter by age (default 168 hours), rank by engagement.
- Post source-linked summaries using authorized APIs on X (text), LinkedIn (text), and Instagram (one remotely accessible HTTPS image + caption).
- Configure multiple accounts and API tokens as Azure Function App environment variables, never in the static dashboard.
- Optional provider-agnostic LiteLLM-compatible chat/completions endpoint for review, rewrite, and discard. LLM 429/error falls back to unmodified source-linked text. AI prompts cannot be guaranteed to be enforced during fallback.
- Rate-aware bounded GET retries; stop writes on publishing 429 and do not automatically repeat ambiguous write failures.
- Per-account/per-run caps, minimum spacing, dry-run by default.
- A typed VideoProvider interface for future video integrations; LiteLLM text routing alone does not generate videos.
- Native TypeScript tests, Next.js build, Azure Functions TypeScript build, Terraform and GitHub Actions. Source links are retained even after optional LLM rewriting.

## Local validation

Install Node.js 22+ and npm. Run:

1. npm install
2. npm install --prefix functions
3. npm run validate
4. npm run dev (static Next.js UI)

To run an Azure Function locally, compile with npm run build:functions and use Azure Functions Core Tools with a local Azure Storage emulator.

## Configuration

Copy .env.example as a reference only. Set all live values through **Azure Function App settings**, not Git source or any NEXT_PUBLIC environment variable.

- PUBLISH_MODE: dry-run or live; live additionally needs ENABLE_LIVE_POSTING=true.
- SOCIAL_ACCOUNTS_JSON: array of accounts with unique id, platform (x / linkedin / instagram), accessToken, optional enabled. LinkedIn requires authorUrn (person/organization URN); Instagram requires instagramAccountId.
- TREND_SOURCES_JSON: JSON array of source definitions with id, kind, url, optional region and bearerToken. kind=hackernews expects Algolia hits, kind=json accepts an array or an object containing items, results, or posts. Items need id/title/url/publishedAt and optionally score, likes, comments, shares, imageUrl and region. Only HTTPS URLs are accepted. Add regional feeds without excluding any region.
- TREND_MAX_AGE_HOURS (168), MIN_ENGAGEMENT (1), POSTS_PER_ACCOUNT (1), MAX_POSTS_PER_RUN (5), MAX_SOURCE_REQUESTS (12), REQUEST_TIMEOUT_MS (8000), MIN_PUBLISH_INTERVAL_MS (1000).
- LINKEDIN_VERSION must be a supported YYYYMM LinkedIn API version; META_GRAPH_VERSION must be a supported vXX.X version.
- Optional LLM_ENABLED=true plus LLM_API_BASE_URL (including API prefix, e.g. /v1), LLM_API_KEY, LLM_MODEL and LLM_PROMPT. The endpoint is OpenAI chat/completions compatible; LiteLLM can proxy supported providers such as Gemini. LiteLLM gateway hosting is external to this TypeScript-only project.
- RUN_SCHEDULE: Azure Functions six-field UTC NCRONTAB, default every six hours.

## Deploy entirely to Azure with Terraform

1. Sign in through Azure CLI; select an appropriate subscription and set ARM_SUBSCRIPTION_ID for AzureRM v4.
2. Run terraform init, terraform plan and terraform apply from infra/. Customize infra/terraform.tfvars locally; it is gitignored. The resources include SWA Free and, if create_scheduler=true, an Azure Consumption Function App, Y1 plan, and its **required host Azure Storage**.
3. Obtain Terraform outputs. Set actual service credentials with the Azure Portal or az functionapp config appsettings set, *after* provisioning. Terraform ignores later Function App settings changes to avoid overwriting credentials.
4. Set GitHub Actions secret AZURE_STATIC_WEB_APPS_API_TOKEN from Azure SWA deployment tokens. For Function deployment, configure AZURE_FUNCTIONAPP_PUBLISH_PROFILE and variable AZURE_FUNCTION_APP_NAME.
5. Manually run the Deploy Azure workflow. Terraform creates infrastructure; GitHub Actions publishes code.
6. First test in dry-run mode. POST to the function app manual endpoint at https://YOUR-FUNCTION.azurewebsites.net/api/run with header x-functions-key containing the Azure Functions key. Never place the key in the static dashboard.

**Important Azure constraint:** Azure SWA Free cannot link a separate bring-your-own Functions backend, so the Next.js UI is deliberately static. Timer triggers require a *separate* Azure Functions resource and a host storage account. Azure Functions' monthly free execution grant does **not** mean that a no-billing Azure subscription is entitled to provision Functions; storage is billed separately where applicable. If your subscription prohibits these resources, use create_scheduler=false to deploy only SWA Free. There is no guaranteed Azure-only timer in that case.

## Limits by design

- Stateless runs cannot guarantee cross-run deduplication, exactly-once publishing, follower analytics, or scheduling beyond the configured timer.
- Neither social discovery nor publishing APIs are universally free. The built-in Hacker News example does not constitute worldwide social-media trend coverage.
- We do not include headless browser account-login automation to bypass platform access controls.
- Video generation is a future adapter. Rights-cleared assets, consent and conspicuous synthetic-content disclosure are necessary for AI-influencer use.
- No live deployment or account posting can be validated without the Azure subscription, deployment secrets and authorized account tokens.

See SECURITY.md for details.

## One-command CLI deployment

After installing Node dependencies, Azure CLI, Terraform, Azure Functions Core Tools and logging in with az login, run **npm run deploy:azure**. This TypeScript script runs Terraform init/apply (with your normal Terraform approval), validates/builds the project, deploys the SWA static export with the Azure deployment token read from Azure CLI, and publishes the Function App if provisioned. It never prints or stores a deployment token, and it does not configure social credentials. Terraform variables can be supplied using a local infra/terraform.tfvars file.

## Engineering owner safety amendment — 2026-11-17 (supersedes historical claims above)

**This feature branch is not production-ready and PR #4 must not be merged as-is.** Its stateless Azure design conflicts with the newer `master` decisions requiring explicit publishing mode, genuine per-run idempotency and reconciliation after ambiguous social writes. The historical README above describes the initial experiment; the following is now authoritative:

- `PUBLISH_MODE`, all fetch/spacing/limit settings, feed sources, and the AI review flag must be configured explicitly. `dry-run` requires `APP_ENV=test`; no dry-run is a publicly deployable production mode.
- The optional LLM reviewer now **fails closed** (discards) on malformed responses, 429, timeout or provider failure. No automatic unreviewed fallback write is allowed.
- A real publishing response lacking a provider receipt, or a transport/5xx error, is **uncertain** and must be reconciled manually or through a provider-approved reconciliation API; the run stops other account writes rather than blindly trying again. The adapter does not simulate a provider post ID in dry-run mode.
- `runWorkflow` in `live` requires an explicitly injected `publishOnce` callback backed by a durable per-account/source PostgreSQL reservation, idempotency and reconciliation implementation. **The deployed Azure Function has no such callback**, so it refuses live execution with HTTP 503. This is intentionally incomplete coding, not an operational live workflow.
- The static page no longer shows invented trend/follower activity. It is a responsive setup/limitations view; it is **not a connected Better Auth account manager**. No public provider credential input, live schedule editor, or falsely successful publication is exposed.
- The timer now requires configured `RUN_SCHEDULE` via the Azure Functions app setting. A literal schedule, GitHub Actions run, or a healthy Static Web Apps page proves neither scheduled execution nor provider approval.
- The live release requires actual Better Auth user onboarding, server-side provider permissions, tenant database schema and audit/ledger/outbox, Azure Functions timer and host storage eligibility, approved provider accounts, backup/restore, rate/budget caps, security checks and authenticated dashboard status. Keep the Azure Static Web App and any earlier deployment unchanged.
- The branch has **not been locally installed, typechecked, built, or tested in this ChatGPT environment** because private repository source is available only through the GitHub connector, without an authenticated local checkout/network registry. New isolated regression tests were added but not executed. Run `npm install`, `npm run typecheck`, `npm test`, `npm run build`, `npm run build:functions`, provider-controlled and Azure checks on a real private checkout. No GitHub Actions.
- Cloudflare vinext remains only an evaluation for the static Next.js stack; Vite+ replacing Biome needs a compatible dependency install/build (the PR still declares Biome). Eve is not required for baseline approved publishing and must not be turned on for unauthenticated stateless work.

Do not force-merge this diverged branch over the newer `master` commits `a075862`, `36734fa` and `6aaab5f`. Reconcile both histories with focused local checks before merging. Do not claim follower growth, a real social write, production deployment or provider acceptance without receipts.
