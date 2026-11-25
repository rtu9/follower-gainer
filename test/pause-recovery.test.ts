import assert from "node:assert/strict";
import test from "node:test";
import { refreshTenantScheduleHint } from "../src/scheduler-due.ts";
import { claimTenantJob, acknowledgeTenantJob, processTenantPublishing } from "../src/tenant-worker.ts";
import { enqueueTenantPost, setTenantPause, disconnectTenantAccount, type TenantPool, type TenantPrincipal } from "../src/tenant-publishing.ts";
const tenant = "0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const account = "6bff9d41-c5ae-4599-a481-48c46b67acb0";
const job = "2c103570-bf19-4dc8-901e-fc21dfdd5220";
const owner: TenantPrincipal = { tenantId: tenant, authUserId: "owner", role: "owner" };
const processingDue = new Date("2026-11-25T00:20:00Z");
const post = { platform: "x" as const, text: "Test only", media: [], scheduledAt: null };
function fixture(paused: boolean, nextDue: Date | null = null) {
  const calls: Array<{sql: string; args?: unknown[]}> = [];
  const pool: TenantPool = {
    async query(sql, args) {
      calls.push({sql,args});
      return {rows: sql.includes("fg_due_tenants") ? [{tenant_id: tenant}] : []};
    },
    async connect() { return {
      async query(sql: string, args?: unknown[]) {
        calls.push({sql,args});
        if (sql.includes("INSERT INTO fg_tenant_settings")) paused = args?.[0] === true;
        if (sql.includes("SELECT publishing_paused")) return {rows: [{publishing_paused: paused}]};
        if (sql.includes("SELECT min(next_due)")) return {rows: [{next_due: nextDue}]};
        if (sql.includes("INSERT INTO fg_tenant_jobs")) return {rows: [{id: job,status:"queued"}]};
        if (sql.includes("UPDATE fg_accounts")) return {rows: [{id:account}]};
        if (sql.includes("status=$3,result_json")) return {rows: [{id:job}]};
        return {rows: []};
      }, release() { calls.push({sql:"RELEASE"}); },
    }; },
  };
  return {pool,calls};
}
function index(calls: ReturnType<typeof fixture>["calls"], fragment: string) {
  const i = calls.findIndex(x => x.sql.includes(fragment));
  assert.ok(i >= 0, "missing SQL: " + fragment);
  return i;
}
function assertHintUnderLock(calls: ReturnType<typeof fixture>["calls"]) {
  assert.ok(index(calls,"pg_advisory_xact_lock") < index(calls,"SELECT min(next_due)"));
  assert.ok(index(calls,"SELECT min(next_due)") < index(calls,"COMMIT"));
}
test("paused tenant still recovers stale processing and never claims or reserves new work", async () => {
  const f = fixture(true);
  const result = await claimTenantJob(f.pool, tenant, "unused-test-key");
  assert.equal(result, null);
  assert.ok(index(f.calls,"post.recovered_uncertain") < index(f.calls,"SELECT min(next_due)"));
  assert.match(f.calls[index(f.calls,"post.recovered_uncertain")]!.sql,/updated_at <= now\(\)-interval '10 minutes'/);
  assert.ok(!f.calls.some(x => /WITH candidate|fg_daily_send_quotas|FROM fg_accounts/.test(x.sql)));
  assertHintUnderLock(f.calls);
});
test("paused recovery never invokes provider and commits reconciliation transaction", async () => {
  const f=fixture(true,processingDue);
  let sends=0;
  const result=await processTenantPublishing(f.pool,"unused-test-key",{
    requestTimeoutMs: 1000, x:{apiBaseUrl:"https://api.x.com",accessToken:null},
    linkedin:{apiBaseUrl:"https://api.linkedin.com",apiVersion:null,authorUrn:null,accessToken:null},
    instagram:{apiBaseUrl:"https://graph.facebook.com",graphVersion:null,accountId:null,accessToken:null},
  },{deliver:async()=>{sends++;throw Error("must not send");}});
  assert.deepEqual(result,{processed:0,accepted:0,uncertain:0});
  assert.equal(sends,0);
  assert.ok(index(f.calls,"post.recovered_uncertain") < index(f.calls,"COMMIT"));
  assert.deepEqual(f.calls[index(f.calls,"INSERT INTO fg_tenant_schedule_hints")]!.args,[processingDue]);
});
test("pause and resume both refresh hints under the same lock and preserve owner authority", async () => {
  for (const pause of [true,false]) {
    const f=fixture(!pause,processingDue);
    assert.deepEqual(await setTenantPause(f.pool,owner,pause),{publishingPaused:pause});
    assert.ok(index(f.calls,"INSERT INTO fg_tenant_settings") < index(f.calls,"SELECT min(next_due)"));
    assertHintUnderLock(f.calls);
  }
  const f=fixture(false);
  await assert.rejects(setTenantPause(f.pool,{...owner,role:"editor"},true),/tenant_role_forbidden/);
  assert.equal(f.calls.length,0);
});
test("enqueue while paused recomputes durable hint instead of forcing queued work due", async () => {
  const f=fixture(true,processingDue);
  assert.equal((await enqueueTenantPost(f.pool,owner,account,"test-key-1234",post)).created,true);
  assert.ok(index(f.calls,"INSERT INTO fg_tenant_jobs") < index(f.calls,"SELECT min(next_due)"));
  assertHintUnderLock(f.calls);
  assert.deepEqual(f.calls[index(f.calls,"INSERT INTO fg_tenant_schedule_hints")]!.args,[processingDue]);
});
test("disconnect updates hint under lock after cancelling only queued work", async () => {
  const f=fixture(true);
  assert.equal(await disconnectTenantAccount(f.pool,owner,account),true);
  assert.ok(index(f.calls,"pg_advisory_xact_lock") < index(f.calls,"UPDATE fg_accounts"));
  assert.ok(index(f.calls,"status='cancelled'") < index(f.calls,"SELECT min(next_due)"));
  assertHintUnderLock(f.calls);
});
test("queued eligibility respects pause, processing deadline does not, idle hint is excluded without DELETE grant", async () => {
  const f=fixture(true);
  await refreshTenantScheduleHint(await f.pool.connect());
  const [queued,processing]=f.calls[0]!.sql.split("UNION ALL");
  assert.match(queued!,/NOT EXISTS[\s\S]*fg_tenant_settings[\s\S]*publishing_paused/);
  assert.match(processing!,/status='processing'/);
  assert.doesNotMatch(processing!,/publishing_paused/);
  assert.match(f.calls[1]!.sql,/SET next_due='infinity'::timestamptz/);
  assert.doesNotMatch(f.calls[1]!.sql,/DELETE/);
});
test("acknowledgment after pause remains fenced and refreshes the hint without a new claim", async () => {
  const f=fixture(true);
  await acknowledgeTenantJob(f.pool,{tenantId:tenant,id:job,attempts:1},{platformPostId:"test-receipt"});
  assert.match(f.calls[index(f.calls,"status=$3,result_json")]!.sql,/attempts=\$2 AND status='processing'/);
  assertHintUnderLock(f.calls);
  assert.match(f.calls[index(f.calls,"SET next_due='infinity'")]!.sql,/current_setting\('app.tenant_id'\)/);
});
