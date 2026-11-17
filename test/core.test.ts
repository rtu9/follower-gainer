import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, ConfigError } from "../src/lib/config.ts";
import { normalizeTrends, selectTrends } from "../src/lib/discovery.ts";
import { formatPost, publishPost } from "../src/lib/publish.ts";
import { reviewTrend } from "../src/lib/llm.ts";
import { retryAfterMs } from "../src/lib/http.ts";
import { runWorkflow } from "../src/lib/workflow.ts";
import type { Trend } from "../src/lib/types.ts";

const configured = (overrides: Record<string, string> = {}) => loadConfig({
  APP_ENV: "test", PUBLISH_MODE: "dry-run",
  TREND_SOURCES_JSON: JSON.stringify([{ id: "hn-global", kind: "hackernews", url: "https://hn.algolia.com/api/v1/search?tags=story", region: "global" }]),
  TREND_MAX_AGE_HOURS: "168", MIN_ENGAGEMENT: "1", POSTS_PER_ACCOUNT: "1",
  MAX_POSTS_PER_RUN: "5", MAX_SOURCE_REQUESTS: "12", REQUEST_TIMEOUT_MS: "8000",
  MIN_PUBLISH_INTERVAL_MS: "1000", LLM_ENABLED: "false",
  ...overrides,
});
const now = Date.parse("2026-11-16T00:00:00Z");
const trend: Trend = {
  id: "one", sourceId: "source", title: "Hello world", text: "Hello world",
  url: "https://example.org/article", publishedAt: new Date(now - 3600000).toISOString(),
  engagement: 120, region: "Asia"
};

test("configured test mode is dry-run and uses explicit global feed", () => {
  const config = configured({});
  assert.equal(config.mode, "dry-run");
  assert.equal(config.maxAgeHours, 168);
  assert.equal(config.sources[0]?.region, "global");
  assert.equal(config.llm, undefined);
});

test("live mode requires explicit opt-in and per-account credentials", () => {
  assert.throws(() => configured({ PUBLISH_MODE: "live" }), ConfigError);
  assert.throws(() => configured({ PUBLISH_MODE: "live", ENABLE_LIVE_POSTING: "true", SOCIAL_ACCOUNTS_JSON: '[{"id":"a","platform":"x"}]' }), /accessToken/);
  const config = configured({ PUBLISH_MODE: "live", ENABLE_LIVE_POSTING: "true", SOCIAL_ACCOUNTS_JSON: '[{"id":"a","platform":"x","accessToken":"test"}]' });
  assert.equal(config.accounts.length, 1);
});

test("source validation rejects unsafe URL protocols", () => {
  assert.throws(() => configured({ TREND_SOURCES_JSON: '[{"id":"a","kind":"json","url":"http://127.0.0.1"}]' }), /HTTPS/);
});

test("global discovery accepts multiple regions without filtering", () => {
  const source = { id: "sample", kind: "json" as const, url: "https://example.org" };
  const items = normalizeTrends(source, { items: [
    { id: "a", title: "East", url: "https://a.example", publishedAt: new Date(now - 1000).toISOString(), engagement: 50, region: "Asia" },
    { id: "b", title: "West", url: "https://b.example", publishedAt: new Date(now - 2000).toISOString(), engagement: 100, region: "Americas" }
  ] });
  assert.deepEqual(selectTrends(items, 24, 0, now).map((item) => item.region), ["Americas", "Asia"]);
});

test("age window and URL dedupe eliminate stale and repeated items", () => {
  const stale = { ...trend, id: "stale", publishedAt: new Date(now - 8 * 86400000).toISOString() };
  const duplicate = { ...trend, id: "another" };
  assert.deepEqual(selectTrends([stale, trend, duplicate], 168, 1, now).map((item) => item.id), ["one"]);
  assert.deepEqual(selectTrends([trend], 1, 1, now).length, 1);
});

test("attributed X text stays in character limit", () => {
  const text = formatPost({ ...trend, title: "x".repeat(1000) }, "x");
  assert.ok(text.length <= 280);
  assert.ok(text.includes("Source: https://example.org/article"));
});

test("Retry-After handles seconds and dates", () => {
  assert.equal(retryAfterMs(new Headers({ "retry-after": "12" }), now), 12000);
  assert.equal(retryAfterMs(new Headers({ "retry-after": new Date(now + 4000).toUTCString() }), now), 4000);
});

test("LiteLLM 429 fails closed without authorizing a write", async () => {
  const mock = async () => new Response("rate limited", { status: 429 });
  const result = await reviewTrend(trend, "original", { baseUrl: "https://gateway.example/v1", apiKey: "test", model: "test", prompt: "review" }, 1000, mock as typeof fetch);
  assert.deepEqual(result, { action: "discard", text: "", reason: "llm_rate_limited" });
});

test("LiteLLM can discard a trend", async () => {
  const mock = async () => Response.json({ choices: [{ message: { content: '{"action":"discard","text":""}' } }] });
  const result = await reviewTrend(trend, "original", { baseUrl: "https://gateway.example/v1", apiKey: "test", model: "test", prompt: "review" }, 1000, mock as typeof fetch);
  assert.equal(result.action, "discard");
});

test("live X adapter uses authorized POST and validates receipt", async () => {
  const config = configured({ PUBLISH_MODE: "live", ENABLE_LIVE_POSTING: "true", SOCIAL_ACCOUNTS_JSON: '[{"id":"a","platform":"x","accessToken":"test-secret"}]' });
  let sent = "";
  const mock = async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), "https://api.x.com/2/tweets");
    assert.equal(init?.method, "POST");
    sent = String(init?.body);
    return Response.json({ data: { id: "123" } });
  };
  const result = await publishPost(config.accounts[0], trend, "Hello", config, mock as typeof fetch);
  assert.equal(result.status, "published");
  assert.match(sent, /Hello/);
});

test("publish 429 stops rather than retrying writes", async () => {
  const config = configured({ PUBLISH_MODE: "live", ENABLE_LIVE_POSTING: "true", SOCIAL_ACCOUNTS_JSON: '[{"id":"a","platform":"x","accessToken":"test-secret"}]' });
  let calls = 0;
  const mock = async () => { calls++; return new Response("", { status: 429, headers: { "retry-after": "60" } }); };
  const result = await publishPost(config.accounts[0], trend, "Hello", config, mock as typeof fetch);
  assert.equal(result.status, "rate-limited");
  assert.equal(calls, 1);
});

test("stateless workflow respects account and run caps in dry-run", async () => {
  const config = configured({
    SOCIAL_ACCOUNTS_JSON: '[{"id":"one","platform":"x"},{"id":"two","platform":"linkedin"}]',
    POSTS_PER_ACCOUNT: "2", MAX_POSTS_PER_RUN: "3", MIN_PUBLISH_INTERVAL_MS: "0"
  });
  const trends = [trend, { ...trend, id: "two", title: "Another", url: "https://example.org/other" }];
  const report = await runWorkflow(config, {
    now: () => now,
    discover: async () => ({ trends, errors: [], sourcesChecked: 1 })
  });
  assert.equal(report.results.length, 3);
  assert.deepEqual(report.results.map((result) => result.accountId), ["one", "one", "two"]);
  assert.ok(report.results.every((result) => result.status === "dry-run"));
});

test("omitted mode and production dry-run fail closed", () => {
  assert.throws(() => loadConfig({}), /PUBLISH_MODE/);
  assert.throws(() => configured({ APP_ENV: "production" }), /dry_run_requires_isolated_test_environment/);
  assert.throws(() => configured({ TREND_SOURCES_JSON: "[]" }), /trend source/);
});

test("runtime live publishing requires a durable reservation adapter", async () => {
  const config = configured({
    PUBLISH_MODE: "live", ENABLE_LIVE_POSTING: "true",
    SOCIAL_ACCOUNTS_JSON: '[{"id":"x","platform":"x","accessToken":"test-secret"}]',
  });
  await assert.rejects(runWorkflow(config, {
    discover: async () => ({ trends: [trend], sourcesChecked: 1, errors: [] }),
  }), /durable_publish_ledger_unconfigured/);
});

test("ambiguous platform write is uncertain and cannot be described as failed or published", async () => {
  const config = configured({
    PUBLISH_MODE: "live", ENABLE_LIVE_POSTING: "true",
    SOCIAL_ACCOUNTS_JSON: '[{"id":"x","platform":"x","accessToken":"test-secret"}]',
  });
  const adapter = async () => { throw new Error("network timeout"); };
  const result = await publishPost(config.accounts[0], trend, "Hello", config, adapter as typeof fetch);
  assert.equal(result.status, "uncertain");
  assert.equal(result.postId, undefined);
});

test("workflow stops later account writes after an uncertain provider response", async () => {
  const config = configured({
    PUBLISH_MODE: "live", ENABLE_LIVE_POSTING: "true",
    SOCIAL_ACCOUNTS_JSON: '[{"id":"a","platform":"x","accessToken":"test"},{"id":"b","platform":"x","accessToken":"test"}]',
  });
  let writes = 0;
  const report = await runWorkflow(config, {
    now: () => now,
    discover: async () => ({ trends: [trend], sourcesChecked: 1, errors: [] }),
    publishOnce: async () => {
      writes++;
      return { status: "uncertain", reason: "transport_write_status_unknown" };
    },
  });
  assert.equal(writes, 1);
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0]?.status, "uncertain");
});
