import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { PublishStore } from "../src/store.ts";
import { handleOperatorConsole } from "../src/operator-console.ts";

const secret = "a".repeat(40);
test("console requires login, verifies origin and rejects forged CSRF forms", async () => {
  const store = new PublishStore(":memory:");
  const server = createServer(async (req, res) => {
    await handleOperatorConsole(req, res, {
      config: { serviceApiKey: secret, publishMode: "dry-run", enabledPlatforms: ["x"] },
      store, worker: { async kick() { return false; } },
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  try {
    const anonymous = await fetch(origin + "/console");
    assert.equal(anonymous.status, 401);
    assert.ok((await anonymous.text()).includes("Operator sign-in"));
    const forged = await fetch(origin + "/console/login", {
      method: "POST", headers: { origin: "http://attacker.invalid",
        "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ apiKey: secret }),
    });
    assert.equal(forged.status, 403);
    const logged = await fetch(origin + "/console/login", {
      method: "POST", redirect: "manual", headers: { origin,
        "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ apiKey: secret }),
    });
    assert.equal(logged.status, 303);
    const cookie = logged.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    assert.ok(!cookie.includes(secret));
    const home = await fetch(origin + "/console", { headers: { cookie } });
    assert.equal(home.status, 200);
    const text = await home.text();
    assert.ok(text.includes("Ledger statistics"));
    assert.ok(text.includes("Queue a publishing job"));
    const bad = await fetch(origin + "/console/posts", {
      method: "POST", headers: { origin, cookie,
        "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: "invalid", platform: "x", text: "hello" }),
    });
    assert.equal(bad.status, 403);
    assert.deepEqual(store.listRecent(10), []);
  } finally {
    server.close();
    await once(server, "close");
    store.close();
  }
});

test("authenticated operator can queue an immediate post without a scheduledAt field", async () => {
  const store = new PublishStore(":memory:");
  const server = createServer(async (req, res) => {
    await handleOperatorConsole(req, res, {
      config: { serviceApiKey: secret, publishMode: "dry-run", enabledPlatforms: ["x"] },
      store, worker: { async kick() { return false; } },
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  try {
    const login = await fetch(origin + "/console/login", {
      method: "POST", redirect: "manual",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ apiKey: secret }),
    });
    assert.equal(login.status, 303);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const home = await fetch(origin + "/console", { headers: { cookie } });
    const html = await home.text();
    const token = /action="\/console\/posts"[\s\S]*?name="csrf" value="([0-9a-f]{64})"/.exec(html)?.[1];
    const key = /name="requestKey" value="([0-9a-f-]{36})"/.exec(html)?.[1];
    assert.ok(token);
    assert.ok(key);
    const queued = await fetch(origin + "/console/posts", {
      method: "POST", redirect: "manual",
      headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        csrf: token, requestKey: key, platform: "x", text: "Authorized post",
      }),
    });
    assert.equal(queued.status, 303);
    const jobs = store.listRecent(10);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.post.text, "Authorized post");
    assert.equal(jobs[0]!.post.scheduledAt, null);
  } finally {
    server.close();
    await once(server, "close");
    store.close();
  }
});
