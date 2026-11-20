import type { Post, PublisherAdapter } from "../types.ts";
import { requestJson } from "../http-client.ts";

export function createXAdapter(config: { apiBaseUrl: string; accessToken: string | null; requestTimeoutMs: number }, fetchImpl: typeof fetch = fetch): PublisherAdapter {
  return {
    async publish(post: Post) {
      const data = await requestJson(
        config.apiBaseUrl.replace(/\/$/, "") + "/2/tweets",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + config.accessToken,
            "content-type": "application/json"
          },
          body: JSON.stringify({ text: post.text })
        },
        { timeoutMs: config.requestTimeoutMs, fetchImpl }
      ) as { data?: { id?: unknown } } | null;

      const id = data && data.data && data.data.id;
      if (!id) throw new Error("X response did not contain a post id");
      return { platform: "x", platformPostId: String(id), dryRun: false };
    }
  };
}
