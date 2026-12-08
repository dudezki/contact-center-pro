# Approvals

Each workspace chooses which changes need sign-off before they apply, and who signs off. Anything without a rule
saves at once, exactly as before. Code: `server/approvals.ts` (requests, deciding, settings), `server/approval-registry.ts`
(what modules offer), `server/approval-logic.ts` (pure matching and step arithmetic), migration
`db/migrations/048_approvals.sql`; screens `web/ApprovalsInbox.vue`, `web/ApprovalRequest.vue`, `web/ApprovalSettings.vue`, `web/ApprovalProfile.vue`,
`web/ApprovalProfileEditor.vue`. Designs: Figma file `xall1f0svqGOY6F7EfMiIn` (screens 01–08; 08 and 08b are the
request page and how its body changes by request type).

## Concepts

- **Rule:** a module record (Contact, Incentive quote, Member…), an action (Add, Edit, Delete) and, for edits, an
  optional field. A rule with no field holds every real edit; a field rule holds an edit only when that field changes.
  A rule can be switched off without losing its profile choice.
- **Approval profile:** the sign-off path a held change takes: ordered steps, each with a name, an approver (a group
  or one person) and a mode, *any one* or *everyone*. The last step is the final approval. One profile can be the
  workspace **default**; a rule that names no profile uses it. With no default either, the workspace's admins approve.
  Each profile has its own page (purpose, why it needs sign-off, context, owner, created and changed by), its steps,
  the rules that use it, its last 90 days of requests, and a history of edits (`approval_flow_events`).
- **Group:** a named set of approvers a step can use (for example "Finance approvers").
- **Request:** one held change, with the whole body the person saved (`payload`), the values the record had for the
  fields involved (`snapshot`), its steps (copied from the profiles when it was made) and its approvers (frozen then).

Rule-making is per workspace and admin-only (`approvals_manage`). Every role has the inbox (`approvals`).

## What happens when someone saves

1. The module's handler validates the body as usual, then calls `holdForApproval` before writing.
2. If a request for that record is already pending, the save is refused with **409 `record_locked`**, whether or not
   this save would need approval. Side paths that write the same records (photos, company links, enrichment, quote
   drafts, campaign archive, staffing and contact lists) call `assertUnlocked` for the same reason.
3. No matching active rule, or no field actually changing: the save proceeds as before.
4. Otherwise the request is stored and the API answers **202** `{ approval: { id, entity, action, steps, fields } }`.
   Nothing is written to the module's tables. Several matching rules chain their profiles' steps, each profile
   once, so every required sign-off happens.
5. The active step's approvers get an `approval_requested` notification in the header bell, linking to the request;
   the requester gets `approval_decided` when it closes (approved, rejected with the reason, not applied, or failed).
   Requests opened outside the app (the seed, demo copies and the HR backfill, through `dashboard.open_hr_request`)
   send the same notice from SQL: `dashboard.notify_approval_request` (migration 050), which adds one per active-step
   approver who has none for that request yet. Migration 050 also backfilled it for every request still waiting.

## Deciding

- Only the active step's frozen approvers decide; the requester never approves their own change (403
  `self_approval`), and is left out of every step when the request is made. Approvers must be active members who can
  read that kind of record; if a step has nobody eligible, the workspace's admins (without the requester) stand in.
  With no one at all, the save is refused with 409 `no_approver`.
- A rejection needs a reason (1–500 characters) and closes the request at once.
- When the final step completes, the server re-reads the record. If any field in the snapshot changed, the request
  closes as **stale** without applying, so nothing is overwritten. A deleted record closes it as **failed**.
- Otherwise the module's own handler runs again **as the requester** (their permissions, their name in field
  history and audit), inside a savepoint. If it fails (validation, uniqueness, lost access) the request closes as
  **failed** with the error code and the approver's decision is still recorded.
- The requester can cancel their own pending request; an admin can cancel any. Cancelling unlocks the record.
- Who can read a request: its requester, its approvers, admins, and (for a request kind) the person it is about, who never decides it. Anyone else gets 404.

## Covering a module

The approvals engine imports no feature module. A module offers its records by registering them at the end of its
own file, next to the tables they describe (see the "What this module offers to approval rules" block in
`server/crm.ts`, `companies.ts`, `finance.ts`, `control.ts`, `campaigns.ts`):

```ts
register({
  entity: 'crm.contact',          // module.record, lower case
  version: 1,                     // bump when the body the handler accepts changes meaning
  module: 'CRM', label: 'Contact', actions: ['create', 'update'],
  fields: [{ key: 'doNotCall', label: 'Do not call', format: 'boolean' }, …],
  readAction: 'crm',              // approvers must hold this; it also hides the record when the plan lacks the module
  lock: 'contact',                // the lock kind assertUnlocked and the lock notice use
  link: slugLink('contacts', 'people'),
  current: async (db, tenant, id) => ({ label, values }),   // the fields' current values, as strings (values())
  apply: (db, tenant, actor, action, id, body, correlation, gate) => updateContact(…, gate)
});
```

Then, in each covered handler, after validation and before the write:

```ts
const held = await holdForApproval(db, tenant, actor, { entity: 'crm.contact', action: 'update', id, body, proposed }, correlation, gate);
if (held) return held;
```

`gate` is set only when the approvals module applies an approved request, so the second run writes. Add
`assertUnlocked(db, tenant, '<lock>', id)` to any other path that writes the same record.

### When a module's tables change

The design keeps approvals working when modules change:

- **Changes always go through the module's handler**, never straight into its tables, so a renamed column or a new
  validation applies to approved changes too.
- **Field keys are the API's keys**, not column names. Renaming a column needs no approvals change.
- **`version`:** if what the handler's body means changes, bump the entry's version. Requests held under the old
  version close as not applied (`approval_outdated`) and the requester is asked to send the change again.
- **Removed records or fields:** rules for a record or field no module offers any more show under "No longer
  offered" in Settings → Approvals and match nothing; old requests still read, using a fallback entry (`removed()`).
- **Unknown fields fail closed:** a field a module forgot to report counts as changed, so a whole-record rule still
  holds the edit.

## Request kinds (modules that open their own requests)

Some requests are not a held edit but a thing that always needs a decision: an HR leave, a time-record (DTR)
correction, overtime. The approvals engine is the only approval system, so such a module registers a **request
kind** instead of building its own approve and reject flow. The engine runs the steps, record lock, notifications,
inbox and history; the module says what approval and rejection do.

```ts
import { registerKind } from './approval-registry.ts';
import { submitRequest } from './approvals.ts';

registerKind({
  entity: 'hr.leave',             // module.record, lower case (hr.leave, hr.dtr_correction, hr.overtime)
  module: 'HR', label: 'Leave request',
  readAction: 'hr',               // who sees the kind in Settings → Approvals is still approvals_manage
  lock: 'hr_leave',               // lock kind when a request names a record (one waiting request per record)
  fields: [{ key: 'dates', label: 'Dates' }, { key: 'type', label: 'Leave type' }],   // what approvers see
  version: 1,                     // optional; bump when `data` changes meaning (older requests then close unapplied)
  // Who approves when no workspace rule routes this kind: one step, any one of them approves.
  async defaultApprovers(db, tenant, subjectUser) { return [/* the person's manager, people with attendance_approve */]; },
  // Final approval: record the outcome in the module's own tables.
  async apply(db, request) { /* request.data, request.subjectUser, request.decidedBy, request.id */ },
  // Rejected at any step, or cancelled (request.outcome), with the reason: release anything held.
  async reject(db, request) { /* … */ }
});

// In the module's handler, after its own permission check and validation:
const held = await submitRequest(db, tenant, actor, {
  entity: 'hr.leave', subjectUser: employeeUserId, recordId: null,
  label: 'Leave, 12–14 Jan', data: { from, to, type }, details: { dates: '12–14 Jan', type: 'Vacation' }
}, correlation);
return held;                      // the route answers 202 with { approval }
```

How it behaves:

- **Always held.** `submitRequest` opens a request every time. Who decides, in this order: the profile of an active
  workspace rule for the kind ("Add" in Settings → Approvals, where request kinds show as *Always*), else the kind's
  `defaultApprovers` (one step, any one approves), else the workspace's admins.
- **Nobody approves their own request.** The requester, and the `subjectUser` the request is about, are removed from
  every step, including the default approvers. If nobody is left, the admins (minus those two) stand in; with nobody
  at all, `submitRequest` refuses with 409 `no_approver`.
- **Default approvers are the module's choice.** They only need to be active members of the workspace; rule-routed
  steps still require the kind's `readAction`.
- **Hooks run in the decider's transaction**, with the tenant role entered (switch with `enterControl` if the hook
  needs to). `apply` runs once, on the final approval, inside a savepoint: if it throws an `HttpError` the request
  closes as failed with that code and nothing it wrote is kept. `reject` runs when the request is rejected (with the
  reason) or cancelled. The hook gets `{ id, tenant, entity, recordId, recordLabel, requestedBy, subjectUser, data,
  decidedBy, reason, correlation }`.
- **Approvers need the `approvals` permission to open the inbox.** Every role has it, `hr` included since HR
  registered its kinds (docs/28-attendance-payroll.md, "Approvals").
- `submitRequest` does no permission check of its own; the module's handler does that first.

Tested in `tests/approvals-kinds.test.ts`: a kind's `apply` runs once on final approval, `reject` on rejection and
cancel, and neither the requester nor the subject can approve.

## Screens

- **Approvals** (sidebar, with a count of requests waiting on you): To review, My requests, All (admins); a status
  filter. Each row opens the request page.
- **The request page** (`/workspaces/<id>/approvals/<request>`, `web/ApprovalRequest.vue`): one page for every
  module's request. The header (module, record, action, status and step), the facts (requested by, who it is about
  for a request kind, the record, which step decides now), the "Before you decide" checks, the decision box (reason,
  Reject, Approve or "Approve and apply" on the final step, Cancel request, Open record), the sign-off path with each
  decision and its note, and the activity never change. Only "What this request does" takes its shape from the
  module: for an edit, each field when asked, now and proposed; for a new record or request kind, the proposed
  values; for a delete, a snapshot of the record. A new module therefore needs no screen of its own: its field
  labels and formats (or a kind's details) are what this page shows. The checks restate what the server enforces
  (changed since, the lock, delete can't be undone, you can't decide your own request); they never decide anything.
- **Settings → Approvals** (`/approval-rules`, `/approval-rules/profiles`, `/approval-rules/groups`): rules by module
  with a set-up drawer per record; profiles; groups.
- **Approval profile** (`/approval-profiles/<id>`): the three-column record page described above.
- A held save shows an info toast ("…was sent for approval and applies once it is approved") and is not treated as
  saved: `api()` throws `HeldError` for a 202 (`web/api.ts`).

## Covered in the first release

| Module | Record | Actions | Notes |
| --- | --- | --- | --- |
| CRM | Contact, Company, Lead | Add, Edit (any field or chosen fields) | photos, company links and enrichment respect the lock |
| Finance | Incentive quote | Add, Edit, Delete | |
| Finance | Point rules | Edit | |
| Members | Member | Edit (role, active) | holds after the last-active-admin check |
| Campaigns | Campaign, Campaign setup | Add, Edit | archive, staffing and contact lists respect the lock |

HR uses request kinds (`hr.leave`, `hr.dtr_correction`, `hr.overtime`; docs/28-attendance-payroll.md, "Approvals"): they
always wait for a decision, by default the person's manager or HR.

Not covered yet: deletes in CRM and Campaigns (archive is not a delete), and a lock notice on each record page (the API is there:
`GET approvals/lock?kind=&id=`).

## Demo data

`scripts/seed-approvals.ts` adds to Northstar, once: groups "CRM leads" and "Finance approvers", the default profile
"Standard sign-off" (one step) and "Finance review" (finance check, then the director), and three rules **switched
off** (contact Do not call, quote delete, member role). Turning one on under Settings → Approvals makes it live.
`dashboard.create_demo_tenant` copies groups, profiles, steps, their history and rules into requested demo copies;
requests are not copied.

## Tests

`tests/approvals-logic.test.ts` (unit), `tests/approvals.test.ts` (end to end through `scripts/check-local.sh`),
`tests/approvals-kinds.test.ts` (request kinds, in-process against the check's database),
`db/tests/approvals_isolation.sql` (tenant isolation of every approval table).
