import assert from "node:assert/strict";
import test from "node:test";
import { provisionTenantOwner } from "../src/tenant-provision.ts";
const org="org_abc123";
function fake(options:{owner?:string;prior?:boolean;wrongRole?:boolean}={}){
  const statements:string[]=[];
  let tenantId:string|undefined;
  const pool={async query(){return {rows:[]};},async connect(){return {
    async query(sql:string,args?:unknown[]){
      statements.push(sql);
      if(sql.includes("SELECT set_config"))tenantId=String(args?.[0]);
      if(sql.includes("SELECT tenant_id FROM fg_auth_organizations"))
        return {rows:tenantId?[{tenant_id:tenantId}]:[]};
      if(sql.includes("SELECT auth_user_id FROM fg_members"))
        return {rows:options.owner?[{auth_user_id:options.owner}]:[]};
      if(sql.includes("RETURNING auth_user_id"))
        return {rows:options.prior?[]:[{auth_user_id:"owner"}]};
      if(sql.includes("SELECT role FROM fg_members"))
        return {rows:[{role:options.wrongRole?"viewer":"owner"}]};
      return {rows:[]};
    },
    release(){},
  };}};
  return {pool,statements};
}
test("owner is provisioned only after mapping and RLS scope",async()=>{
 const f=fake();
 const res=await provisionTenantOwner(f.pool,{
   organizationId:org,ownerUserId:"owner",label:"Test tenant",
 });
 assert.match(res.tenantId,/^[a-f0-9-]{36}$/);
 assert.equal(res.created,true);
 assert.ok(f.statements.some(s=>s.includes("pg_advisory_xact_lock")));
 assert.ok(f.statements.some(s=>s.includes("tenant.owner_enrolled")));
 assert.equal(f.statements.at(-1),"COMMIT");
});
test("conflicting existing owner rejects and rolls back",async()=>{
 const f=fake({owner:"other"});
 await assert.rejects(provisionTenantOwner(f.pool,{
   organizationId:org,ownerUserId:"owner",label:"Test tenant",
 }),/tenant_owner_conflict/);
 assert.equal(f.statements.at(-1),"ROLLBACK");
});
test("no public-input magic owner IDs accepted",async()=>{
 const f=fake();
 await assert.rejects(provisionTenantOwner(f.pool,{
   organizationId:"bad org",ownerUserId:"owner",label:"Test tenant",
 }),/invalid_tenant_enrollment/);
 assert.equal(f.statements.length,0);
});

test("operator cannot grant a new owner or unverified role",async()=>{
 const {changeTenantMember}=await import("../src/tenant-provision.ts");
 const f=fake();
 await assert.rejects(changeTenantMember(f.pool,{
   organizationId:org,authUserId:"member",action:"grant",role:"owner" as never,
 }),/invalid_member_change/);
 assert.equal(f.statements.length,0);
});
