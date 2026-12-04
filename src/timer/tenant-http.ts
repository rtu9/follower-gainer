import type { HttpRequest, HttpResponseInit } from "@azure/functions";
import pg from "pg";
import { tenantPostgresOptions } from "../postgres-options.ts";
import { createTenantRouter, type TenantRequest, type TenantResponse } from "../tenant-api.ts";
import { parseTrendSources } from "../trends.ts";
import { parseSyndicationPolicies, syndicationPolicyDigest } from "../syndication.ts";

type Router = ReturnType<typeof createTenantRouter>;

export async function handleAzureTenantRequest(request: HttpRequest, router: Router) {
  const url = new URL(request.url);
  const adapted: TenantRequest = {
    method: request.method,
    url: url.pathname + url.search,
    headers: {
      cookie: request.headers.get("cookie") ?? undefined,
      origin: request.headers.get("origin") ?? undefined,
      "content-type": request.headers.get("content-type") ?? undefined,
      "idempotency-key": request.headers.get("idempotency-key") ?? undefined,
    },
    async *[Symbol.asyncIterator]() {
      const reader = request.body?.getReader();
      if (!reader) return;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
  };
  let response: HttpResponseInit = {};
  const writer: TenantResponse = {
    writeHead(status, headers) {
      response = {
        status,
        headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, String(value)])),
      };
    },
    end(body) { response.body = body; },
  };
  if (await router(adapted, writer)) return response;
  return { status: 404, jsonBody: { error: "not_found" } };
}

let activeRouter: Router | undefined;
export async function tenantAzureHttp(request: HttpRequest): Promise<HttpResponseInit> {
  try {
    if (!activeRouter) {
      const env = process.env;
      const { DATABASE_URL, BETTER_AUTH_SERVER_ORIGIN, PUBLIC_ORIGIN, ACCOUNT_ENCRYPTION_KEY } = env;
      if (env.APP_ENV !== "production" || env.TENANT_PUBLISHING_ONLY !== "true" ||
          !DATABASE_URL || !BETTER_AUTH_SERVER_ORIGIN || !PUBLIC_ORIGIN)
        throw new Error("tenant_http_unconfigured");
      const sources = parseTrendSources(env.TREND_SOURCES_JSON);
      const policies = parseSyndicationPolicies(env.SYNDICATION_POLICIES_JSON, sources);
      const pool = new pg.Pool(tenantPostgresOptions(DATABASE_URL));
      try {
        activeRouter = createTenantRouter({
          pool, authOrigin: BETTER_AUTH_SERVER_ORIGIN, publicOrigin: PUBLIC_ORIGIN,
          signInPath: env.BETTER_AUTH_SIGN_IN_PATH || undefined,
          syndication: { policies, digest: syndicationPolicyDigest(sources, policies) },
          ...(ACCOUNT_ENCRYPTION_KEY ? {
            oauth: {
              tokenKey: ACCOUNT_ENCRYPTION_KEY,
              settings: {
                publicOrigin: PUBLIC_ORIGIN,
                xClientId: env.X_OAUTH_CLIENT_ID,
                xClientSecret: env.X_OAUTH_CLIENT_SECRET,
                linkedinClientId: env.LINKEDIN_OAUTH_CLIENT_ID,
                linkedinClientSecret: env.LINKEDIN_OAUTH_CLIENT_SECRET,
                metaClientId: env.META_OAUTH_CLIENT_ID,
                metaClientSecret: env.META_OAUTH_CLIENT_SECRET,
                metaVersion: env.META_GRAPH_VERSION,
              },
            },
          } : {}),
        });
      } catch (error) {
        await pool.end();
        throw error;
      }
    }
    return await handleAzureTenantRequest(request, activeRouter);
  } catch {
    return {
      status: 503,
      headers: { "cache-control": "no-store" },
      jsonBody: { error: "tenant_runtime_unavailable" },
    };
  }
}
