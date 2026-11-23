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

export async function requestJson(
  url: string,
  options: RequestInit,
  { timeoutMs, fetchImpl = fetch, retrySafe = false }: { timeoutMs: number; fetchImpl?: typeof fetch; retrySafe?: boolean }
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, { ...options, redirect: "error", signal: controller.signal });
    const raw = await response.text();
    let data = null;

    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      const retriable =
        response.status === 429 || (retrySafe && response.status >= 500);

      throw new UpstreamError("Social platform returned HTTP " + response.status, {
        status: response.status,
        retriable
      });
    }

    return data;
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
    clearTimeout(timer);
  }
}
