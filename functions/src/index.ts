import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { loadConfig, ConfigError } from "../../src/lib/config.ts";
import { runWorkflow } from "../../src/lib/workflow.ts";

let inFlight = false;
async function execute(context: InvocationContext): Promise<HttpResponseInit> {
  if (inFlight) return { status: 409, jsonBody: { error: "run_in_progress" } };
  inFlight = true;
  try {
    const config = loadConfig(process.env);
    const report = await runWorkflow(config);
    context.log("run_completed", JSON.stringify({
      mode: report.mode, checked: report.sourcesChecked, eligible: report.trendsEligible,
      published: report.results.filter((result) => result.status === "published").length,
      dryRuns: report.results.filter((result) => result.status === "dry-run").length,
      errors: report.sourceErrors.length
    }));
    return { status: 200, jsonBody: report };
  } catch (error) {
    if (error instanceof Error && error.message === "durable_publish_ledger_unconfigured") {
      context.warn("live_publishing_blocked_without_durable_ledger");
      return { status: 503, jsonBody: { error: "live_publishing_unavailable", message: "Durable publication idempotency and reconciliation are not configured" } };
    }
    if (error instanceof ConfigError) {
      // Configuration names are safe, but never print credential values.
      context.warn("invalid_configuration", error.message);
      return { status: 422, jsonBody: { error: "invalid_configuration", message: error.message } };
    }
    context.error("run_failed");
    return { status: 500, jsonBody: { error: "internal_error" } };
  } finally {
    inFlight = false;
  }
}

app.http("run", {
  methods: ["POST"],
  authLevel: "function",
  handler: async (_request: HttpRequest, context: InvocationContext) => execute(context)
});

app.timer("scheduledRun", {
  schedule: "%RUN_SCHEDULE%",
  useMonitor: true,
  handler: async (_timer, context: InvocationContext) => {
    const response = await execute(context);
    if (response.status !== 200 && response.status !== 409) context.warn("scheduled_run_failed", response.status);
  }
});
