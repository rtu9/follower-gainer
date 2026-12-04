import type { IncomingHttpHeaders } from "node:http";
import { randomUUID } from "node:crypto";
import { getSyndicationRule, setSyndicationRule, type SyndicationRule } from "./syndication-service.ts";
import type { SyndicationPolicy } from "./syndication.ts";
import { validatePost, ValidationError } from "./post.ts";
import {
  beginSocialOAuth,completeSocialOAuth,type OAuthConfiguration,
} from "./social-oauth.ts";
import {
  verifyBetterAuth,listTenantAccounts,listTenantJobs,enqueueTenantPost,
  disconnectTenantAccount,reconcileTenantJob,
  getTenantPause,setTenantPause,
  type TenantPool,type TenantPrincipal,
} from "./tenant-publishing.ts";

export type TenantRequest = AsyncIterable<Uint8Array | string> & {
  headers: IncomingHttpHeaders;
  method?: string;
  url?: string;
};
export type TenantResponse = {
  writeHead(status: number, headers: Record<string, string | number>): void;
  end(body?: string): void;
};

const MAX_BYTES=16384;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Config={pool:TenantPool;authOrigin:string;publicOrigin:string;
  signInPath?:string;
  fetchImpl?:typeof fetch;
  oauth?:{settings:OAuthConfiguration;tokenKey:string};
  syndication?:{policies:readonly SyndicationPolicy[];digest:string};};
function fail(res:TenantResponse,status:number,code:string){
  return json(res,status,{error:code});
}
function json(res:TenantResponse,status:number,data:unknown) {
  const payload=JSON.stringify(data);
  res.writeHead(status,{
    "content-type":"application/json; charset=utf-8",
    "cache-control":"no-store","x-content-type-options":"nosniff",
    "referrer-policy":"no-referrer",
    "content-length":Buffer.byteLength(payload),
  });
  res.end(payload);
}
const HTML_ESCAPE:Record<string,string>={
  "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;",
};
function esc(value:unknown):string{
  return String(value??"").replace(/[&<>"']/g,ch=>HTML_ESCAPE[ch]??ch);
}
function html(res:TenantResponse,status:number,body:string) {
  res.writeHead(status,{
    "content-type":"text/html; charset=utf-8",
    "cache-control":"no-store","x-content-type-options":"nosniff",
    "referrer-policy":"same-origin","x-frame-options":"DENY",
    "content-security-policy":"default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'",
  });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Follower Gainer workspace</title>
    <style>body{font:16px system-ui;margin:0;background:#f7f8fa;color:#18202d}
    main{max-width:1050px;margin:35px auto;padding:0 20px}
    section{padding:20px;margin:18px 0;border:1px solid #d8dce3;border-radius:12px;background:white}
    label{display:block;margin:12px 0;font-weight:600}
    input,textarea,select{font:inherit;padding:9px;max-width:100%;box-sizing:border-box}
    textarea{width:min(650px,100%);min-height:100px}
    button{min-height:44px;padding:10px 15px;background:#172554;color:white;border:0;border-radius:6px}
    .activity-table{overflow-x:auto;max-width:100%}
    table{border-collapse:collapse;width:100%;font-size:14px}
    td,th{padding:9px;text-align:left;border-bottom:1px solid #ddd;word-break:break-word}
    .muted{color:#4b5563}</style></head><body><main>
    <h1>Follower Gainer</h1>${body}</main></body></html>`);
}
async function body(req:TenantRequest):Promise<Record<string,unknown>>{
  let size=0;const parts:Buffer[]=[];
  for await (const chunk of req) {
    const b=Buffer.from(chunk);size+=b.length;
    if(size>MAX_BYTES)throw Error("body_too_large");
    parts.push(b);
  }
  const raw=Buffer.concat(parts).toString("utf8");
  const type=req.headers["content-type"]||"";
  if(typeof type!=="string")throw Error("invalid_content_type");
  if(type.startsWith("application/json")){
    try{
      const data=JSON.parse(raw) as unknown;
      if(!data||typeof data!=="object"||Array.isArray(data))throw Error();
      return data as Record<string,unknown>;
    }catch{throw Error("invalid_body");}
  }
  if(type.startsWith("application/x-www-form-urlencoded")){
    const entries=Object.fromEntries(new URLSearchParams(raw));
    return entries;
  }
  throw Error("invalid_content_type");
}
function isMutation(req:TenantRequest):boolean{
  return !["GET","HEAD","OPTIONS"].includes(req.method||"");
}
function goodOrigin(req:TenantRequest,allowed:string):boolean{
  const origin=req.headers.origin;
  return typeof origin==="string"&&origin===allowed;
}
function pathId(url:string,kind:"posts"|"accounts",action:"reconcile"|"disconnect"){
  return new RegExp("^/v1/me/"+kind+"/([0-9a-f-]{36})/"+action+"$","i").exec(url)?.[1]??null;
}
function workspace(principal:TenantPrincipal,accounts:Awaited<ReturnType<typeof listTenantAccounts>>,
  jobs:Awaited<ReturnType<typeof listTenantJobs>>,paused:boolean,
  syndication?:{policies:readonly SyndicationPolicy[];digest:string;rule:SyndicationRule|null}):string {
  const options=accounts.filter(a=>a.enabled).map(a=>
    `<option value="${esc(a.id)}">${esc(a.platform)} – ${esc(a.displayLabel)}</option>`).join("");
  const rows=jobs.map(j=>`<tr><td>${esc(j.id)}</td><td>${esc(j.status)}</td>
    <td>${esc(j.post?.platform)}</td><td>${esc(j.post?.text)}</td>
    <td>${esc(j.receipt?.platformPostId||"—")}</td>
    <td>${esc(j.error||"—")}</td></tr>`).join("");
  const accountsList=accounts.map(a=>`<li>${esc(a.platform)} – ${esc(a.displayLabel)}
    (${a.enabled?"connected":"disconnected"})
    ${principal.role==="owner"||principal.role==="admin"?
      `<form action="/workspace/disconnect" method="post">
        <input type="hidden" name="accountId" value="${esc(a.id)}">
        <button type="submit" ${a.enabled?"":"disabled"}>Disconnect</button>
      </form>`:""}</li>`).join("");
  const connectActions=(["x","linkedin","instagram"] as const)
    .map(network=>`<form method="post" action="/workspace/oauth/${network}">
      <button type="submit">Connect ${network==="x"?"X":
        network==="linkedin"?"LinkedIn":"Instagram"}</button></form>`).join("");
  const reconcileActions=jobs.filter(j=>
    j.status==="failed"&&j.error==="remote_publish_uncertain_or_failed").map(j=>
    `<form method="post" action="/workspace/reconcile">
      <input type="hidden" name="jobId" value="${esc(j.id)}">
      <label>Verified remote post ID for ${esc(j.id)}
        <input name="platformPostId" required maxlength="256"></label>
      <label><input type="checkbox" name="confirmed" value="yes" required>
        I independently checked this exact post on the platform</label>
      <button type="submit">Record verified receipt</button>
    </form>`).join("");
  return `<p>Signed in as ${esc(principal.authUserId)}.
    Workspace role: ${esc(principal.role)}.</p>
    <section><h2>Publishing controls</h2>
      <p>Status: <strong>${paused?"Paused":"Running"}</strong></p>
      ${principal.role==="owner"||principal.role==="admin"?
        `<form action="/workspace/pause" method="post">
          <input name="paused" type="hidden" value="${paused?"false":"true"}">
          <button type="submit">${paused?"Resume publishing":"Pause publishing"}</button>
        </form>`:""}
      <p class="muted">Pausing prevents new work from being claimed;
         it cannot undo a social post already submitted.</p>
    </section>
    <section><h2>Authorized social accounts</h2><ul>
      ${accountsList||"<li>No connected accounts</li>"}</ul>
      <p class="muted">Account grants require approved provider OAuth connections.
      Never paste access tokens into this interface.</p>
      ${principal.role==="owner"||principal.role==="admin"?connectActions:""}
    </section>
    ${syndication?`<section><h2>Automatic no-AI syndication</h2>
      <p>Status: ${syndication.rule?.enabled?"Enabled":"Disabled or needs new approval"}</p>
      <p>Approved source origins: ${syndication.policies.map(p=>esc(p.linkOrigin)+(p.imageOrigin?" (approved image origin: "+esc(p.imageOrigin)+")":"")).join(", ")||"None"}.</p>
      <p>Queues attributed links for eligible accounts; Instagram requires authorized images. Existing publishing limits and pause apply. Disabling stops new automatic admission, not already queued work.</p>
      ${principal.role==="owner"||principal.role==="admin"?`<form action="/workspace/syndication" method="post">
        <input type="hidden" name="policyDigest" value="${esc(syndication.digest)}">
        <label>Interval in minutes <input type="number" min="15" max="1440" name="intervalMinutes" value="${syndication.rule?.intervalMinutes??60}" required></label>
        <label>New posts per eligible account per cycle <input type="number" min="1" max="3" name="maxPerAccount" value="${syndication.rule?.maxPerAccount??1}" required></label>
        <label><input type="checkbox" name="confirmed" value="yes"> I authorize automatic posting from these approved sources</label>
        <button name="enabled" value="true" ${syndication.policies.length?"":"disabled"}>Enable or update</button>
        <button name="enabled" value="false">Disable</button>
      </form>`:""}
    </section>`:""}
    <section><h2>Queue reviewed content</h2>
    <p>Every post is account-scoped, durable, and requires review before queueing.</p>
    ${principal.role!=="viewer"?
      `<form action="/workspace/queue" method="post">
        <input type="hidden" name="requestKey" value="${randomUUID()}">
        <label for="publish-account">Account</label>
        <select id="publish-account" name="accountId" required>${options}</select>
        <label>Message <textarea name="text" maxlength="3000" required></textarea></label>
        <label>Optional scheduled time (ISO 8601)
          <input name="scheduledAt" placeholder="2026-12-01T10:00:00Z"></label>
        <label>Instagram image URL <input name="imageUrl" type="url"></label>
        <button type="submit" ${options?"":"disabled"}>Queue post</button>
      </form>`:"<p>Read-only membership</p>"}
    </section><section><h2>Real activity</h2>
    <p class="muted">The ledger records actual jobs and provider receipts,
      not fabricated follower-growth metrics.</p>
    <div class="activity-table" role="region" aria-label="Publishing jobs" tabindex="0">
      <table><thead><tr><th>Job</th><th>State</th><th>Platform</th><th>Text</th><th>Remote receipt</th><th>Issue</th></tr>
      </thead><tbody>${rows||'<tr><td colspan="6">No jobs</td></tr>'}</tbody></table>
    </div>
    ${principal.role==="owner"||principal.role==="admin"?reconcileActions:""}
    </section>`;
}
function redirect(res:TenantResponse){
  res.writeHead(303,{"location":"/workspace","cache-control":"no-store"});
  res.end();
}

/**
 * Protected multi-user API, distinct from the legacy /console operator
 * endpoints. The caller cannot choose its tenant or role. Every POST
 * requires an exact configured Origin in addition to the Better Auth session.
 */
export function createTenantRouter(config:Config) {
  const origin=new URL(config.publicOrigin);
  if(!["https:","http:"].includes(origin.protocol) ||
      origin.username || origin.password || origin.pathname!=="/" ||
      origin.search || origin.hash ||
      (process.env.APP_ENV==="production"&&origin.protocol!=="https:"))
    throw Error("invalid_public_origin");
  const signInPath = config.signInPath;
  if (signInPath !== undefined &&
      (!/^\/[a-zA-Z0-9][a-zA-Z0-9/_-]*$/.test(signInPath) || signInPath.startsWith("/workspace")))
    throw Error("invalid_workspace_sign_in_path");
  return async function handleTenantRoute(
    req:TenantRequest,res:TenantResponse,
  ):Promise<boolean>{
    const path=new URL(req.url||"/","http://localhost").pathname;
    if(!path.startsWith("/v1/me")&&!path.startsWith("/workspace")&&
       !/^\/oauth\/(x|linkedin|instagram)\/callback$/.test(path))return false;
    if(isMutation(req)&&!goodOrigin(req,origin.origin)){
      fail(res,403,"request_origin_forbidden");return true;
    }
    try{
      const principal=await verifyBetterAuth(req,config.authOrigin,config.pool,
        config.fetchImpl);
      if(!principal){
        if(path==="/workspace"&&req.method==="GET")
          html(res,401,`<section><p>Sign in with your authorized Better Auth organization before using this workspace.</p>
            ${signInPath ? `<a href="${esc(signInPath)}">Sign in to your workspace</a>` : ""}</section>`);
        else fail(res,401,"authenticated_session_required");
        return true;
      }
      const oauthStart=/^\/(?:v1\/me\/oauth\/(x|linkedin|instagram)\/start|workspace\/oauth\/(x|linkedin|instagram))$/.exec(path);
      if(req.method==="POST"&&oauthStart){
        if(!config.oauth)throw Error("oauth_service_not_configured");
        await body(req);
        const network=(oauthStart[1]||oauthStart[2]) as "x"|"linkedin"|"instagram";
        const result=await beginSocialOAuth(
          config.pool,principal,network,
          config.oauth.settings,config.oauth.tokenKey,
        );
        if(path.startsWith("/workspace/")){
          res.writeHead(303,{
            location:result.authorizationUrl,
            "cache-control":"no-store","referrer-policy":"no-referrer",
          });
          res.end();
        }else{
          json(res,200,result);
        }
        return true;
      }
      const oauthCallback=/^\/oauth\/(x|linkedin|instagram)\/callback$/.exec(path);
      if(req.method==="GET"&&oauthCallback){
        if(!config.oauth)throw Error("oauth_service_not_configured");
        const u=new URL(req.url||"/","http://localhost");
        const state=u.searchParams.get("state")||"";
        const code=u.searchParams.get("code")||"";
        if(u.searchParams.has("error")||!code)throw Error("oauth_consent_unavailable");
        await completeSocialOAuth(
          config.pool,principal,
          oauthCallback[1] as "x"|"linkedin"|"instagram",
          state,code,config.oauth.settings,config.oauth.tokenKey,
          config.fetchImpl,
        );
        redirect(res);return true;
      }
      if(req.method==="POST"&&path==="/workspace/disconnect"){
        const data=await body(req);
        if(typeof data.accountId!=="string"||!UUID.test(data.accountId))
          throw Error("invalid_account_id");
        await disconnectTenantAccount(config.pool,principal,data.accountId);
        redirect(res);return true;
      }
      if(req.method==="POST"&&path==="/workspace/reconcile"){
        const data=await body(req);
        if(data.confirmed!=="yes"||typeof data.jobId!=="string"||
           typeof data.platformPostId!=="string")
          throw Error("manual_provider_confirmation_required");
        await reconcileTenantJob(config.pool,principal,data.jobId,data.platformPostId);
        redirect(res);return true;
      }
      if(req.method==="GET"&&path==="/v1/me/syndication"){
        if(!config.syndication)throw Error("syndication_not_configured");
        json(res,200,{rule:await getSyndicationRule(config.pool,principal,config.syndication.digest),
          policies:config.syndication.policies,policyDigest:config.syndication.digest});
        return true;
      }
      if(req.method==="POST"&&(path==="/v1/me/syndication"||path==="/workspace/syndication")){
        if(!config.syndication)throw Error("syndication_not_configured");
        const data=await body(req);
        const enabled=data.enabled===true||data.enabled==="true"?true:data.enabled===false||data.enabled==="false"?false:null;
        if(enabled===null)throw Error("invalid_syndication_rule");
        if(enabled&&(!config.syndication.policies.length||data.policyDigest!==config.syndication.digest||
          (data.confirmed!==true&&data.confirmed!=="yes")))throw Error("syndication_approval_required");
        const result=await setSyndicationRule(config.pool,principal,{
          enabled,intervalMinutes:Number(data.intervalMinutes),maxPerAccount:Number(data.maxPerAccount)
        },config.syndication.digest);
        if(path==="/workspace/syndication")redirect(res);else json(res,200,result);
        return true;
      }
      if(req.method==="GET"&&path==="/v1/me/settings"){
        json(res,200,await getTenantPause(config.pool,principal));
        return true;
      }
      if(req.method==="POST" &&
         (path==="/v1/me/settings/pause"||path==="/workspace/pause")){
        const data=await body(req);
        const value=data.paused;
        const paused=value===true||value==="true" ? true :
                     value===false||value==="false" ? false : null;
        if(paused===null)throw Error("invalid_pause_value");
        const result=await setTenantPause(config.pool,principal,paused);
        if(path==="/workspace/pause")redirect(res);
        else json(res,200,result);
        return true;
      }
      if(req.method==="GET"&&path==="/v1/me"){
        json(res,200,{role:principal.role,userId:principal.authUserId});
        return true;
      }
      if(req.method==="GET"&&path==="/v1/me/accounts"){
        json(res,200,{items:await listTenantAccounts(config.pool,principal)});
        return true;
      }
      if(req.method==="GET"&&path==="/v1/me/posts"){
        json(res,200,{items:await listTenantJobs(config.pool,principal)});
        return true;
      }
      if(req.method==="GET"&&path==="/workspace"){
        const [accounts,jobs,settings]=await Promise.all([
          listTenantAccounts(config.pool,principal),
          listTenantJobs(config.pool,principal),
          getTenantPause(config.pool,principal),
        ]);
        const syndication=config.syndication?{...config.syndication,rule:await getSyndicationRule(config.pool,principal,config.syndication.digest)}:undefined;
        html(res,200,workspace(principal,accounts,jobs,settings.publishingPaused,syndication));
        return true;
      }
      if(req.method==="POST"&&
        (path==="/v1/me/posts"||path==="/workspace/queue")){
        const payload=await body(req);
        const accountId=payload.accountId;
        const key=payload.requestKey ?? req.headers["idempotency-key"];
        const rawText=payload.text;
        const rawImage=payload.imageUrl;
        const imageUrl=typeof rawImage==="string"&&rawImage.trim()?rawImage.trim():null;
        if(typeof accountId!=="string"||!UUID.test(accountId)||
           typeof key!=="string")throw Error("invalid_tenant_queue_request");
        const accounts=await listTenantAccounts(config.pool,principal);
        const account=accounts.find(a=>a.id===accountId&&a.enabled);
        if(!account)throw Error("account_unavailable_or_not_connected");
        const post=validatePost({
          platform:account.platform,text:rawText,
          ...(imageUrl?{media:[{type:"image",url:imageUrl}]}:{}),
          ...(payload.scheduledAt?{scheduledAt:payload.scheduledAt}:{}),
        });
        const result=await enqueueTenantPost(config.pool,principal,
          accountId,key,post);
        if(path==="/workspace/queue")redirect(res);
        else json(res,result.created?202:200,result);
        return true;
      }
      const disconnect=pathId(path,"accounts","disconnect");
      if(req.method==="POST"&&disconnect){
        await body(req); // bound and correct content type
        const result=await disconnectTenantAccount(config.pool,principal,disconnect);
        json(res,result?200:404,{disconnected:result});return true;
      }
      const reconciliation=pathId(path,"posts","reconcile");
      if(req.method==="POST"&&reconciliation){
        const payload=await body(req);
        if(payload.confirmed!==true||
           typeof payload.platformPostId!=="string")
          throw Error("manual_provider_confirmation_required");
        const done=await reconcileTenantJob(
          config.pool,principal,reconciliation,payload.platformPostId);
        json(res,done?200:409,{confirmed:done});return true;
      }
      fail(res,404,"not_found");return true;
    }catch(err){
      if(err instanceof ValidationError){
        fail(res,422,"invalid_post");return true;
      }
      const code=err instanceof Error?err.message:"internal_error";
      const known:Record<string,number>={
        tenant_role_forbidden:403,invalid_tenant_queue_request:422,
        invalid_account_id:422,account_unavailable_or_not_connected:409,
        schedule_in_past:422,tenant_idempotency_conflict:409,
        invalid_pause_value:422,invalid_syndication_rule:422,syndication_approval_required:409,syndication_not_configured:503,
        invalid_reconciliation_receipt:422,
        manual_provider_confirmation_required:422,
        body_too_large:413,invalid_body:400,invalid_content_type:415,
        oauth_service_not_configured:503,
        x_oauth_not_configured:503,linkedin_oauth_not_configured:503,
        instagram_oauth_not_configured:503,
        invalid_oauth_state:422,oauth_state_expired_or_used:409,
        oauth_state_invalid:409,oauth_consent_unavailable:422,
        oauth_provider_unavailable:503,oauth_provider_missing_access:503,
        oauth_provider_invalid_identity:422,
        oauth_provider_invalid_response:503,
        no_eligible_professional_account:422,
        invalid_oauth_code:422,
      };
      if(Object.hasOwn(known,code)){fail(res,known[code]!,code);return true;}
      fail(res,500,"internal_error");return true;
    }
  };
}
