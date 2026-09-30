import { requestJson } from "../http-client.js";

export function createInstagramAdapter(config, fetchImpl = fetch) {
  const root =
    config.apiBaseUrl.replace(/\/$/, "") +
    "/" +
    encodeURIComponent(config.graphVersion) +
    "/" +
    encodeURIComponent(config.accountId);

  return {
    async publish(post) {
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
      );

      if (!container || !container.id) {
        throw new Error("Instagram container response did not contain an id");
      }

      const publishBody = new URLSearchParams({ creation_id: String(container.id) });
      const published = await requestJson(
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
      );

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
