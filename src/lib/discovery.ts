import type { AppConfig, Trend, TrendSource } from "./types.ts";
import { fetchReadOnlyJson } from "./http.ts";
type RecordValue = Record<string, unknown>;
function obj(value: unknown): RecordValue { return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {}; }
function str(value: unknown): string { return typeof value === "string" ? value : ""; }
function num(value: unknown): number { const v = Number(value ?? 0); return Number.isFinite(v) && v > 0 ? v : 0; }
function dateIso(value: unknown): string {
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(str(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}
function url(value: unknown): string { try { const result = new URL(str(value)); return result.protocol === "https:" ? result.href : ""; } catch { return ""; } }
export function normalizeTrends(source: TrendSource, payload: unknown): Trend[] {
  const root = obj(payload);
  const raw = source.kind === "hackernews" ? root.hits : Array.isArray(payload) ? payload : (root.items ?? root.posts ?? root.results);
  if (!Array.isArray(raw)) return [];
  return raw.map((value: unknown) => {
    const item = obj(value);
    const link = url(item.url ?? item.link ?? item.permalink);
    const title = str(item.title ?? item.name ?? item.headline).trim();
    const publishedAt = dateIso(item.created_at ?? item.publishedAt ?? item.published_at ?? item.date ?? item.created_at_i);
    const engagement = source.kind === "hackernews" ? num(item.points) + num(item.num_comments) * 2
      : num(item.engagement ?? item.score) + num(item.likes) + num(item.comments) * 2 + num(item.shares) * 3;
    const trend: Trend = {
      id: source.id + ":" + str(item.objectID ?? item.id ?? item.guid ?? link), sourceId: source.id,
      title, text: str(item.text ?? item.body ?? item.story_text ?? title), url: link,
      publishedAt, engagement, region: str(item.region) || source.region || "global"
    };
    const image = url(item.imageUrl ?? item.image_url); if (image) trend.imageUrl = image;
    return trend;
  }).filter((item: Trend) => !!item.title && !!item.publishedAt && !!item.url);
}
export function selectTrends(trends: Trend[], maxAgeHours: number, minEngagement: number, nowMs = Date.now()): Trend[] {
  const seen = new Set<string>();
  return trends.filter((item) => {
    const age = nowMs - Date.parse(item.publishedAt);
    if (age < 0 || age > maxAgeHours * 3600000 || item.engagement < minEngagement) return false;
    const key = item.url.toLowerCase().replace(/\/$/, "");
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).sort((a, b) => b.engagement - a.engagement || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}
export async function discover(config: AppConfig, fetchImpl: typeof fetch = fetch): Promise<{ trends: Trend[]; errors: string[]; sourcesChecked: number }> {
  const trends: Trend[] = []; const errors: string[] = []; const sources = config.sources.slice(0, config.maxSourceRequests);
  for (const source of sources) {
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (source.bearerToken) headers.authorization = "Bearer " + source.bearerToken;
      const body = await fetchReadOnlyJson(source.url, headers, config.requestTimeoutMs, fetchImpl);
      trends.push(...normalizeTrends(source, body));
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? String(error.status) : "unavailable";
      errors.push(source.id + ": " + status);
    }
  }
  return { trends, errors, sourcesChecked: sources.length };
}
