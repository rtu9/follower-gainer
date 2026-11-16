# Security boundary

- The Next.js app is a static export. It never receives account tokens or a service API key.
- Put account OAuth/access tokens only in Azure Function App environment settings, not NEXT_PUBLIC variables, Terraform variables, the repository, or workflow logs.
- The HTTP function is protected with Azure Functions authLevel=function. Do not make it anonymous or expose its key in the browser.
- Never store third-party usernames/passwords; use permission-scoped tokens. Revoke lost credentials.
- Third-party content may be subject to license or platform restrictions. Publish summaries and source links; verify permissions for any media.
- The default mode is dry-run. Live publishing additionally requires ENABLE_LIVE_POSTING=true.
- LLM fail-open means prompt rules will NOT be enforced when the model is unavailable or rate-limited. Enable live mode only when this is acceptable.
- Stateless executions cannot guarantee deduplication across invocations, detect prior posts, or provide durable follower analytics.
- Azure Functions timer requires a storage account, even though no application database is used. Azure costs and eligibility depend on the subscription.
- Review platform policies before enabling automated writes. Do not use browser automation to bypass platform access controls.
