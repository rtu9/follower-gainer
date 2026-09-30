export class UpstreamError extends Error {
  constructor(message, { status = null, retriable = false } = {}) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
    this.retriable = retriable;
  }
}

export async function requestJson(
  url,
  options,
  { timeoutMs, fetchImpl = fetch, retrySafe = false }
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, { ...options, signal: controller.signal });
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

    if (error && error.name === "AbortError") {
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
