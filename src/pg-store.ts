import pg, { type PoolClient } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { IdempotencyConflictError, ReconciliationConflictError } from "./store.ts";
import type { PublishingStore } from "./store-port.ts";
import type { Job, JobStatus, Post, PublishResult } from "./types.ts";
const { Pool } = pg;
type Row = { id: string; idempotency_key: string; payload_hash: string;
  payload_json: Post | string; status: JobStatus; scheduled_at: number | string;
  next_attempt_at: number | string; attempt_count: number; result_json: PublishResult | string | null;
  last_error: string | null; created_at: number | string; updated_at: number | string };
function rowToJob(r: Row | undefined): Job | null {
  if (!r) return null;
  return {
    id:r.id,idempotencyKey:r.idempotency_key,payloadHash:r.payload_hash,
    post:typeof r.payload_json==="string" ? JSON.parse(r.payload_json) as Post:r.payload_json,
    status:r.status,scheduledAtMs:Number(r.scheduled_at),nextAttemptAtMs:Number(r.next_attempt_at),
    attemptCount:Number(r.attempt_count),result:r.result_json ?
      typeof r.result_json==="string" ? JSON.parse(r.result_json) as PublishResult:r.result_json : null,
    lastError:r.last_error,createdAtMs:Number(r.created_at),updatedAtMs:Number(r.updated_at)
  };
}
export function postgresOptions(raw: string,production=process.env.APP_ENV==="production") {
  let url: URL;
  try { url=new URL(raw); } catch { throw Error("invalid_postgres_url"); }
  if (!["postgres:","postgresql:"].includes(url.protocol) ||
      !url.hostname || !url.username || !url.password || url.pathname==="/")
    throw Error("invalid_postgres_url");
  const local=["localhost","127.0.0.1","[::1]"].includes(url.hostname.toLowerCase());
  if (production && local) throw Error("production_postgres_must_be_remote");
  // Never inherit sslmode=no-verify from an untrusted DSN.
  url.searchParams.delete("sslmode");
  return { connectionString:url.toString(),ssl:local?false:{rejectUnauthorized:true},
    max:10,connectionTimeoutMillis:5000,idleTimeoutMillis:30000,
    statement_timeout:15000,application_name:"follower-gainer" };
}
/**
 * Shared transactional job ledger. PostgreSQL's unique idempotency constraint,
 * atomic SKIP LOCKED claims and compare-and-set status transitions prevent
 * duplicate job claims across timer/API replicas. Ambiguous remote writes are
 * failed closed for explicit operator reconciliation.
 */
export class PgPublishStore implements PublishingStore {
  private readonly pool: InstanceType<typeof Pool>;
  constructor(url:string) { this.pool=new Pool(postgresOptions(url)); }
  async ready(){await this.pool.query("SELECT 1 FROM publish_jobs LIMIT 0");
                await this.pool.query("SELECT 1 FROM publish_reconciliations LIMIT 0");}
  async ping(){try{await this.pool.query("SELECT 1");return true}catch{return false}}
  async enqueue(key:string,post:Post,now=Date.now()) {
    const body=JSON.stringify(post),hash=createHash("sha256").update(body).digest("hex");
    const schedule=Math.max(post.scheduledAt?Date.parse(post.scheduledAt):now,now);
    const created=await this.pool.query<Row>(
      `INSERT INTO publish_jobs
      (id,idempotency_key,payload_hash,payload_json,status,scheduled_at,
       next_attempt_at,attempt_count,created_at,updated_at)
      VALUES($1,$2,$3,$4::jsonb,'queued',$5,$5,0,$6,$6)
      ON CONFLICT(idempotency_key) DO NOTHING RETURNING *`,
      [randomUUID(),key,hash,body,schedule,now]);
    if(created.rows[0])return {job:rowToJob(created.rows[0])!,created:true};
    const existing=await this.pool.query<Row>(
      "SELECT * FROM publish_jobs WHERE idempotency_key=$1",[key]);
    if(!existing.rows[0]||existing.rows[0].payload_hash!==hash)
      throw new IdempotencyConflictError();
    return {job:rowToJob(existing.rows[0])!,created:false};
  }
  async getById(id:string):Promise<Job|null> {
    const r=await this.pool.query<Row>("SELECT * FROM publish_jobs WHERE id=$1",[id]);
    return rowToJob(r.rows[0]);
  }
  async claimNext(now=Date.now()):Promise<Job|null>{
    const r=await this.pool.query<Row>(
      `WITH next AS(SELECT id FROM publish_jobs
        WHERE status='queued' AND scheduled_at<=$1 AND next_attempt_at<=$1
        ORDER BY next_attempt_at,created_at
        FOR UPDATE SKIP LOCKED LIMIT 1)
       UPDATE publish_jobs AS p
       SET status='processing',attempt_count=p.attempt_count+1,updated_at=$1
       FROM next WHERE p.id=next.id AND p.status='queued' RETURNING p.*`,[now]);
    return rowToJob(r.rows[0]);
  }
  private async transition(id:string,assignment:string,values:unknown[]):Promise<Job>{
    const r=await this.pool.query<Row>(
      `UPDATE publish_jobs SET ${assignment} WHERE id=$1 AND status='processing' RETURNING *`,
      [id,...values]);
    const job=rowToJob(r.rows[0]);
    if(!job)throw new ReconciliationConflictError();
    return job;
  }
  markPublished(id:string,result:PublishResult,now=Date.now()){
    return this.transition(id,"status='published',result_json=$2::jsonb,last_error=NULL,updated_at=$3",
      [JSON.stringify(result),now]);
  }
  reschedule(id:string,reason:string,when:number,now=Date.now()){
    return this.transition(id,"status='queued',last_error=$2,next_attempt_at=$3,updated_at=$4",
      [reason,when,now]);
  }
  markFailed(id:string,reason:string,now=Date.now()){
    return this.transition(id,"status='failed',last_error=$2,updated_at=$3",[reason,now]);
  }
  async recoverStaleProcessing(cutoff:number,now=Date.now()):Promise<number>{
    const r=await this.pool.query(
      `UPDATE publish_jobs SET status='failed',updated_at=$1,
        last_error='Publishing interrupted; verify remote outcome before another attempt'
       WHERE status='processing' AND updated_at<$2`,[now,cutoff]);
    return r.rowCount||0;
  }
  async listRecent(limit:number,status?:JobStatus):Promise<Job[]> {
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw RangeError("invalid_limit");
    const q=status
      ? await this.pool.query<Row>(
          "SELECT * FROM publish_jobs WHERE status=$1 ORDER BY created_at DESC,id DESC LIMIT $2",
          [status,limit])
      : await this.pool.query<Row>(
          "SELECT * FROM publish_jobs ORDER BY created_at DESC,id DESC LIMIT $1",[limit]);
    return q.rows.map(r=>rowToJob(r)!);
  }
  async publishingSummary(){
    const byStatus:Record<JobStatus,number>={queued:0,processing:0,published:0,failed:0};
    const byPlatform:Record<string,number>=Object.create(null);
    const states=await this.pool.query<{status:JobStatus,n:string}>(
      "SELECT status,count(*)::text AS n FROM publish_jobs GROUP BY status");
    for(const row of states.rows)if(Object.hasOwn(byStatus,row.status))byStatus[row.status]=Number(row.n);
    const platforms=await this.pool.query<{platform:string,n:string}>(
      "SELECT payload_json->>'platform' AS platform,count(*)::text AS n FROM publish_jobs GROUP BY payload_json->>'platform'");
    for(const row of platforms.rows)if(typeof row.platform==="string"&&/^[a-z]+$/.test(row.platform))
      byPlatform[row.platform]=Number(row.n);
    return {total:Object.values(byStatus).reduce((a,b)=>a+b,0),byStatus,byPlatform};
  }
  async reconcilePublished(id:string,postId:string,now=Date.now()):Promise<Job|null>{
    if(!/^[A-Za-z0-9_:-]{3,256}$/.test(postId))throw RangeError("invalid_platform_post_id");
    const client:PoolClient=await this.pool.connect();
    await client.query("BEGIN");
    try{
      const selected=await client.query<Row>(
        "SELECT * FROM publish_jobs WHERE id=$1 FOR UPDATE",[id]);
      const before=rowToJob(selected.rows[0]);
      if(!before){await client.query("COMMIT");return null;}
      if(before.status==="published"&&before.result?.reconciled===true&&
         before.result.platformPostId===postId){await client.query("COMMIT");return before;}
      if(before.status!=="failed")throw new ReconciliationConflictError();
      const result:PublishResult={platform:before.post.platform,platformPostId:postId,reconciled:true};
      const changed=await client.query<Row>(
        `UPDATE publish_jobs SET status='published',result_json=$2::jsonb,last_error=NULL,
          updated_at=$3 WHERE id=$1 AND status='failed' RETURNING *`,
        [id,JSON.stringify(result),now]);
      if(!changed.rows[0])throw new ReconciliationConflictError();
      await client.query("INSERT INTO publish_reconciliations(job_id,platform_post_id,confirmed_at) VALUES($1,$2,$3)",
        [id,postId,now]);
      await client.query("COMMIT");
      return rowToJob(changed.rows[0]);
    }catch(e){await client.query("ROLLBACK");throw e;}
    finally{client.release();}
  }
  async close(){await this.pool.end();}
}
