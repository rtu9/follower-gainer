import assert from "node:assert/strict";
import test from "node:test";
import { ConfigError, loadConfig } from "../src/config.js";

test("dry-run mode needs no secrets", () => {
  const config = loadConfig({});
  assert.equal(config.publishMode, "dry-run");
  assert.deepEqual(config.enabledPlatforms, ["x", "instagram"]);
  assert.equal(config.serviceApiKey, null);
});

test("live X requires service and platform credentials", () => {
  assert.throws(
    () => loadConfig({ PUBLISH_MODE: "live", ENABLED_PLATFORMS: "x" }),
    ConfigError
  );

  const config = loadConfig({
    PUBLISH_MODE: "live",
    ENABLED_PLATFORMS: "x",
    SERVICE_API_KEY: "service-key",
    X_USER_ACCESS_TOKEN: "x-user-token"
  });

  assert.equal(config.x.accessToken, "x-user-token");
});

test("live Instagram requires explicit graph version", () => {
  assert.throws(
    () =>
      loadConfig({
        PUBLISH_MODE: "live",
        ENABLED_PLATFORMS: "instagram",
        SERVICE_API_KEY: "service-key",
        INSTAGRAM_ACCESS_TOKEN: "ig-token",
        INSTAGRAM_ACCOUNT_ID: "123"
      }),
    /META_GRAPH_VERSION/
  );
});

test("unknown platforms are rejected", () => {
  assert.throws(
    () => loadConfig({ ENABLED_PLATFORMS: "x,youtube" }),
    /Unsupported platform/
  );
});
