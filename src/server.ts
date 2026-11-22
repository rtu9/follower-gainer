import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppConfig, Job } from "./types.ts";
import type { PublishingStore } from "./store-port.ts";

import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { validatePost, ValidationError } from "./post.ts";
import { handleOperatorConsole } from "./operator-console.ts";
import type { createTenantRouter } from "./tenant-api.ts";
import { discoverTrends } from "./trends.ts";
import { IdempotencyConflictError, ReconciliationConflictError } from "./store.ts";

const MAX_BODY_BYTES = 256 * 1024;

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers
  });
  res.end(payload);
}

function authorized(req: IncomingMessage, apiKey: string | null): boolean {
  if (!apiKey) return true;

  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return false;

  const candidate = Buffer.from(header.slice(7));
  const expected = Buffer.from(apiKey);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Request body is too large"), { status: 413 });
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) return {};

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON"), { status: 400 });
  }
}

function publicJob(job: Job) {
  return {
    id: job.id,
    status: job.status,
    platform: job.post.platform,
    scheduledAt: new Date(job.scheduledAtMs).toISOString(),
    attemptCount: job.attemptCount,
    result: job.result,
    error: job.status === "failed" ? job.lastError : null,
    createdAt: new Date(job.createdAtMs).toISOString(),
    updatedAt: new Date(job.updatedAtMs).toISOString()
  };
}

export function createHttpServer({ config, store, worker, tenantRoute }: { config: Pick<AppConfig, "publishMode" | "enabledPlatforms" | "serviceApiKey"> & Partial<Pick<AppConfig,"trendSources"|"tenantOnly">>; store: PublishingStore; worker: { kick(now?: number): Promise<boolean> }; tenantRoute?: ReturnType<typeof createTenantRouter> | undefined }) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/healthz") {
        return json(res, 200, { status: "ok" });
      }

      if (req.method === "GET" && url.pathname === "/readyz") {
        const ready = await store.ping();
        return json(res, ready ? 200 : 503, {
          status: ready ? "ready" : "not_ready",
          mode: config.publishMode
        });
      }

      if (req.method==="GET" && url.pathname==="/" && config.tenantOnly){
        res.writeHead(302,{location:"/workspace","cache-control":"no-store"});
        res.end();return;
      }
      if (url.pathname.startsWith("/v1/me") || url.pathname.startsWith("/workspace") ||
          /^\/oauth\/(x|linkedin|instagram)\/callback$/.test(url.pathname)) {
        if (!tenantRoute) return json(res, 503, { error: "tenant_services_not_configured" });
        await tenantRoute(req, res);
        return;
      }

      // Prevent a missing global SERVICE_API_KEY from accidentally opening
      // the legacy job API and operator console to tenant users.
      if (config.tenantOnly) {
        return json(res, 404, { error: "not_found" });
      }
      if (url.pathname.startsWith("/console")) {
        await handleOperatorConsole(req, res, { config, store, worker });
        return;
      }

      if (!authorized(req, config.serviceApiKey)) {
        return json(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      }


      if (req.method === "GET" && url.pathname === "/v1/trends") {
        // Service-key authenticated read-only feed. No generated post or
        // apparent engagement metric is ever published automatically.
        const result = await discoverTrends(config.trendSources || []);
        return json(res, 200, result);
      }

      if (req.method === "GET" && url.pathname === "/v1/posts/summary") {
        return json(res, 200, await store.publishingSummary());
      }

      if (req.method === "GET" && url.pathname === "/v1/posts") {
        const rawLimit = url.searchParams.get("limit") || "20";
        if (!/^[1-9][0-9]{0,2}$/.test(rawLimit) ||
            Number(rawLimit) > 100) {
          return json(res, 400, { error: "invalid_limit" });
        }
        const rawStatus = url.searchParams.get("status");
        if (rawStatus &&
            !["queued", "processing", "published", "failed"].includes(rawStatus)) {
          return json(res, 400, { error: "invalid_status" });
        }
        return json(res, 200, {
          items: (await store.listRecent(Number(rawLimit), rawStatus as Job["status"] | undefined))
            .map(publicJob)
        });
      }

      const reconciliation = req.method === "POST" &&
        url.pathname.match(/^\/v1\/posts\/([0-9a-f-]+)\/reconcile$/i);
      if (reconciliation) {
        const data = await readJson(req);
        if (!data || typeof data !== "object" || Array.isArray(data)) {
          return json(res, 400, { error: "invalid_reconciliation" });
        }
        const body = data as Record<string, unknown>;
        // Caller is an authenticated operator explicitly attesting remote
        // publication, not a request to retry uncertain social writes.
        if (body.confirmed !== true ||
            typeof body.platformPostId !== "string" ||
            !/^[A-Za-z0-9_:-]{3,256}$/.test(body.platformPostId)) {
          return json(res, 422, { error: "reconciliation_confirmation_required" });
        }
        const job = await store.reconcilePublished(reconciliation[1]!, body.platformPostId);
        if (!job) return json(res, 404, { error: "not_found" });
        return json(res, 200, publicJob(job));
      }

      if (req.method === "POST" && url.pathname === "/v1/posts") {
        const idempotencyKey = req.headers["idempotency-key"];
        if (
          typeof idempotencyKey !== "string" ||
          idempotencyKey.length < 8 ||
          idempotencyKey.length > 128
        ) {
          return json(res, 400, {
            error: "invalid_idempotency_key",
            message: "Idempotency-Key must be between 8 and 128 characters"
          });
        }

        const body = await readJson(req);
        const post = validatePost(body);

        if (!config.enabledPlatforms.includes(post.platform)) {
          return json(res, 422, {
            error: "platform_disabled",
            message: "The requested platform is not enabled"
          });
        }

        const { job, created } = await store.enqueue(idempotencyKey, post);

        if (job.scheduledAtMs <= Date.now() + 1000) {
          queueMicrotask(() => worker.kick().catch(() => {}));
        }

        return json(res, created ? 202 : 200, publicJob(job), {
          location: "/v1/posts/" + job.id
        });
      }

      const match =
        req.method === "GET" &&
        url.pathname.match(/^\/v1\/posts\/([0-9a-f-]+)$/i);

      if (match) {
        const job = await store.getById(match[1]!);
        if (!job) return json(res, 404, { error: "not_found" });
        return json(res, 200, publicJob(job));
      }

      return json(res, 404, { error: "not_found" });
    } catch (error) {
      if (error instanceof ValidationError) {
        return json(res, 422, {
          error: "invalid_post",
          message: error.message
        });
      }

      if (error instanceof ReconciliationConflictError) {
        return json(res, 409, { error: "reconciliation_conflict" });
      }

      if (error instanceof IdempotencyConflictError) {
        return json(res, 409, {
          error: "idempotency_conflict",
          message: error.message
        });
      }

      if (error instanceof Error && "status" in error && typeof error.status === "number" && Number.isInteger(error.status)) {
        return json(res, error.status, {
          error: "bad_request",
          message: error.message
        });
      }

      console.error("request_failed");
      return json(res, 500, { error: "internal_error" });
    }
  });
}
