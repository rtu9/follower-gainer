import { fetchResponse, HttpError } from "./http.ts";
import type { AppConfig, Platform, SocialAccount, Trend } from "./types.ts";
export interface PlatformWriteResult { status: "published" | "skipped" | "rate-limited" | "failed" | "uncertain"; postId?: string; reason?: string }
export function formatPost(trend: Trend, platform: Platform): string {
  // Attribute externally sourced information rather than publishing uncredited verbatim posts.
  const max = platform === "x" ? 280 : platform === "instagram" ? 2200 : 3000;
  const suffix = "\n\nSource: " + trend.url;
  const limit = Math.max(0, max - suffix.length);
  if (limit === 0) return trend.url.slice(0, max);
  const title = trend.title.length > limit ? trend.title.slice(0, Math.max(0, limit - 1)) + "…" : trend.title;
  return title + suffix;
}
function failure(error: unknown): PlatformWriteResult {
  if (error instanceof HttpError) {
    if (error.status === 429) return { status: "rate-limited", reason: "platform_rate_limited" };
    if (error.status >= 500) return { status: "uncertain", reason: "platform_write_status_unknown" };
    return { status: "failed", reason: "platform_request_rejected" };
  }
  return { status: "uncertain", reason: "transport_write_status_unknown" };
}
export async function publishPost(account: SocialAccount, trend: Trend, text: string, config: AppConfig, fetchImpl: typeof fetch = fetch): Promise<PlatformWriteResult> {
  if (config.mode === "dry-run") return { status: "skipped", reason: "dry_run_not_dispatched" };
  if (!account.accessToken) return { status: "failed", reason: "missing_access_token" };
  try {
    if (account.platform === "x") {
      const response = await fetchResponse("https://api.x.com/2/tweets", {
        method: "POST", headers: { authorization: "Bearer " + account.accessToken, "content-type": "application/json" },
        body: JSON.stringify({ text: text.slice(0, 280) })
      }, config.requestTimeoutMs, fetchImpl);
      const payload = response.body as { data?: { id?: string } } | null;
      return payload?.data?.id ? { status: "published", postId: String(payload.data.id) } : { status: "uncertain", reason: "missing_provider_receipt" };
    }
    if (account.platform === "linkedin") {
      const response = await fetchResponse("https://api.linkedin.com/rest/posts", {
        method: "POST", headers: {
          authorization: "Bearer " + account.accessToken, "content-type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0", "Linkedin-Version": config.linkedinVersion || ""
        },
        body: JSON.stringify({
          author: account.authorUrn, commentary: text.slice(0, 3000), visibility: "PUBLIC",
          distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
          lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false
        })
      }, config.requestTimeoutMs, fetchImpl);
      const id = response.headers.get("x-restli-id");
      return id ? { status: "published", postId: id } : { status: "uncertain", reason: "missing_provider_receipt" };
    }
    if (!trend.imageUrl) return { status: "skipped", reason: "instagram_requires_public_https_image" };
    const endpoint = "https://graph.facebook.com/" + encodeURIComponent(config.graphVersion || "") + "/" + encodeURIComponent(account.instagramAccountId || "");
    const created = await fetchResponse(endpoint + "/media", {
      method: "POST",
      headers: { authorization: "Bearer " + account.accessToken, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ image_url: trend.imageUrl, caption: text.slice(0, 2200) }).toString()
    }, config.requestTimeoutMs, fetchImpl);
    const container = created.body as { id?: string } | null;
    if (!container?.id) return { status: "uncertain", reason: "missing_container_receipt" };
    const published = await fetchResponse(endpoint + "/media_publish", {
      method: "POST",
      headers: { authorization: "Bearer " + account.accessToken, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ creation_id: container.id }).toString()
    }, config.requestTimeoutMs, fetchImpl);
    const payload = published.body as { id?: string } | null;
    return payload?.id ? { status: "published", postId: payload.id } : { status: "uncertain", reason: "missing_provider_receipt" };
  } catch (error) { return failure(error); }
}
