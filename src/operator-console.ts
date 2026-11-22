import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { validatePost, ValidationError } from "./post.ts";
import type { AppConfig, Job, Platform } from "./types.ts";
import type { PublishingStore } from "./store-port.ts";
import { discoverTrends } from "./trends.ts";

type ConsoleConfig = Pick<AppConfig, "serviceApiKey" | "enabledPlatforms" | "publishMode"> & Partial<Pick<AppConfig,"trendSources">>;
const COOKIE = "fg_console_session";
const MAX_FORM_BYTES = 16_384;
const MAX_AGE_MS = 30 * 60_000;
const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;",
  '"': "&quot;", "'": "&#39;",
};
function safe(text: unknown): string {
  return String(text ?? "").replace(/[&<>"']/g, char => HTML_ESCAPES[char] ?? char);
}
function signature(key: string, value: string): string {
  return createHmac("sha256", key).update(value).digest("hex");
}
function cookieSession(key: string) {
  const payload = (Date.now() + MAX_AGE_MS).toString() + ":" +
    randomBytes(18).toString("hex");
  return Buffer.from(payload).toString("base64url") + "." + signature(key, payload);
}
function verifiedSession(req: IncomingMessage, key: string): string | null {
  const cookie = req.headers.cookie?.split(";")
    .map(part => part.trim())
    .find(part => part.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  if (!cookie || cookie.length > 256) return null;
  const pieces = cookie.split(".");
  if (pieces.length !== 2 || !/^[0-9a-f]{64}$/.test(pieces[1]!)) return null;
  const raw = Buffer.from(pieces[0]!, "base64url").toString("utf8");
  const match = /^(\d{13}):([0-9a-f]{36})$/.exec(raw);
  if (!match || Number(match[1]) <= Date.now() ||
      Number(match[1]) > Date.now() + MAX_AGE_MS) return null;
  const expected = Buffer.from(signature(key, raw));
  const actual = Buffer.from(pieces[1]!);
  return actual.length === expected.length && timingSafeEqual(actual, expected)
    ? match[2]! : null;
}
function csrf(key: string, nonce: string, action: string): string {
  return signature(key, "console-csrf:" + nonce + ":" + action);
}
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  const scheme = process.env.APP_ENV === "production" ? "https:" : "http:";
  if (!origin || !host || typeof origin !== "string") return false;
  try { return new URL(origin).origin === scheme + "//" + host; }
  catch { return false; }
}
function respond(res: ServerResponse, status: number, markup: string, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'",
    ...headers,
  });
  res.end(markup);
}
function page(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${safe(title)} · Follower Gainer</title>
  <style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;margin:0}
  main{max-width:1024px;margin:30px auto;padding:0 20px}
  section{background:white;border:1px solid #cbd5e1;border-radius:10px;padding:18px;margin:18px 0}
  label{display:block;margin:10px 0;font-weight:600}input,select,textarea,button{font:inherit;padding:8px}
  input,select,textarea{max-width:100%;border:1px solid #94a3b8;border-radius:5px}
  textarea{width:min(100%,650px);min-height:90px}
  button{background:#172554;color:white;border:0;border-radius:5px;cursor:pointer}
  table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:8px;border-bottom:1px solid #cbd5e1;text-align:left}
  .muted{color:#475569}.error{color:#b91c1c}code{word-break:break-all}</style>
  </head><body><main><header><h1>Follower Gainer</h1><p>Authenticated publishing workspace</p></header>
  ${content}</main></body></html>`;
}
async function form(req: IncomingMessage): Promise<URLSearchParams> {
  if (!(req.headers["content-type"] || "").startsWith("application/x-www-form-urlencoded"))
    throw new Error("invalid_form_type");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_FORM_BYTES) throw new Error("form_too_large");
    chunks.push(Buffer.from(chunk));
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
function redirect(res: ServerResponse) {
  res.writeHead(303, { location: "/console", "cache-control": "no-store" });
  res.end();
}
function errorPage(res: ServerResponse, message: string, status = 400) {
  respond(res, status, page("Cannot complete request",
    `<section><p class="error">${safe(message)}</p><a href="/console">Return to console</a></section>`));
}
export async function handleOperatorConsole(
  req: IncomingMessage, res: ServerResponse, args: {
    config: ConsoleConfig;
    store: PublishingStore;
    worker: { kick(now?: number): Promise<boolean> };
  },
): Promise<boolean> {
  const url = new URL(req.url || "/", "http://localhost");
  if (!url.pathname.startsWith("/console")) return false;
  const { store, worker, config } = args;
  const key = config.serviceApiKey;
  if (!key || key.length < 32) {
    errorPage(res, "The console requires a configured service API key.", 503);
    return true;
  }

  if (req.method === "POST" && !sameOrigin(req)) {
    errorPage(res, "Invalid request origin.", 403);
    return true;
  }

  if (url.pathname === "/console/login" && req.method === "POST") {
    const data = await form(req);
    const candidate = Buffer.from(data.get("apiKey") || "");
    const expected = Buffer.from(key);
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
      errorPage(res, "Invalid operator credentials.", 401);
      return true;
    }
    const secure = process.env.APP_ENV === "production" ? "; Secure" : "";
    res.setHeader("set-cookie", COOKIE + "=" + cookieSession(key) +
      "; Path=/console; HttpOnly; SameSite=Strict; Max-Age=1800" + secure);
    redirect(res);
    return true;
  }

  const nonce = verifiedSession(req, key);
  if (!nonce) {
    respond(res, 401, page("Sign in",
      `<section><h2>Operator sign-in</h2><p>Only authorized service operators can manage publishing.</p>
      <form action="/console/login" method="post">
      <label>Service key <input type="password" name="apiKey" autocomplete="off" required></label>
      <button type="submit">Sign in</button></form></section>`));
    return true;
  }

  if (req.method === "POST") {
    const data = await form(req);
    const action = url.pathname;
    const provided = Buffer.from(data.get("csrf") || "");
    const expected = Buffer.from(csrf(key, nonce, action));
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      errorPage(res, "Your session verification token is invalid.", 403);
      return true;
    }
    if (action === "/console/logout") {
      res.setHeader("set-cookie", COOKIE + "=; Path=/console; HttpOnly; SameSite=Strict; Max-Age=0");
      redirect(res);
      return true;
    }
    if (action === "/console/posts") {
      const requested = data.get("platform");
      const platform = (["x", "instagram", "linkedin"] as string[]).includes(requested || "")
        ? requested as Platform : null;
      if (!platform || !config.enabledPlatforms.includes(platform)) {
        errorPage(res, "Platform is not enabled.", 422);
        return true;
      }
      const text = data.get("text") || "";
      const scheduled = data.get("scheduledAt") || null;
      const imageUrl = data.get("imageUrl")?.trim() || null;
      const media = imageUrl
        ? [{ type: "image" as const, url: imageUrl, altText: data.get("altText") || "Attached image" }]
        : [];
      try {
        const post = validatePost({
          platform, text, media,
          // Omit the scheduling field for immediate posts: validatePost
          // explicitly accepts an ISO string or an absent field, never null.
          ...(scheduled ? { scheduledAt: new Date(scheduled).toISOString() } : {}),
        });
        const keyFromPage = data.get("requestKey") || "";
        if (!/^[0-9a-f-]{36}$/i.test(keyFromPage)) throw new Error("Invalid submission key");
        const result = await store.enqueue(keyFromPage, post);
        if (result.job.scheduledAtMs <= Date.now() + 1000) {
          queueMicrotask(() => worker.kick().catch(() => {}));
        }
        redirect(res);
      } catch (error) {
        errorPage(res, error instanceof ValidationError ? error.message : "Invalid post data.", 422);
      }
      return true;
    }
    if (action === "/console/reconcile") {
      if (data.get("confirmed") !== "yes") {
        errorPage(res, "Remote post verification is required.", 422);
        return true;
      }
      const jobId = data.get("jobId") || "";
      const postId = data.get("postId") || "";
      if (!/^[0-9a-f-]{36}$/i.test(jobId) || !/^[A-Za-z0-9_:-]{3,256}$/.test(postId)) {
        errorPage(res, "Invalid remote post details.", 422);
        return true;
      }
      try {
        const result = await store.reconcilePublished(jobId, postId);
        if (!result) { errorPage(res, "Job was not found.", 404); return true; }
        redirect(res);
      } catch {
        errorPage(res, "Reconciliation requires a failed uncertain job.", 409);
      }
      return true;
    }
    errorPage(res, "Unknown operation.", 404);
    return true;
  }

  if (url.pathname === "/console/trends" && req.method === "GET") {
    const result = await discoverTrends(config.trendSources || []);
    const rows = result.trends.map(t => `<tr><td>${safe(t.title)}</td>
      <td><a href="${safe(t.url)}" rel="noreferrer noopener"
        target="_blank">Source</a></td>
      <td>${safe(t.region)}</td><td>${safe(t.engagement)}</td></tr>`).join("");
    respond(res, 200, page("Trend preview",
      `<section><h2>Read-only trend discovery</h2>
       <p>Fetched ${result.sourcesChecked} configured feeds.
         ${result.errors.length} feeds failed. Source metadata is unverified;
         review licensing, accuracy and suitability before writing posts.</p>
       <table><thead><tr><th>Topic</th><th>Source</th><th>Region</th><th>Engagement signal</th></tr>
       </thead><tbody>${rows || '<tr><td colspan="4">No eligible sources.</td></tr>'}</tbody></table>
       <a href="/console">Return to publishing</a></section>`));
    return true;
  }
  if (url.pathname !== "/console" || req.method !== "GET") {
    errorPage(res, "Page unavailable.", 404);
    return true;
  }
  const [summary, recent] = await Promise.all([
    store.publishingSummary(), store.listRecent(35),
  ]);
  const csrfFields = (action: string) =>
    `<input type="hidden" name="csrf" value="${csrf(key, nonce, action)}">`;
  const options = config.enabledPlatforms.map(platform =>
    `<option value="${safe(platform)}">${safe(platform.toUpperCase())}</option>`).join("");
  const rows = recent.map((job: Job) => {
    const controls = job.status === "failed"
      ? `<form method="post" action="/console/reconcile">
         ${csrfFields("/console/reconcile")}
         <input type="hidden" name="jobId" value="${safe(job.id)}">
         <label>Remote post ID <input name="postId" required maxlength="256"></label>
         <label><input type="checkbox" name="confirmed" value="yes" required>
         I verified this exact post on the social platform</label>
         <button type="submit">Record confirmation</button></form>`
      : "";
    return `<tr><td><code>${safe(job.id)}</code></td><td>${safe(job.post.platform)}</td>
    <td>${safe(job.status)}</td><td>${safe(new Date(job.scheduledAtMs).toLocaleString())}</td>
    <td>${safe(job.result?.platformPostId || "—")}</td><td>${controls}</td></tr>`;
  }).join("");
  respond(res, 200, page("Publishing", `
  <section><h2>Ledger statistics</h2>
  <p>Total: <b>${summary.total}</b>; queued: <b>${summary.byStatus.queued}</b>;
  processing: <b>${summary.byStatus.processing}</b>;
  published: <b>${summary.byStatus.published}</b>; failed: <b>${summary.byStatus.failed}</b></p>
  <p class="muted">These are actual publisher jobs, not invented follower or engagement metrics.</p>
  <p>Mode: <strong>${safe(config.publishMode)}</strong></p></section>
  <section><h2>Research preview</h2>
  <p>Read-only configured trend feeds; all posts still require deliberate
    review and manual queueing.</p>
  <p><a href="/console/trends">View current trend candidates</a></p></section>
  <section><h2>Queue a publishing job</h2>
  <form action="/console/posts" method="post">
    ${csrfFields("/console/posts")}
    <input type="hidden" name="requestKey" value="${randomUUID()}">
    <label>Network <select name="platform">${options}</select></label>
    <label>Post text <textarea name="text" maxlength="3000" required></textarea></label>
    <label>Optional scheduled time (UTC ISO 8601) <input name="scheduledAt" placeholder="2026-12-01T10:00:00Z"></label>
    <label>Instagram public image URL <input name="imageUrl" type="url" placeholder="https://..."></label>
    <label>Image description <input name="altText" maxlength="300"></label>
    <button type="submit">Queue post</button>
  </form></section>
  <section><h2>Latest publishing jobs</h2><table>
  <thead><tr><th>ID</th><th>Network</th><th>Status</th><th>Schedule</th><th>Post ID</th><th>Reconciliation</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="6">No jobs yet.</td></tr>'}</tbody></table></section>
  <form action="/console/logout" method="post">${csrfFields("/console/logout")}<button type="submit">Sign out</button></form>`));
  return true;
}
