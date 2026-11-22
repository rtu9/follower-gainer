import assert from "node:assert/strict";
import test from "node:test";
import { ConfigError, loadConfig } from "../src/config.ts";

const STRONG_KEY = "service-key-that-is-at-least-32-characters-long";

test("dry-run mode needs no secrets", () => {
  const config = loadConfig({ PUBLISH_MODE: "dry-run", APP_ENV: "test" });
  assert.equal(config.publishMode, "dry-run");
  assert.deepEqual(config.enabledPlatforms, ["x", "instagram"]);
  assert.equal(config.serviceApiKey, null);
});

test("missing mode and dry-run outside tests fail instead of simulating production", () => {
  assert.throws(() => loadConfig({}), /PUBLISH_MODE is required/);
  assert.throws(() => loadConfig({ PUBLISH_MODE: "dry-run" }), /restricted to APP_ENV=test/);
  assert.throws(() => loadConfig({ PUBLISH_MODE: "dry-run", APP_ENV: "production" }), /restricted to APP_ENV=test/);
});

test("live X requires service and platform credentials", () => {
  assert.throws(
    () => loadConfig({ PUBLISH_MODE: "live", ENABLED_PLATFORMS: "x" }),
    ConfigError
  );

  const config = loadConfig({
    PUBLISH_MODE: "live",
    ENABLED_PLATFORMS: "x",
    SERVICE_API_KEY: STRONG_KEY,
    X_USER_ACCESS_TOKEN: "x-user-token"
  });

  assert.equal(config.x.accessToken, "x-user-token");
});

test("live mode rejects weak service keys", () => {
  assert.throws(
    () =>
      loadConfig({
        PUBLISH_MODE: "live",
        ENABLED_PLATFORMS: "x",
        SERVICE_API_KEY: "too-short",
        X_USER_ACCESS_TOKEN: "x-user-token"
      }),
    /at least 32/
  );
});

test("live mode rejects ephemeral SQLite storage", () => {
  assert.throws(
    () =>
      loadConfig({
        PUBLISH_MODE: "live",
        ENABLED_PLATFORMS: "x",
        SERVICE_API_KEY: STRONG_KEY,
        X_USER_ACCESS_TOKEN: "x-user-token",
        SQLITE_PATH: ":memory:"
      }),
    /cannot be :memory:/
  );
});

test("live Instagram requires explicit valid graph version", () => {
  assert.throws(
    () =>
      loadConfig({
        PUBLISH_MODE: "live",
        ENABLED_PLATFORMS: "instagram",
        SERVICE_API_KEY: STRONG_KEY,
        INSTAGRAM_ACCESS_TOKEN: "ig-token",
        INSTAGRAM_ACCOUNT_ID: "123"
      }),
    /META_GRAPH_VERSION/
  );

  assert.throws(
    () =>
      loadConfig({
        PUBLISH_MODE: "live",
        ENABLED_PLATFORMS: "instagram",
        SERVICE_API_KEY: STRONG_KEY,
        INSTAGRAM_ACCESS_TOKEN: "ig-token",
        INSTAGRAM_ACCOUNT_ID: "123",
        META_GRAPH_VERSION: "latest"
      }),
    /look like/
  );
});

test("unknown platforms are rejected", () => {
  assert.throws(
    () => loadConfig({ PUBLISH_MODE: "dry-run", APP_ENV: "test", ENABLED_PLATFORMS: "x,youtube" }),
    /Unsupported platform/
  );
});

test("live LinkedIn requires explicit permissions, author URN and API version", () => {
  const common = {
    PUBLISH_MODE: "live",
    ENABLED_PLATFORMS: "linkedin",
    SERVICE_API_KEY: STRONG_KEY,
  };
  assert.throws(() => loadConfig(common), /LINKEDIN_ACCESS_TOKEN/);
  assert.throws(() => loadConfig({ ...common, LINKEDIN_ACCESS_TOKEN: "token" }), /LINKEDIN_AUTHOR_URN/);
  assert.throws(() => loadConfig({
    ...common, LINKEDIN_ACCESS_TOKEN: "token",
    LINKEDIN_AUTHOR_URN: "tenant-supplied", LINKEDIN_VERSION: "202609"
  }), /LINKEDIN_AUTHOR_URN/);
  assert.throws(() => loadConfig({
    ...common, LINKEDIN_ACCESS_TOKEN: "token",
    LINKEDIN_AUTHOR_URN: "urn:li:person:member123",
    LINKEDIN_VERSION: "latest"
  }), /LINKEDIN_VERSION/);
  const config = loadConfig({
    ...common, LINKEDIN_ACCESS_TOKEN: "member-token",
    LINKEDIN_AUTHOR_URN: "urn:li:person:member123",
    LINKEDIN_VERSION: "202609"
  });
  assert.deepEqual(config.enabledPlatforms, ["linkedin"]);
  assert.equal(config.linkedin.apiVersion, "202609");
});

test("read-only trend sources are configured only by server environment", () => {
  const env = { APP_ENV: "test", PUBLISH_MODE: "dry-run",
    TREND_SOURCES_JSON: JSON.stringify([{
      id: "hn", kind: "hackernews",
      url: "https://hn.algolia.com/api/v1/search",
    }]),
  };
  const config = loadConfig(env);
  assert.equal(config.trendSources.length, 1);
  assert.equal(config.trendSources[0]?.id, "hn");
});

test("tenant-only live mode does not require or use global social tokens", () => {
  const config=loadConfig({
    APP_ENV:"production",PUBLISH_MODE:"live",
    TENANT_PUBLISHING_ONLY:"true",
    DATABASE_URL:"postgresql://app:secret@db.example.com/follower",
  });
  assert.equal(config.tenantOnly,true);
  assert.deepEqual(config.enabledPlatforms,[]);
  assert.equal(config.serviceApiKey,null);
  assert.equal(config.x.accessToken,null);
});
test("tenant-only mode still requires a durable database",()=>{
  assert.throws(()=>loadConfig({
    APP_ENV:"production",PUBLISH_MODE:"live",TENANT_PUBLISHING_ONLY:"true",
  }),/DATABASE_URL/);
  assert.throws(()=>loadConfig({
    APP_ENV:"production",PUBLISH_MODE:"live",TENANT_PUBLISHING_ONLY:"maybe",
  }),/TENANT_PUBLISHING_ONLY/);
});
