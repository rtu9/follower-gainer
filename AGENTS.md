
## User direction: browser, stack and deployment (2026-11-17)

For local work, prefer a browser available to the local agent and hand it to the user when sign-in is required. In cloud use Browserless first; if its token is unavailable, request secure configuration through the available environment interface. Prefer India proxy/locale where supported and verify actual region; never record credentials or session links. Use authorized accounts for the task; user-completed MFA and external approvals may be required.

For web work, evaluate Cloudflare vinext against compatibility and the existing stack; replace Biome with Vite Plus, and use Vercel Eve (https://github.com/vercel/eve) for agentic functionality after verifying compatibility. Do not claim an unperformed migration. For workloads requiring persistent connections or durable runners, target K3s locally and managed Kubernetes in cloud, with Flux CD GitOps for operators, configuration, deployments and secrets; initial cluster creation/access may be manual. Do not introduce Docker daemon, Terraform, Crossplane or Buildkite dependencies. For Azure managed-service parity evaluate Floci AZ with KubeDock on Kubernetes where its Docker-compatible API is required; verify emulator coverage and keep unsupported services explicit. Apply these as future direction, not as evidence that existing infrastructure has migrated.

Follower Gainer direction: prefer a static/serverless web application and Azure timer functions for scheduled work; do not require Kubernetes or always-on containers for this workload. Validate platform and provider capabilities before promising automated follower growth.

Validate changes locally; GitHub Actions quota is exhausted and must not be relied on or triggered for discovery. Push focused commits only after appropriate local validation.

The later deployment decision supersedes the earlier Terraform restriction: use Terraform for Azure deployment for now. Keep Kubernetes/Flux as a future option, and do not silently treat emulation or test fixtures as evidence of a live deployment. Require explicit runtime configuration and keep simulated integrations in tests only.
