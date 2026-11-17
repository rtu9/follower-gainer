import type { AppConfig, SocialAccount, TrendSource } from "./types.ts";
type Environment = Record<string, string | undefined>;
export class ConfigError extends Error { constructor(message: string) { super(message); this.name = "ConfigError"; } }
function integer(env: Environment, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]; if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new ConfigError(name + " must be an integer between " + min + " and " + max);
  return value;
}
function parseArray<T>(raw: string | undefined, name: string, fallback: T[]): T[] {
  if (!raw) {
    if (!Number.isSafeInteger(fallback)) throw new ConfigError(name + " is required");
    return fallback;
  }
  try { const value: unknown = JSON.parse(raw); if (!Array.isArray(value)) throw new Error("not array"); return value as T[]; }
  catch { throw new ConfigError(name + " must be a JSON array"); }
}
function validHttps(value: string): boolean {
  try { const url = new URL(value); return url.protocol === "https:" && !!url.hostname && !url.username && !url.password; }
  catch { return false; }
}
export function loadConfig(env: Environment): AppConfig {
  const mode = env.PUBLISH_MODE?.trim();
  if (mode !== "dry-run" && mode !== "live") throw new ConfigError("PUBLISH_MODE must explicitly be dry-run or live");
  if (mode === "dry-run" && env.APP_ENV !== "test") {
    throw new ConfigError("dry_run_requires_isolated_test_environment");
  }
  const accounts = parseArray<SocialAccount>(env.SOCIAL_ACCOUNTS_JSON, "SOCIAL_ACCOUNTS_JSON", []);
  const ids = new Set<string>();
  for (const account of accounts) {
    if (!account || typeof account !== "object" || typeof account.id !== "string" || !account.id.trim()) throw new ConfigError("Each account needs an id");
    if (ids.has(account.id)) throw new ConfigError("Duplicate account id");
    ids.add(account.id);
    if (!["x", "linkedin", "instagram"].includes(account.platform)) throw new ConfigError("Unsupported platform for " + account.id);
    if (mode === "live" && account.enabled !== false) {
      if (!account.accessToken?.trim()) throw new ConfigError("Missing accessToken for " + account.id);
      if (account.platform === "linkedin" && !/^urn:li:(person|organization):/.test(account.authorUrn || "")) throw new ConfigError("Missing authorUrn for " + account.id);
      if (account.platform === "instagram" && !account.instagramAccountId?.trim()) throw new ConfigError("Missing instagramAccountId for " + account.id);
    }
  }
  if (mode === "live" && env.ENABLE_LIVE_POSTING !== "true") throw new ConfigError("Set ENABLE_LIVE_POSTING=true for live writes");
  if (mode === "live" && accounts.every((a) => a.enabled === false)) throw new ConfigError("At least one enabled account is required");
  const sources = parseArray<TrendSource>(env.TREND_SOURCES_JSON, "TREND_SOURCES_JSON", []);
  if (!sources.length) throw new ConfigError("At least one trend source is required");
  const sourceIds = new Set<string>();
  for (const source of sources) {
    if (!source || typeof source.id !== "string" || !source.id.trim() || sourceIds.has(source.id)) throw new ConfigError("Source IDs must be unique");
    sourceIds.add(source.id);
    if (!["hackernews", "json"].includes(source.kind) || !validHttps(source.url)) throw new ConfigError("Source requires valid HTTPS URL and kind");
  }
  if (env.LINKEDIN_VERSION && !/^\d{6}$/.test(env.LINKEDIN_VERSION)) throw new ConfigError("LINKEDIN_VERSION must be YYYYMM");
  if (env.META_GRAPH_VERSION && !/^v\d+\.\d+$/.test(env.META_GRAPH_VERSION)) throw new ConfigError("META_GRAPH_VERSION must look like v25.0");
  if (mode === "live" && accounts.some((a) => a.enabled !== false && a.platform === "linkedin") && !env.LINKEDIN_VERSION) throw new ConfigError("LINKEDIN_VERSION required");
  if (mode === "live" && accounts.some((a) => a.enabled !== false && a.platform === "instagram") && !env.META_GRAPH_VERSION) throw new ConfigError("META_GRAPH_VERSION required");
  if (env.LLM_ENABLED !== "true" && env.LLM_ENABLED !== "false") throw new ConfigError("LLM_ENABLED must be explicitly true or false");
  const llmEnabled = env.LLM_ENABLED === "true";
  if (llmEnabled && (!env.LLM_API_BASE_URL || !env.LLM_API_KEY || !env.LLM_MODEL || !env.LLM_PROMPT?.trim() || !validHttps(env.LLM_API_BASE_URL))) throw new ConfigError("LLM requires HTTPS base URL, API key, model and prompt");
  return {
    mode, accounts: accounts.filter((a) => a.enabled !== false), sources,
    maxAgeHours: integer(env, "TREND_MAX_AGE_HOURS", NaN, 1, 8760),
    minEngagement: integer(env, "MIN_ENGAGEMENT", NaN, 0, 1000000000),
    postsPerAccount: integer(env, "POSTS_PER_ACCOUNT", NaN, 1, 10),
    maxPostsPerRun: integer(env, "MAX_POSTS_PER_RUN", NaN, 1, 100),
    maxSourceRequests: integer(env, "MAX_SOURCE_REQUESTS", NaN, 1, 100),
    requestTimeoutMs: integer(env, "REQUEST_TIMEOUT_MS", NaN, 1000, 30000),
    minPublishIntervalMs: integer(env, "MIN_PUBLISH_INTERVAL_MS", NaN, 0, 60000),
    linkedinVersion: env.LINKEDIN_VERSION, graphVersion: env.META_GRAPH_VERSION,
    llm: llmEnabled ? { baseUrl: env.LLM_API_BASE_URL as string, apiKey: env.LLM_API_KEY as string, model: env.LLM_MODEL as string, prompt: env.LLM_PROMPT as string } : undefined
  };
}
