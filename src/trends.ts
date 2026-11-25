import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import { lookup } from "node:dns/promises";

export type TrendSource = Readonly<{
  id: string;
  url: string;
  kind: "hackernews" | "json";
  region?: string;
}>;
export type Trend = Readonly<{
  id: string; sourceId: string; title: string; url: string;
  publishedAt: string; engagement: number; region: string;
  imageUrl?: string;
}>;
type Row = Record<string, unknown>;
const object = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const str = (v: unknown) => typeof v === "string" ? v : "";
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
function internetHost(value: string): boolean {
  if (isIP(value)) return false;
  const h = value.toLowerCase();
  if (h === "localhost" || h === "metadata.google.internal" ||
      h.endsWith(".localhost") || h.endsWith(".local") ||
      h.endsWith(".internal") || h.endsWith(".test") ||
      h.endsWith(".invalid") || !h.includes(".")) return false;
  return /^[a-z0-9.-]{3,253}$/.test(h);
}
function publicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a = 0,b = 0,c = 0] = address.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224 ||
      a === 100 && b >= 64 && b <= 127 ||
      a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
      a === 192 && b === 168 || a === 192 && b === 0 && c === 0 ||
      a === 198 && (b === 18 || b === 19) ||
      a === 192 && b === 0 && c === 2 ||
      a === 198 && b === 51 && c === 100 ||
      a === 203 && b === 0 && c === 113) return false;
  return true;
}
function publicIpv6(address: string): boolean {
  if (isIP(address) !== 6) return false;
  // Fail closed for IPv6 sources. A service operator may use a public IPv4
  // feed instead; no DNS rebinding can reach private IPv6 interfaces.
  return false;
}
export function parseTrendSources(raw: string | undefined): TrendSource[] {
  if (!raw || !raw.trim()) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw Error("invalid_trend_sources"); }
  if (!Array.isArray(data) || data.length > 8) throw Error("invalid_trend_sources");
  const seen = new Set<string>();
  return data.map(entry => {
    const r = object(entry);
    if (typeof r.id !== "string" || !/^[a-z0-9_-]{2,40}$/.test(r.id) ||
        seen.has(r.id) || !["hackernews","json"].includes(String(r.kind)) ||
        typeof r.url !== "string" || r.url.length > 2048)
      throw Error("invalid_trend_sources");
    seen.add(r.id);
    let url: URL;
    try { url = new URL(r.url); } catch { throw Error("invalid_trend_sources"); }
    if (url.protocol !== "https:" || url.port && url.port !== "443" ||
        url.username || url.password || url.hash || !internetHost(url.hostname))
      throw Error("invalid_trend_sources");
    return {
      id: r.id, url: url.href, kind: r.kind as TrendSource["kind"],
      ...(typeof r.region === "string" && r.region.length <= 64 ? { region: r.region } : {}),
    };
  });
}
function absoluteHttps(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048) return "";
  try { const u = new URL(value);return u.protocol === "https:" &&
    !u.username && !u.password && internetHost(u.hostname) ? u.href : ""; }
  catch { return ""; }
}
export function normalizeTrends(source: TrendSource, data: unknown): Trend[] {
  const r = object(data);
  const values = source.kind === "hackernews" ? r.hits :
    Array.isArray(data) ? data : (r.items ?? r.posts ?? r.results);
  if (!Array.isArray(values)) return [];
  return values.slice(0, 100).flatMap(value => {
    const row = object(value);
    const title = str(row.title ?? row.headline ?? row.name).trim();
    const url = absoluteHttps(row.url ?? row.link ?? row.permalink);
    const t = row.created_at_i ?? row.published_at ?? row.publishedAt ?? row.created_at ?? row.date;
    const date = typeof t === "number" ? new Date(t * 1000) : new Date(str(t));
    if (!title || title.length > 300 || !url || !Number.isFinite(date.getTime()))
      return [];
    const engagement = source.kind === "hackernews" ?
      num(row.points) + num(row.num_comments) * 2 :
      num(row.engagement ?? row.score) + num(row.likes) +
        num(row.comments) * 2 + num(row.shares) * 3;
    const imageUrl = absoluteHttps(row.imageUrl ?? row.image_url);
    return [{
      id: source.id + ":" + str(row.objectID ?? row.id ?? row.guid ?? url).slice(0, 250),
      sourceId: source.id, title, url, publishedAt: date.toISOString(),
      engagement, region: str(row.region).slice(0, 64) || source.region || "global",
      ...(imageUrl ? { imageUrl } : {}),
    }];
  });
}
export function selectTrends(trends: Trend[], opts: { ageHours?: number; minEngagement?: number; now?: number } = {}): Trend[] {
  const { ageHours = 168, minEngagement = 0, now = Date.now() } = opts;
  const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  // Normalize the host without lowercasing case-sensitive paths or queries.
  // Rank before deduplication so source arrival order cannot hide a top post.
  const ranked = trends.flatMap(trend => {
    const key = absoluteHttps(trend.url);
    const published = Date.parse(trend.publishedAt);
    const age = now - published;
    if (!key || !Number.isFinite(age) || age < 0 || age > ageHours * 3_600_000 ||
        !Number.isFinite(trend.engagement) || trend.engagement < 0 || trend.engagement < minEngagement)
      return [];
    return [{ trend, key, published }];
  }).sort((a, b) => b.trend.engagement - a.trend.engagement || b.published - a.published ||
    compareText(a.trend.sourceId, b.trend.sourceId) || compareText(a.trend.id, b.trend.id) ||
    compareText(a.key, b.key) || compareText(a.trend.title, b.trend.title) ||
    compareText(a.trend.region, b.trend.region) || compareText(a.trend.imageUrl ?? "", b.trend.imageUrl ?? ""));
  const seen = new Set<string>();
  const selected: Trend[] = [];
  for (const { trend, key } of ranked) {
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(trend);
    if (selected.length === 50) break;
  }
  return selected;
}
async function fetchBounded(url: string, timeoutMs: number, fetchImpl: typeof fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const result = await fetchImpl(url, {
      method: "GET", redirect: "error", signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!result.ok) throw Error("trend_source_upstream_failed");
    if (!/\bapplication\/json\b/i.test(result.headers.get("content-type") ?? ""))
      throw Error("trend_source_not_json");
    if (Number(result.headers.get("content-length") || 0) > 131072)
      throw Error("trend_source_too_large");
    const reader = result.body?.getReader();
    if (!reader) throw Error("trend_source_no_body");
    const chunks: Uint8Array[]=[];let size=0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        size+=next.value.byteLength;
        if (size>131072) throw Error("trend_source_too_large");
        chunks.push(next.value);
      }
    } finally {await reader.cancel().catch(()=>{});}
    const bytes=Buffer.concat(chunks.map(v=>Buffer.from(v)));
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } finally { clearTimeout(timeout); }
}
/**
 * Connect to the DNS-verified public IPv4 address while preserving SNI and
 * certificate verification for the original HTTPS hostname. The request
 * never follows redirects and never emits bearer secrets.
 */
async function fetchPinnedHttpsJson(
  rawUrl:string,ip:string,timeoutMs:number,
):Promise<unknown> {
  const u=new URL(rawUrl);
  if(u.protocol!=="https:" || !publicIpv4(ip))throw Error("unsafe_trend_host");
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(err?:Error,value?:unknown)=>{
      if(settled)return;
      settled=true;
      if(err)reject(err);else resolve(value);
    };
    const req=httpsRequest(u,{
      method:"GET",
      timeout:timeoutMs,
      headers:{accept:"application/json"},
      maxHeaderSize:8192,
      // Re-resolving the hostname here would create a DNS-rebinding race.
      lookup: ((_host:string,_opts:unknown,cb:(err:NodeJS.ErrnoException|null,
          address:string,family:number)=>void)=>cb(null,ip,4)) as any,
      rejectUnauthorized:true,
    },res=>{
      const code=res.statusCode??0;
      if(code<200||code>=300){
        res.resume();finish(Error("trend_source_upstream_failed"));return;
      }
      if(!String(res.headers["content-type"]||"")
        .toLowerCase().startsWith("application/json")) {
        res.resume();finish(Error("trend_source_not_json"));return;
      }
      if(Number(res.headers["content-length"]||0)>131072){
        res.destroy();finish(Error("trend_source_too_large"));return;
      }
      let total=0;const chunks:Buffer[]=[];
      res.on("data",(chunk:Buffer)=>{
        total+=chunk.length;
        if(total>131072){
          res.destroy();finish(Error("trend_source_too_large"));return;
        }
        chunks.push(Buffer.from(chunk));
      });
      res.on("end",()=>{
        if(settled)return;
        try{finish(undefined,JSON.parse(Buffer.concat(chunks).toString("utf8")));}
        catch{finish(Error("trend_source_invalid_json"));}
      });
      res.on("error",err=>finish(err));
    });
    req.on("timeout",()=>req.destroy(Error("trend_source_timeout")));
    req.on("error",err=>finish(err));
    req.end();
  });
}

export async function discoverTrends(
  sources: readonly TrendSource[],
  opts: { fetchImpl?: typeof fetch; lookupHost?: typeof lookup;
    timeoutMs?: number; now?: number } = {},
): Promise<{ trends: Trend[]; errors: string[]; sourcesChecked: number }> {
  const { fetchImpl = fetch, lookupHost = lookup, timeoutMs = 8000, now = Date.now() } = opts;
  const found: Trend[] = [];const errors: string[]=[];
  for (const source of sources.slice(0,8)) {
    try {
      const host = new URL(source.url).hostname;
      // Check DNS before fetch, then force sockets to use the vetted address
      // in a hardened ingress/network policy. DNS check alone cannot prevent
      // a DNS-rebinding race in arbitrary HTTP stacks.
      const addresses = await lookupHost(host, { all: true });
      if (!addresses.length || addresses.some(a => !(publicIpv4(a.address) || publicIpv6(a.address))))
        throw Error("unsafe_trend_host");
      const payload=opts.fetchImpl
        ? await fetchBounded(source.url,timeoutMs,fetchImpl)
        : await fetchPinnedHttpsJson(
            source.url,addresses[0]!.address,timeoutMs,
          );
      found.push(...normalizeTrends(source,payload));
    } catch {
      errors.push(source.id + ": unavailable");
    }
  }
  return { trends:selectTrends(found,{now}), errors,sourcesChecked:Math.min(8,sources.length) };
}
