import { requestJson } from "../http-client.js";

export function createXAdapter(config, fetchImpl = fetch) {
  return {
    async publish(post) {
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
      );

      const id = data && data.data && data.data.id;
      if (!id) throw new Error("X response did not contain a post id");
      return { platform: "x", platformPostId: String(id), dryRun: false };
    }
  };
}
