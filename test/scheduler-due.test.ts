import assert from "node:assert/strict";
import test from "node:test";
import { refreshTenantScheduleHint } from "../src/scheduler-due.ts";

function fake(nextDue: Date | null) {
  const calls: Array<{sql: string; params?: unknown[]}> = [];
  const db = {
    async query(sql: string, params?: unknown[]) {
      calls.push({ sql, params });
      return sql.includes("SELECT min(next_due)")
        ? { rows: [{ next_due: nextDue }] }
        : { rows: [] };
    },
  };
  return { db, calls };
}

test("schedule includes timeout of a processing job, not only queued work", async () => {
  const nextDue = new Date("2026-11-24T12:30:00Z");
  const {db, calls} = fake(nextDue);
  await refreshTenantScheduleHint(db);
  assert.match(calls[0]!.sql, /status='queued'/);
  assert.match(calls[0]!.sql, /status='processing'/);
  assert.match(calls[0]!.sql, /updated_at \+ interval '10 minutes'/);
  assert.match(calls[0]!.sql, /current_setting\('app.tenant_id'\)/);
  assert.match(calls[1]!.sql, /ON CONFLICT\(tenant_id\) DO UPDATE/);
  assert.deepEqual(calls[1]!.params, [nextDue]);
});

test("no eligible work makes an existing hint idle without new DELETE grants", async () => {
  const {db, calls} = fake(null);
  await refreshTenantScheduleHint(db);
  assert.equal(calls.length, 2);
  assert.match(calls[1]!.sql, /UPDATE fg_tenant_schedule_hints SET next_due='infinity'::timestamptz/);
});

test("safe scheduler helper uses only SQL inside the supplied RLS transaction", async () => {
  const {db, calls} = fake(new Date("2026-11-24T16:00:00Z"));
  await refreshTenantScheduleHint(db);
  assert.ok(calls.every(c => !/SET ROLE|BYPASSRLS|SECURITY DEFINER/.test(c.sql)));
});
