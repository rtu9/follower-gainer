import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { validatePost, ValidationError } from "./post.ts";
import {
  verifyBetterAuth,listTenantAccounts,listTenantJobs,enqueueTenantPost,
  disconnectTenantAccount,reconcileTenantJob,
  type TenantPool,type TenantPrincipal,
} from "./tenant-publishing.ts";

const MAX_BYTES=16384;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Config={pool:TenantPool;authOrigin:string;publicOrigin:string;
  fetchImpl?:typeof fetch};
function fail(res:ServerResponse,status:number,code:string){
  return json(res,status,{error:code});
}
function json(res:ServerResponse,status:number,data:unknown) {
  const payload=JSON.stringify(data);
  res.writeHead(status,{
    "content-type":"application/json; charset=utf-8",
    "cache-control":"no-store","x-content-type-options":"nosniff",
    "referrer-policy":"no-referrer",
    "content-length":Buffer.byteLength(payload),
  });
  res.end(payload);
}
function esc(value:unknown):string{
  return String(value??"").replace(/[&<>"']/g,ch=>({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;",
  })[ch]??ch);
}
function html(res:ServerResponse,status:number,body:string) {
  res.writeHead(status,{
    "content-type":"text/html; charset=utf-8",
    "cache-control":"no-store","x-content-type-options":"nosniff",
    "referrer-policy":"no-referrer","x-frame-options":"DENY",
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
    button{padding:10px 15px;background:#172554;color:white;border:0;border-radius:6px}
    table{border-collapse:collapse;width:100%;font-size:14px}
    td,th{padding:9px;text-align:left;border-bottom:1px solid #ddd;word-break:break-word}
    .muted{color:#4b5563}</style></head><body><main>
    <h1>Follower Gainer</h1>${body}</main></body></html>`);
}
async function body(req:IncomingMessage):Promise<Record<string,unknown>>{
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
function isMutation(req:IncomingMessage):boolean{
  return !["GET","HEAD","OPTIONS"].includes(req.method||"");
}
function goodOrigin(req:IncomingMessage,allowed:string):boolean{
  const origin=req.headers.origin;
  return typeof origin==="string"&&origin===allowed;
}
function pathId(url:string,kind:"posts"|"accounts",action:"reconcile"|"disconnect"){
  return new RegExp("^/v1/me/"+kind+"/([0-9a-f-]{36})/"+action+"$","i").exec(url)?.[1]??null;
}
function workspace(principal:TenantPrincipal,accounts:Awaited<ReturnType<typeof listTenantAccounts>>,
  jobs:Awaited<ReturnType<typeof listTenantJobs>>):string {
  const options=accounts.filter(a=>a.enabled).map(a=>
    `<option value="${esc(a.id)}">${esc(a.platform)} – ${esc(a.displayLabel)}</option>`).join("");
  const rows=jobs.map(j=>`<tr><td>${esc(j.id)}</td><td>${esc(j.status)}</td>
    <td>${esc(j.post?.platform)}</td><td>${esc(j.post?.text)}</td>
    <td>${esc(j.receipt?.platformPostId||"—")}</td></tr>`).join("");
  const accountsList=accounts.map(a=>`<li>${esc(a.platform)} – ${esc(a.displayLabel)}
    (${a.enabled?"connected":"disconnected"})</li>`).join("");
  return `<p>Signed in as ${esc(principal.authUserId)}.
    Workspace role: ${esc(principal.role)}.</p>
    <section><h2>Authorized social accounts</h2><ul>
      ${accountsList||"<li>No connected accounts</li>"}</ul>
      <p class="muted">Account grants require approved provider OAuth connections.
      Never paste access tokens into this interface.</p></section>
    <section><h2>Queue reviewed content</h2>
    <p>Every post is account-scoped, durable, and requires review before queueing.</p>
    ${principal.role!=="viewer"?
      `<form action="/workspace/queue" method="post">
        <input type="hidden" name="requestKey" value="${randomUUID()}">
        <label>Account <select name="accountId" required>${options}</select></label>
        <label>Message <textarea name="text" maxlength="3000" required></textarea></label>
        <label>Optional scheduled time (ISO 8601)
          <input name="scheduledAt" placeholder="2026-12-01T10:00:00Z"></label>
        <label>Instagram image URL <input name="imageUrl" type="url"></label>
        <button type="submit" ${options?"":"disabled"}>Queue post</button>
      </form>`:"<p>Read-only membership</p>"}
    </section><section><h2>Real activity</h2>
    <p class="muted">The ledger records actual jobs and provider receipts,
      not fabricated follower-growth metrics.</p>
    <table><thead><tr><th>Job</th><th>State</th><th>Platform</th><th>Text</th><th>Remote receipt</th></tr>
    </thead><tbody>${rows||'<tr><td colspan="5">No jobs</td></tr>'}</tbody></table>
    </section>`;
}
function redirect(res:ServerResponse){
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
  return async function handleTenantRoute(
    req:IncomingMessage,res:ServerResponse,
  ):Promise<boolean>{
    const path=new URL(req.url||"/","http://localhost").pathname;
    if(!path.startsWith("/v1/me")&&!path.startsWith("/workspace"))return false;
    if(isMutation(req)&&!goodOrigin(req,origin.origin)){
      fail(res,403,"request_origin_forbidden");return true;
    }
    try{
      const principal=await verifyBetterAuth(req,config.authOrigin,config.pool,
        config.fetchImpl);
      if(!principal){
        if(path==="/workspace"&&req.method==="GET")
          html(res,401,"<section><p>Sign in with your authorized Better Auth organization before using this workspace.</p></section>");
        else fail(res,401,"authenticated_session_required");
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
        const [accounts,jobs]=await Promise.all([
          listTenantAccounts(config.pool,principal),
          listTenantJobs(config.pool,principal),
        ]);
        html(res,200,workspace(principal,accounts,jobs));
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
        invalid_reconciliation_receipt:422,
        manual_provider_confirmation_required:422,
        body_too_large:413,invalid_body:400,invalid_content_type:415,
      };
      if(Object.hasOwn(known,code)){fail(res,known[code]!,code);return true;}
      fail(res,500,"internal_error");return true;
    }
  };
}
