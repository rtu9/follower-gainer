import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import type { Post, Platform } from "./types.ts";

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}
export interface TenantPool extends Queryable {
  connect(): Promise<Queryable & { release(): void }>;
}
export type TenantRole = "owner" | "admin" | "editor" | "viewer";
export type TenantPrincipal = Readonly<{
  tenantId: string; authUserId: string; role: TenantRole;
}>;
export type LinkedAccount = Readonly<{
  id: string; platform: Platform; remoteSubject: string;
  displayLabel: string; enabled: boolean; tokenExpiresAt: string | null;
}>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLATFORM = new Set<Platform>(["x","linkedin","instagram"]);

export function requireRole(
  principal: TenantPrincipal, roles: readonly TenantRole[],
): void {
  if (!roles.includes(principal.role)) throw Error("tenant_role_forbidden");
}
export async function tenantTransaction<T>(
  pool: TenantPool,
  principal: TenantPrincipal,
  work: (client: Queryable) => Promise<T>,
): Promise<T> {
  if (!UUID.test(principal.tenantId) || !principal.authUserId)
    throw Error("invalid_verified_tenant");
  const c = await pool.connect();
  let active = false;
  try {
    await c.query("BEGIN"); active = true;
    await c.query("SELECT set_config('app.tenant_id',$1,true)", [principal.tenantId]);
    const result = await work(c);
    await c.query("COMMIT"); active = false;
    return result;
  } catch(error) {
    if(active){try{await c.query("ROLLBACK");}catch{}}
    throw error;
  } finally {c.release();}
}

export async function resolveTenantPrincipal(
  pool: TenantPool, authOrgId: string, authUserId: string,
): Promise<TenantPrincipal | null> {
  if (!/^[\w:-]{1,512}$/.test(authOrgId) ||
      typeof authUserId !== "string" ||
      authUserId.length < 1 || authUserId.length > 512) return null;
  // This early lookup is SELECT-only for the application role. The mapping is
  // owned by a separately privileged verified-organization provisioner.
  const mapping = await pool.query(
    "SELECT tenant_id FROM fg_auth_organizations WHERE auth_org_id=$1",
    [authOrgId],
  );
  const tenantId = mapping.rows[0]?.tenant_id as string | undefined;
  if (!tenantId || !UUID.test(tenantId)) return null;
  const principal: TenantPrincipal = { tenantId,authUserId,role:"viewer" };
  return tenantTransaction(pool,principal,async c => {
    const membership = await c.query(
      `SELECT role FROM fg_members
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND auth_user_id=$1`,
      [authUserId],
    );
    const role = membership.rows[0]?.role as TenantRole | undefined;
    if (!role || !["owner","admin","editor","viewer"].includes(role))
      return null;
    return {tenantId,authUserId,role};
  });
}

/** Validates Better Auth server-side session; no browser-derived identity. */
export async function verifyBetterAuth(
  req: { headers: Record<string,string | string[] | undefined> },
  origin: string,
  pool: TenantPool,
  fetchImpl: typeof fetch = fetch,
): Promise<TenantPrincipal | null> {
  let base: URL;
  try {base = new URL(origin);} catch {throw Error("invalid_auth_origin");}
  if (base.protocol !== "https:" || base.username || base.password ||
      base.search || base.hash || base.pathname !== "/" ||
      !base.hostname || base.port && base.port !== "443")
    throw Error("invalid_auth_origin");
  const cookie = req.headers.cookie;
  if (typeof cookie !== "string" || !cookie || cookie.length > 8192)
    return null;
  const abort = AbortSignal.timeout(5000);
  let response: Response;
  try {
    response = await fetchImpl(base.origin + "/api/auth/get-session", {
      method:"GET",redirect:"error",signal:abort,cache:"no-store",
      headers:{ cookie, accept:"application/json" },
    });
  } catch {return null;}
  if (!response.ok || !(response.headers.get("content-type") || "").includes("application/json"))
    return null;
  let raw: unknown;
  try {
    const size = response.headers.get("content-length");
    if (size && Number(size)>8192) return null;
    const txt=await response.text();
    if (txt.length>8192) return null;
    raw=JSON.parse(txt);
  } catch {return null;}
  if (!raw || typeof raw !== "object") return null;
  const r=raw as Record<string,unknown>;
  const user=r.user as Record<string,unknown> | undefined;
  const sess=r.session as Record<string,unknown> | undefined;
  const authUserId=user?.id,authOrgId=sess?.activeOrganizationId;
  const expires=sess?.expiresAt;
  const expiry=expires instanceof Date ? expires.getTime() :
    typeof expires==="string" ? Date.parse(expires) : NaN;
  if (typeof authUserId !== "string" || typeof authOrgId !== "string" ||
      typeof sess?.id !== "string" || !Number.isFinite(expiry) ||
      expiry <= Date.now()) return null;
  return resolveTenantPrincipal(pool,authOrgId,authUserId);
}
function tokenKey(raw: string): Buffer {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw)) throw Error("invalid_account_encryption_key");
  const key = Buffer.from(raw,"base64");
  if(key.length !== 32) throw Error("invalid_account_encryption_key");
  return key;
}
export function encryptAccountToken(secret:string, keyRaw:string): {
  ciphertext:Buffer; iv:Buffer; tag:Buffer;
} {
  if(typeof secret!=="string" || !secret || secret.length>16000)
    throw Error("invalid_provider_token");
  const iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",tokenKey(keyRaw),iv);
  cipher.setAAD(Buffer.from("fg-account-token:v1"));
  const ciphertext=Buffer.concat([cipher.update(secret,"utf8"),cipher.final()]);
  return {ciphertext,iv,tag:cipher.getAuthTag()};
}
export function decryptAccountToken(
  input:{ciphertext:Buffer;iv:Buffer;tag:Buffer},keyRaw:string,
):string {
  if(input.iv.length!==12 || input.tag.length!==16)
    throw Error("invalid_provider_token_ciphertext");
  const decipher=createDecipheriv("aes-256-gcm",tokenKey(keyRaw),input.iv);
  decipher.setAAD(Buffer.from("fg-account-token:v1"));
  decipher.setAuthTag(input.tag);
  return Buffer.concat([decipher.update(input.ciphertext),decipher.final()]).toString("utf8");
}
function visibleAccount(row:Record<string,any>):LinkedAccount {
  return {
    id:row.id,platform:row.platform,remoteSubject:row.remote_subject,
    displayLabel:row.display_label,enabled:row.enabled,
    tokenExpiresAt:row.token_expires_at ? new Date(row.token_expires_at).toISOString() : null,
  };
}
export async function listTenantAccounts(pool:TenantPool,principal:TenantPrincipal) {
  return tenantTransaction(pool,principal,async c => {
    const r=await c.query(
      `SELECT id,platform,remote_subject,display_label,enabled,token_expires_at
       FROM fg_accounts WHERE tenant_id=current_setting('app.tenant_id')::uuid
       ORDER BY created_at DESC,id LIMIT 50`,
    );
    return r.rows.map(visibleAccount);
  });
}
/** Internal port called only with verified OAuth provider account metadata. */
export async function storeProviderAuthorizedAccount(
  pool:TenantPool,principal:TenantPrincipal, account:{
    platform:Platform;remoteSubject:string;displayLabel:string;
    authorUrn?:string;instagramAccountId?:string;
    accessToken:string;expiresAt?:Date|null;
  },keyRaw:string,
):Promise<LinkedAccount> {
  requireRole(principal,["owner","admin"]);
  if (!PLATFORM.has(account.platform) ||
      typeof account.remoteSubject!=="string" ||
      !/^[A-Za-z0-9_:-]{2,256}$/.test(account.remoteSubject) ||
      typeof account.displayLabel!=="string" ||
      account.displayLabel.length<1 || account.displayLabel.length>256)
    throw Error("invalid_provider_identity");
  const crypt=encryptAccountToken(account.accessToken,keyRaw);
  return tenantTransaction(pool,principal,async c => {
    const result=await c.query(
      `INSERT INTO fg_accounts
       (tenant_id,platform,remote_subject,display_label,author_urn,
        instagram_account_id,token_ciphertext,token_iv,token_tag,token_expires_at)
       VALUES(current_setting('app.tenant_id')::uuid,$1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT(tenant_id,platform,remote_subject)
       DO UPDATE SET display_label=EXCLUDED.display_label,
         author_urn=EXCLUDED.author_urn,
         instagram_account_id=EXCLUDED.instagram_account_id,
         token_ciphertext=EXCLUDED.token_ciphertext,
         token_iv=EXCLUDED.token_iv,token_tag=EXCLUDED.token_tag,
         token_expires_at=EXCLUDED.token_expires_at,enabled=true
       RETURNING id,platform,remote_subject,display_label,enabled,token_expires_at`,
      [account.platform,account.remoteSubject,account.displayLabel,
       account.authorUrn??null,account.instagramAccountId??null,
       crypt.ciphertext,crypt.iv,crypt.tag,account.expiresAt??null],
    );
    const stored=result.rows[0];
    if(!stored) throw Error("account_save_failed");
    await c.query(
      `INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,target_id)
       VALUES(current_setting('app.tenant_id')::uuid,$1,'social.connected',$2)`,
      [principal.authUserId,stored.id],
    );
    return visibleAccount(stored);
  });
}
export async function disconnectTenantAccount(
  pool:TenantPool,principal:TenantPrincipal,id:string,
):Promise<boolean> {
  requireRole(principal,["owner","admin"]);
  if(!UUID.test(id)) throw Error("invalid_account_id");
  return tenantTransaction(pool,principal,async c => {
    // Preserve ledger history, but cryptographically erase the stored grant
    // after disabling the account. Previously queued posts are cancelled.
    const updated=await c.query(
      `UPDATE fg_accounts
       SET enabled=false,token_ciphertext='\\x'::bytea,
           token_iv=decode(repeat('00',12),'hex'),
           token_tag=decode(repeat('00',16),'hex'),token_expires_at=now()
       WHERE tenant_id=current_setting('app.tenant_id')::uuid AND id=$1 AND enabled=true
       RETURNING id`,[id],
    );
    if(!updated.rows.length)return false;
    await c.query(
      `UPDATE fg_tenant_jobs SET status='cancelled',updated_at=now()
       WHERE tenant_id=current_setting('app.tenant_id')::uuid AND account_id=$1
         AND status='queued'`,[id],
    );
    await c.query(
      `INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,target_id)
       VALUES(current_setting('app.tenant_id')::uuid,$1,'social.disconnected',$2)`,
      [principal.authUserId,id],
    );
    return true;
  });
}
export async function enqueueTenantPost(
  pool:TenantPool,principal:TenantPrincipal,
  accountId:string,key:string,post:Post,
):Promise<{id:string;created:boolean;status:string}> {
  requireRole(principal,["owner","admin","editor"]);
  if(!UUID.test(accountId) || typeof key!=="string" || key.length<8 ||
      key.length>128) throw Error("invalid_tenant_queue_request");
  if(typeof post.scheduledAt==="string" && Date.parse(post.scheduledAt)<Date.now()-60_000)
    throw Error("schedule_in_past");
  const payload=JSON.stringify(post);
  const hash=createHash("sha256").update(payload).digest("hex");
  return tenantTransaction(pool,principal,async c => {
    // One tenant-wide advisory lock serializes scheduler-hint changes with
    // worker claims; an enqueue cannot be hidden behind a stale next-due.
    await c.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      ["fg-schedule:"+principal.tenantId],
    );
    const result=await c.query(
      `INSERT INTO fg_tenant_jobs
       (tenant_id,account_id,created_by,idempotency_key,payload_hash,post_json,
        scheduled_at,next_attempt_at)
       SELECT current_setting('app.tenant_id')::uuid,a.id,$2,$3,$4,$5::jsonb,
         $6::timestamptz,$6::timestamptz
       FROM fg_accounts a
       WHERE a.tenant_id=current_setting('app.tenant_id')::uuid
         AND a.id=$1 AND a.enabled=true AND a.platform=$7
         AND (a.token_expires_at IS NULL OR a.token_expires_at>now())
       ON CONFLICT(tenant_id,account_id,idempotency_key) DO NOTHING
       RETURNING id,status`,
      [accountId,principal.authUserId,key,hash,payload,
        post.scheduledAt??new Date().toISOString(),post.platform],
    );
    let stored=result.rows[0],created=Boolean(stored);
    if(!stored){
      const existing=await c.query(
        `SELECT id,status,payload_hash FROM fg_tenant_jobs
         WHERE tenant_id=current_setting('app.tenant_id')::uuid
           AND account_id=$1 AND idempotency_key=$2`,[accountId,key],
      );
      stored=existing.rows[0];
      if(!stored) throw Error("account_unavailable_or_not_connected");
      if(stored.payload_hash!==hash)throw Error("tenant_idempotency_conflict");
    }
    if(created){
      await c.query(
        `INSERT INTO fg_tenant_schedule_hints(tenant_id,next_due)
         VALUES(current_setting('app.tenant_id')::uuid,$1::timestamptz)
         ON CONFLICT(tenant_id) DO UPDATE
           SET next_due=least(fg_tenant_schedule_hints.next_due,EXCLUDED.next_due)`,
        [post.scheduledAt??new Date().toISOString()],
      );
      await c.query(
        `INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,target_id)
         VALUES(current_setting('app.tenant_id')::uuid,$1,'post.queued',$2)`,
        [principal.authUserId,stored.id],
      );
    }
    return {id:stored.id,status:stored.status,created};
  });
}
export async function listTenantJobs(pool:TenantPool,principal:TenantPrincipal) {
  return tenantTransaction(pool,principal,async c => {
    const r=await c.query(
      `SELECT j.id,j.account_id,j.status,j.post_json,j.result_json,j.error_code,
        j.attempts,j.scheduled_at,j.created_at
       FROM fg_tenant_jobs j
       WHERE j.tenant_id=current_setting('app.tenant_id')::uuid
       ORDER BY j.created_at DESC,j.id DESC LIMIT 100`,
    );
    return r.rows.map(row=>({
      id:row.id,accountId:row.account_id,status:row.status,
      post:row.post_json,receipt:row.result_json,error:row.error_code,
      attempts:row.attempts,scheduledAt:row.scheduled_at,createdAt:row.created_at,
    }));
  });
}
export async function reconcileTenantJob(
  pool:TenantPool,principal:TenantPrincipal,id:string,remotePostId:string,
):Promise<boolean> {
  requireRole(principal,["owner","admin"]);
  if(!UUID.test(id)||typeof remotePostId!=="string"||
     !/^[A-Za-z0-9_:-]{3,256}$/.test(remotePostId))
    throw Error("invalid_reconciliation_receipt");
  return tenantTransaction(pool,principal,async c => {
    const found=await c.query(
      `UPDATE fg_tenant_jobs SET status='published',
         result_json=jsonb_build_object('platformPostId',$2,'manual',true),
         error_code=NULL,updated_at=now()
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND id=$1 AND status='failed'
         AND error_code='remote_publish_uncertain_or_failed'
       RETURNING id`,[id,remotePostId],
    );
    if(!found.rows.length)return false;
    await c.query(
      `INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,target_id,
       metadata) VALUES(current_setting('app.tenant_id')::uuid,$1,
       'post.manual_confirmed',$2,jsonb_build_object('verified',true))`,
      [principal.authUserId,id],
    );
    return true;
  });
}

/** Tenant-wide pause is independent of provider account disconnect.
 * It retains queued work and encrypted grants but blocks new worker claims. */
export async function getTenantPause(pool:TenantPool,principal:TenantPrincipal) {
 return tenantTransaction(pool,principal,async c=>{
  const r=await c.query(
   `SELECT publishing_paused FROM fg_tenant_settings
    WHERE tenant_id=current_setting('app.tenant_id')::uuid`,
  );
  return {publishingPaused:r.rows[0]?.publishing_paused===true};
 });
}
export async function setTenantPause(
 pool:TenantPool,principal:TenantPrincipal,paused:boolean,
):Promise<{publishingPaused:boolean}>{
 requireRole(principal,["owner","admin"]);
 if(typeof paused!=="boolean")throw Error("invalid_pause_value");
 return tenantTransaction(pool,principal,async c=>{
  // Serializes with worker claims and enqueues. Already claimed work cannot
  // be unwritten; it remains recorded as accepted or uncertain.
  await c.query(
   "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
   ["fg-schedule:"+principal.tenantId],
  );
  await c.query(
   `INSERT INTO fg_tenant_settings(tenant_id,publishing_paused,changed_at)
    VALUES(current_setting('app.tenant_id')::uuid,$1,now())
    ON CONFLICT(tenant_id) DO UPDATE
      SET publishing_paused=EXCLUDED.publishing_paused,changed_at=now()`,
   [paused],
  );
  await c.query(
   `INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action)
    VALUES(current_setting('app.tenant_id')::uuid,$1,$2)`,
   [principal.authUserId,paused?"publishing.paused":"publishing.resumed"],
  );
  return {publishingPaused:paused};
 });
}
