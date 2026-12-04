import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { runScheduledSyndication, runTenantPublishingTick } from "../src/timer/tenant-tick.ts";

test("the scheduler reads no credentials or database when explicitly disabled", async () => {
  assert.deepEqual(await runTenantPublishingTick({ TENANT_PUBLISHING_ENABLED: "false" }), {
    status: "disabled",
  });
});

test("syndication is off until the scheduler is explicitly configured with approved policies", async () => {
  assert.deepEqual(await runScheduledSyndication({ SYNDICATION_ENABLED: "false" }), {
    status: "disabled",
  });
  await assert.rejects(runScheduledSyndication({
    APP_ENV: "production", TENANT_PUBLISHING_ONLY: "true", SYNDICATION_ENABLED: "true",
    SYNDICATION_DATABASE_URL: "postgresql://syndication:fixture@db.example.test/product",
  }), /requires_approved_sources/);
});

test("scheduler requires production tenant mode and bounds before opening the worker pool", async () => {
  const configuration = {
    APP_ENV: "production",
    PUBLISH_MODE: "live",
    TENANT_PUBLISHING_ONLY: "true",
    TENANT_PUBLISHING_ENABLED: "true",
    ACCOUNT_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    WORKER_DATABASE_URL: "postgresql://worker:fixture@127.0.0.1/test",
  };
  await assert.rejects(runTenantPublishingTick({ ...configuration, APP_ENV: "test" }),
    /requires_explicit_live_configuration/);
  await assert.rejects(runTenantPublishingTick(configuration), /max_tenants_invalid/);
  await assert.rejects(runTenantPublishingTick({ ...configuration, TENANT_TIMER_MAX_TENANTS: "1" }),
    /production_postgres_must_be_remote/);
});
