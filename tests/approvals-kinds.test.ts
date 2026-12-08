import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

// Request kinds (server/approval-registry.ts registerKind, docs/27-approvals.md "Request kinds"): a module's own
// request that always needs a decision. Runs inside scripts/check-local.sh against its database, as the runtime login,
// with a kind registered only in this process, so nothing here is reachable from the app.
if (!process.env.TEST_CREDENTIALS) throw new Error('Use scripts/check-local.sh to create disposable demo credentials');
const database = process.env.PGDATABASE ?? 'contact_center';
const owner = new pg.Client({ database });
await owner.connect();
const { rows: [northstar] } = await owner.query("SELECT id FROM dashboard.tenants WHERE slug = 'northstar'");
const { rows: people } = await owner.query(`SELECT u.subject, u.id FROM dashboard.users u
  JOIN dashboard.memberships m ON m.user_id = u.id AND m.tenant_id = $1 AND m.active WHERE u.subject = ANY($2)`,
  [northstar.id, ['ns-admin', 'ns-manager', 'ns-quality']]);
const actor = (subject: string) => ({ id: people.find((row) => row.subject === subject)!.id as string, subject, name: subject });
const [admin, manager, quality] = [actor('ns-admin'), actor('ns-manager'), actor('ns-quality')];

// The app's own transaction and role handling, as the runtime login.
delete process.env.DATABASE_URL;
process.env.PGUSER = 'dashboard_runtime';
process.env.PGDATABASE = database;
const { transaction, HttpError, pool } = await import('../server/db.ts');
const { registerKind } = await import('../server/approval-registry.ts');
const { submitRequest, decide, cancel } = await import('../server/approvals.ts');

type Seen = { id: string; data: Record<string, unknown>; subjectUser: string; requestedBy: string; decidedBy: string; reason: string | null; outcome?: string };
const applied: Seen[] = [];
const closed: Seen[] = [];
let defaults: string[] = [];
registerKind({
  entity: 'test.leave', module: 'Test', label: 'Leave request', readAction: 'approvals', lock: 'test_leave',
  fields: [{ key: 'days', label: 'Days' }],
  defaultApprovers: async () => defaults,
  apply: async (db, request) => {
    // The hook runs in the approver's transaction with the tenant role entered.
    const { rows: [{ role }] } = await db.query('SELECT current_user AS role');
    assert.equal(role, 'dashboard_tenant');
    applied.push(request);
    return { id: request.id };
  },
  reject: async (_db, request) => { closed.push(request); }
});

const tenant = northstar.id as string;
const run = <T>(work: (db: pg.PoolClient) => Promise<T>) => transaction(work);
const submit = (who: typeof admin, extra: Record<string, unknown> = {}) =>
  run((db) => submitRequest(db, tenant, who, { entity: 'test.leave', label: 'Leave, 3 days', data: { days: 3, note: 'Trip' }, details: { days: 3 }, ...extra }, randomUUID()));
const choose = (who: typeof admin, id: string, decision: 'approve' | 'reject', reason?: string) =>
  run((db) => decide(db, tenant, who, id, { decision, reason }, randomUUID()));
const refused = async (work: Promise<unknown>, status: number, code: string) => {
  await assert.rejects(work, (error: unknown) => error instanceof HttpError && error.status === status && error.code === code);
};
const approversOf = async (id: string) => (await owner.query('SELECT user_id FROM dashboard.approval_request_approvers WHERE request_id = $1', [id])).rows.map((row) => row.user_id);

test('request kinds: default approvers decide, apply runs once on final approval, nobody approves their own request', async () => {
  try {
    // The requester is left out of the defaults even when the module lists them.
    defaults = [admin.id, manager.id];
    const held = await submit(manager);
    assert.equal(held.approval.steps, 1);
    assert.deepEqual(await approversOf(held.approval.id), [admin.id]);
    await refused(choose(manager, held.approval.id, 'approve'), 403, 'self_approval');
    assert.equal(applied.length, 0);
    assert.equal((await choose(admin, held.approval.id, 'approve')).status, 'approved');
    assert.equal(applied.length, 1);
    assert.deepEqual(applied[0]!.data, { days: 3, note: 'Trip' });
    assert.equal(applied[0]!.subjectUser, manager.id);
    assert.equal(applied[0]!.decidedBy, admin.id);
    await refused(choose(admin, held.approval.id, 'approve'), 409, 'approval_closed');
    assert.equal(applied.length, 1, 'apply runs once');

    // Filed for someone else: neither the requester nor the person it is about may approve it.
    defaults = [admin.id, manager.id, quality.id];
    const forOther = await submit(admin, { subjectUser: manager.id });
    assert.deepEqual(await approversOf(forOther.approval.id), [quality.id]);
    await refused(choose(manager, forOther.approval.id, 'approve'), 403, 'not_approver');
    await refused(choose(admin, forOther.approval.id, 'approve'), 403, 'self_approval');
    await choose(quality, forOther.approval.id, 'approve');
    assert.equal(applied.length, 2);
    assert.equal(applied[1]!.subjectUser, manager.id);

    // With nobody left but the requester, the request is refused rather than left undecidable.
    defaults = [admin.id];
    await refused(submit(admin), 409, 'no_approver');

    // A rejection runs the reject hook with the reason, and never apply.
    defaults = [admin.id];
    const rejected = await submit(manager);
    await refused(choose(admin, rejected.approval.id, 'reject'), 400, 'invalid_reason');
    await choose(admin, rejected.approval.id, 'reject', 'Peak week');
    assert.equal(applied.length, 2);
    assert.deepEqual([closed.at(-1)!.outcome, closed.at(-1)!.reason, closed.at(-1)!.decidedBy], ['rejected', 'Peak week', admin.id]);

    // A request about one record locks it; cancelling runs the reject hook as cancelled and unlocks it.
    const record = randomUUID();
    const first = await submit(manager, { recordId: record });
    await refused(submit(manager, { recordId: record }), 409, 'record_locked');
    await run((db) => cancel(db, tenant, manager, first.approval.id, randomUUID()));
    assert.equal(closed.at(-1)!.outcome, 'cancelled');
    const again = await submit(manager, { recordId: record });
    await run((db) => cancel(db, tenant, manager, again.approval.id, randomUUID()));
  } finally {
    await owner.end();
    await pool.end();
  }
});
