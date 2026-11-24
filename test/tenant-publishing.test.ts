import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  encryptAccountToken,decryptAccountToken,tenantTransaction,
  enqueueTenantPost,resolveTenantPrincipal,disconnectTenantAccount,
} from "../src/tenant-publishing.ts";
import type { TenantPrincipal } from "../src/tenant-publishing.ts";
const tenant="0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const account="6bff9d41-c5ae-4599-a481-48c46b67acb0";
const owner:TenantPrincipal={tenantId:tenant,authUserId:"owner-1",role:"owner"};
function fake(){
 const commands:Array<{sql:string;args?:unknown[]}>=[];let released=0;
 const pool={
   async query(sql:string,args?:unknown[]){
     commands.push({sql,args});
     if(sql.includes("fg_auth_organizations"))return {rows:[{tenant_id:tenant}]};
     return {rows:[]};
   },
   async connect(){return {
     async query(sql:string,args?:unknown[]){
       commands.push({sql,args});
       if(sql.includes("FROM fg_members"))return {rows:[{role:"owner"}]};
       if(sql.includes("INSERT INTO fg_tenant_jobs"))
         return {rows:[{id:account,status:"queued"}]};
       if(sql.includes("UPDATE fg_accounts"))return {rows:[{id:account}]};
       return {rows:[]};
     },release(){released++;}
   };},
 };
 return {pool,commands,releases:()=>released};
}
test("AES-GCM social grants round-trip and reject wrong encryption keys",()=>{
 const key=randomBytes(32).toString("base64"),wrong=randomBytes(32).toString("base64");
 const encrypted=encryptAccountToken("sensitive-token",key);
 assert.equal(decryptAccountToken(encrypted,key),"sensitive-token");
 assert.throws(()=>decryptAccountToken(encrypted,wrong));
 assert.equal(JSON.stringify(encrypted).includes("sensitive-token"),false);
});
test("Better Auth organization mapping is rechecked under tenant RLS",async()=>{
 const f=fake();
 const session=await resolveTenantPrincipal(f.pool,"org_abc","owner-1");
 assert.equal(session?.tenantId,tenant);
 assert.equal(session?.role,"owner");
 assert.ok(f.commands.some(c=>c.sql.includes("set_config('app.tenant_id'")));
 assert.ok(f.commands.some(c=>c.sql.includes("FROM fg_members")));
 assert.equal(f.commands.at(-1)?.sql,"COMMIT");
});
test("tenant queue is account-scoped, hashed and committed",async()=>{
 const f=fake();
 const result=await enqueueTenantPost(f.pool,owner,account,"request-key-12345",{
   platform:"x",text:"Hello",media:[],scheduledAt:null,
 });
 assert.equal(result.created,true);
 const insert=f.commands.find(c=>c.sql.includes("INSERT INTO fg_tenant_jobs"));
 assert.ok(insert?.sql.includes("a.enabled=true"));
 assert.ok(insert?.sql.includes("ON CONFLICT(tenant_id,account_id,idempotency_key)"));
 assert.equal(typeof insert?.args?.[3],"string");
 assert.equal(String(insert?.args?.[3]).length,64);
});
test("disconnection erases token grant and cancels queued posts",async()=>{
 const f=fake();const removed=await disconnectTenantAccount(f.pool,owner,account);
 assert.equal(removed,true);
 assert.ok(f.commands.some(c=>c.sql.includes("status='cancelled'")));
 assert.ok(f.commands.some(c=>c.sql.includes("token_ciphertext")));
});
test("tenant transaction rolls back on failure and releases DB session",async()=>{
 const f=fake();
 await assert.rejects(tenantTransaction(f.pool,owner,async()=>{throw Error("failed");}));
 assert.equal(f.commands.at(-1)?.sql,"ROLLBACK");
 assert.equal(f.releases(),1);
});

test("tenant pause is audited, locks claims and requires owner/admin",async()=>{
 const {setTenantPause}=await import("../src/tenant-publishing.ts");
 const f=fake();
 const changed=await setTenantPause(f.pool,owner,true);
 assert.equal(changed.publishingPaused,true);
 assert.ok(f.commands.some(x=>x.sql.includes("pg_advisory_xact_lock")));
 assert.ok(f.commands.some(x=>x.sql.includes("fg_tenant_settings")));
 assert.ok(f.commands.some(x=>x.args?.includes("publishing.paused")));
 await assert.rejects(setTenantPause(f.pool,{...owner,role:"viewer"},true),
   /tenant_role_forbidden/);
});
