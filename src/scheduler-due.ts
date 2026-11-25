/** Database interface restricted to the tenant's active RLS transaction. */
export interface TenantScheduleClient {
  query(sql: string, params?: unknown[]): Promise<{
    rows: Array<{ next_due?: Date | string | null }>;
  }>;
}

/**
 * Rebuild a tenant's scheduler wake-up from durable PostgreSQL state.
 *
 * A processing job can be awaiting an ambiguous remote-provider response.
 * Even if no queued jobs remain, its reconciliation deadline must keep the
 * tenant discoverable. All callers hold the same per-tenant advisory lock as
 * enqueue, claim, and acknowledgment, in the same RLS transaction.
 *
 * While paused, only recovery deadlines contribute to the hint. Idle hints
 * use infinity so API callers do not need a new DELETE privilege.
 * Never requeue processing work here: when the deadline arrives, the worker
 * marks the attempt uncertain for an authorized operator to reconcile.
 */
export async function refreshTenantScheduleHint(
  client: TenantScheduleClient,
): Promise<void> {
  const result = await client.query(
    `SELECT min(next_due) AS next_due FROM (
       SELECT greatest(scheduled_at,next_attempt_at) AS next_due
       FROM fg_tenant_jobs
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND status='queued'
         AND NOT EXISTS (
           SELECT 1 FROM fg_tenant_settings s
           WHERE s.tenant_id=current_setting('app.tenant_id')::uuid
             AND s.publishing_paused=true
         )
       UNION ALL
       SELECT updated_at + interval '10 minutes' AS next_due
       FROM fg_tenant_jobs
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND status='processing'
     ) AS pending`,
  );
  const nextDue = result.rows[0]?.next_due;
  if (nextDue) {
    await client.query(
      `INSERT INTO fg_tenant_schedule_hints(tenant_id,next_due)
       VALUES(current_setting('app.tenant_id')::uuid,$1)
       ON CONFLICT(tenant_id) DO UPDATE SET next_due=EXCLUDED.next_due`,
      [nextDue],
    );
  } else {
    await client.query(
      `UPDATE fg_tenant_schedule_hints SET next_due='infinity'::timestamptz
       WHERE tenant_id=current_setting('app.tenant_id')::uuid`,
    );
  }
}
