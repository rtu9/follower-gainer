import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import pg from "pg";
import { chromium } from "playwright";
import { postgresOptions } from "../src/postgres-options.ts";
import { createTenantRouter } from "../src/tenant-api.ts";
import { storeProviderAuthorizedAccount, type TenantPrincipal } from "../src/tenant-publishing.ts";

function fixtureDsn(raw: string | undefined, role: string) {
  if (!raw || process.env.APP_ENV !== "test") throw new Error("disposable_test_database_required");
  const uri = new URL(raw);
  if (uri.hostname !== "127.0.0.1" || !/^\/fg_syndication_test_[a-f0-9]+$/.test(uri.pathname) ||
      uri.username !== role || !uri.password || uri.search || uri.hash)
    throw new Error("disposable_test_database_required");
  return raw;
}

test("new members can inspect their workspace, schedule, pause and resume at desktop and mobile widths",
  { skip: process.env.FG_WORKSPACE_BROWSER_TEST !== "true" }, async t => {
    const admin = new pg.Pool(postgresOptions(fixtureDsn(process.env.FG_SYNDICATION_TEST_ADMIN_URL, "postgres")));
    const api = new pg.Pool(postgresOptions(fixtureDsn(process.env.FG_SYNDICATION_TEST_API_URL, "fg_test_api")));
    t.after(async () => { await Promise.all([admin.end(), api.end()]); });
    const first: TenantPrincipal = { tenantId: randomUUID(), authUserId: "fixture-a", role: "owner" };
    const second: TenantPrincipal = { tenantId: randomUUID(), authUserId: "fixture-b", role: "owner" };
    for (const account of [first, second]) {
      await admin.query("INSERT INTO fg_tenants(id,label) VALUES($1,$2)", [account.tenantId, account.authUserId]);
      await admin.query("INSERT INTO fg_auth_organizations(auth_org_id,tenant_id) VALUES($1,$2)",
        ["org-" + account.authUserId, account.tenantId]);
      await admin.query("INSERT INTO fg_members(tenant_id,auth_user_id,role) VALUES($1,$2,$3)",
        [account.tenantId, account.authUserId, account.role]);
    }

    let handle: ReturnType<typeof createTenantRouter>;
    const server = createServer(async (req, res) => {
      if (req.url === "/sign-in") {
        res.writeHead(303, {
          location: "/workspace",
          "set-cookie": "session=fixture-a; HttpOnly; SameSite=Lax; Path=/",
        }).end();
        return;
      }
      if (!await handle(req, res)) res.writeHead(404).end();
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = "http://127.0.0.1:" + address.port;
    handle = createTenantRouter({
      pool: api, publicOrigin: origin, authOrigin: "https://identity.example.test",
      signInPath: "/sign-in",
      fetchImpl: async (input, init) => {
        assert.equal(String(input), "https://identity.example.test/api/auth/get-session");
        const cookie = new Headers(init?.headers).get("cookie");
        const actor = [first, second].find(account => cookie === "session=" + account.authUserId);
        if (!actor) return new Response(null, { status: 401 });
        return Response.json({
          user: { id: actor.authUserId },
          session: { id: "fixture-session", expiresAt: new Date(Date.now() + 60_000),
            activeOrganizationId: "org-" + actor.authUserId },
        });
      },
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await desktop.newPage();
    page.setDefaultTimeout(5000);
    assert.equal((await page.goto(origin + "/workspace"))?.status(), 401);
    await page.getByRole("link", { name: "Sign in to your workspace" }).click();
    await page.getByText("No connected accounts", { exact: true }).waitFor();
    assert.equal(await page.getByText("No connected accounts", { exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Queue post" }).isDisabled(), true);

    const account = await storeProviderAuthorizedAccount(api, first, {
      platform: "x", remoteSubject: "owned-fixture", displayLabel: "Fixture account",
      accessToken: "fixture-only-grant",
    }, randomBytes(32).toString("base64"));
    await page.reload();
    await page.getByLabel("Account", { exact: true }).selectOption(account.id);
    await page.getByLabel("Message", { exact: true }).fill("Controlled fixture scheduled post");
    const scheduled = new Date(Date.now() + 60 * 60_000).toISOString();
    await page.getByLabel("Optional scheduled time (ISO 8601)").fill(scheduled);
    const [queued] = await Promise.all([
      page.waitForResponse(r => r.url() === origin + "/workspace/queue"),
      page.getByRole("button", { name: "Queue post" }).click(),
    ]);
    assert.equal(queued.status(), 303, await page.locator("body").innerText());
    await page.getByRole("cell", { name: "Controlled fixture scheduled post" }).waitFor();
    assert.ok(await page.getByRole("cell", { name: "Controlled fixture scheduled post" }).isVisible());
    await page.getByRole("button", { name: "Pause publishing" }).click();
    assert.ok(await page.getByRole("button", { name: "Resume publishing" }).isVisible());
    await page.getByRole("button", { name: "Resume publishing" }).click();
    const jobs = await admin.query("SELECT tenant_id, status, scheduled_at FROM fg_tenant_jobs");
    assert.equal(jobs.rows.length, 1);
    assert.equal(jobs.rows[0]?.tenant_id, first.tenantId);
    assert.equal(jobs.rows[0]?.status, "queued");
    assert.equal(new Date(jobs.rows[0]?.scheduled_at).toISOString(), scheduled);

    const mobile = await browser.newContext({ viewport: { width: 375, height: 800 } });
    await mobile.addCookies([{ name: "session", value: first.authUserId, url: origin }]);
    const narrow = await mobile.newPage();
    await narrow.goto(origin + "/workspace");
    assert.ok(await narrow.getByRole("region", { name: "Publishing jobs" }).isVisible());
    assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await mobile.addCookies([{ name: "session", value: second.authUserId, url: origin }]);
    await narrow.reload();
    assert.equal(await narrow.getByText("Controlled fixture scheduled post").count(), 0);
    assert.equal(await narrow.getByText("No jobs", { exact: true }).count(), 1);
  });
