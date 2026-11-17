import { HttpError, fetchResponse } from "./http.ts";
import type { LlmSettings, Trend } from "./types.ts";
export type ReviewResult = { action: "publish" | "discard"; text: string; reason?: string };
export async function reviewTrend(trend: Trend, originalText: string, llm: LlmSettings | undefined, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<ReviewResult> {
  if (!llm) return { action: "publish", text: originalText, reason: "llm_disabled" };
  try {
    const response = await fetchResponse(llm.baseUrl.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + llm.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        model: llm.model, temperature: 0,
        messages: [
          { role: "system", content: llm.prompt + "\nReply ONLY with JSON containing action ('publish' or 'discard') and text. Do not invent facts or remove source attribution." },
          { role: "user", content: JSON.stringify({ title: trend.title, text: originalText, sourceUrl: trend.url, region: trend.region }) }
        ]
      })
    }, timeoutMs, fetchImpl);
    const body = response.body as { choices?: { message?: { content?: string } }[] } | null;
    const content = body?.choices?.[0]?.message?.content;
    if (!content) throw new Error("empty llm response");
    const parsed = JSON.parse(content) as { action?: string; text?: string };
    if (parsed.action === "discard") return { action: "discard", text: "", reason: "llm_discarded" };
    if (parsed.action !== "publish" || typeof parsed.text !== "string" || !parsed.text.trim()) throw new Error("invalid llm result");
    // Always append a source link if the model omitted it.
    const text = parsed.text.includes(trend.url) ? parsed.text.trim() : parsed.text.trim() + "\n\nSource: " + trend.url;
    return { action: "publish", text };
  } catch (error) {
    // An enabled reviewer is an approval gate. A timeout, 429 or invalid
    // result must never silently turn into a live public post.
    return { action: "discard", text: "", reason: error instanceof HttpError && error.status === 429 ? "llm_rate_limited" : "llm_unavailable" };
  }
}
