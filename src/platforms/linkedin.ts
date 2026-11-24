import type { Post, PublisherAdapter } from "../types.ts";
import { UpstreamError, discardUpstreamBody } from "../http-client.ts";

export function createLinkedInAdapter(
  config: {
    apiBaseUrl: string;
    apiVersion: string | null;
    authorUrn: string | null;
    accessToken: string | null;
    requestTimeoutMs: number;
  },
  fetchImpl: typeof fetch = fetch,
): PublisherAdapter {
  return {
    async publish(post: Post) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
      let response: Response | undefined;
      try {
        // LinkedIn text posts return the new URN in X-RestLi-Id, often with
        // an empty body. Do not use requestJson() which discards headers.
        response = await fetchImpl(config.apiBaseUrl.replace(/\/$/, "") + "/rest/posts", {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: "Bearer " + config.accessToken,
            "content-type": "application/json",
            "x-restli-protocol-version": "2.0.0",
            "linkedin-version": String(config.apiVersion),
          },
          body: JSON.stringify({
            author: config.authorUrn,
            commentary: post.text,
            visibility: "PUBLIC",
            distribution: {
              feedDistribution: "MAIN_FEED",
              targetEntities: [],
              thirdPartyDistributionChannels: [],
            },
            lifecycleState: "PUBLISHED",
            isReshareDisabledByAuthor: false,
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          // No documented cross-request write-idempotency key: even HTTP
          // errors may require reconciliation before another publish attempt.
          throw new UpstreamError("LinkedIn publish requires reconciliation", {
            status: response.status,
            retriable: false,
          });
        }
        const id = response.headers.get("x-restli-id");
        if (!id || !/^urn:li:(share|ugcPost):[A-Za-z0-9_-]+$/.test(id)) {
          throw new UpstreamError("LinkedIn post response missing a confirmed id", {
            status: response.status,
            retriable: false,
          });
        }
        return { platform: "linkedin", platformPostId: id, dryRun: false };
      } catch (error) {
        if (error instanceof UpstreamError) throw error;
        // A timeout/reset can occur after LinkedIn accepted the write.
        throw new UpstreamError("LinkedIn publish outcome requires reconciliation", {
          retriable: false,
        });
      } finally {
        if (response) discardUpstreamBody(response);
        clearTimeout(timer);
      }
    },
  };
}
