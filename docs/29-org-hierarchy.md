# Organisation hierarchy (Phase 1 built; later phases planned)

**Status:** plan agreed with Lucky on 2026-12-09 and locked. **Phase 1 (data and setup) is built** as PR A of
docs/30-approval-resolvers.md; see "As built" below for what it covers and where it differs. Phases 2–5 are not
built. Read this whole page before starting, and update it if a decision changes.

## Goal

Each workspace has an organisation chart: a CEO at the top, then levels such as sites, departments and teams, each
unit with an assigned head. The chart drives four things:

- who approves a member's requests;
- whose attendance a head may see;
- a My Team page showing the chart as cards;
- live status (online, on break) for the people in it.

Example, using the default Contact center layout:

```
CEO
├─ Main office (executive unit: the VPs)
│  └─ Executive ─ VP Operations, VP People
├─ Manila site            head: VP Operations (home unit: Main office)
│  └─ Operations          head: department head
│     ├─ Team A           head: team lead · members
│     │  └─ Team Aa       head: team lead · members
│     └─ Team Ba          head: team lead · members
│        └─ Team Baa      …
└─ Cebu site              head: a VP
   └─ …
```

## Decisions

### Model

1. **The system is agnostic about how a company is organised.**
   - The code knows only units in a tree (parent, name, optional code, head), each person's home unit, and an
     ordered list of level types per workspace.
   - No code checks a level's name. Approvals, visibility, My Team and live status use only "parent", "head" and
     "branch".
2. **Each workspace chooses a layout from presets.**
   - **Contact center** (the default): CEO → Site → Account / LOB (or Department) → Team.
   - **Corporate:** CEO → Department → Team.
   - **Small team:** Owner → Team.
   - The workspace can rename levels and let a level nest in itself (Team → Team → Team).
   - A unit may skip a level (a Team directly under a Site), as long as it sits deeper than its parent.
3. **There is one chart per workspace,** matching the current isolation model. A chart shared by a vendor across its
   client workspaces would be a separate feature later.
4. **Heads are assigned, not placed.**
   - Any active member can head any unit, and one person can head several units (a VP heading two sites).
   - A unit with no head falls back to the next head above it.
5. **Everyone has exactly one home unit.**
   - A head's own reporting line follows their home unit, not the unit they head. The Manila VP's own leave goes to
     their Main office head, the CEO.
   - People can still be on several campaign teams.
6. **One unit per workspace may carry the executive flag** (the "Main office"). It shows first in the chart. It is a
   flag, not a special level.
7. **Org units are separate from campaign teams** (`dashboard.teams`). Reorganising never changes call routing.
8. **Membership and headship take a start date,** like schedule template assignments. Then past approvals, attendance
   and payroll resolve against the chart as it was on that day, and the chart can be shown "as of" a date.
9. **The chart replaces the hand-set `memberships.reports_to`:** a person reports to the head of their unit, and a head
   reports to the head above their home unit. Existing `reports_to` links are mapped into the tree when this ships.
10. **Some features need a code from the chart.** Schedule template codes (`001-HR080017000-00`) take the department
    code from the nearest unit above that has one. Today's free-text employee department becomes that link.

### Setup and locking

11. **The default layout is applied at once.** A new workspace starts with the Contact center layout, one Main office
    and one General team, so approvals and My Team work from the first minute.
12. **Setup happens inside the workspace in the first days, not at registration.**
    - A "Set up your organisation" item sits in the admin's getting-started checklist, with a banner until it is done.
    - The steps: pick the layout and rename its levels, build the tree, assign heads, place people.
13. **Anything can change until the admin presses "Confirm organisation",** including switching to another layout.
    Confirmation also happens automatically at the first locked pay period, or when the trial ends.
14. **After confirmation, only safe changes are allowed:**

| Change | Allowed |
| --- | --- |
| Rename a level | Yes |
| Add a level at the top or bottom | Yes |
| Let a level nest in itself | Yes |
| Add a level in the middle | Yes, as optional; existing units stay where they are |
| Move people, add or remove units, change heads | Yes, with a start date |
| Remove or reorder a level that units use | No, refused by the database |
| Switch to a different layout | Platform admin only, audited |

Notice shown at "Confirm organisation":

> Confirming fixes your organisation layout. Afterwards you can rename levels, add new ones and move people, but you
> can't switch to a different layout or remove a level that people are placed in. Pay periods and approvals from now
> on follow this structure.

### Approvals, visibility and rights

15. **Approvals go to the nearest head.**
    - The member's own head approves by default; the head one level above may also approve.
    - Requests escalate to the head above after a set time, or at once when the post is vacant.
    - A head on leave can delegate approvals for a period.
    - A head's own requests go to the head above their home unit.
16. **The chart feeds the existing approval engine** (docs/27-approvals.md) as approver resolvers ("my head", "head
    above"). It is not a second approval system.
17. **Heading a unit grants rights over that branch only:** approving its requests and seeing its attendance.
    Module access (pay rates, payroll, settings) still comes from the role. A VP heading two sites does not gain HR
    access to them.
18. **Reporting lines are single.** Dotted lines (Cebu HR answering to both the Cebu site head and the VP People) are
    a known limitation.

### My Team page

19. The page lives at `/workspaces/<id>/my-team`:
    - your own card first;
    - then your unit's members;
    - then each unit you head (or that sits under you) as a collapsible group, nested to any depth.
20. **Card layout:**
    - the avatar on the left, spanning the full card height, with the details on the right (name, title, unit,
      today's shift, live status);
    - clicking a card opens the person's profile (`/directory/<slug>`).
21. **It must scale to a site of hundreds:**
    - branches start collapsed, showing the head and a headcount;
    - members load only when a branch is opened;
    - there is search, and a compact list view.
22. **Design it in Figma and get approval before writing code.**

### Live status

23. Status uses the existing Ably WebSockets (server/realtime.ts), with polling as the fallback when `ABLY_API_KEY`
    is not set:
    - one channel per unit, `t:<tenant>:unit:<unit>`;
    - members get their own unit's channel, and heads get every channel in their branch;
    - a clock-in, break or clock-out publishes that person's new status after the transaction commits.
24. **Privacy:** peers see online, on break and offline only. Late, absent and minutes worked go only to the people
    above in the chain, and to HR.

### Subscription estimate

25. **Each unit has an "expected people" field.** It defaults to the people placed there; HR adds planned hires.
26. **The estimate appears in three places:** at "Confirm organisation", on the Subscription page, and to the
    platform admin. It shows:
    - seats now and seats planned, per site and in total;
    - the recommended plan: up to 5 seats Basic, 6 to 50 Pro, over 50 Enterprise, which shows "Talk to sales";
    - the monthly and annual cost, plus a warning when planned growth outgrows the plan.
27. **Only active seats are billed** (members who can sign in). Vacant posts and planned hires are forecast only.
    One seat price for now.
28. **The estimate is labelled as such:**
    - "before tax";
    - "plus usage, billed separately" (dialer minutes, AI models, voice agents);
    - prices come from `web/plans.ts`, which are still placeholders. Real charging needs Stripe billing, which is
      self-serve phase 3 (docs/23), not built.
29. **The basic org chart is on every plan,** because approvals and My Team depend on it. The HR modules (attendance,
    payroll) stay on their plans.

## Subscription spend reporting (decisions 30–35, locked with Lucky 2026-12-10)

There are no cost centers and no budget ledger. What a unit costs the subscription is a derived, read-only report — nothing to set up beyond the org setup every workspace already has.

30. **Report only.** No budget entries, no deductions, no separate spend-holder type. A unit's subscription spend is computed from the chart and shown; it is never charged, withheld or enforced.
31. **Inclusion is set at sign-up.** It rides on the subscription the workspace starts on: Enterprise workspaces get the report from the start; Basic and Pro do not. It is not user-selectable at runtime, and can be revisited only when real billing lands (B-20).
32. **Attribution.** Only active seats are billed (decision 27), so a unit's share for a period is its placed active members as a share of the workspace's active members, over the workspace's subscription cost for that period. Vacant posts and planned hires shift no money; they appear as forecast only.
33. **Visibility: the top-level member of the chart.** The head of the top-level unit (the CEO) sees the per-unit report. No one else sees unit-level spend. Platform admins see workspace totals, as today.
34. **Currency follows the workspace's setup.** The report displays whatever currency the workspace's setup uses.
35. **It never touches billing.** Until Stripe billing exists (B-20) the figures are the estimate from `web/plans.ts` placeholder prices, labelled as decision 28 requires ("before tax", "plus usage, billed separately"). Charges and invoices are untouched.

## As built (Phase 1, 2026-12-11)

- **Migration 052** (`db/migrations/052_org_chart.sql`): `org_settings`, `org_levels`, `org_units`, dated
  `org_unit_heads` (a null head is a vacant post) and `org_placements` (home units), and `org_unit_events`
  (each unit's history). Row-level security on all six, isolation tests in `db/tests/org_isolation.sql`, and
  `create_demo_tenant` copies them.
- **Guards in the database:** a unit can't sit under its own branch (`org_cycle`), must sit on a deeper level than
  its parent or the same level when that level nests (`org_level_order`), and one root, one executive unit and one
  default home (General) per workspace. A level a unit uses can't be removed. `memberships.reports_to` can't form a
  loop. Walks stop after 50 steps.
- **Functions:** `org_home_unit` (latest placement on or before a date, else General), `org_unit_head`, `org_heads`
  (the heads above a person as of a date, skipping vacant posts and the person themselves), `org_ensure` (the
  default chart) and `org_sync_reports_to`.
- **Defaults for every workspace** (decision 11): `org_ensure` runs in the migration for existing workspaces and on
  first open for new ones. It applies the Contact center layout, a CEO unit headed by the first admin, a Main office
  and General, and one "<Manager>'s team" per manager who has reports, with those reports placed in it, so the chart
  matches today's reporting lines.
- **Reporting lines follow the chart only after Confirm.** `org_sync_reports_to` runs after every chart write and
  always checks for loops, but it writes `memberships.reports_to` only once the workspace has confirmed. Until then
  nothing else in the workspace changes, which keeps the migration inert on the production database.
- **Screens:** **Settings › Organisation** (not HR, per the approved Figma), for members with `hr_manage` (HR and
  admins): the steps Layout, Tree (a pan-and-zoom org chart canvas with unit cards and a level editor), Heads,
  People and Confirm; a unit drawer; and a profile page per unit at `/workspaces/<id>/organisation/<slug>`.
  Files: `web/OrgSetup.vue`, `web/OrgChartNode.vue`, `web/OrgForms.vue`, `web/OrgUnitProfile.vue`, `server/org.ts`.
- **API:** `GET /api/tenants/:id/org`, `PUT …/org/layout`, `POST …/org/confirm`, `PUT …/org/placements`,
  `POST|PATCH|DELETE …/org/levels[/:id]`, `POST …/org/units`, `GET …/org/units/:slug`, `PATCH|DELETE …/org/units/:id`.
  Every write is audited and sends an `org` live update.
- **Northstar seed** (`scripts/seed-org.ts`): CEO, Main office, Manila site › Operations (vacant) › Team A › Team Aa
  (vacant), Cebu site (vacant) and General, placed to match the seeded reporting lines, and left **unconfirmed** so
  the demo's reporting lines stay as `scripts/seed.ts` sets them. It replaces the default chart once, only while
  nobody has edited it.
- **Not built yet:** the getting-started checklist item and banner (decision 12); automatic confirmation at the
  first locked pay period or trial end (decision 13); the platform-admin layout switch after Confirm (decision 14,
  refused for everyone today); the subscription estimate at Confirm (decisions 25–28); department codes feeding
  schedule template codes (docs/30 fix 7); and the sweep that applies future-dated changes to `reports_to` on their
  day (docs/30 fix 1; until then a future-dated change takes effect on the next chart write).

## Phases

| Phase | Scope |
| --- | --- |
| 1. Data and setup | Migration: level types, units, heads, home units, expected people, each dated from a start date. Row-level security, isolation tests, audit and history. Presets, defaults for new and existing workspaces (`create_demo_tenant` too), the `reports_to` mapping, and a Northstar seed (CEO, Main office with two VPs, Manila and a second site). HR › Org setup: level and tree editor, a profile page per unit, the Confirm step with the estimate. |
| 2. Approvals and visibility | Approver resolvers in the approval engine: nearest head, escalation, delegation. Branch rights for heads; `visible()` in server/attendance.ts follows the branch instead of direct reports. |
| 3. My Team | The page and cards above, designed in Figma first. |
| 4. Live status | Per-unit channels and the privacy rule. |
| 5. Spend reporting | The read-only per-unit subscription spend report (decisions 30–35): computed from the chart on each period, shown to the top-level member only, included by the starting tier. Small; a read endpoint plus a report page. |

## Open points to settle when work starts

- The escalation time for approvals, and whether a workspace can set it.
- Whether "Account / LOB" should be linked to campaigns.
- What happens to members with no home unit before the admin confirms the chart (proposal: they sit in General).
