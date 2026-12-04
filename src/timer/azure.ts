import { app } from "@azure/functions";
import { runScheduledSyndication, runTenantPublishingTick } from "./tenant-tick.ts";
import { tenantAzureHttp } from "./tenant-http.ts";

app.timer("tenantPublishingTick", {
  schedule: "%TENANT_TIMER_SCHEDULE%",
  useMonitor: true,
  runOnStartup: false,
  handler: async (_timer, context) => {
    try {
      context.log("tenant_publishing_tick", await runTenantPublishingTick());
    } catch {
      // Report a failed execution without including provider or database errors.
      throw new Error("tenant_publishing_tick_failed");
    }
  },
});

app.timer("tenantSyndicationTick", {
  schedule: "%TENANT_TIMER_SCHEDULE%",
  useMonitor: true,
  runOnStartup: false,
  handler: async (_timer, context) => {
    try {
      context.log("tenant_syndication_tick", await runScheduledSyndication());
    } catch {
      throw new Error("tenant_syndication_tick_failed");
    }
  },
});

app.setup({ enableHttpStream: true });
for (const [name, route] of [
  ["workspace", "workspace"],
  ["workspaceAction", "workspace/{*action}"],
  ["tenantApi", "v1/me/{*resource}"],
  ["socialOAuthCallback", "oauth/{provider}/callback"],
] as const) {
  app.http(name, {
    route, methods: ["GET", "POST"], authLevel: "anonymous", handler: tenantAzureHttp,
  });
}
