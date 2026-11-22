import type { AppConfig, Platform } from "./types.ts";
import { parseTrendSources } from "./trends.ts";

const SUPPORTED_PLATFORMS = new Set<Platform>(["x", "instagram", "linkedin"]);

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number, { min = 1, max = Number.MAX_SAFE_INTEGER }: { min?: number; max?: number } = {}): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(name + " must be an integer between " + min + " and " + max);
  }
  return value;
}

function parsePlatforms(raw: string | undefined): Platform[] {
  const values = (raw || "x,instagram")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (values.length === 0) throw new ConfigError("ENABLED_PLATFORMS cannot be empty");

  for (const value of values) {
    if (!SUPPORTED_PLATFORMS.has(value as Platform)) {
      throw new ConfigError("Unsupported platform in ENABLED_PLATFORMS: " + value);
    }
  }
  return [...new Set(values)] as Platform[];
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value || !value.trim()) throw new ConfigError(name + " is required");
  return value.trim();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const publishMode = required(env, "PUBLISH_MODE");
  if (publishMode !== "dry-run" && publishMode !== "live") {
    throw new ConfigError("PUBLISH_MODE must be dry-run or live");
  }
  if (publishMode === "dry-run" && env.APP_ENV !== "test") {
    throw new ConfigError("dry-run is restricted to APP_ENV=test");
  }

  if (env.TENANT_PUBLISHING_ONLY !== undefined &&
      !["true","false"].includes(env.TENANT_PUBLISHING_ONLY))
    throw new ConfigError("TENANT_PUBLISHING_ONLY must be true or false");
  const tenantOnly = env.TENANT_PUBLISHING_ONLY === "true";
  const enabledPlatforms = tenantOnly ? [] : parsePlatforms(env.ENABLED_PLATFORMS);
  const config: AppConfig = {
    publishMode,
    tenantOnly,
    enabledPlatforms,
    port: positiveInt(env, "PORT", 3000, { min: 1, max: 65535 }),
    sqlitePath: env.SQLITE_PATH || ".data/follower-gainer.sqlite",
    databaseUrl: env.DATABASE_URL?.trim() || null,
    workerIntervalMs: positiveInt(env, "WORKER_INTERVAL_MS", 1000, { min: 100, max: 60000 }),
    maxPublishAttempts: positiveInt(env, "MAX_PUBLISH_ATTEMPTS", 5, { min: 1, max: 20 }),
    retryBaseDelayMs: positiveInt(env, "RETRY_BASE_DELAY_MS", 1000, { min: 100, max: 60000 }),
    requestTimeoutMs: positiveInt(env, "REQUEST_TIMEOUT_MS", 10000, { min: 1000, max: 120000 }),
    serviceApiKey: env.SERVICE_API_KEY || null,
    trendSources: parseTrendSources(env.TREND_SOURCES_JSON),
    x: {
      accessToken: env.X_USER_ACCESS_TOKEN || null,
      apiBaseUrl: env.X_API_BASE_URL || "https://api.x.com"
    },
    instagram: {
      accessToken: env.INSTAGRAM_ACCESS_TOKEN || null,
      accountId: env.INSTAGRAM_ACCOUNT_ID || null,
      graphVersion: env.META_GRAPH_VERSION || null,
      apiBaseUrl: env.META_GRAPH_API_BASE_URL || "https://graph.facebook.com"
    },
    linkedin: {
      accessToken: env.LINKEDIN_ACCESS_TOKEN || null,
      authorUrn: env.LINKEDIN_AUTHOR_URN || null,
      apiVersion: env.LINKEDIN_VERSION || null,
      apiBaseUrl: env.LINKEDIN_API_BASE_URL || "https://api.linkedin.com"
    }
  };

  if (publishMode === "live") {
    // Tenant-only publishing uses verified Better Auth sessions and never
    // exposes the legacy operator service-key endpoints.
    if (!tenantOnly) {
      config.serviceApiKey = required(env, "SERVICE_API_KEY");
      if (config.serviceApiKey.length < 32)
        throw new ConfigError("SERVICE_API_KEY must be at least 32 characters in live mode");
    }

    if ((env.APP_ENV === "production" || tenantOnly) && !config.databaseUrl)
      throw new ConfigError("DATABASE_URL required for durable production publishing");
    if (!config.databaseUrl && config.sqlitePath === ":memory:") {
      throw new ConfigError("SQLITE_PATH cannot be :memory: in live mode");
    }

    if (enabledPlatforms.includes("x")) {
      config.x.accessToken = required(env, "X_USER_ACCESS_TOKEN");
    }

    if (enabledPlatforms.includes("linkedin")) {
      config.linkedin.accessToken = required(env, "LINKEDIN_ACCESS_TOKEN");
      config.linkedin.authorUrn = required(env, "LINKEDIN_AUTHOR_URN");
      config.linkedin.apiVersion = required(env, "LINKEDIN_VERSION");
      if (!/^urn:li:(person|organization):[A-Za-z0-9_-]+$/.test(config.linkedin.authorUrn)) {
        throw new ConfigError("LINKEDIN_AUTHOR_URN must be a member or organization URN");
      }
      if (!/^20\d{4}$/.test(config.linkedin.apiVersion)) {
        throw new ConfigError("LINKEDIN_VERSION must be YYYYMM");
      }
    }

    if (enabledPlatforms.includes("instagram")) {
      config.instagram.accessToken = required(env, "INSTAGRAM_ACCESS_TOKEN");
      config.instagram.accountId = required(env, "INSTAGRAM_ACCOUNT_ID");
      config.instagram.graphVersion = required(env, "META_GRAPH_VERSION");

      if (!/^v\d+\.\d+$/.test(config.instagram.graphVersion)) {
        throw new ConfigError("META_GRAPH_VERSION must look like v25.0");
      }
    }
  }

  return Object.freeze(config);
}
