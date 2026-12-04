import assert from "node:assert/strict";
import test from "node:test";
import { HttpRequest } from "@azure/functions";
import { createTenantRouter } from "../src/tenant-api.ts";
import { handleAzureTenantRequest } from "../src/timer/tenant-http.ts";

const origin = "https://publisher.example.test";
function router() {
  return createTenantRouter({
    authOrigin: "https://identity.example.test",
    publicOrigin: origin,
    pool: {
      async query() { throw new Error("unexpected database access"); },
      async connect() { throw new Error("unexpected database access"); },
    },
    fetchImpl: async () => { throw new Error("unexpected identity call"); },
  });
}
test("Azure HTTP routes preserve the tenant workspace session and origin guards", async () => {
  const app = router();
  const anonymous = await handleAzureTenantRequest(
    new HttpRequest({ url: origin + "/workspace", method: "GET" }), app,
  );
  assert.equal(anonymous.status, 401);
  assert.match(String(anonymous.body), /authorized Better Auth organization/);
  const forbidden = await handleAzureTenantRequest(
    new HttpRequest({
      url: origin + "/workspace/pause", method: "POST",
      headers: { origin: "https://different.example.test", cookie: "fixture" },
      body: { string: "paused=true" },
    }), app,
  );
  assert.equal(forbidden.status, 403);
  assert.deepEqual(JSON.parse(String(forbidden.body)), { error: "request_origin_forbidden" });
  const legacyApi = await handleAzureTenantRequest(
    new HttpRequest({ url: origin + "/v1/posts", method: "POST" }), app,
  );
  assert.equal(legacyApi.status, 404);
});
