import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { postgresOptions } from "../src/pg-store.ts";
import { assertTenantDatabaseRole } from "../src/postgres-options.ts";
import { setSyndicationRule, getSyndicationRule, admitDueSyndication } from "../src/syndication-service.ts";
import { parseSyndicationPolicies, syndicationPolicyDigest } from "../src/syndication.ts";
import { storeProviderAuthorizedAccount, setTenantPause, tenantTransaction, type TenantPrincipal } from "../src/tenant-publishing.ts";
import type { Trend } from "../src/trends.ts";
import { loadConfig } from "../src/config.ts";
import { processTenantPublishing } from "../src/tenant-worker.ts";

const adminUrl=process.env.FG_SYNDICATION_TEST_ADMIN_URL;
const apiUrl=process.env.FG_SYNDICATION_TEST_API_URL;
const runnerUrl=process.env.FG_SYNDICATION_TEST_RUNNER_URL;
const configured=Boolean(adminUrl||apiUrl||runnerUrl);
function testUrl(raw: string|undefined, role: string) {
  if (process.env.APP_ENV!=="test"||!raw) throw Error("disposable_test_database_required");
  const u=new URL(raw);
  if(u.hostname!=="127.0.0.1"||!/^\/fg_syndication_test_[a-f0-9]+$/.test(u.pathname)||
    u.username!==role||!u.password||u.search||u.hash)throw Error("disposable_test_database_required");
  return raw;
}
test("real PostgreSQL: separate roles, atomic fanout, duplicate prevention, pause and tenant isolation", {skip:!configured}, async()=>{
  const admin=new pg.Pool(postgresOptions(testUrl(adminUrl,"postgres")));
  const api=new pg.Pool(postgresOptions(testUrl(apiUrl,"fg_test_api")));
  const runner=new pg.Pool(postgresOptions(testUrl(runnerUrl,"fg_test_syndication")));
  const worker=new pg.Pool(postgresOptions(testUrl(process.env.FG_SYNDICATION_TEST_WORKER_URL,"fg_test_worker")));
  try {
    await assert.rejects(assertTenantDatabaseRole(admin), /unsafe_tenant_database_role/);
    await Promise.all([api, runner, worker].map(pool => assertTenantDatabaseRole(pool)));
    const a:TenantPrincipal={tenantId:randomUUID(),authUserId:"test-owner-a",role:"owner"};
    const b:TenantPrincipal={tenantId:randomUUID(),authUserId:"test-owner-b",role:"owner"};
    const key=randomBytes(32).toString("base64");
    const [apiIdentity,runnerIdentity]=await Promise.all([
      api.query("SELECT current_user AS role"),runner.query("SELECT current_user AS role"),
    ]);
    assert.equal(apiIdentity.rows[0].role,"fg_test_api");
    assert.equal(runnerIdentity.rows[0].role,"fg_test_syndication");
    for(const p of [a,b]){
      await admin.query("INSERT INTO fg_tenants(id,label) VALUES($1,$2)",[p.tenantId,"isolated test"]);
      await admin.query("INSERT INTO fg_auth_organizations(auth_org_id,tenant_id) VALUES($1,$2)",[p.authUserId+"-org",p.tenantId]);
      await admin.query("INSERT INTO fg_members(tenant_id,auth_user_id,role) VALUES($1,$2,'owner')",[p.tenantId,p.authUserId]);
      for(const platform of ["x","linkedin"] as const){
        await storeProviderAuthorizedAccount(api,p,{platform,remoteSubject:"test-"+platform,
          displayLabel:"Test only",accessToken:"test-only-grant"},key);
      }
    }
    const source={id:"news",kind:"json" as const,url:"https://feed.example.com/posts"};
    const policies=parseSyndicationPolicies(JSON.stringify([{sourceId:"news",linkOrigin:"https://news.example.com",headlineAndLinkReuseApproved:true}]),[source]);
    const digest=syndicationPolicyDigest([source],policies);
    const rule={enabled:true,intervalMinutes:15,maxPerAccount:1};
    const trend:Trend={id:"news:1",sourceId:"news",title:"Fixture headline",url:"https://news.example.com/story",publishedAt:new Date().toISOString(),engagement:5,region:"global"};
    assert.equal(await getSyndicationRule(api,a,digest),null);
    await assert.rejects(setSyndicationRule(api,{...a,role:"editor"},rule,digest),/tenant_role_forbidden/);
    await Promise.all([setSyndicationRule(api,a,rule,digest),setSyndicationRule(api,b,rule,digest)]);
    const due=await runner.query("SELECT tenant_id FROM fg_due_syndication_tenants(20)");
    assert.ok(due.rows.some(x=>x.tenant_id===a.tenantId)&&due.rows.some(x=>x.tenant_id===b.tenantId));
    await assert.rejects(api.query("SELECT * FROM fg_due_syndication_tenants(20)"),{code:"42501"});
    await assert.rejects(runner.query("SELECT token_ciphertext FROM fg_accounts"),{code:"42501"});
    await tenantTransaction(api,a,async c=>{
      const hidden=await c.query("SELECT tenant_id FROM fg_syndication_rules");
      assert.deepEqual(hidden.rows.map(r=>r.tenant_id),[a.tenantId]);
      const hints=await c.query("SELECT tenant_id FROM fg_syndication_hints");
      assert.deepEqual(hints.rows.map(r=>r.tenant_id),[a.tenantId]);
      const modified=await c.query("UPDATE fg_syndication_hints SET next_due=now() WHERE tenant_id=$1",[b.tenantId]);
      assert.equal(modified.rowCount,0);
    });
    await setTenantPause(api,b,true);
    const results=await Promise.all([
      admitDueSyndication(runner,a.tenantId,[trend],policies,digest),
      admitDueSyndication(runner,a.tenantId,[trend],policies,digest),
      admitDueSyndication(runner,b.tenantId,[trend],policies,digest),
    ]);
    assert.equal(results[0]!+results[1]!,2);
    assert.equal(results[2],0);
    const jobs=await admin.query("SELECT tenant_id,status,post_json FROM fg_tenant_jobs");
    assert.equal(jobs.rows.length,2);
    assert.ok(jobs.rows.every(r=>r.tenant_id===a.tenantId&&r.status==="queued"&&r.post_json.text.endsWith(trend.url)));
    // Simulate cancellation solely in this disposable test DB; no fake remote receipts.
    await admin.query("UPDATE fg_tenant_jobs SET status='cancelled' WHERE tenant_id=$1",[a.tenantId]);
    await setSyndicationRule(api,a,rule,digest);
    assert.equal(await admitDueSyndication(runner,a.tenantId,[{...trend,title:"Changed headline"}],policies,digest),0);
    await setSyndicationRule(api,a,rule,digest);
    const changed=syndicationPolicyDigest([{...source,url:"https://feed.example.com/new"}],policies);
    assert.equal(await admitDueSyndication(runner,a.tenantId,[{...trend,url:"https://news.example.com/new"}],policies,changed),0);
    assert.equal((await getSyndicationRule(api,a,changed))?.enabled,false);
    await setTenantPause(api,b,false);
    await setSyndicationRule(api,b,rule,digest);
    assert.equal(await admitDueSyndication(runner,b.tenantId,[trend],policies,digest),2);
    await setSyndicationRule(api,a,{...rule,enabled:false},digest);
    assert.equal(await admitDueSyndication(runner,a.tenantId,[trend],policies,digest),0);

    const workerConfig = loadConfig({ APP_ENV: "test", PUBLISH_MODE: "dry-run", TENANT_PUBLISHING_ONLY: "true" });
    let calls = 0;
    const cycle = () => processTenantPublishing(worker, key, workerConfig, {
      deliver: async claim => {
        assert.equal(claim.tenantId, b.tenantId);
        if (++calls === 1) return { platformPostId: "accepted_fixture" };
        throw new Error("fixture disconnected after dispatch");
      },
    });
    assert.deepEqual(await cycle(), { processed: 1, accepted: 1, uncertain: 0 });
    assert.deepEqual(await cycle(), { processed: 1, accepted: 0, uncertain: 1 });
    assert.deepEqual(await cycle(), { processed: 0, accepted: 0, uncertain: 0 });
    assert.equal(calls, 2);
    const history = await admin.query(
      "SELECT status,result_json,error_code FROM fg_tenant_jobs WHERE tenant_id=$1 ORDER BY status",
      [b.tenantId],
    );
    assert.equal(history.rows[0]?.error_code, "remote_publish_uncertain_or_failed");
    assert.equal(history.rows[1]?.result_json?.platformPostId, "accepted_fixture");
    const quota = await admin.query(
      "SELECT count(*)::int AS count FROM fg_daily_send_quotas WHERE tenant_id=$1", [b.tenantId],
    );
    assert.equal(quota.rows[0]?.count, 2);
  } finally {await Promise.all([admin.end(),api.end(),runner.end(),worker.end()]);}
});
