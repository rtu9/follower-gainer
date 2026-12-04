export class UpstreamError extends Error {
  readonly status: number | null;
  readonly retriable: boolean;
  constructor(message: string, { status = null, retriable = false }: { status?: number | null; retriable?: boolean } = {}) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
    this.retriable = retriable;
  }
}

// Bound provider-controlled JSON in bytes, including chunked responses.
const MAX_RESPONSE_BYTES = 1024 * 1024;

export function discardUpstreamBody(response: Response): void {
  if (response.body && !response.body.locked)
    void response.body.cancel().catch(() => {});
}

export async function readBoundedText(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  const body = response.body;
  if (!body) return "";
  const reader = body.getReader();
  let complete = false;
  try {
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
      throw new Error("upstream_response_too_large");
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        return text + decoder.decode();
      }
      size += value.byteLength;
      if (size > maxBytes) throw new Error("upstream_response_too_large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function requestJson(
  url: string,
  options: RequestInit,
  { timeoutMs, fetchImpl = fetch, retrySafe = false }: { timeoutMs: number; fetchImpl?: typeof fetch; retrySafe?: boolean }
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response | undefined;
  try {
    response = await fetchImpl(url, { ...options, redirect: "error", signal: controller.signal });
    if (!response.ok) {
      const retriable =
        response.status === 429 || (retrySafe && response.status >= 500);

      throw new UpstreamError("Social platform returned HTTP " + response.status, {
        status: response.status,
        retriable
      });
    }

    const raw = await readBoundedText(response);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  } catch (error) {
    if (error instanceof UpstreamError) throw error;

    if (error instanceof Error && error.name === "AbortError") {
      throw new UpstreamError("Social platform request timed out", {
        retriable: retrySafe
      });
    }

    throw new UpstreamError("Social platform request failed", {
      retriable: retrySafe
    });
  } finally {
    if (response) discardUpstreamBody(response);
    clearTimeout(timer);
  }
}
