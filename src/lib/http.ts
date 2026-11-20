export class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number;

  constructor(status: number, retryAfterMs = 0) {
    super("Upstream HTTP " + status);
    this.name = "HttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}
export function retryAfterMs(headers: Headers, nowMs = Date.now()): number {
  const value = headers.get("retry-after"); if (!value) return 0;
  const seconds = Number(value); if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 3600000);
  const date = Date.parse(value); return Number.isFinite(date) ? Math.min(Math.max(0, date - nowMs), 3600000) : 0;
}
export async function fetchResponse(url: string, init: RequestInit, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<{ status: number; headers: Headers; body: unknown }> {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await response.text(); let body: unknown = null;
    if (text) { try { body = JSON.parse(text); } catch { body = null; } }
    if (!response.ok) throw new HttpError(response.status, retryAfterMs(response.headers));
    return { status: response.status, headers: response.headers, body };
  } finally { clearTimeout(timer); }
}
export async function fetchReadOnlyJson(url: string, headers: Record<string, string>, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  try { return (await fetchResponse(url, { method: "GET", headers }, timeoutMs, fetchImpl)).body; }
  catch (error) {
    if (!(error instanceof HttpError) || ![429, 500, 502, 503, 504].includes(error.status) || error.retryAfterMs > 2000) throw error;
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(250, error.retryAfterMs)));
    return (await fetchResponse(url, { method: "GET", headers }, timeoutMs, fetchImpl)).body;
  }
}
