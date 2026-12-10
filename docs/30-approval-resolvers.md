# Approver resolvers (PR A built; PR B and C planned)

**Status:** plan drafted 2026-12-10 on Lucky's direction — "hierarchy plan and implementation for the approval
defaults". It reads the locked organisation hierarchy (docs/29, decisions 15–18) and feeds the existing approval
engine (docs/27). **PR A is built** (docs/29, "As built"); PR B and PR C are not. The build order below: approval this page
first, then PR A.

**Approved screen designs (Lucky, 2026-12-10):** the PR A screens are approved in Figma, section "Organisation
hierarchy — for approval" in file `xall1f0svqGOY6F7EfMiIn` —
[open the section](https://www.figma.com/design/xall1f0svqGOY6F7EfMiIn/?node-id=14-182): H01 pick-your-layout, H02
the tree as an **org chart canvas** (unit cards with head, code chip and people, elbow connectors, vacant state,
add-affordances — not a table), H03 the unit drawer (code, reports to, head with start date, expected people), H04
the Confirm step, and the unit profile pages by level — H05 Operations (the department example), H06 Manila site
(Units with children, people grid, history), H07 Team A (members list, no child units). One profile layout serves
every level (docs/29 decision 1); columns sit 32px inside the content like every record page. These screens gate
PR A's code.

The engine today knows three kinds of approver: a group, one person, and a request kind's `defaultApprovers`. This
plan adds **resolvers** — approvers computed from the org chart at request time — so a workspace needs no hand-set
group for "approves my team's requests", and the HR request kinds' default "manager or HR" becomes "the nearest head
of the chart" without any rule.

## The three PRs

Preview builds migrate the production database, so each PR owns its own free migration numbers and leaves a chart
that is inert until read. The next free migration is **052** (051 is `051_schedule_templates.sql`; the "next free"
line in HANDOFF.md said 051 and has been corrected).

| PR | Ships | Migration |
| --- | --- | --- |
| A | The org chart data + defaults (Phase 1, sliced to serve approval defaults): level types, units, dated headships and home units, `dashboard.org_heads` SQL, the Contact-center default layout for **new and existing** workspaces, the `reports_to` mapping, the Northstar seed, and the HR › Org setup screen (Figma first) | next free (052+) |
| B | **The approval defaults**: resolver-based `defaultApprovers` for HR request kinds and `open_hr_request`, the attendance board's `visible()` following the branch | next free (re-creates SQL) |
| C | Resolver **steps** in approval profiles, escalation (the idle sweep) and delegation `plan-only until Lucky approves this slice` | next free |

Delegation and the escalation window do not need the chart, but they are inert until resolver steps exist, so they
ride PR C.

## Resolver kinds

Two kinds, alongside group and person on an approval profile step. A resolver step stores the kind, not people:

| Kind | Stored value | Resolves to | Escalates to |
| --- | --- | --- | --- |
| My head | `unit_head` | Head of the anchor's home unit; walks up past units with a vacant head (decision 4) | `head_above` from the unit that supplied it |
| Head above | `head_above` | Head of the next unit above with one; further escalation capped at the root, then the workspace's admins stand in | next head above again |

- **Anchor:** a request kind's subject when it differs from the requester, else the requester. A resolver is about
  *whom* the request is, not who typed it.
- **"As of" (decision 8):** submit resolves against the chart on the request date; the resolved unit is frozen on
  the step (`resolved_unit`), so a later "head above" walks from the recorded ancestor. No unit that date falls
  back to the workspace's admins, like any step with nobody eligible.
- **Self and subject are skipped** (decision 15): a head's own requests go to the head above; the subject of a
  request kind never decides. A skipped candidate continues the walk upward.
- In the docs/29 example chart: a Team A member's leave resolves to the team lead; the team lead's own request
  skips itself and goes to the Operations head (then the site, then the CEO on escalation); VP Operations resolves
  past the executive unit to the CEO; a vacant Team Ba walks to the next head above.

## What happens at submit

1. `openRequest` resolves each resolver step (and the kind-default step) against the chart as of the request date
   and stores `resolver`, `resolved_unit`, `escalate_after` (frozen from the workspace's window) and `active_since`
   on the created request steps; the approver list freezes as today.
2. A delegation in force (below) substitutes the delegate at resolution time; nothing else changes. Everything the
   engine already enforces still applies: requester and subject excluded, `409 no_approver` when nobody resolves,
   admins as the last stand-in.
3. Resolved heads pass eligibility **without holding the kind's `readAction`** — heading a unit grants approving
   that branch's requests and seeing its attendance (decision 17); module access still comes from the role. Group
   and person steps keep strict eligibility.

## Escalation

Additions to an active step, never new steps — the head above takes over *instead of*, not after, the unit head.

- One workspace setting: `approval_settings.escalate_hours`, default **48**, 0 = never, frozen into each resolver
  step at submit. One workspace-level window only; no per-step or per-kind knob.
- A resolver step is escalation-due when it is active, its window has passed (`active_since + escalate_after <=
  now()`), **or** its resolved post's head is vacant as of now, or its frozen head is no longer an active member.
- **No cron.** A lazy sweep finds due pending requests and appends the head above (or a standing delegate) as extra
  approvers with `via='escalation'`, notifies them like any approver, and marks the step escalated so it fires
  once. It runs (a) as a cheap indexed pre-read on every approvals endpoint and (b) piggybacked for all tenants
  where the export worker already rides: `server/index.ts`'s `setInterval` and `server/vercel.ts`'s throttled
  pre-response hook. A due escalation therefore lands at the latest when someone opens the inbox.
- `decide()` is otherwise untouched: an escalated approver is simply another member of the active step; idempotency
  comes from a unique `(request, position, approver)` key plus `ON CONFLICT DO NOTHING`.

## Delegation

New table `dashboard.approval_delegations`: `tenant_id, id, head, delegate (≠ head), valid_from, valid_until
(≥ valid_from), note (≤300), created_by/at, ended_by, ended_at NULL`. In force while
`ended_at IS NULL AND valid_from <= today <= valid_until`.

- **Heads only:** resolution substitutes the delegate for an in-force delegation on resolver steps; a group or
  person step, and the admins' stand-in, are never substituted. An `any`-mode step lists just the delegate; an
  `all`-mode step lists both.
- The delegate becomes a request approver with `via='delegation'`, so the inbox "To review", `reviewCount` and the
  bell pick them up unchanged; the request page shows "Delegate for <head>".
- A head delegates their own approvals; admins manage all (`approvals_manage`). Audited saves and ends
  (`approval_delegation.save` / `.delete`); ending early sets `ended_at` and only stops future resolutions —
  approver rows already added are frozen, matching the engine's frozen-approver rule.

## Data model (PR B and C carry their own numbers; shown together here)

- `approval_flow_steps.approver_resolver text CHECK (IN ('unit_head','head_above'))`; the one-of CHECK becomes
  exactly-one-of group ×OR user ×OR resolver.
- `approval_request_steps`: `resolver text`, `resolved_unit uuid`, `escalate_after interval`, `active_since timestamptz`.
- `approval_request_approvers.via text CHECK (IN ('escalation','delegation'))`; unique
  `(tenant_id, request_id, position, user_id)`.
- New RLS-scoped tables `approval_delegations` (above) and `approval_settings` (`tenant_id` primary key,
  `escalate_hours smallint DEFAULT 48 CHECK (0..720)`, `updated_by`, `updated_at`), each with a `_scope` policy,
  grants and FKs to `dashboard.memberships` / `dashboard.tenants`.
- `dashboard.org_heads(p_tenant, p_person, p_as_of date, p_up int)` owner-only SQL from PR A's chart tables, and
  `dashboard.org_unit(...)`; `REVOKE ALL ON FUNCTION … FROM PUBLIC` (the file style of 048–051).
- `open_hr_request` (049/050) re-created to resolve default approvers via `org_heads` — nearest head plus members
  with `hr_manage`, minus requester and subject — keeping `notify_approval_request`, so the owner-only path and
  in-app submits cannot drift.
- `create_demo_tenant` re-created each time to copy the new configuration; request rows are still not copied (048's
  reason stands). The `org_heads` call in `open_hr_request` reads the **copy's own** chart.
- Every new table: isolation test in `db/tests/approvals_resolvers_isolation.sql`, added to
  `scripts/check-local.sh`; `db/schema.sql` re-snapshotted per PR.

## Engine changes

- `server/approval-resolvers.ts` (new): `resolveHeads(db, tenant, anchor, kind, asOf)` and `resolveUnit(...)` —
  the single TypeScript resolver over the shared SQL function — plus the delegation lookup used at resolution.
- `server/approval-logic.ts` (pure): `resolveWalk(chart, anchor, kind, up)` over an in-memory chart fixture; the
  eligibility extension for resolver-resolved heads.
- `server/approvals.ts`: `openRequest` and `submitRequest` resolve and freeze as described; `sweepEscalations(db,
  tenant?)`; `decide()` stamps `active_since` on step transitions; `approvalDetail()` adds per-approver `via` and
  resolved names (`memberNames`); profile and settings endpoints accept resolver steps through the existing
  history lines; `PATCH approval-settings` (audit `approval.settings`) and delegation handlers in the
  `saveGroup`/`deleteGroup` style.
- `server/approval-registry.ts`: no shape change; HR's registered `defaultApprovers` implementations become
  resolver-based; the default step is marked `resolver='unit_head'` so escalation and delegation apply to unrouted
  kinds too.
- `server/attendance.ts`: `visible()` moves from "the member's `reports_to` is the caller" to "the caller heads
  (as of today) a unit on the member's home-unit branch". Unchanged: `hr_manage`/admin access, self-visibility,
  404 outside the caller's branches. Other `reports_to` readers keep working until their paths convert.

## Screens

Shared components and tokens only (docs/UI-STANDARDS.md): drawers are `web/QuickView.vue` in the `slide`
transition, dropdowns `web/UiSelect.vue`, `:root` colour tokens, lean layout. Designs live in the approvals Figma
file (`xall1f0svqGOY6F7EfMiIn`, screens 01–08b) alongside the approved approvals screens; the Org setup screen is
designed there too (PR A) before any code.

- **Settings → Approvals:** the escalation window ("Escalate head approvals after: 48 h / never", `0 = off`) and,
  in PR C, a Delegation tab (head → delegate, period, state; edits in a QuickView drawer; heads see their own,
  admins all).
- **Approval profile editor:** the step's approver kind gains "Organisation" → **My head** / **Head above** beside
  Group / Person, with a one-line hint that these steps escalate and follow delegation; validation mirrors the
  exactly-one-of CHECK. Profile pages and lists render resolver steps as "My head" / "Head above" with no
  membership list to show.
- **Request page:** approver names already render as names; resolver steps add the resolved head's name (who the
  step waited on at that time), and approvers can show "Escalated" or "Delegate for <head>".
- **Inbox and bell: no new view.** Delegated and escalated approvers are ordinary approver rows of the active step.
- **HR › Org setup (PR A):** pick the layout, rename its levels, build the tree, assign heads, place people, with
  the Confirm step per decision 14. Deferred: unit profile pages beyond head-assignment, the getting-started
  checklist item, the subscription estimate at Confirm (decisions 25–28).
- **Attendance: no screen change** — only the rules behind `visible()` change.

## Demo data

`scripts/seed-approvals.ts` adds to Northstar, once: a profile **"Head sign-off"** (one My-head step) left
unreferenced by any rule, and one **ended** delegation so the Delegation tab shows history; no in-force delegation
is seeded (a substitute approver would change who can decide the demo's waiting requests). `create_demo_tenant`
copies delegations and settings; the copy's waiting HR items open through `open_hr_request` against the copy's own
chart.

## Tests

- `tests/approvals-logic.test.ts` (unit): `resolveWalk` on a fixture of the docs/29 chart — the four resolution
  examples above, skip-self/skip-subject, `all`-mode with a delegate, escalation-due computation, delegation
  substitution (in-force vs ended vs out-of-window).
- `tests/approvals-kinds.test.ts` (in-process): default approvers resolve to the subject's nearest head rather than
  the `reports_to` manager; a head without the kind's read permission is still eligible (decision 17); escalation
  and delegation on an unrouted kind; the standing rules (requester/subject never decide, admins stand in).
- `tests/approvals.test.ts` and `tests/hr.test.ts` (end-to-end, through the check): a resolver step held and then
  approved end to end with the resolved named person; a shrunk window escalating to the head above; a delegate
  approving in the head's place; a head's attendance board covering their branch with a 404 outside it.
- No new external service, so `tests/mock-anthropic.ts` needs no extension.

## Audit against main (2026-12-10, at 0971f77)

Lucky kept this page's order (chart first). Checking the plan against the code on main found these gaps; each PR
below owns its fix.

1. **`reports_to` is read in six places, and this plan converts two.**
   - The six: `server/attendance.ts` (`visible()`, `defaultApprovers`), `open_hr_request` (SQL), `server/hr.ts`,
     `server/details.ts`, `server/callcenter.ts` (who may barge, the floor's manager line) and `server/analytics.ts`
     (the team scope).
   - **PR A:** once a workspace confirms its chart, the chart writes `memberships.reports_to` (a person's head, as of
     today), and the field is no longer set by hand. Every reader then stays consistent without converting each one.
     Keep the column; never drop it.
2. **Default approvers are written twice:** `defaultApprovers` in `server/attendance.ts` and `open_hr_request` in SQL
   (049, re-created in 050). **PR B** changes both in the same PR and tests both paths.
3. **Nothing in the app sets `reports_to` today; only `scripts/seed.ts` does.** Locally, 4 of 14 memberships have one,
   one level deep.
   - So the mapping in **PR A** has little to map. Done naively, existing workspaces put nearly everyone in General
     under an admin, and managers stop being default approvers when PR B lands.
   - The mapping creates one team for each manager who has reports, headed by that manager, with their reports
     placed in it.
4. **Nothing stops reporting loops.** `memberships` only checks that `reports_to <> user_id`, so A → B → A is allowed.
   - **PR A:** the unit tree refuses loops in the database (a trigger on the parent), and `org_heads` stops at a
     depth cap as a second guard.
5. **Preview builds migrate the production database.** PR A's migration and backfill for existing workspaces run on
   production at the first preview push, before merge.
   - They must be idempotent: guard each insert with `NOT EXISTS`.
   - They must change no behaviour until PR B reads the chart.
   - An abandoned preview leaves the tables on production, because migrations are forward-only.
6. **Live status (Phase 4).** A channel per unit makes a site head's Ably token list every unit in the branch. That
   can run to hundreds of channels, and a wildcard would leak to peers.
   - **Cheaper route:** peers get online, on break and offline from the existing presence on `t:<tenant>:online`.
   - Late, absent and minutes worked are published to each head up the chain on their existing user channel,
     `t:<tenant>:u:<user>`.
   - Settle this before Phase 4 is designed.
7. **The employee department is free text** (`hr_employees.department`, default "Operations"), while schedule
   templates use department codes (decision 10). When the chart links them, keep the text as a display fallback.

**Rollout for each PR:**
- Before merging:
  - migrations take the next free number when the PR is cut;
  - each re-created `create_demo_tenant` starts from the latest one;
  - run the isolation tests and a clean-environment `scripts/check-local.sh`;
  - check the Northstar seed and one demo copy on the preview.
- After merging: check the production deploy and one new demo request.
- Rolling the code back through Vercel is safe, because every schema change only adds and `reports_to` stays filled.

### Fixes for the gaps (agreed with Lucky 2026-12-11; designs, not built)

**As built in PR A (2026-12-11):** fixes 1, 3 and 4 are in migration 052 and `server/org.ts`, with these
differences. Fix 1: `org_sync_reports_to` writes `reports_to` only after the workspace confirms its chart (before
that it only checks for loops), and there is no sweep yet for future-dated changes. Fix 3: the root is headed by the
first active admin ordered by member slug, not the oldest. Fix 4: the guards are constraint triggers that run after the change, and
the walk stops at 50 steps, not 20. The screen lives under **Settings › Organisation**, as in the approved Figma.
Fix 7 is partly built: units carry a code, but schedule template codes don't use it yet.

1. **The chart writes `reports_to` (PR A).**
   - Add `dashboard.org_sync_reports_to(p_tenant)`. It sets each member's `reports_to` to their nearest head as of
     today, skipping the member themselves, and updates only the rows that changed.
   - Call it in the same transaction as every chart write: a head, a home unit, a moved unit, or Confirm.
   - Also call it from the lazy sweep that escalation uses, so a change dated in the future takes effect on its day.
   - No reader of `reports_to` changes; it is no longer set by hand.
2. **One default-approver function (PR B).**
   - Add `dashboard.hr_default_approvers(p_tenant, p_subject, p_by) RETURNS uuid[]`, owner-only.
   - It returns the nearest head plus the members with `hr_manage`, minus the requester and the subject, with the
     admins as the last stand-in.
   - `open_hr_request` uses it, and `defaultApprovers` in `server/attendance.ts` becomes a call to it.
   - A test checks that both entry points return the same list.
3. **The backfill builds the default chart from today's links (PR A migration).** For each workspace that has no
   units yet:
   - apply the Contact center preset;
   - create a root unit headed by the oldest active admin, and a General team;
   - for each manager with reports, top of the chain first, create "<Manager>'s team" under their own manager's team
     (or General), headed by the manager, with their reports placed in it;
   - place everyone else in General.

   Skip workspaces that already have units, so a re-run changes nothing. Today's managers stay default approvers when
   PR B lands.
4. **Loop guards (PR A).**
   - A `BEFORE INSERT OR UPDATE OF parent_id` trigger on `org_units` walks up from the new parent and refuses with
     `org_cycle` if it reaches the unit itself.
   - The same trigger on `memberships.reports_to` keeps old data free of loops too.
   - The backfill drops any link that is part of a loop and writes an audit line, so an admin can fix it.
   - `org_heads` stops after 20 levels as a second guard.
5. **Previews against the production database.**
   - PR A only adds tables and runs the repeatable backfill. Nothing reads the chart, so production behaves as
     today.
   - PR B is the switch: production runs its code only after the merge deploys.
   - PR B's preview runs against the production database, so use it only with demo accounts and don't act there as
     a real user.
6. **Live status without new channel types (Phase 4).**
   - **Peers:** online, on break and offline go in the presence data on the existing `t:<tenant>:online` channel.
     The server derives the value from the time-clock record, so a client can't set it.
   - **Heads:** on clock in, break and clock out, an outbox event goes out after commit to each head up the chain on
     their existing `t:<tenant>:u:<head>` channel. It carries late, absent and minutes worked.
   - **HR:** keeps polling the attendance board, which `visible()` already filters.
   - Tokens keep today's size.
   - **To settle with Lucky:** this shows online and on break to the whole workspace, not just peers in the same
     unit. If that is too wide, peers poll instead.
7. **Department codes (PR A).**
   - Add `org_units.code`. A person's department is the nearest unit above them with a code; with none, the
     `hr_employees.department` text shows.
   - Schedule template codes use the unit's code when there is one, and otherwise the department HR picks in the
     template today.
   - Nothing is rewritten or deleted.

## Open points (proposed defaults; settle with Lucky before each relevant PR)

1. **Escalation time:** 48 hours, workspace-settable, `0 = never`, one window per workspace, frozen per request.
2. **Account/LOB ↔ campaigns:** out of scope (decision 7 stands).
3. **Members without a home unit:** the Phase 1 rule (sit in General); an unresolvable chart falls back to the
   workspace's admins, so nothing can block.
4. **Vacated post mid-flight:** frozen base approvers stay; the sweep adds the head above for resolver steps. The
   same gap on non-resolver steps remains today's behaviour.
5. **Delegation ended mid-flight:** existing approver rows stay; ending only stops future resolutions.
6. **Delegation owner:** heads delegate their own, admins manage all; no new permission row.

## Out of scope

Phase 1 pieces beyond what approval defaults need (unit profile pages, subscription estimate, the checklist item) —
docs/29 stays their spec. Phases 3–4 (My Team page, per-unit live status). Dotted or multiple reporting lines
(decision 18). Charts shared across workspaces. Delegation of group or person steps. Per-step or per-kind
escalation windows. "Skip several levels" resolvers beyond the two kinds. Admin override of a frozen approver
list. Email digests of escalated approvals. Any billing or Stripe work. Migration numbers are the placeholders in
the PR table; the actual numbers are whatever is free when each PR is cut.
