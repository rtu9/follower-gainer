import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createTenantRouter } from "../src/tenant-api.ts";
const tenant="0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const account="6bff9d41-c5ae-4599-a481-48c46b67acb0";
function fake(){
 const queries:string[]=[];
 const pool={
  async query(sql:string){queries.push(sql);return {rows:[{tenant_id:tenant}]};},
  async connect(){return {
   async query(sql:string){
    queries.push(sql);
    if(sql.includes("FROM fg_members"))return {rows:[{role:"editor"}]};
    if(sql.includes("FROM fg_accounts"))
      return {rows:[{id:account,platform:"x",remote_subject:"remote",
        display_label:"Test X",enabled:true,token_expires_at:null}]};
    if(sql.includes("FROM fg_tenant_jobs"))return {rows:[]};
    if(sql.includes("INSERT INTO fg_tenant_jobs"))return {rows:[{id:account,status:"queued"}]};
    return {rows:[]};
   },release() {},
  };},
 };
 return {pool,queries};
}
async function app(){
 const f=fake();
 const auth=async()=>Response.json({
   user:{id:"user-1"},
   session:{id:"sess-1",activeOrganizationId:"org_123",
     expiresAt:new Date(Date.now()+60000).toISOString()},
 });
 const router=createTenantRouter({
   pool:f.pool,authOrigin:"https://auth.example.com",
   publicOrigin:"https://app.example.com",
   fetchImpl:auth,
 });
 const server=createServer(async(req,res)=>{await router(req,res);});
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();assert.ok(addr&&typeof addr==="object");
 return {origin:"http://127.0.0.1:"+addr.port,server,...f};
}
test("tenant API reads verified membership and omits access tokens",async()=>{
 const a=await app();
 try{
  const response=await fetch(a.origin+"/v1/me/accounts",{headers:{cookie:"session=opaque"}});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.items[0].platform,"x");
  assert.equal(JSON.stringify(result).includes("accessToken"),false);
  assert.ok(a.queries.some(s=>s.includes("set_config('app.tenant_id'")));
 }finally{a.server.close();await once(a.server,"close");}
});
test("Origin rejects cross-site write BEFORE session or database",async()=>{
 const a=await app();a.queries.length=0;
 try{
  const response=await fetch(a.origin+"/v1/me/posts",{
   method:"POST",headers:{origin:"https://evil.example",
     cookie:"session=opaque","content-type":"application/json"},
   body:JSON.stringify({accountId:account,text:"Hello",requestKey:"key-12345678"}),
  });
  assert.equal(response.status,403);
  assert.equal(a.queries.length,0);
 }finally{a.server.close();await once(a.server,"close");}
});
test("tenant posts are enqueued for account derived from scoped SQL",async()=>{
 const a=await app();
 try{
  const response=await fetch(a.origin+"/v1/me/posts",{
   method:"POST",headers:{origin:"https://app.example.com",
     cookie:"session=opaque","content-type":"application/json"},
   body:JSON.stringify({accountId:account,text:"Hello",requestKey:"key-12345678"}),
  });
  assert.equal(response.status,202);
  assert.ok(a.queries.some(s=>s.includes("INSERT INTO fg_tenant_jobs")));
 }finally{a.server.close();await once(a.server,"close");}
});
test("unauthenticated requests never query tenant records",async()=>{
 const a=await app();a.queries.length=0;
 try{
  const response=await fetch(a.origin+"/v1/me/posts");
  assert.equal(response.status,401);
  assert.equal(a.queries.length,0);
 }finally{a.server.close();await once(a.server,"close");}
});
