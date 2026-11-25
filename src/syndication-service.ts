import { createHash } from "node:crypto";
import { discoverTrends, type Trend, type TrendSource } from "./trends.ts";
import { planSyndication, syndicationPolicyDigest, type Destination, type SyndicationPolicy } from "./syndication.ts";
import { requireRole, tenantTransaction, type TenantPool, type TenantPrincipal } from "./tenant-publishing.ts";
import { refreshTenantScheduleHint } from "./scheduler-due.ts";

export type SyndicationRule = Readonly<{ enabled: boolean; intervalMinutes: number; maxPerAccount: number }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const scope = "current_setting('app.tenant_id')::uuid";
function validateRule(rule: SyndicationRule): void {
  if (typeof rule.enabled !== "boolean" || !Number.isInteger(rule.intervalMinutes) ||
      rule.intervalMinutes < 15 || rule.intervalMinutes > 1440 ||
      !Number.isInteger(rule.maxPerAccount) || rule.maxPerAccount < 1 || rule.maxPerAccount > 3)
    throw Error("invalid_syndication_rule");
}

export async function getSyndicationRule(pool: TenantPool, principal: TenantPrincipal, policyDigest: string): Promise<SyndicationRule | null> {
  return tenantTransaction(pool, principal, async c => {
    const r = await c.query(`SELECT r.enabled,r.interval_minutes,r.max_per_account,r.policy_digest,
      h.next_due<>'infinity'::timestamptz AS scheduled,m.role
      FROM fg_syndication_rules r JOIN fg_syndication_hints h ON h.tenant_id=r.tenant_id
      LEFT JOIN fg_members m ON m.tenant_id=r.tenant_id AND m.auth_user_id=r.actor_user_id
      WHERE r.tenant_id=${scope}`);
    const row = r.rows[0];
    return row ? {enabled: row.enabled && row.scheduled && ["owner","admin"].includes(row.role) && row.policy_digest === policyDigest, intervalMinutes: row.interval_minutes, maxPerAccount: row.max_per_account} : null;
  });
}

/** The owner/admin explicitly authorizes ongoing automatic queueing, not a provider grant. */
export async function setSyndicationRule(pool: TenantPool, principal: TenantPrincipal, rule: SyndicationRule, policyDigest: string): Promise<SyndicationRule> {
  requireRole(principal,["owner","admin"]);
  validateRule(rule);
  if (!/^[a-f0-9]{64}$/.test(policyDigest)) throw Error("invalid_syndication_policy");
  return tenantTransaction(pool,principal,async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["fg-schedule:"+principal.tenantId]);
    const member = await c.query(`SELECT role FROM fg_members WHERE tenant_id=${scope} AND auth_user_id=$1`,[principal.authUserId]);
    if (!["owner","admin"].includes(member.rows[0]?.role)) throw Error("tenant_role_forbidden");
    await c.query(`INSERT INTO fg_syndication_rules(tenant_id,enabled,interval_minutes,max_per_account,actor_user_id,policy_digest)
      VALUES(${scope},$1,$2,$3,$4,$5) ON CONFLICT(tenant_id) DO UPDATE SET
      enabled=EXCLUDED.enabled,interval_minutes=EXCLUDED.interval_minutes,max_per_account=EXCLUDED.max_per_account,
      actor_user_id=EXCLUDED.actor_user_id,policy_digest=EXCLUDED.policy_digest,changed_at=now()`,[rule.enabled,rule.intervalMinutes,rule.maxPerAccount,principal.authUserId,policyDigest]);
    await c.query(`INSERT INTO fg_syndication_hints(tenant_id,next_due) VALUES(${scope},CASE WHEN $1::boolean THEN now() ELSE 'infinity'::timestamptz END)
      ON CONFLICT(tenant_id) DO UPDATE SET next_due=EXCLUDED.next_due`,[rule.enabled]);
    await c.query(`INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,metadata) VALUES(${scope},$1,$2,jsonb_build_object('intervalMinutes',$3::integer,'maxPerAccount',$4::integer))`,
      [principal.authUserId,rule.enabled?"syndication.enabled":"syndication.disabled",rule.intervalMinutes,rule.maxPerAccount]);
    return rule;
  });
}

/** Atomic tenant admission. No provider I/O here. A repeated URL never creates another job for the same account. */
export async function admitDueSyndication(pool: TenantPool, tenantId: string, trends: readonly Trend[], policies: readonly SyndicationPolicy[], policyDigest: string): Promise<number> {
  if (!UUID.test(tenantId)) throw Error("invalid_worker_tenant");
  return tenantTransaction(pool,{tenantId,authUserId:"server-syndication",role:"owner"},async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["fg-schedule:"+tenantId]);
    const result = await c.query(`SELECT r.enabled,r.interval_minutes,r.max_per_account,r.actor_user_id,r.policy_digest,
      COALESCE(s.publishing_paused,false) AS paused,m.role
      FROM fg_syndication_rules r JOIN fg_syndication_hints h ON h.tenant_id=r.tenant_id
      LEFT JOIN fg_tenant_settings s ON s.tenant_id=r.tenant_id
      LEFT JOIN fg_members m ON m.tenant_id=r.tenant_id AND m.auth_user_id=r.actor_user_id
      WHERE r.tenant_id=${scope} AND h.next_due<=now()`);
    const rule = result.rows[0];
    if (!rule) return 0;
    if (!rule.enabled || rule.policy_digest !== policyDigest || !["owner","admin"].includes(rule.role)) {
      await c.query(`UPDATE fg_syndication_hints SET next_due='infinity'::timestamptz WHERE tenant_id=${scope}`);
      return 0;
    }
    // Advance even during pause or an empty discovery; no hot polling or catch-up storm.
    await c.query(`UPDATE fg_syndication_hints SET next_due=now()+make_interval(mins=>$1::integer) WHERE tenant_id=${scope}`,[rule.interval_minutes]);
    if (rule.paused) return 0;
    const accounts = await c.query(`SELECT a.id,a.platform FROM fg_accounts a WHERE a.tenant_id=${scope}
      AND a.enabled AND (a.token_expires_at IS NULL OR a.token_expires_at>now())
      AND NOT EXISTS (SELECT 1 FROM fg_tenant_jobs j WHERE j.tenant_id=a.tenant_id AND j.account_id=a.id AND j.status IN ('queued','processing'))
      ORDER BY a.created_at,a.id LIMIT 50`);
    const candidates = planSyndication(trends,accounts.rows as Destination[],policies,Date.now());
    const counts = new Map<string,number>();
    let admitted = 0;
    for (const candidate of candidates) {
      const count = counts.get(candidate.accountId) ?? 0;
      if (count >= rule.max_per_account) continue;
      const payload = JSON.stringify(candidate.post);
      const hash = createHash("sha256").update(payload).digest("hex");
      const inserted = await c.query(`INSERT INTO fg_tenant_jobs(tenant_id,account_id,created_by,idempotency_key,payload_hash,post_json,scheduled_at,next_attempt_at)
        SELECT a.tenant_id,a.id,$2,$3,$4,$5::jsonb,now(),now() FROM fg_accounts a
        WHERE a.tenant_id=${scope} AND a.id=$1 AND a.platform=$6 AND a.enabled
          AND (a.token_expires_at IS NULL OR a.token_expires_at>now())
          AND EXISTS (SELECT 1 FROM fg_members m WHERE m.tenant_id=a.tenant_id AND m.auth_user_id=$2 AND m.role IN ('owner','admin'))
        ON CONFLICT(tenant_id,account_id,idempotency_key) DO NOTHING RETURNING id`,
        [candidate.accountId,rule.actor_user_id,candidate.key,hash,payload,candidate.post.platform]);
      if (!inserted.rows.length) continue;
      await c.query(`INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,target_id,metadata)
        VALUES(${scope},$1,'syndication.queued',$2,jsonb_build_object('sourceId',$3::text))`,[rule.actor_user_id,inserted.rows[0].id,candidate.sourceId]);
      counts.set(candidate.accountId,count+1);
      admitted++;
    }
    if (admitted) await refreshTenantScheduleHint(c);
    return admitted;
  });
}

/** One bounded tick, appropriate for an external timer or an explicitly enabled local worker. */
export async function runSyndicationTick(pool: TenantPool, sources: readonly TrendSource[], policies: readonly SyndicationPolicy[]): Promise<{tenants: number; queued: number; sourceErrors: number}> {
  if (!policies.length) throw Error("syndication_sources_not_configured");
  const due = await pool.query("SELECT tenant_id FROM fg_due_syndication_tenants($1)",[20]);
  if (!due.rows.length) return {tenants:0,queued:0,sourceErrors:0};
  const digest = syndicationPolicyDigest(sources,policies);
  const allowed = sources.filter(s=>policies.some(p=>p.sourceId===s.id));
  const discovery = await discoverTrends(allowed);
  let queued = 0;
  // Serialize individual tenants, but no transaction surrounds the network discovery.
  for (const row of due.rows) queued += await admitDueSyndication(pool,row.tenant_id,discovery.trends,policies,digest);
  return {tenants:due.rows.length,queued,sourceErrors:discovery.errors.length};
}
