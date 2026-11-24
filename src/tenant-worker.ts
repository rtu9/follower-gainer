import type { AppConfig, Job, Post, PublishResult, Platform, PublisherAdapter } from "./types.ts";
import { createXAdapter } from "./platforms/x.ts";
import { createLinkedInAdapter } from "./platforms/linkedin.ts";
import { createInstagramAdapter } from "./platforms/instagram.ts";
import {
  tenantTransaction,decryptAccountToken,
  type TenantPool,type TenantPrincipal,type Queryable,
} from "./tenant-publishing.ts";

type Claim={
  tenantId:string;id:string;accountId:string;attempts:number;
  post:Post;token:string;authorUrn:string|null;
  instagramAccountId:string|null;
};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const workerPrincipal=(tenantId:string):TenantPrincipal=>
  ({tenantId,authUserId:"server-scheduler",role:"owner"});

async function refreshTenantScheduleHint(c:Queryable):Promise<void>{
  const upcoming=await c.query(
    `SELECT min(greatest(scheduled_at,next_attempt_at)) AS next_due
     FROM fg_tenant_jobs
     WHERE tenant_id=current_setting('app.tenant_id')::uuid
       AND status='queued'`,
  );
  if(upcoming.rows[0]?.next_due){
    await c.query(
      `INSERT INTO fg_tenant_schedule_hints(tenant_id,next_due)
       VALUES(current_setting('app.tenant_id')::uuid,$1)
       ON CONFLICT(tenant_id) DO UPDATE SET next_due=EXCLUDED.next_due`,
      [upcoming.rows[0].next_due],
    );
  }else{
    await c.query(
      `DELETE FROM fg_tenant_schedule_hints
       WHERE tenant_id=current_setting('app.tenant_id')::uuid`,
    );
  }
}
async function failUnsendableClaim(c:Queryable,id:string,reason:string){
  await c.query(
    `UPDATE fg_tenant_jobs SET status='failed',error_code=$2,
       updated_at=now()
     WHERE tenant_id=current_setting('app.tenant_id')::uuid
       AND id=$1 AND status='processing'`,[id,reason],
  );
}
export async function claimTenantJob(
  pool:TenantPool,tenantId:string,keyRaw:string,
):Promise<Claim|null>{
  if(!UUID.test(tenantId))throw Error("invalid_worker_tenant");
  return tenantTransaction(pool,workerPrincipal(tenantId),async c=>{
    // Serialize with enqueues before updating the cross-tenant due hint.
    await c.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      ["fg-schedule:"+tenantId],
    );
    const settings=await c.query(
      `SELECT publishing_paused FROM fg_tenant_settings
       WHERE tenant_id=current_setting('app.tenant_id')::uuid`,
    );
    if(settings.rows[0]?.publishing_paused===true)return null;
    // A process can crash after a remote provider accepted a write but
    // before database ACK. Never replay a stale processing attempt:
    // make it visible for explicit owner reconciliation instead.
    await c.query(
      `WITH stale AS (
         UPDATE fg_tenant_jobs
         SET status='failed',
           error_code='remote_publish_uncertain_or_failed',
           updated_at=now()
         WHERE tenant_id=current_setting('app.tenant_id')::uuid
           AND status='processing'
           AND updated_at < now()-interval '10 minutes'
         RETURNING id
       )
       INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,target_id)
       SELECT current_setting('app.tenant_id')::uuid,NULL,
         'post.recovered_uncertain',id FROM stale`,
    );
    // Ineligible due jobs are terminal, never sent and never endlessly
    // retried after a token expires or the owner revokes account access.
    await c.query(
      `UPDATE fg_tenant_jobs AS j SET status='failed',
         error_code='account_unavailable_or_expired',updated_at=now()
       WHERE j.tenant_id=current_setting('app.tenant_id')::uuid
         AND j.status='queued' AND j.scheduled_at<=now()
         AND j.next_attempt_at<=now()
         AND NOT EXISTS(
           SELECT 1 FROM fg_accounts AS a
           WHERE a.tenant_id=j.tenant_id AND a.id=j.account_id
             AND a.enabled=true AND
             (a.token_expires_at IS NULL OR a.token_expires_at>now())
         )`,
    );
    // SKIP LOCKED makes concurrent workers claim distinct records. The
    // account eligibility and token snapshot are read in the same transaction.
    const row=await c.query(
      `WITH candidate AS (
         SELECT j.tenant_id,j.id
         FROM fg_tenant_jobs j
         JOIN fg_accounts a ON a.tenant_id=j.tenant_id AND a.id=j.account_id
         WHERE j.tenant_id=current_setting('app.tenant_id')::uuid
           AND j.status='queued' AND j.next_attempt_at<=now()
           AND j.scheduled_at<=now() AND a.enabled=true
           AND (a.token_expires_at IS NULL OR a.token_expires_at>now())
         ORDER BY j.next_attempt_at,j.created_at,j.id
         FOR UPDATE OF j SKIP LOCKED LIMIT 1
       )
       UPDATE fg_tenant_jobs j SET status='processing',
          attempts=j.attempts+1,updated_at=now()
       FROM candidate
       WHERE j.tenant_id=candidate.tenant_id AND j.id=candidate.id
       RETURNING j.id,j.account_id,j.attempts,j.post_json`,
    );
    const chosen=row.rows[0];
    if(!chosen){await refreshTenantScheduleHint(c);return null;}
    const account=await c.query(
      `SELECT platform,token_ciphertext,token_iv,token_tag,
         author_urn,instagram_account_id,daily_send_limit
       FROM fg_accounts
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND id=$1 AND enabled=true
         AND (token_expires_at IS NULL OR token_expires_at>now())`,
      [chosen.account_id],
    );
    if(!account.rows[0]){
      await failUnsendableClaim(c,chosen.id,"account_revoked_during_claim");
      await refreshTenantScheduleHint(c);
      return null;
    }
    const a=account.rows[0];
    let token:string|null=null;
    try{
      token=decryptAccountToken({
        ciphertext:a.token_ciphertext,iv:a.token_iv,tag:a.token_tag,
      },keyRaw);
    }catch{
      // A corrupted or mis-keyed ciphertext is never sent and never
      // retried. Keep it observable in tenant history.
      await failUnsendableClaim(c,chosen.id,"provider_grant_unreadable");
    }
    const post=chosen.post_json as Post;
    if(!post || post.platform!==a.platform){
      await failUnsendableClaim(c,chosen.id,"worker_post_platform_mismatch");
      await refreshTenantScheduleHint(c);
      return null;
    }
    if(token===null){
      await refreshTenantScheduleHint(c);
      return null;
    }

    // Reserve daily send quota inside the claim transaction before any
    // external network request; never release after an ambiguous outcome.
    const reserved=await c.query(
      `INSERT INTO fg_daily_send_quotas
        (tenant_id,account_id,utc_day,reserved)
       VALUES(current_setting('app.tenant_id')::uuid,$1,
         (now() AT TIME ZONE 'UTC')::date,1)
       ON CONFLICT(tenant_id,account_id,utc_day)
       DO UPDATE SET reserved=fg_daily_send_quotas.reserved+1
       WHERE fg_daily_send_quotas.reserved<$2
       RETURNING reserved`,
      [chosen.account_id,a.daily_send_limit],
    );
    if(!reserved.rows.length){
      // Defer to next UTC day, never treat quota pressure as an error retry
      // of a possibly delivered social post.
      await c.query(
        `UPDATE fg_tenant_jobs SET status='queued',
         attempts=attempts-1,
         next_attempt_at=((date_trunc('day',now() AT TIME ZONE 'UTC')+
           interval '1 day') AT TIME ZONE 'UTC'),
         updated_at=now()
         WHERE tenant_id=current_setting('app.tenant_id')::uuid AND id=$1
           AND status='processing'`,[chosen.id],
      );
    }
    await refreshTenantScheduleHint(c);
    if(!reserved.rows.length)return null;
    return {
      tenantId,id:chosen.id,accountId:chosen.account_id,
      attempts:chosen.attempts,post,token,
      authorUrn:a.author_urn,instagramAccountId:a.instagram_account_id,
    };
  });
}
function adapterFor(claim:Claim,config:Pick<AppConfig,
  "requestTimeoutMs"|"x"|"instagram"|"linkedin">,
  fetchImpl:typeof fetch):PublisherAdapter {
  const p=claim.post.platform;
  // Tenant OAuth grants must NEVER be forwarded to a configurable proxy or
  // test endpoint. Production publishing uses official API origins only.
  const canonical=(raw:string,expected:string)=>{
    const normalized=raw.endsWith("/")?raw.slice(0,-1):raw;
    if(normalized!==expected)
      throw Error("unsafe_provider_api_origin");
  };
  if(p==="x")canonical(config.x.apiBaseUrl,"https://api.x.com");
  if(p==="linkedin")canonical(config.linkedin.apiBaseUrl,"https://api.linkedin.com");
  if(p==="instagram")canonical(config.instagram.apiBaseUrl,"https://graph.facebook.com");
  if(p==="x")return createXAdapter({
    apiBaseUrl:config.x.apiBaseUrl,
    accessToken:claim.token,requestTimeoutMs:config.requestTimeoutMs,
  },fetchImpl);
  if(p==="linkedin") {
    if(!claim.authorUrn||!config.linkedin.apiVersion)
      throw Error("linked_account_permissions_unavailable");
    return createLinkedInAdapter({
      apiBaseUrl:config.linkedin.apiBaseUrl,
      accessToken:claim.token,authorUrn:claim.authorUrn,
      apiVersion:config.linkedin.apiVersion,
      requestTimeoutMs:config.requestTimeoutMs,
    },fetchImpl);
  }
  if(p==="instagram") {
    if(!claim.instagramAccountId||!config.instagram.graphVersion)
      throw Error("linked_account_permissions_unavailable");
    return createInstagramAdapter({
      apiBaseUrl:config.instagram.apiBaseUrl,
      accessToken:claim.token,accountId:claim.instagramAccountId,
      graphVersion:config.instagram.graphVersion,
      requestTimeoutMs:config.requestTimeoutMs,
    },fetchImpl);
  }
  throw Error("unsupported_account_platform");
}
export async function acknowledgeTenantJob(
  pool:TenantPool,claim:Pick<Claim,"tenantId"|"id"|"attempts">,
  result:PublishResult|null,
):Promise<void>{
  await tenantTransaction(pool,workerPrincipal(claim.tenantId),async c=>{
    if(result&&(!result.platformPostId||
      !/^[A-Za-z0-9_:-]{3,256}$/.test(result.platformPostId)))
      throw Error("invalid_publishing_receipt");
    const updated=await c.query(
      `UPDATE fg_tenant_jobs SET
         status=$3,result_json=$4::jsonb,error_code=$5,updated_at=now()
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND id=$1 AND attempts=$2 AND status='processing'
       RETURNING id`,
      [claim.id,claim.attempts,result?"published":"failed",
       result?JSON.stringify(result):null,
       result?null:"remote_publish_uncertain_or_failed"],
    );
    if(updated.rows.length!==1)throw Error("tenant_ack_conflict");
    await c.query(
      `INSERT INTO fg_tenant_audit
       (tenant_id,actor_user_id,action,target_id,metadata)
       VALUES(current_setting('app.tenant_id')::uuid,NULL,$1,$2,
         jsonb_build_object('attempt',$3::integer))`,
      [result?"post.accepted":"post.uncertain",claim.id,claim.attempts],
    );
  });
}

/**
 * One bounded pass, no global in-process lock: pg SKIP LOCKED and RLS do the
 * actual coordination. Every remote failure is made terminal for operator
 * reconciliation, even 429s: provider acceptance may be ambiguous.
 */
export async function processTenantPublishing(
  pool:TenantPool,
  keyRaw:string,
  config:Pick<AppConfig,"requestTimeoutMs"|"x"|"instagram"|"linkedin">,
  opts:{
    fetchImpl?:typeof fetch;
    deliver?: (claim:Claim)=>Promise<PublishResult>;
    maxTenants?:number;
  }={},
):Promise<{processed:number;accepted:number;uncertain:number}> {
  const found=await pool.query(
    "SELECT tenant_id FROM fg_due_tenants($1)",[Math.min(20,Math.max(1,opts.maxTenants??5))],
  );
  let processed=0,accepted=0,uncertain=0;
  for(const row of found.rows) {
    const tenantId=row.tenant_id;
    if(typeof tenantId!=="string"||!UUID.test(tenantId))continue;
    const claim=await claimTenantJob(pool,tenantId,keyRaw);
    if(!claim)continue;
    processed++;
    let result:PublishResult|null=null;
    try{
      // A unit test may inject a deterministic adapter. In production
      // connect only to an approved provider and keep grants server-side.
      const executor=opts.deliver??(async job=>{
        const adapter=adapterFor(job,config,opts.fetchImpl??fetch);
        const fakeJob:Job={
          id:job.id,idempotencyKey:"",payloadHash:"",post:job.post,
          status:"processing",scheduledAtMs:Date.now(),nextAttemptAtMs:Date.now(),
          attemptCount:job.attempts,result:null,lastError:null,
          createdAtMs:Date.now(),updatedAtMs:Date.now(),
        };
        return adapter.publish(job.post,fakeJob);
      });
      result=await executor(claim);
      await acknowledgeTenantJob(pool,claim,result);
      accepted++;
    }catch{
      // If the write may have reached the provider, never retry.
      try{await acknowledgeTenantJob(pool,claim,null);}catch{}
      uncertain++;
    }
  }
  return {processed,accepted,uncertain};
}
