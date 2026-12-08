// Approval workflow (migration 048, docs/27-approvals.md).
//
// Per workspace, an administrator chooses which changes need approval (rules: an entity from approval-registry.ts, an
// action and optionally one field) and who approves them (flows: ordered steps, each an approver group or one member,
// needing any one or all of them; the last step is the final approval). Nothing changes for a write no rule covers.
//
// A covered handler calls holdForApproval after its own permission check and validation, before it writes. When a
// rule matches, the change is stored as a pending request (the proposed body plus a snapshot of the record's values),
// the record is locked, the first step's approvers are notified and the handler returns a Held result instead of
// writing (the API answers 202). When the final step approves, the request's handler runs again as the requester with
// gate.approved set, so the change goes through the same validation, field history and audit as a direct edit.
//
// Authorization is on the server: approvers are frozen per step when the request is made and must hold the entity's
// read permission; the requester is never one of them. Requests are visible to their requester, their approvers and
// admins (approvals_manage); to anyone else they do not exist (404).
import { audit, enterControl, enterTenant, reject, HttpError, type Actor, type Client } from './db.ts';
import { context, roleCan, uuid } from './policy.ts';
import { notify } from './notifications.ts';
import { memberNames, displayName } from './names.ts';
import { entry, entryOf, registered, type Entry, type Gate, type KindRequest } from './approval-registry.ts';
import { changedFields, eligibleApprovers, flowsFor, matchRules, norm, stepComplete, type ApprovalAction, type Rule } from './approval-logic.ts';

export type { Gate } from './approval-registry.ts';

// What a held write returns. app.ts answers it with 202 Accepted.
export class Held {
  readonly pending = true;
  readonly approval: { id: string; entity: string; action: ApprovalAction; steps: number; fields: string[] };
  constructor(approval: Held['approval']) { this.approval = approval; }
}

const verbs: Record<ApprovalAction, string> = { create: 'add', update: 'change', delete: 'delete' };
const article = (label: string) => (/^[aeiou]/i.test(label) ? 'an ' : 'a ') + label.toLowerCase();
const builtInStep = { name: 'Final approval', mode: 'any' as const, groupId: null, userId: null, flowId: null };

// Refuses any write to a record while a change to it waits for approval. Leaves the transaction in the tenant role.
export async function assertUnlocked(db: Client, tenant: string, kind: string, id: string | null | undefined) {
  await enterTenant(db, tenant);
  if (!id) return;
  const { rowCount } = await db.query(`SELECT 1 FROM dashboard.approval_requests
    WHERE tenant_id = $1 AND record_kind = $2 AND record_id = $3 AND status = 'pending'`, [tenant, kind, id]);
  if (rowCount) reject(409, 'record_locked');
}

type Change = {
  entity: string;
  action: ApprovalAction;
  id?: string | null;
  // Validated values in request-key form (the keys rules name); for a create, what the new record will hold.
  proposed?: Record<string, unknown>;
  // The request body to apply later, as the handler received it.
  body: Record<string, unknown>;
  // A name for a record that does not exist yet (a create).
  label?: string;
};

// Holds a change for approval when an active rule covers it; otherwise returns null and the handler carries on.
// Call it after the handler's own permission check and validation, under any role; it returns under the control role.
export async function holdForApproval(db: Client, tenant: string, actor: Actor, change: Change, correlation: string, gate?: Gate): Promise<Held | null> {
  // The approvals module itself is applying an approved request.
  if (gate?.approved) return null;
  const item = entry(change.entity);
  if (!item) throw new Error('approval_entity_unknown:' + change.entity);
  await assertUnlocked(db, tenant, item.lock, change.id);
  const { rows: rules } = await db.query<Rule>(`SELECT id, action, field, flow_id AS "flowId" FROM dashboard.approval_rules
    WHERE tenant_id = $1 AND entity = $2 AND action = $3 AND active`, [tenant, change.entity, change.action]);
  if (!rules.length) { await enterControl(db); return null; }
  const current = change.id ? await item.current(db, tenant, change.id) : null;
  // A missing record is the handler's own 404 to give.
  if (change.id && !current) { await enterControl(db); return null; }
  const changed = change.action === 'update' ? changedFields(change.proposed ?? {}, current!.values) : [];
  const matched = matchRules(rules, change.action, changed);
  if (!matched.length) { await enterControl(db); return null; }

  return openRequest(db, tenant, actor, {
    item, action: change.action, recordId: change.id ?? null, label: current?.label ?? change.label ?? '', fields: changed, matched,
    payload: { version: item.version, body: change.body, proposed: change.proposed ?? {} }, snapshot: current?.values ?? {}, excluded: [], defaults: null
  }, correlation);
}

type Opening = {
  item: Entry; action: ApprovalAction; recordId: string | null; label: string; fields: string[]; matched: Rule[];
  payload: Record<string, unknown>; snapshot: Record<string, unknown>;
  // People who may never decide it besides the requester (a request kind's subject).
  excluded: string[];
  // A request kind's default approvers, used when no rule matched; null for the built-in step (the admins).
  defaults: string[] | null;
};

// Stores a request with its steps and frozen approvers, notifies the first step, and returns it as Held.
// Call it under any role; it returns under the control role.
async function openRequest(db: Client, tenant: string, actor: Actor, open: Opening, correlation: string): Promise<Held> {
  const { item } = open;
  await enterTenant(db, tenant);
  type Step = { name: string; mode: 'any' | 'all'; groupId: string | null; userId: string | null; flowId: string | null; defaults?: boolean };
  const steps: Step[] = [];
  if (open.matched.length) {
    const { rows: [fallback] } = await db.query('SELECT id FROM dashboard.approval_flows WHERE tenant_id = $1 AND is_default', [tenant]);
    for (const flow of flowsFor(open.matched, fallback?.id ?? null)) {
      if (!flow) { steps.push(builtInStep); continue; }
      const { rows } = await db.query(`SELECT name, mode, approver_group_id AS "groupId", approver_user_id AS "userId", flow_id AS "flowId"
        FROM dashboard.approval_flow_steps WHERE tenant_id = $1 AND flow_id = $2 ORDER BY position`, [tenant, flow]);
      steps.push(...(rows.length ? rows : [builtInStep]));
    }
  } else {
    steps.push(open.defaults ? { ...builtInStep, name: 'Approval', defaults: true } : builtInStep);
  }
  if (steps.length > 30) reject(409, 'approval_flow_too_long');

  // Who may decide each step: active members who can read this kind of record, never the requester (nor a request
  // kind's subject). A kind's own default approvers are the module's choice, so only membership is checked for them.
  await enterControl(db);
  const { rows: members } = await db.query<{ id: string; role: string }>(
    'SELECT user_id AS id, role FROM dashboard.memberships WHERE tenant_id = $1 AND active', [tenant]);
  const active = new Set(members.map((member) => member.id));
  const eligible = new Set(members.filter((member) => roleCan(member.role, item.readAction)).map((member) => member.id));
  const barred = new Set([actor.id, ...open.excluded]);
  const admins = members.filter((member) => member.role === 'admin' && !barred.has(member.id)).map((member) => member.id);
  await enterTenant(db, tenant);
  const { rows: groupRows } = await db.query<{ group: string; user: string }>(
    'SELECT group_id AS group, user_id AS user FROM dashboard.approval_group_members WHERE tenant_id = $1', [tenant]);
  const approvers = steps.map((step) => {
    const candidates = step.defaults ? open.defaults! : step.userId ? [step.userId]
      : step.groupId ? groupRows.filter((row) => row.group === step.groupId).map((row) => row.user) : admins;
    return eligibleApprovers(candidates.filter((user) => !barred.has(user)), step.defaults ? active : eligible, admins, actor.id);
  });
  if (approvers.some((list) => !list.length)) reject(409, 'no_approver');

  const label = open.label.slice(0, 160);
  const { rows: [request] } = await db.query<{ id: string }>(`INSERT INTO dashboard.approval_requests (tenant_id, entity, action, record_kind,
      record_id, record_label, fields, payload, snapshot, step_count, requested_by, correlation_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [tenant, item.entity, open.action, open.recordId ? item.lock : null, open.recordId, label, open.fields,
     JSON.stringify(open.payload), JSON.stringify(open.snapshot), steps.length, actor.id, correlation])
    .catch((error) => {
      // Two requests for one record at once: the lock index lets one through.
      if ((error as { code?: string }).code === '23505') reject(409, 'record_locked');
      throw error;
    });
  for (const [index, step] of steps.entries()) {
    await db.query(`INSERT INTO dashboard.approval_request_steps (tenant_id, request_id, position, name, mode, status, flow_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [tenant, request.id, index + 1, step.name, step.mode, index ? 'waiting' : 'active', step.flowId]);
    await db.query(`INSERT INTO dashboard.approval_request_approvers (tenant_id, request_id, position, user_id)
      SELECT $1, $2, $3, unnest($4::uuid[])`, [tenant, request.id, index + 1, approvers[index]]);
  }
  await notifyStep(db, tenant, request.id, approvers[0]!, actor.name, item, open.action, label, 1, steps.length);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval.request', correlation, request.id);
  return new Held({ id: request.id, entity: item.entity, action: open.action, steps: steps.length, fields: open.fields });
}

type Submission = {
  entity: string;
  // The one record the request is about, when there is one: it stays locked while the request waits.
  recordId?: string | null;
  // Whom the request is about (an employee's own leave), for defaultApprovers; the requester when left out. They
  // never approve it.
  subjectUser?: string;
  // What approvers see as the request's name ("Leave, 12–14 Jan").
  label: string;
  // What the kind's apply and reject hooks get back, as given.
  data: Record<string, unknown>;
  // What approvers see as asked, keyed by the kind's field keys (Kind.fields).
  details?: Record<string, unknown>;
};

// Opens a request of a registered kind (approval-registry.ts, registerKind). It always waits for a decision: through
// the profile of an active workspace rule for the kind, else the kind's defaultApprovers, else the admins. Call it
// after the module's own permission check and validation; the route answers the returned Held with 202. Returns under
// the control role.
export async function submitRequest(db: Client, tenant: string, actor: Actor, submission: Submission, correlation: string): Promise<Held> {
  const item = entry(submission.entity);
  if (!item?.kind) throw new Error('approval_kind_unknown:' + submission.entity);
  const recordId = submission.recordId ?? null;
  await assertUnlocked(db, tenant, item.lock, recordId);
  const subject = submission.subjectUser ?? actor.id;
  const { rows: rules } = await db.query<Rule>(`SELECT id, action, field, flow_id AS "flowId" FROM dashboard.approval_rules
    WHERE tenant_id = $1 AND entity = $2 AND action = 'create' AND active`, [tenant, item.entity]);
  const matched = matchRules(rules, 'create', []);
  // The hook may read under another role; openRequest sets the role it needs.
  const defaults = !matched.length && item.kind.defaultApprovers ? await item.kind.defaultApprovers(db, tenant, subject) : null;
  const details = Object.fromEntries(Object.entries(submission.details ?? {}).map(([key, value]) => [key, norm(value)]));
  return openRequest(db, tenant, actor, {
    item, action: 'create', recordId, label: submission.label, fields: [], matched,
    payload: { version: item.version, kind: true, subject, body: submission.data, proposed: details }, snapshot: {},
    excluded: subject === actor.id ? [] : [subject], defaults: defaults ? [...new Set(defaults)] : null
  }, correlation);
}

// A request of a registered kind, as its hooks get it.
const kindRequest = (tenant: string, request: RequestRow, decidedBy: string, reason: string | null, correlation: string): KindRequest => ({
  id: request.id, tenant, entity: request.entity, recordId: request.recordId, recordLabel: request.recordLabel,
  requestedBy: request.requestedBy, subjectUser: request.payload.subject ?? request.requestedBy, data: request.payload.body,
  decidedBy, reason, correlation
});

async function notifyStep(db: Client, tenant: string, request: string, users: string[], requester: string, item: Entry,
  action: ApprovalAction, label: string, step: number, steps: number) {
  const title = `${requester} asked to ${verbs[action]} ${article(item.label)}`;
  const body = `${label ? label + '. ' : ''}${steps > 1 ? `Step ${step} of ${steps}. ` : ''}Waiting for your approval.`;
  for (const user of users) await notify(db, tenant, user, 'approval_requested', title, body, `approvals/${request}`);
}

type RequestRow = {
  id: string; entity: string; action: ApprovalAction; recordKind: string | null; recordId: string | null; recordLabel: string;
  fields: string[]; payload: { version?: number; kind?: boolean; subject?: string; body: Record<string, unknown>; proposed: Record<string, unknown> }; snapshot: Record<string, string | null>;
  status: string; currentStep: number; stepCount: number; requestedBy: string; requestedAt: string; decidedBy: string | null;
  decidedAt: string | null; reason: string | null; resultId: string | null; errorCode: string | null;
};
const requestColumns = `r.id, r.entity, r.action, r.record_kind AS "recordKind", r.record_id AS "recordId", r.record_label AS "recordLabel",
  r.fields, r.payload, r.snapshot, r.status, r.current_step AS "currentStep", r.step_count AS "stepCount", r.requested_by AS "requestedBy",
  r.requested_at AS "requestedAt", r.decided_by AS "decidedBy", r.decided_at AS "decidedAt", r.reason, r.result_id AS "resultId",
  r.error_code AS "errorCode"`;

// One request the caller may see, under the tenant role: its requester, the person a request kind is about (they
// see it but never decide it), any of its approvers, or an admin.
async function visibleRequest(db: Client, tenant: string, actor: Actor, manage: boolean, id: string, lock = false) {
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query<RequestRow>(`SELECT ${requestColumns} FROM dashboard.approval_requests r
    WHERE r.tenant_id = $1 AND r.id = $2 AND ($4 OR r.requested_by = $3 OR r.payload->>'subject' = $3::text OR EXISTS (SELECT FROM dashboard.approval_request_approvers a
      WHERE (a.tenant_id, a.request_id) = (r.tenant_id, r.id) AND a.user_id = $3))${lock ? ' FOR UPDATE OF r' : ''}`, [tenant, id, actor.id, manage]);
  if (!row) reject(404, 'approval_not_found');
  return row!;
}

// POST approvals/:id/decide with { decision: 'approve' | 'reject', reason? }. A rejection needs a reason.
export async function decide(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'approvals');
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'reject') reject(400, 'invalid_decision');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') reject(400, 'invalid_reason');
  if (reason.length > 500 || (decision === 'reject' && !reason)) reject(400, 'invalid_reason');
  const request = await visibleRequest(db, tenant, actor, workspace.permissions.includes('approvals_manage'), id, true);
  if (request.status !== 'pending') reject(409, 'approval_closed');
  if (request.requestedBy === actor.id) reject(403, 'self_approval');
  const step = request.currentStep;
  const { rows: approverRows } = await db.query<{ user: string }>(`SELECT user_id AS user FROM dashboard.approval_request_approvers
    WHERE tenant_id = $1 AND request_id = $2 AND position = $3`, [tenant, id, step]);
  const approvers = approverRows.map((row) => row.user);
  if (!approvers.includes(actor.id)) reject(403, 'not_approver');
  const { rowCount: inserted } = await db.query(`INSERT INTO dashboard.approval_decisions (tenant_id, request_id, position, user_id, decision, reason)
    VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [tenant, id, step, actor.id, decision, reason || null]);
  if (!inserted) reject(409, 'already_decided');
  const item = entryOf(request.entity);

  if (decision === 'reject') {
    await db.query("UPDATE dashboard.approval_request_steps SET status = 'rejected' WHERE tenant_id = $1 AND request_id = $2 AND position = $3", [tenant, id, step]);
    await close(db, tenant, id, 'rejected', actor.id, reason);
    if (item.kind?.reject) await item.kind.reject(db, { ...kindRequest(tenant, request, actor.id, reason, correlation), outcome: 'rejected' });
    await tellRequester(db, tenant, request, item, 'was rejected', `${actor.name}: ${reason}`);
    await enterControl(db);
    await audit(db, actor.id, tenant, 'approval.reject', correlation, id);
    return { id, status: 'rejected' };
  }

  const { rows: approvals } = await db.query<{ user: string }>(`SELECT user_id AS user FROM dashboard.approval_decisions
    WHERE tenant_id = $1 AND request_id = $2 AND position = $3 AND decision = 'approve'`, [tenant, id, step]);
  const { rows: [{ mode }] } = await db.query(`SELECT mode FROM dashboard.approval_request_steps
    WHERE tenant_id = $1 AND request_id = $2 AND position = $3`, [tenant, id, step]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval.approve', correlation, id);
  await enterTenant(db, tenant);
  if (!stepComplete(mode, approvers, approvals.map((row) => row.user))) return { id, status: 'pending', step };
  await db.query("UPDATE dashboard.approval_request_steps SET status = 'approved' WHERE tenant_id = $1 AND request_id = $2 AND position = $3", [tenant, id, step]);

  if (step < request.stepCount) {
    await db.query('UPDATE dashboard.approval_requests SET current_step = $3 WHERE tenant_id = $1 AND id = $2', [tenant, id, step + 1]);
    await db.query("UPDATE dashboard.approval_request_steps SET status = 'active' WHERE tenant_id = $1 AND request_id = $2 AND position = $3", [tenant, id, step + 1]);
    const { rows: next } = await db.query<{ user: string }>(`SELECT user_id AS user FROM dashboard.approval_request_approvers
      WHERE tenant_id = $1 AND request_id = $2 AND position = $3`, [tenant, id, step + 1]);
    const names = await requesterName(db, tenant, request.requestedBy);
    await enterTenant(db, tenant);
    await notifyStep(db, tenant, id, next.map((row) => row.user), names, item, request.action, request.recordLabel, step + 1, request.stepCount);
    return { id, status: 'pending', step: step + 1 };
  }
  return finalize(db, tenant, actor, request, item, correlation);
}

// The final step approved: check the record still holds what the request saw, then apply the change as the requester.
async function finalize(db: Client, tenant: string, actor: Actor, request: RequestRow, item: Entry, correlation: string) {
  const id = request.id;
  // The module no longer offers this record, or changed the shape of what it saves since the request was made
  // (approval-registry.ts, `version`): the held body may no longer mean what the requester meant, so it is not applied.
  if (!entry(request.entity) || (request.payload.version ?? 1) !== item.version) {
    await enterTenant(db, tenant);
    await close(db, tenant, id, 'stale', actor.id, null, 'approval_outdated');
    await tellRequester(db, tenant, request, item, 'was not applied', 'How this record is saved changed after the request. Send the change again.');
    return { id, status: 'stale', error: 'approval_outdated' };
  }
  if (request.recordId && !item.kind) {
    const current = await item.current(db, tenant, request.recordId);
    await enterTenant(db, tenant);
    if (!current) {
      await close(db, tenant, id, 'failed', actor.id, null, 'not_found');
      await tellRequester(db, tenant, request, item, 'could not be applied', 'The record no longer exists.');
      return { id, status: 'failed', error: 'not_found' };
    }
    const moved = Object.keys(request.snapshot).some((key) => (current.values[key] ?? null) !== (request.snapshot[key] ?? null));
    if (moved) {
      await close(db, tenant, id, 'stale', actor.id, null, 'approval_stale');
      await tellRequester(db, tenant, request, item, 'was not applied', 'The record changed after the request. Send the change again.');
      return { id, status: 'stale' };
    }
  }
  // Closed first, so the record is no longer locked when the handler writes it.
  await close(db, tenant, id, 'approved', actor.id, null);
  await enterControl(db);
  const { rows: [user] } = await db.query(`SELECT u.id, u.subject, ${displayName()} AS name FROM dashboard.users u
    JOIN dashboard.memberships m ON m.user_id = u.id AND m.tenant_id = $1 WHERE u.id = $2`, [tenant, request.requestedBy]);
  let error: string | null = user ? null : 'requester_removed';
  let result: unknown;
  if (user) {
    await db.query('SAVEPOINT approval_apply');
    try {
      if (item.kind) {
        await enterTenant(db, tenant);
        result = await item.kind.apply(db, kindRequest(tenant, request, actor.id, null, correlation));
      } else {
        result = await item.apply(db, tenant, user as Actor, request.action, request.recordId, request.payload.body, correlation, { approved: id });
      }
      await db.query('RELEASE SAVEPOINT approval_apply');
    } catch (failure) {
      await db.query('ROLLBACK TO SAVEPOINT approval_apply');
      if (!(failure instanceof HttpError)) console.error('approval_apply_failed', correlation, failure);
      error = failure instanceof HttpError ? failure.code : 'apply_failed';
    }
  }
  await enterTenant(db, tenant);
  if (error) {
    await db.query(`UPDATE dashboard.approval_requests SET status = 'failed', error_code = $3 WHERE tenant_id = $1 AND id = $2`, [tenant, id, error]);
    await tellRequester(db, tenant, request, item, 'could not be applied', `It was approved, but applying it failed (${error.replaceAll('_', ' ')}).`);
    await enterControl(db);
    await audit(db, actor.id, tenant, 'approval.apply', correlation, id, 'failed');
    return { id, status: 'failed', error };
  }
  const resultId = (result as { id?: unknown } | undefined)?.id;
  if (typeof resultId === 'string') {
    await db.query('UPDATE dashboard.approval_requests SET result_id = $3 WHERE tenant_id = $1 AND id = $2', [tenant, id, resultId]);
  }
  await tellRequester(db, tenant, request, item, 'was approved and applied', '');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval.apply', correlation, id);
  return { id, status: 'approved' };
}

async function close(db: Client, tenant: string, id: string, status: string, by: string, reason: string | null, error: string | null = null) {
  await enterTenant(db, tenant);
  await db.query(`UPDATE dashboard.approval_requests SET status = $3, decided_by = $4, decided_at = now(), reason = $5, error_code = $6
    WHERE tenant_id = $1 AND id = $2`, [tenant, id, status, by, reason, error]);
}

async function requesterName(db: Client, tenant: string, user: string) {
  await enterControl(db);
  return (await memberNames(db, tenant)).get(user) ?? 'Someone';
}

async function tellRequester(db: Client, tenant: string, request: RequestRow, item: Entry, outcome: string, detail: string) {
  const what = `Your request to ${verbs[request.action]} ${article(item.label)}`;
  await notify(db, tenant, request.requestedBy, 'approval_decided', `${what} ${outcome}`,
    `${request.recordLabel ? request.recordLabel + '. ' : ''}${detail}`, `approvals/${request.id}`);
}

// POST approvals/:id/cancel: the requester withdraws a pending request, or an admin closes it.
export async function cancel(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'approvals');
  const manage = workspace.permissions.includes('approvals_manage');
  const request = await visibleRequest(db, tenant, actor, manage, id, true);
  if (request.requestedBy !== actor.id && !manage) reject(403, 'forbidden');
  if (request.status !== 'pending') reject(409, 'approval_closed');
  await close(db, tenant, id, 'cancelled', actor.id, null);
  const item = entryOf(request.entity);
  if (item.kind?.reject) await item.kind.reject(db, { ...kindRequest(tenant, request, actor.id, null, correlation), outcome: 'cancelled' });
  if (request.requestedBy !== actor.id) await tellRequester(db, tenant, request, item, 'was cancelled', `Cancelled by ${actor.name}.`);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval.cancel', correlation, id);
  return { id, status: 'cancelled' };
}

const views = ['review', 'mine', 'all'] as const;
const states = ['pending', 'closed', 'any'] as const;

// GET approvals?view=review|mine|all&status=pending|closed|any. `review`: waiting on the caller now.
export async function approvals(db: Client, tenant: string, actor: Actor, query: URLSearchParams) {
  const workspace = await context(db, tenant, actor.id, 'approvals');
  const manage = workspace.permissions.includes('approvals_manage');
  const view = query.get('view') ?? 'review';
  const status = query.get('status') ?? (view === 'review' ? 'pending' : 'any');
  if (!(views as readonly string[]).includes(view) || !(states as readonly string[]).includes(status)) reject(400, 'invalid_filter');
  if (view === 'all' && !manage) reject(403, 'forbidden');
  const names = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const filter = view === 'review'
    ? `r.status = 'pending' AND EXISTS (SELECT FROM dashboard.approval_request_approvers a WHERE (a.tenant_id, a.request_id, a.position) =
        (r.tenant_id, r.id, r.current_step) AND a.user_id = $2) AND NOT EXISTS (SELECT FROM dashboard.approval_decisions d
        WHERE (d.tenant_id, d.request_id, d.position, d.user_id) = (r.tenant_id, r.id, r.current_step, $2))`
    : view === 'mine' ? "(r.requested_by = $2 OR r.payload->>'subject' = $2::text)" : 'true';
  const state = status === 'pending' ? " AND r.status = 'pending'" : status === 'closed' ? " AND r.status <> 'pending'" : '';
  const { rows } = await db.query(`SELECT r.id, r.entity, r.action, r.record_label AS "recordLabel", r.fields, r.status,
      r.current_step AS "currentStep", r.step_count AS "stepCount", r.requested_by AS "requestedBy", r.requested_at AS "requestedAt",
      r.decided_at AS "decidedAt", (SELECT s.name FROM dashboard.approval_request_steps s
        WHERE (s.tenant_id, s.request_id, s.position) = (r.tenant_id, r.id, r.current_step)) AS "stepName"
    FROM dashboard.approval_requests r WHERE r.tenant_id = $1 AND ${filter}${state}
    ORDER BY r.requested_at DESC LIMIT 500`, view === 'all' ? [tenant] : [tenant, actor.id]); // "all" names no $2, and pg refuses an unused one
  const counts = await reviewCount(db, tenant, actor.id);
  return {
    canManage: manage,
    toReview: counts,
    requests: rows.map(({ requestedBy, ...row }) => ({ ...row, ...describe(row.entity, row.fields), requestedBy: names.get(requestedBy) ?? 'Former member' }))
  };
}

async function reviewCount(db: Client, tenant: string, user: string) {
  const { rows: [{ count }] } = await db.query(`SELECT count(*)::int AS count FROM dashboard.approval_requests r
    WHERE r.tenant_id = $1 AND r.status = 'pending' AND EXISTS (SELECT FROM dashboard.approval_request_approvers a
      WHERE (a.tenant_id, a.request_id, a.position) = (r.tenant_id, r.id, r.current_step) AND a.user_id = $2)
      AND NOT EXISTS (SELECT FROM dashboard.approval_decisions d WHERE (d.tenant_id, d.request_id, d.position, d.user_id) = (r.tenant_id, r.id, r.current_step, $2))`,
    [tenant, user]);
  return count as number;
}

// The sidebar badge: how many requests wait on the caller.
export async function approvalSummary(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id, 'approvals');
  await enterTenant(db, tenant);
  return { toReview: await reviewCount(db, tenant, actor.id) };
}

const describe = (entity: string, fields: string[]) => {
  const item = entry(entity);
  return {
    module: item?.module ?? '', entityLabel: item?.label ?? entity,
    fieldLabels: fields.map((key) => item?.fields.find((field) => field.key === key)?.label ?? key)
  };
};

// GET approvals/lock?kind=&id=: whether a record waits for approval, for the notice on its page. Says only that it
// is locked and, to its requester or approvers or an admin, which request holds it.
export async function lockState(db: Client, tenant: string, actor: Actor, query: URLSearchParams) {
  const workspace = await context(db, tenant, actor.id, 'approvals');
  const kind = query.get('kind') ?? '';
  if (!registered().some((item) => item.lock === kind)) reject(400, 'invalid_filter');
  const id = uuid(query.get('id'));
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`SELECT r.id, r.requested_by = $4 AS mine, ($5 OR r.requested_by = $4 OR EXISTS (
      SELECT FROM dashboard.approval_request_approvers a WHERE (a.tenant_id, a.request_id) = (r.tenant_id, r.id) AND a.user_id = $4)) AS visible
    FROM dashboard.approval_requests r WHERE r.tenant_id = $1 AND r.record_kind = $2 AND r.record_id = $3 AND r.status = 'pending'`,
    [tenant, kind, id, actor.id, workspace.permissions.includes('approvals_manage')]);
  return { locked: !!row, requestId: row?.visible ? row.id as string : null, mine: !!row?.mine };
}

// One value as people read it: members by name, booleans as Yes/No, lists as their item count.
function shown(value: string | null | undefined, format: string | undefined, names: Map<string, string>) {
  if (value === null || value === undefined) return null;
  if (format === 'member') return names.get(value) ?? 'Former member';
  if (format === 'boolean') return value === 'true' ? 'Yes' : 'No';
  if (format === 'list') {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? `${parsed.length} ${parsed.length === 1 ? 'item' : 'items'}` : 'Updated'; }
    catch { return value; }
  }
  return value.length > 400 ? value.slice(0, 400) + '…' : value;
}

// GET approvals/:id: the request, its changes field by field, its steps with each approver's decision.
export async function approvalDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'approvals');
  const manage = workspace.permissions.includes('approvals_manage');
  const names = await memberNames(db, tenant);
  const request = await visibleRequest(db, tenant, actor, manage, id);
  const item = entry(request.entity);
  // Each step's profile by name (a deleted profile leaves its frozen steps without one).
  const { rows: steps } = await db.query(`SELECT s.position, s.name, s.mode, s.status, f.name AS profile FROM dashboard.approval_request_steps s
    LEFT JOIN dashboard.approval_flows f ON (f.tenant_id, f.id) = (s.tenant_id, s.flow_id)
    WHERE s.tenant_id = $1 AND s.request_id = $2 ORDER BY s.position`, [tenant, id]);
  const { rows: approvers } = await db.query(`SELECT position, user_id AS "user" FROM dashboard.approval_request_approvers
    WHERE tenant_id = $1 AND request_id = $2`, [tenant, id]);
  const { rows: decisions } = await db.query(`SELECT position, user_id AS "user", decision, reason, created_at AS at FROM dashboard.approval_decisions
    WHERE tenant_id = $1 AND request_id = $2`, [tenant, id]);
  const current = request.recordId && request.status === 'pending' && item ? await item.current(db, tenant, request.recordId) : null;
  const keys = request.action === 'update' ? request.fields : request.action === 'create' ? Object.keys(request.payload.proposed ?? {}) : Object.keys(request.snapshot);
  const changes = keys.map((key) => {
    const field = item?.fields.find((candidate) => candidate.key === key);
    return {
      field: key, label: field?.label ?? key,
      before: shown(request.snapshot[key], field?.format, names),
      current: current ? shown(current.values[key], field?.format, names) : null,
      proposed: request.action === 'delete' ? null : shown(norm(request.payload.proposed?.[key]), field?.format, names)
    };
  });
  const waiting = request.status === 'pending' && approvers.some((row) => row.position === request.currentStep && row.user === actor.id)
    && !decisions.some((row) => row.position === request.currentStep && row.user === actor.id);
  return {
    id, entity: request.entity, action: request.action, module: item?.module ?? '', entityLabel: item?.label ?? request.entity,
    recordLabel: request.recordLabel, recordId: request.recordId, resultId: request.resultId, status: request.status,
    currentStep: request.currentStep, stepCount: request.stepCount, requestedBy: names.get(request.requestedBy) ?? 'Former member',
    youAsked: request.requestedBy === actor.id,
    // A request kind may be about someone other than the requester (HR leave asked for by a manager); they never decide it.
    subject: request.payload.subject && request.payload.subject !== request.requestedBy ? names.get(request.payload.subject) ?? 'Former member' : null,
    youAreSubject: request.payload.subject === actor.id && request.requestedBy !== actor.id,
    profiles: [...new Set(steps.map((step) => step.profile as string | null).filter((name): name is string => !!name))],
    requestedAt: request.requestedAt, decidedBy: request.decidedBy ? names.get(request.decidedBy) ?? 'Former member' : null,
    decidedAt: request.decidedAt, reason: request.reason, error: request.errorCode, changes,
    // The record's page: the one changed, or the one an approved create made.
    link: item?.link && (request.recordId ?? request.resultId) && request.action !== 'delete'
      ? await item.link(db, tenant, (request.recordId ?? request.resultId)!) : null,
    changedSince: current ? changes.some((row) => row.before !== row.current) : false,
    steps: steps.map((step) => ({
      position: step.position, name: step.name, mode: step.mode, status: step.status, profile: step.profile ?? null,
      approvers: approvers.filter((row) => row.position === step.position).map((row) => {
        const made = decisions.find((decision) => decision.position === step.position && decision.user === row.user);
        return { name: names.get(row.user) ?? 'Former member', you: row.user === actor.id, decision: made?.decision ?? null, reason: made?.reason ?? null, at: made?.at ?? null };
      })
    })),
    canDecide: waiting && request.requestedBy !== actor.id,
    canCancel: request.status === 'pending' && (request.requestedBy === actor.id || manage)
  };
}

// ---- Configuration (admins: approvals_manage) ----

const text = (value: unknown, max: number, code: string, required = true) => {
  if (value === undefined || value === null || value === '') return required ? reject(400, code) : '';
  if (typeof value !== 'string') return reject(400, code);
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if ((required && !trimmed) || trimmed.length > max) reject(400, code);
  return trimmed;
};
const duplicate = (code: string) => (error: unknown) => {
  if ((error as { code?: string }).code === '23505') reject(409, code);
  throw error;
};

// GET approval-settings: the catalog, groups, flows and rules in one read for the settings page.
export async function approvalSettings(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'approvals_manage');
  await enterControl(db);
  const { rows: people } = await db.query(`SELECT m.user_id AS id, ${displayName()} AS name, m.role FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.active ORDER BY 2`, [tenant]);
  const names = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const { rows: groups } = await db.query(`SELECT g.id, g.name, g.description,
      coalesce(array_agg(m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}') AS "memberIds"
    FROM dashboard.approval_groups g LEFT JOIN dashboard.approval_group_members m ON (m.tenant_id, m.group_id) = (g.tenant_id, g.id)
    WHERE g.tenant_id = $1 GROUP BY g.tenant_id, g.id ORDER BY lower(g.name)`, [tenant]);
  const { rows: flows } = await db.query(`SELECT f.id, f.name, f.is_default AS "isDefault", f.description, f.owner_id AS "ownerId",
      (SELECT count(*)::int FROM dashboard.approval_rules r WHERE (r.tenant_id, r.flow_id) = (f.tenant_id, f.id)) AS "ruleCount",
      coalesce(json_agg(json_build_object('name', s.name, 'mode', s.mode, 'groupId', s.approver_group_id, 'userId', s.approver_user_id)
        ORDER BY s.position) FILTER (WHERE s.position IS NOT NULL), '[]') AS steps
    FROM dashboard.approval_flows f LEFT JOIN dashboard.approval_flow_steps s ON (s.tenant_id, s.flow_id) = (f.tenant_id, f.id)
    WHERE f.tenant_id = $1 GROUP BY f.tenant_id, f.id ORDER BY f.is_default DESC, lower(f.name)`, [tenant]);
  const { rows: rules } = await db.query(`SELECT id, entity, action, field, flow_id AS "flowId", active, updated_at AS "updatedAt"
    FROM dashboard.approval_rules WHERE tenant_id = $1 ORDER BY entity, action, field NULLS FIRST`, [tenant]);
  const groupName = new Map(groups.map((group) => [group.id as string, group.name as string]));
  return {
    // Only the records of modules this workspace's plan includes (the admin's permissions are already plan-filtered).
    catalog: registered().filter((item) => workspace.permissions.includes(item.readAction))
      .map(({ entity, module, label, actions, fields, kind }) => ({ entity, module, label, actions, fields: fields.map(({ key, label }) => ({ key, label })),
        // A request kind always waits for a decision, by its default approvers when no rule routes it.
        always: !!kind })),
    people,
    groups: groups.map((group) => ({ ...group, members: (group.memberIds as string[]).map((user) => names.get(user) ?? 'Former member') })),
    flows: flows.map(({ ownerId, ...flow }) => ({
      ...flow, owner: ownerId ? names.get(ownerId) ?? 'Former member' : null,
      steps: (flow.steps as { name: string; mode: string; groupId: string | null; userId: string | null }[]).map((step) => ({
        ...step, approver: step.groupId ? groupName.get(step.groupId) ?? 'Removed group' : names.get(step.userId!) ?? 'Former member'
      }))
    })),
    // A rule whose record or field a module no longer offers still exists but no longer matches anything it named.
    rules: rules.map((rule) => ({ ...rule, ...describe(rule.entity, rule.field ? [rule.field] : []), orphaned: !isOffered(rule.entity, rule.field) }))
  };
}

const isOffered = (entity: string, field: string | null) => {
  const item = entry(entity);
  return !!item && (!field || item.fields.some((candidate) => candidate.key === field));
};

async function memberIds(db: Client, tenant: string, value: unknown, code: string, max: number) {
  if (!Array.isArray(value) || value.length > max) reject(400, code);
  const ids = [...new Set((value as unknown[]).map(uuid))];
  await enterTenant(db, tenant);
  const { rows: [{ found }] } = await db.query(`SELECT count(*)::int AS found FROM dashboard.memberships
    WHERE tenant_id = $1 AND user_id = ANY($2::uuid[]) AND active`, [tenant, ids]);
  if (found !== ids.length) reject(400, code);
  return ids;
}

// POST approval-groups or PATCH approval-groups/:id with { name, description?, memberIds }.
export async function saveGroup(db: Client, tenant: string, actor: Actor, id: string | null, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'approvals_manage');
  const name = text(body.name, 60, 'invalid_name');
  const description = text(body.description, 300, 'invalid_description', false);
  const members = await memberIds(db, tenant, body.memberIds, 'invalid_members', 100);
  if (!members.length) reject(400, 'invalid_members');
  await enterTenant(db, tenant);
  let group = id;
  if (id) {
    const { rowCount } = await db.query(`UPDATE dashboard.approval_groups SET name = $3, description = $4, updated_by = $5, updated_at = now()
      WHERE tenant_id = $1 AND id = $2`, [tenant, id, name, description, actor.id]).catch(duplicate('group_exists'));
    if (!rowCount) reject(404, 'group_not_found');
    await db.query('DELETE FROM dashboard.approval_group_members WHERE tenant_id = $1 AND group_id = $2', [tenant, id]);
  } else {
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.approval_groups (tenant_id, name, description, created_by, updated_by)
      VALUES ($1, $2, $3, $4, $4) RETURNING id`, [tenant, name, description, actor.id]).catch(duplicate('group_exists'));
    group = row.id;
  }
  await db.query('INSERT INTO dashboard.approval_group_members (tenant_id, group_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [tenant, group, members]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval_group.save', correlation, group);
  return { id: group };
}

export async function deleteGroup(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'approvals_manage');
  await enterTenant(db, tenant);
  const { rowCount: used } = await db.query('SELECT 1 FROM dashboard.approval_flow_steps WHERE tenant_id = $1 AND approver_group_id = $2', [tenant, id]);
  if (used) reject(409, 'group_in_use');
  const { rowCount } = await db.query('DELETE FROM dashboard.approval_groups WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!rowCount) reject(404, 'group_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval_group.delete', correlation, id);
  return { deleted: true };
}

// POST approval-flows or PATCH approval-flows/:id with { name, isDefault, description?, reason?, context?, ownerId?,
// steps: [{ name, groupId | userId, mode }] }: an approval profile. Steps are replaced as a whole; open requests keep
// the steps they were given. Each save adds a line to the profile's history (approval_flow_events).
export async function saveFlow(db: Client, tenant: string, actor: Actor, id: string | null, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'approvals_manage');
  const name = text(body.name, 60, 'invalid_name');
  if (typeof body.isDefault !== 'boolean') reject(400, 'invalid_flow');
  const about = {
    description: text(body.description, 600, 'invalid_description', false),
    reason: text(body.reason, 600, 'invalid_reason', false),
    context: text(body.context, 600, 'invalid_context', false)
  };
  const owner = body.ownerId ? (await memberIds(db, tenant, [body.ownerId], 'invalid_profile_owner', 1))[0]! : id ? null : actor.id;
  if (!Array.isArray(body.steps) || !body.steps.length || body.steps.length > 10) reject(400, 'invalid_steps');
  const steps = (body.steps as Record<string, unknown>[]).map((step) => {
    if (!step || typeof step !== 'object') return reject(400, 'invalid_steps');
    const mode = step.mode ?? 'any';
    if (mode !== 'any' && mode !== 'all') reject(400, 'invalid_steps');
    const groupId = step.groupId ? uuid(step.groupId) : null;
    const userId = step.userId ? uuid(step.userId) : null;
    if (!groupId === !userId) reject(400, 'invalid_steps');
    return { name: text(step.name, 60, 'invalid_steps'), mode: mode as string, groupId, userId };
  });
  const users = steps.flatMap((step) => step.userId ? [step.userId] : []);
  if (users.length) await memberIds(db, tenant, users, 'invalid_steps', 10);
  await enterTenant(db, tenant);
  const groups = [...new Set(steps.flatMap((step) => step.groupId ? [step.groupId] : []))];
  const { rows: [{ found }] } = await db.query('SELECT count(*)::int AS found FROM dashboard.approval_groups WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenant, groups]);
  if (found !== groups.length) reject(400, 'invalid_steps');
  // One default per workspace: choosing this one clears the others.
  if (body.isDefault) await db.query('UPDATE dashboard.approval_flows SET is_default = false WHERE tenant_id = $1 AND is_default AND id IS DISTINCT FROM $2', [tenant, id]);
  let flow = id;
  const changes: string[] = [];
  if (id) {
    const { rows: [before] } = await db.query(`SELECT f.name, f.is_default AS "isDefault", f.description, f.reason, f.context, f.owner_id AS "ownerId",
        (SELECT json_agg(json_build_object('name', s.name, 'mode', s.mode, 'groupId', s.approver_group_id, 'userId', s.approver_user_id) ORDER BY s.position)
          FROM dashboard.approval_flow_steps s WHERE (s.tenant_id, s.flow_id) = (f.tenant_id, f.id)) AS steps
      FROM dashboard.approval_flows f WHERE f.tenant_id = $1 AND f.id = $2 FOR UPDATE`, [tenant, id]);
    if (!before) reject(404, 'flow_not_found');
    if (before.name !== name) changes.push(`renamed it to ${name}`);
    if (before.isDefault !== body.isDefault) changes.push(body.isDefault ? 'made it the default' : 'stopped it being the default');
    if (before.description !== about.description || before.reason !== about.reason || before.context !== about.context) changes.push('updated its description');
    if (owner && before.ownerId !== owner) changes.push('changed its owner');
    if (norm(before.steps ?? []) !== norm(steps.map(({ name: step, mode, groupId, userId }) => ({ name: step, mode, groupId, userId })))) changes.push('changed its steps');
    await db.query(`UPDATE dashboard.approval_flows SET name = $3, is_default = $4, description = $5, reason = $6, context = $7,
        owner_id = coalesce($8, owner_id), updated_by = $9, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenant, id, name, body.isDefault, about.description, about.reason, about.context, owner, actor.id]).catch(duplicate('flow_exists'));
    await db.query('DELETE FROM dashboard.approval_flow_steps WHERE tenant_id = $1 AND flow_id = $2', [tenant, id]);
  } else {
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.approval_flows (tenant_id, name, is_default, description, reason, context,
        owner_id, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
      [tenant, name, body.isDefault, about.description, about.reason, about.context, owner, actor.id]).catch(duplicate('flow_exists'));
    flow = row.id;
    changes.push('created this profile');
  }
  for (const [index, step] of steps.entries()) {
    await db.query(`INSERT INTO dashboard.approval_flow_steps (tenant_id, flow_id, position, name, approver_group_id, approver_user_id, mode)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [tenant, flow, index + 1, step.name, step.groupId, step.userId, step.mode]);
  }
  if (changes.length) {
    const summary = changes.join(', ');
    await db.query('INSERT INTO dashboard.approval_flow_events (tenant_id, flow_id, actor_id, summary) VALUES ($1, $2, $3, $4)',
      [tenant, flow, actor.id, summary.charAt(0).toUpperCase() + summary.slice(1)]);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval_flow.save', correlation, flow);
  return { id: flow };
}

// GET approval-flows/:id: an approval profile's page. About and ownership, its steps with the people in them, the
// rules that use it, the last 90 days of requests that went through it, and its history.
export async function approvalProfile(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'approvals_manage');
  const names = await memberNames(db, tenant);
  const who = (user: string | null) => user ? names.get(user) ?? 'Former member' : null;
  await enterTenant(db, tenant);
  const { rows: [flow] } = await db.query(`SELECT id, name, is_default AS "isDefault", description, reason, context, owner_id AS "ownerId",
      created_by AS "createdBy", created_at AS "createdAt", updated_by AS "updatedBy", updated_at AS "updatedAt"
    FROM dashboard.approval_flows WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
  if (!flow) reject(404, 'flow_not_found');
  const { rows: steps } = await db.query(`SELECT s.position, s.name, s.mode, s.approver_group_id AS "groupId", s.approver_user_id AS "userId", g.name AS "groupName",
      coalesce((SELECT array_agg(m.user_id) FROM dashboard.approval_group_members m WHERE (m.tenant_id, m.group_id) = (s.tenant_id, s.approver_group_id)), '{}') AS members
    FROM dashboard.approval_flow_steps s LEFT JOIN dashboard.approval_groups g ON (g.tenant_id, g.id) = (s.tenant_id, s.approver_group_id)
    WHERE s.tenant_id = $1 AND s.flow_id = $2 ORDER BY s.position`, [tenant, id]);
  const { rows: rules } = await db.query(`SELECT id, entity, action, field, active FROM dashboard.approval_rules
    WHERE tenant_id = $1 AND (flow_id = $2 OR (flow_id IS NULL AND $3)) ORDER BY entity, action, field NULLS FIRST`, [tenant, id, flow.isDefault]);
  const through = `FROM dashboard.approval_requests r WHERE r.tenant_id = $1 AND EXISTS (SELECT FROM dashboard.approval_request_steps s
    WHERE (s.tenant_id, s.request_id) = (r.tenant_id, r.id) AND s.flow_id = $2)`;
  const { rows: [summary] } = await db.query(`SELECT count(*) FILTER (WHERE r.status = 'pending')::int AS waiting,
      count(*) FILTER (WHERE r.status = 'approved')::int AS approved, count(*) FILTER (WHERE r.status = 'rejected')::int AS rejected,
      count(*) FILTER (WHERE r.status IN ('cancelled', 'stale', 'failed'))::int AS other,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.decided_at - r.requested_at))
        FILTER (WHERE r.status IN ('approved', 'rejected')) AS "medianSeconds"
    ${through} AND r.requested_at > now() - interval '90 days'`, [tenant, id]);
  const { rows: requests } = await db.query(`SELECT r.id, r.entity, r.action, r.record_label AS "recordLabel", r.fields, r.status, r.reason,
      r.current_step AS "currentStep", r.step_count AS "stepCount", r.requested_by AS "requestedBy", r.requested_at AS "requestedAt", r.decided_at AS "decidedAt"
    ${through} ORDER BY r.requested_at DESC LIMIT 8`, [tenant, id]);
  const { rows: events } = await db.query(`SELECT actor_id AS "actorId", summary, created_at AS at FROM dashboard.approval_flow_events
    WHERE tenant_id = $1 AND flow_id = $2 ORDER BY created_at DESC LIMIT 20`, [tenant, id]);
  const { ownerId, createdBy, updatedBy, ...rest } = flow;
  return {
    canManage: workspace.permissions.includes('approvals_manage'),
    profile: { ...rest, ownerId, owner: who(ownerId), createdBy: who(createdBy), updatedBy: who(updatedBy) },
    steps: steps.map((step) => ({
      position: step.position, name: step.name, mode: step.mode, kind: step.groupId ? 'group' : 'person', groupId: step.groupId, userId: step.userId,
      approver: step.groupId ? step.groupName : who(step.userId),
      people: step.groupId ? (step.members as string[]).map((user) => who(user)!) : [who(step.userId)!]
    })),
    usedBy: rules.map((rule) => ({ ...rule, ...describe(rule.entity, rule.field ? [rule.field] : []), orphaned: !isOffered(rule.entity, rule.field) })),
    summary: { ...summary, medianSeconds: summary.medianSeconds === null ? null : Math.round(Number(summary.medianSeconds)) },
    requests: requests.map(({ requestedBy, ...row }) => ({ ...row, ...describe(row.entity, row.fields), requestedBy: who(requestedBy) })),
    updates: events.map(({ actorId, ...event }) => ({ ...event, actor: who(actorId) ?? 'System' }))
  };
}

export async function deleteFlow(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'approvals_manage');
  await enterTenant(db, tenant);
  const { rowCount: used } = await db.query('SELECT 1 FROM dashboard.approval_rules WHERE tenant_id = $1 AND flow_id = $2', [tenant, id]);
  if (used) reject(409, 'flow_in_use');
  const { rowCount } = await db.query('DELETE FROM dashboard.approval_flows WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!rowCount) reject(404, 'flow_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval_flow.delete', correlation, id);
  return { deleted: true };
}

// POST approval-rules or PATCH approval-rules/:id with { entity, action, field?, flowId?, active }.
export async function saveRule(db: Client, tenant: string, actor: Actor, id: string | null, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'approvals_manage');
  const item = typeof body.entity === 'string' ? entry(body.entity) : undefined;
  if (!item) reject(400, 'invalid_entity');
  const action = body.action as ApprovalAction;
  if (!item!.actions.includes(action)) reject(400, 'invalid_action');
  const field = body.field === undefined || body.field === null || body.field === '' ? null : body.field;
  if (field !== null && (action !== 'update' || !item!.fields.some((candidate) => candidate.key === field))) reject(400, 'invalid_field');
  if (typeof body.active !== 'boolean') reject(400, 'invalid_rule');
  const flow = body.flowId ? uuid(body.flowId) : null;
  await enterTenant(db, tenant);
  if (flow) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.approval_flows WHERE tenant_id = $1 AND id = $2', [tenant, flow]);
    if (!rowCount) reject(400, 'invalid_flow');
  }
  let rule = id;
  if (id) {
    const { rowCount } = await db.query(`UPDATE dashboard.approval_rules SET entity = $3, action = $4, field = $5, flow_id = $6, active = $7,
        updated_by = $8, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [tenant, id, item!.entity, action, field, flow, body.active, actor.id])
      .catch(duplicate('rule_exists'));
    if (!rowCount) reject(404, 'rule_not_found');
  } else {
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.approval_rules (tenant_id, entity, action, field, flow_id, active, created_by, updated_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`, [tenant, item!.entity, action, field, flow, body.active, actor.id]).catch(duplicate('rule_exists'));
    rule = row.id;
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval_rule.save', correlation, rule);
  return { id: rule };
}

export async function deleteRule(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'approvals_manage');
  await enterTenant(db, tenant);
  const { rowCount } = await db.query('DELETE FROM dashboard.approval_rules WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!rowCount) reject(404, 'rule_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'approval_rule.delete', correlation, id);
  return { deleted: true };
}
