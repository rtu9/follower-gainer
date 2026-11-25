import { createHash } from "node:crypto";
import { validatePost } from "./post.ts";
import { selectTrends, type Trend, type TrendSource } from "./trends.ts";
import type { Platform, Post } from "./types.ts";

export type SyndicationPolicy = Readonly<{ sourceId: string; linkOrigin: string; imageOrigin?: string }>;
export type Destination = Readonly<{ id: string; platform: Platform }>;
export type SyndicationCandidate = Readonly<{ accountId: string; sourceId: string; key: string; post: Post }>;

function approvedOrigin(raw: unknown): string {
  if (typeof raw !== "string") throw Error("invalid_syndication_policy");
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.username || u.password || u.port ||
      u.pathname !== "/" || u.search || u.hash || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ||
      /\.(local|internal|localhost|test|invalid)$/i.test(u.hostname)) throw Error("invalid_syndication_policy");
  return u.origin;
}

/** An operator explicitly approves each feed's headline/link reuse and, separately, any image origin. */
export function parseSyndicationPolicies(raw: string | undefined, sources: readonly TrendSource[]): SyndicationPolicy[] {
  if (!raw) return [];
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries) || entries.length > 8) throw Error();
    const seen = new Set<string>();
    return entries.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw Error();
      const row = entry as Record<string, unknown>;
      if (typeof row.sourceId !== "string" || seen.has(row.sourceId) ||
          !sources.some(s => s.id === row.sourceId) || row.headlineAndLinkReuseApproved !== true ||
          (row.imageOrigin !== undefined && row.imageReuseApproved !== true)) throw Error();
      seen.add(row.sourceId);
      return { sourceId: row.sourceId, linkOrigin: approvedOrigin(row.linkOrigin),
        ...(row.imageOrigin !== undefined ? {imageOrigin: approvedOrigin(row.imageOrigin)} : {}) };
    });
  } catch { throw Error("invalid_syndication_policy"); }
}

/** Bind consent to both source endpoints and approved reuse origins. */
export function syndicationPolicyDigest(sources: readonly TrendSource[], policies: readonly SyndicationPolicy[]): string {
  const rows = policies.map(p => {
    const source = sources.find(s => s.id === p.sourceId);
    if (!source) throw Error("invalid_syndication_policy");
    return {sourceId: p.sourceId, feedUrl: source.url, kind: source.kind,
      region: source.region ?? null, linkOrigin: p.linkOrigin, imageOrigin: p.imageOrigin ?? null};
  }).sort((a,b) => a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function linkAtOrigin(raw: string | undefined, origin: string | undefined): string | null {
  if (!raw || !origin || raw.length > 2048) return null;
  try {
    const u = new URL(raw);
    return u.origin === origin && u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

/** Pure planning only. Never invent media, truncate links, call AI, or contact providers. */
export function planSyndication(trends: readonly Trend[], destinations: readonly Destination[], policies: readonly SyndicationPolicy[], now: number): SyndicationCandidate[] {
  const approved = new Map(policies.map(p => [p.sourceId, p]));
  const eligible = trends.filter(t => linkAtOrigin(t.url, approved.get(t.sourceId)?.linkOrigin));
  const ranked = selectTrends(eligible, {now});
  const result: SyndicationCandidate[] = [];
  const seenAccounts = new Set<string>();
  for (const account of destinations) {
    if (seenAccounts.has(account.id)) continue;
    seenAccounts.add(account.id);
    const limit = account.platform === "x" ? 280 : account.platform === "linkedin" ? 3000 : 2200;
    for (const trend of ranked) {
      const policy = approved.get(trend.sourceId)!;
      const url = linkAtOrigin(trend.url, policy.linkOrigin)!;
      const image = account.platform === "instagram" ? linkAtOrigin(trend.imageUrl, policy.imageOrigin) : null;
      if (account.platform === "instagram" && !image) continue;
      const title = trend.title.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
      const available = limit - url.length - 1;
      if (!title || available < 1) continue;
      // Slice complete code points while measuring the existing validator's UTF-16 limit.
      let excerpt = "";
      for (const char of title) {
        if (excerpt.length + char.length > available) break;
        excerpt += char;
      }
      if (!excerpt.trim()) continue;
      const post = validatePost({platform: account.platform, text: excerpt.trimEnd() + "\n" + url,
        media: image ? [{type: "image", url: image, altText: excerpt}] : [], scheduledAt: null}, now);
      const key = "syndicate:v1:" + createHash("sha256").update(url).digest("hex");
      result.push({accountId: account.id, sourceId: trend.sourceId, key, post});
    }
  }
  return result;
}
