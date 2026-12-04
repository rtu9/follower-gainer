import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { processTenantPublishing } from "../src/tenant-worker.ts";
import { encryptAccountToken } from "../src/tenant-publishing.ts";
const tenantId="0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const jobId="6bff9d41-c5ae-4599-a481-48c46b67acb0";
const accountId="2c103570-bf19-4dc8-901e-fc21dfdd5220";
function fake(){
 const key=randomBytes(32).toString("base64");
 const crypt=encryptAccountToken("test-account-token",key);
 const commands:string[]=[];
 const commandParameters:unknown[][]=[];
 let claimed=false;
 const pool={
  async query(sql:string, params:unknown[]=[]){
    commands.push(sql);
    commandParameters.push(params);
    if(sql.includes("fg_due_tenants"))return {rows:[{tenant_id:tenantId}]};
    return {rows:[]};
  },
  async connect(){return {
    async query(sql:string, params:unknown[]=[]){
      commands.push(sql);
      commandParameters.push(params);
      if(sql.includes("UPDATE fg_tenant_jobs j")){
        if(claimed)return {rows:[]};
        claimed=true;
        return {rows:[{
          id:jobId,account_id:accountId,attempts:1,
          post_json:{platform:"x",text:"Approved update",media:[],scheduledAt:null},
        }]};
      }
      if(sql.includes("FROM fg_accounts"))return {rows:[{
        platform:"x",token_ciphertext:crypt.ciphertext,
        token_iv:crypt.iv,token_tag:crypt.tag,
        author_urn:null,instagram_account_id:null,
      }]};
      if(sql.includes("INSERT INTO fg_daily_send_quotas"))
        return {rows:[{reserved:1}]};
      if(sql.includes("SELECT min(greatest"))
        return {rows:[{next_due:null}]};
      if(sql.includes("UPDATE fg_tenant_jobs SET"))return {rows:[{id:jobId}]};
      return {rows:[]};
    },release(){commands.push("RELEASE");commandParameters.push([]);},
  };}
 };
 return {pool,key,commands,commandParameters};
}
const cfg={
 requestTimeoutMs:2000,
 x:{apiBaseUrl:"https://api.x.com",accessToken:null},
 linkedin:{apiBaseUrl:"https://api.linkedin.com",apiVersion:null,authorUrn:null,accessToken:null},
 instagram:{apiBaseUrl:"https://graph.facebook.com",graphVersion:null,accountId:null,accessToken:null},
};
test("tenant worker commits claim before provider and records genuine receipt",async()=>{
 const f=fake();let calls=0;
 const result=await processTenantPublishing(f.pool,f.key,cfg,{
   deliver:async claim=>{
     calls++;
     assert.equal(claim.token,"test-account-token");
     assert.equal(f.commands.filter(x=>x==="COMMIT").length,1);
     return {platformPostId:"remote-123",platform:"x"};
   },
 });
 assert.deepEqual(result,{processed:1,accepted:1,uncertain:0});
 assert.equal(calls,1);
 assert.ok(f.commands.some(x=>x.includes("FOR UPDATE OF j SKIP LOCKED")));
 assert.equal(f.commands.filter(x=>x==="COMMIT").length,2);
});
test("ambiguous provider outcomes are terminal, never automatically replayed",async()=>{
 const f=fake();let calls=0;
 const result=await processTenantPublishing(f.pool,f.key,cfg,{
   deliver:async()=>{
     calls++;throw Error("timeout after accepted write");
   },
 });
 assert.deepEqual(result,{processed:1,accepted:0,uncertain:1});
 assert.equal(calls,1);
 assert.ok(f.commands.some(x=>x.includes("remote_publish_uncertain_or_failed")));
 assert.equal(f.commands.filter(x=>x==="COMMIT").length,2);
});

test("quota reservation occurs before provider and is tenant/account/day atomic",async()=>{
 const f=fake();
 let observed=false;
 await processTenantPublishing(f.pool,f.key,cfg,{
   deliver:async()=>{
     observed=f.commands.some(sql=>sql.includes("ON CONFLICT(tenant_id,account_id,utc_day)"));
     return {platformPostId:"remote-id-23"};
   },
 });
 assert.equal(observed,true);
 assert.ok(f.commands.some(sql=>sql.includes("fg_tenant_schedule_hints")));
});

test("reconciliation never marks pre-provider failures as published",async()=>{
 const {reconcileTenantJob}=await import("../src/tenant-publishing.ts");
 const f=fake();
 await reconcileTenantJob(f.pool,{
   tenantId,authUserId:"owner",role:"owner",
 },jobId,"verified-remote-123");
 assert.ok(!f.commands.some(sql=>sql.includes("status='published'")&&
   !sql.includes("remote_publish_uncertain_or_failed")));
});

test("worker probes stale processing attempts without adding them to the queue",async()=>{
 const f=fake();
 await processTenantPublishing(f.pool,f.key,cfg,{
   deliver:async()=>({platformPostId:"remote-id-223"}),
 });
 assert.ok(f.commands.some(sql=>sql.includes("post.recovered_uncertain")));
 assert.ok(f.commands.some(sql=>sql.includes("interval '10 minutes'")));
 assert.ok(!f.commands.some(sql=>/SET\s+status='queued'/i.test(sql)&&
   sql.includes("status='processing'")));
});

test("tenant grants cannot be sent to a configured non-provider host",async()=>{
  const f=fake();
  let requests=0;
  const result=await processTenantPublishing(f.pool,f.key,{
    ...cfg,x:{...cfg.x,apiBaseUrl:"https://untrusted.example.invalid"},
  },{
    fetchImpl:async()=>{requests++;throw Error("must not be called");},
  });
  assert.equal(requests,0);
  assert.equal(result.processed,1);
  assert.equal(result.uncertain,1);
  assert.ok(f.commands.some(sql=>sql.includes("remote_publish_uncertain_or_failed")));
});

test("successful provider acknowledgement refreshes the next due time",async()=>{
 const f=fake();
 await processTenantPublishing(f.pool,f.key,cfg,{
   deliver:async()=>({platformPostId:"remote-confirmed-12"}),
 });
 const audit=f.commands.findIndex((sql,index)=>
   sql.includes("INSERT INTO fg_tenant_audit")&&f.commandParameters[index]?.[0]==="post.accepted",
 );
 assert.ok(audit>=0);
 assert.ok(f.commands.slice(audit+1).some(x=>x.includes("SELECT min(next_due)")));
 assert.ok(f.commands.filter(x=>x.includes("pg_advisory_xact_lock")).length>=2);
});
