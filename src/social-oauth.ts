import { createHash, randomBytes } from "node:crypto";
import type { Platform } from "./types.ts";
import {
  encryptAccountToken,decryptAccountToken,requireRole,
  tenantTransaction,storeProviderAuthorizedAccount,
  type TenantPool,type TenantPrincipal,
} from "./tenant-publishing.ts";

const STATE=/^[A-Za-z0-9_-]{43}$/;
const ID=/^[A-Za-z0-9_:-]{2,256}$/;
export type OAuthConfiguration={
  publicOrigin:string;
  xClientId?:string; xClientSecret?:string;
  linkedinClientId?:string;linkedinClientSecret?:string;
  metaClientId?:string;metaClientSecret?:string;metaVersion?:string;
};
export type AuthorizedProfile={
  platform:Platform;
  remoteSubject:string;displayLabel:string;
  accessToken:string;expiresAt?:Date|null;
  authorUrn?:string;instagramAccountId?:string;
};
function oauthParams(input:Record<string,string>){
  return new URLSearchParams(input).toString();
}
function appConfig(cfg:OAuthConfiguration,platform:Platform){
  if(!/^https:\/\/[^/?#]+$/.test(cfg.publicOrigin)||
     new URL(cfg.publicOrigin).origin!==cfg.publicOrigin)
    throw Error("invalid_oauth_redirect_origin");
  const redirectUri=cfg.publicOrigin+"/oauth/"+platform+"/callback";
  switch(platform){
    case "x":
      if(!cfg.xClientId)throw Error("x_oauth_not_configured");
      return {clientId:cfg.xClientId,redirectUri};
    case "linkedin":
      if(!cfg.linkedinClientId||!cfg.linkedinClientSecret)
        throw Error("linkedin_oauth_not_configured");
      return {clientId:cfg.linkedinClientId,redirectUri};
    case "instagram":
      if(!cfg.metaClientId||!cfg.metaClientSecret||
         !/^v[0-9]+\.[0-9]+$/.test(cfg.metaVersion||""))
        throw Error("instagram_oauth_not_configured");
      return {clientId:cfg.metaClientId,redirectUri};
  }
  throw Error("unsupported_oauth_provider");
}
/** Creates a one-use, tenant/user-specific OAuth state. Never returns a token. */
export async function beginSocialOAuth(
  pool:TenantPool,principal:TenantPrincipal,platform:Platform,
  cfg:OAuthConfiguration,tokenKey:string,
):Promise<{authorizationUrl:string}> {
  requireRole(principal,["owner","admin"]);
  const c=appConfig(cfg,platform);
  const state=randomBytes(32).toString("base64url");
  const stateHash=createHash("sha256").update(state).digest();
  const verifier=platform==="x"?randomBytes(48).toString("base64url"):null;
  const encrypted=verifier?encryptAccountToken(verifier,tokenKey):null;
  await tenantTransaction(pool,principal,async db=>{
    await db.query(
      `INSERT INTO fg_oauth_states
       (tenant_id,state_sha256,auth_user_id,platform,
        verifier_ciphertext,verifier_iv,verifier_tag,expires_at)
       VALUES(current_setting('app.tenant_id')::uuid,$1,$2,$3,$4,$5,$6,
         now()+interval '10 minutes')`,
      [stateHash,principal.authUserId,platform,
       encrypted?.ciphertext??null,encrypted?.iv??null,encrypted?.tag??null],
    );
  });
  let authorizationUrl:string;
  if(platform==="x"){
    const challenge=createHash("sha256").update(verifier!).digest("base64url");
    authorizationUrl="https://x.com/i/oauth2/authorize?"+oauthParams({
      response_type:"code",client_id:c.clientId,redirect_uri:c.redirectUri,
      scope:"tweet.read tweet.write users.read offline.access",
      state,code_challenge:challenge,code_challenge_method:"S256",
    });
  }else if(platform==="linkedin"){
    authorizationUrl="https://www.linkedin.com/oauth/v2/authorization?"+
      oauthParams({response_type:"code",client_id:c.clientId,redirect_uri:c.redirectUri,
        scope:"openid profile w_member_social",state});
  }else{
    authorizationUrl="https://www.facebook.com/"+cfg.metaVersion+"/dialog/oauth?"+
      oauthParams({response_type:"code",client_id:c.clientId,
        redirect_uri:c.redirectUri,
        scope:"instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement",
        state});
  }
  return {authorizationUrl};
}
export async function consumeSocialOAuthState(
  pool:TenantPool,principal:TenantPrincipal,platform:Platform,
  state:string,keyRaw:string,
):Promise<string|null> {
  requireRole(principal,["owner","admin"]);
  if(!STATE.test(state))throw Error("invalid_oauth_state");
  return tenantTransaction(pool,principal,async db=>{
    const res=await db.query(
      `DELETE FROM fg_oauth_states
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND state_sha256=$1 AND auth_user_id=$2 AND platform=$3
         AND expires_at>now()
       RETURNING verifier_ciphertext,verifier_iv,verifier_tag`,
      [createHash("sha256").update(state).digest(),principal.authUserId,platform],
    );
    if(res.rows.length!==1)throw Error("oauth_state_expired_or_used");
    const row=res.rows[0];
    if(platform!=="x")return null;
    if(!Buffer.isBuffer(row.verifier_ciphertext)||
       !Buffer.isBuffer(row.verifier_iv)||!Buffer.isBuffer(row.verifier_tag))
      throw Error("oauth_state_invalid");
    return decryptAccountToken({
      ciphertext:row.verifier_ciphertext,iv:row.verifier_iv,tag:row.verifier_tag,
    },keyRaw);
  });
}
async function jsonRequest(
  url:string,init:RequestInit,fetchImpl:typeof fetch,
):Promise<Record<string,unknown>> {
  const res=await fetchImpl(url,{
    ...init,redirect:"error",signal:AbortSignal.timeout(10000),
  });
  if(!res.ok||!(res.headers.get("content-type")||"").includes("application/json"))
    throw Error("oauth_provider_unavailable");
  if(Number(res.headers.get("content-length")||0)>65536)
    throw Error("oauth_provider_response_large");
  const raw=await res.text();
  if(raw.length>65536)throw Error("oauth_provider_response_large");
  let parsed:unknown;
  try{parsed=JSON.parse(raw);}catch{throw Error("oauth_provider_invalid_response");}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))
    throw Error("oauth_provider_invalid_response");
  return parsed as Record<string,unknown>;
}
function expiresAt(seconds:unknown):Date|null {
  return typeof seconds==="number"&&Number.isSafeInteger(seconds)&&
    seconds>0&&seconds<=60*60*24*90
    ? new Date(Date.now()+Math.max(0,seconds-120)*1000) : null;
}
function bearer(value:unknown):string {
  if(typeof value!=="string"||value.length<8||value.length>16000)
    throw Error("oauth_provider_missing_access");
  return value;
}
function validId(value:unknown):string {
  if(typeof value!=="string"||!ID.test(value))
    throw Error("oauth_provider_invalid_identity");
  return value;
}
export async function exchangeSocialOAuthCode(
  platform:Platform,code:string,verifier:string|null,
  cfg:OAuthConfiguration,fetchImpl:typeof fetch=fetch,
):Promise<AuthorizedProfile[]> {
  if(!code||code.length>4096||/\s/.test(code))
    throw Error("invalid_oauth_code");
  const {clientId,redirectUri}=appConfig(cfg,platform);
  if(platform==="x"){
    if(!verifier||!cfg.xClientSecret)throw Error("x_oauth_not_configured");
    const basic=Buffer.from(clientId+":"+cfg.xClientSecret).toString("base64");
    const data=await jsonRequest("https://api.x.com/2/oauth2/token",{
      method:"POST",
      headers:{"content-type":"application/x-www-form-urlencoded",
        authorization:"Basic "+basic},
      body:oauthParams({grant_type:"authorization_code",code,redirect_uri:redirectUri,
        code_verifier:verifier}),
    },fetchImpl);
    const access=bearer(data.access_token);
    const user=await jsonRequest("https://api.x.com/2/users/me",{
      method:"GET",headers:{authorization:"Bearer "+access},
    },fetchImpl);
    const profile=(user.data&&typeof user.data==="object")?
      user.data as Record<string,unknown>:{};
    return [{
      platform,remoteSubject:validId(profile.id),accessToken:access,
      displayLabel:typeof profile.username==="string"?
        "@"+profile.username.slice(0,100):"X account",
      expiresAt:expiresAt(data.expires_in),
    }];
  }
  if(platform==="linkedin"){
    const data=await jsonRequest("https://www.linkedin.com/oauth/v2/accessToken",{
      method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},
      body:oauthParams({grant_type:"authorization_code",code,
        client_id:clientId,client_secret:cfg.linkedinClientSecret!,
        redirect_uri:redirectUri}),
    },fetchImpl);
    const access=bearer(data.access_token);
    const profile=await jsonRequest("https://api.linkedin.com/v2/userinfo",{
      method:"GET",headers:{authorization:"Bearer "+access},
    },fetchImpl);
    const id=validId(profile.sub);
    return [{
      platform,remoteSubject:id,accessToken:access,
      displayLabel:typeof profile.name==="string"?
        profile.name.slice(0,256):"LinkedIn member",
      authorUrn:"urn:li:person:"+id,expiresAt:expiresAt(data.expires_in),
    }];
  }
  const v=cfg.metaVersion!;
  const token=await jsonRequest("https://graph.facebook.com/"+v+"/oauth/access_token?"+
    oauthParams({client_id:clientId,client_secret:cfg.metaClientSecret!,
      redirect_uri:redirectUri,code}),{
      method:"GET",headers:{accept:"application/json"},
    },fetchImpl);
  const access=bearer(token.access_token);
  const pages=await jsonRequest(
    "https://graph.facebook.com/"+v+"/me/accounts?"+
    oauthParams({fields:"id,name,access_token,instagram_business_account{id,username}",
      limit:"25"}),{
      method:"GET",headers:{authorization:"Bearer "+access},
    },fetchImpl);
  const entries=pages.data;
  if(!Array.isArray(entries))throw Error("oauth_provider_invalid_response");
  const connected:AuthorizedProfile[]=[];
  for(const value of entries.slice(0,25)){
    if(!value||typeof value!=="object")continue;
    const page=value as Record<string,unknown>;
    const ig=page.instagram_business_account;
    if(!ig||typeof ig!=="object")continue;
    const meta=ig as Record<string,unknown>;
    const subject=validId(meta.id);
    connected.push({
      platform:"instagram",remoteSubject:subject,
      displayLabel:typeof meta.username==="string"?
        "@"+meta.username.slice(0,100):"Instagram professional",
      instagramAccountId:subject,
      // This must be a Page grant for Facebook Login. Never use a Facebook
      // app-token or visitor's raw login code for Instagram publishing.
      accessToken:bearer(page.access_token),
      expiresAt:expiresAt(token.expires_in),
    });
  }
  if(!connected.length)throw Error("no_eligible_professional_account");
  return connected;
}
/** A callback must recheck the same Better Auth user AND organization. */
export async function completeSocialOAuth(
  pool:TenantPool,principal:TenantPrincipal,platform:Platform,
  state:string,code:string,cfg:OAuthConfiguration,keyRaw:string,
  fetchImpl:typeof fetch=fetch,
):Promise<{connected:number}> {
  const verifier=await consumeSocialOAuthState(
    pool,principal,platform,state,keyRaw);
  const profiles=await exchangeSocialOAuthCode(
    platform,code,verifier,cfg,fetchImpl);
  let connected=0;
  for(const profile of profiles){
    await storeProviderAuthorizedAccount(pool,principal,profile,keyRaw);
    connected++;
  }
  return {connected};
}
