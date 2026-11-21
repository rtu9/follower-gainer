import type { Post, PublisherAdapter } from "../types.ts";
import { requestJson, UpstreamError } from "../http-client.ts";

export function createInstagramAdapter(config: { apiBaseUrl: string; graphVersion: string | null; accountId: string | null; accessToken: string | null; requestTimeoutMs: number }, fetchImpl: typeof fetch = fetch): PublisherAdapter {
  const root =
    config.apiBaseUrl.replace(/\/$/, "") +
    "/" +
    encodeURIComponent(String(config.graphVersion)) +
    "/" +
    encodeURIComponent(String(config.accountId));

  return {
    async publish(post: Post) {
      const media = post.media[0];
      const createBody = new URLSearchParams({ image_url: media.url });

      if (post.text) createBody.set("caption", post.text);
      if (media.altText) createBody.set("alt_text", media.altText);

      const container = await requestJson(
        root + "/media",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + config.accessToken,
            "content-type": "application/x-www-form-urlencoded"
          },
          body: createBody.toString()
        },
        { timeoutMs: config.requestTimeoutMs, fetchImpl }
      ) as { id?: unknown } | null;

      if (!container || !container.id) {
        throw new Error("Instagram container response did not contain an id");
      }

      const publishBody = new URLSearchParams({ creation_id: String(container.id) });
      // The media container already exists at this point. Re-running the
      // entire adapter after a 429 could issue another container and publish
      // the same post twice. All publish-step failures require reconciliation.
      let published: { id?: unknown } | null;
      try {
        published = await requestJson(
          root + "/media_publish",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + config.accessToken,
            "content-type": "application/x-www-form-urlencoded"
          },
          body: publishBody.toString()
        },
        { timeoutMs: config.requestTimeoutMs, fetchImpl }
        ) as { id?: unknown } | null;
      } catch (error) {
        if (error instanceof UpstreamError) {
          throw new UpstreamError(
            "Instagram publish outcome requires manual reconciliation",
            { status: error.status, retriable: false },
          );
        }
        throw error;
      }

      if (!published || !published.id) {
        throw new Error("Instagram publish response did not contain an id");
      }

      return {
        platform: "instagram",
        platformPostId: String(published.id),
        dryRun: false
      };
    }
  };
}
