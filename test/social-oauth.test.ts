import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  beginSocialOAuth,consumeSocialOAuthState,exchangeSocialOAuthCode,
} from "../src/social-oauth.ts";
const tenant="0edfb9fc-b33d-4b18-a25b-2bc079de6528";
const owner={tenantId:tenant,authUserId:"owner",role:"owner" as const};
const key=randomBytes(32).toString("base64");
const cfg={publicOrigin:"https://follower.example.com",
  xClientId:"x-app",xClientSecret:"x-secret",
  linkedinClientId:"li-app",linkedinClientSecret:"li-secret",
  metaClientId:"meta-app",metaClientSecret:"meta-secret",metaVersion:"v25.0"};
function fake(){
 const commands:Array<{sql:string;values?:unknown[]}>=[];let saved:any[]|null=null;
 const pool={async query(){return {rows:[]};},async connect(){return {
   async query(sql:string,values?:unknown[]){
     commands.push({sql,values});
     if(sql.includes("INSERT INTO fg_oauth_states"))saved=values||null;
     if(sql.includes("DELETE FROM fg_oauth_states"))
       return {rows:saved?[{verifier_ciphertext:saved[3],
         verifier_iv:saved[4],verifier_tag:saved[5]}]:[]};
     return {rows:[]};
   },release(){},
 };}};
 return {pool,commands};
}
test("X uses one-time hashed state and PKCE S256 without exposing verifier",async()=>{
 const f=fake();
 const started=await beginSocialOAuth(f.pool,owner,"x",cfg,key);
 const url=new URL(started.authorizationUrl);
 assert.equal(url.hostname,"x.com");
 assert.equal(url.searchParams.get("code_challenge_method"),"S256");
 assert.equal(url.searchParams.get("scope")?.includes("tweet.write"),true);
 assert.equal(started.authorizationUrl.includes("x-secret"),false);
 const state=url.searchParams.get("state")!;
 const recovered=await consumeSocialOAuthState(f.pool,owner,"x",state,key);
 assert.ok(recovered&&recovered.length>40);
 assert.equal(started.authorizationUrl.includes(recovered),false);
});
test("viewer cannot request account grants",async()=>{
 const f=fake();
 await assert.rejects(beginSocialOAuth(f.pool,{...owner,role:"viewer"},
   "x",cfg,key),/tenant_role_forbidden/);
 assert.equal(f.commands.length,0);
});
test("LinkedIn token exchange is server-side and binds verified member",async()=>{
 let n=0;
 const mock=async(input:RequestInfo|URL,init?:RequestInit)=>{
   n++;
   if(n===1){
     assert.equal(String(input),"https://www.linkedin.com/oauth/v2/accessToken");
     assert.equal(init?.method,"POST");
     assert.ok(String(init?.body).includes("client_secret=li-secret"));
     return Response.json({access_token:"secret-access-token",expires_in:3600});
   }
   assert.equal(String(input),"https://api.linkedin.com/v2/userinfo");
   return Response.json({sub:"Member_123",name:"Test Member"});
 };
 const accounts=await exchangeSocialOAuthCode("linkedin","authcode",null,cfg,mock);
 assert.equal(accounts[0]?.authorUrn,"urn:li:person:Member_123");
 assert.equal(accounts[0]?.accessToken,"secret-access-token");
});
test("Instagram cannot connect consumer/no linked professional account",async()=>{
 let n=0;
 const mock=async()=>{
   n++;
   return Response.json(n===1?{access_token:"test-user-token-12345"}:{data:[]});
 };
 await assert.rejects(exchangeSocialOAuthCode("instagram","code",null,cfg,mock),
   /no_eligible_professional_account/);
});
