# Attendance, DTR, shifts, night differential and pay periods

Extends [HR basics](19-hr.md) with an in-app time clock, a daily time record (DTR) per person, lateness, undertime, overbreak, overtime and night differential, corrections and leave with approval, shift templates and rosters (overnight shifts included), and pay periods with timesheets. Rules are configurable per workspace; the defaults follow the Philippine Labor Code.

Not built yet: a holiday calendar and holiday premiums, gross-to-net payroll (SSS, PhilHealth, Pag-IBIG, withholding tax) and payslips.

## Approvals

Leave, time-record corrections and overtime are decided in the workspace's approvals inbox ([Approvals](27-approvals.md)), the only approval system. HR keeps the request records, their validation and what approval does; the engine decides who approves, runs the steps, locks and notifications, and records the decision. `server/attendance.ts` registers three request kinds:

| Kind | Opened by | Locks | On approval | On rejection or cancel |
| --- | --- | --- | --- | --- |
| `hr.leave` (Leave) | `POST leave` | the leave request | leave blocks on the schedule, request approved | request rejected or cancelled |
| `hr.dtr_correction` (Time record correction) | `POST dtr-corrections` without `apply` | the correction | the add, change or removal is applied, correction approved | correction rejected or cancelled |
| `hr.overtime` (Overtime) | clocking out with overtime, or `POST overtime` | the person and work date | the day's overtime as it stands then is approved | rejected (cancel leaves it unsent) |

Who approves: an active approval rule for the kind (Settings → Approval rules) routes it to a profile like any record. Without one, the defaults decide, in one step where any one of them approves: the person's manager (`reports_to`) when their role holds `attendance_approve`, and every HR and admin member. Nobody approves their own request or one about themself; with nobody left, the admins approve. Overtime always needs approval: the old `ot_requires_approval` setting is no longer read (the column stays, as migrations are additive), and a workspace that wants a different approver adds an approval rule for Overtime.

A request applies in the approver's transaction. If what it needs is gone (the period was locked, the entry removed, the request already decided) the engine closes it as not applied with that code. HR's direct edit (`apply: true`) applies at once, and waits (409 `record_locked`) while the employee's own correction of the same entry is open. The requester cancels from My time (`approvals/:id/cancel`).

## Pages and who sees them

| Page | Address | Permission | Who has it |
| --- | --- | --- | --- |
| My time | `/workspaces/:id/time-clock` | `timeclock` | Everyone except viewers |
| Attendance (board) | `/workspaces/:id/attendance` | `attendance` | Admin, HR, manager, supervisor |
| Pay periods | `/workspaces/:id/pay-periods`, `/pay-periods/<starts>-to-<ends>` | `payroll` | Admin, HR, finance |
| HR rules | `/workspaces/:id/hr-rules` | `hr` (edit: `hr_manage`) | Admin, HR (managers read) |

- **My time** (`web/Attendance.vue`): today's shift, one primary action (Clock in → Start break / Clock out → End break), this period's totals, the DTR table, and the person's correction and leave requests, each with Cancel while it waits. Overtime reads "waiting" once sent and "not sent" otherwise, with **Send for approval** on a finished day. Times show in the workspace's HR time zone.
- **Attendance**: a day's board (on the clock, on break, late, absent, not in yet, on leave; previous and next day) and a link to the approvals inbox with how many requests wait on the caller. The magnifier opens a person's last two weeks; HR can edit an entry directly from there.
- **Pay periods** (`web/Payroll.vue`): open and locked periods; a period lists one timesheet per person (hours, plus rate and gross amount when the workspace pays by amounts), Lock, Reopen and Export CSV.
- **HR rules**: the rules form. Shift templates moved to **Schedule templates** (below); the page links there.
- **Schedule templates** (`web/ScheduleTemplates.vue`, `/workspaces/<id>/schedule-templates`, `hr` to read, `hr_manage` to change): tabs Templates, Assignments and Day overrides, with drawers for a new or edited template, Assign and Override one day (`web/ScheduleForms.vue`). Each template has its own profile page at `/schedule-templates/<code in lower case>` (`web/ScheduleTemplateProfile.vue`): shift, attendance policy, code parts and variants, ownership; who works it today with their live status, upcoming assignments, day overrides, a live attendance count; the last 30 days (on time, late, absent) and its change history. An old link by sequence number lands on the current code.
- **My time chip** (`web/MyTimeChip.vue`, in the header for everyone with `timeclock`): a clock with a status dot and today's worked time (`47m`, `2h`). Green clocked in, amber on break, light red late (no clock-in once the template's grace period has passed), red absent (past its absent-after time), grey otherwise. Its menu shows the status and since when, the worked time, today's shift and template, Clock in / Start break / End break / Clock out, and a link to My time. It reads `GET time-clock/now` every minute and on `attendance` events.
- **Schedule** (`web/Hr.vue`): overnight blocks read `22:00–07:00⁺¹`, the add-shift drawer offers templates and an unpaid break, and **Assign roster** adds one template for several people over a date range on chosen weekdays (clashes are skipped and counted, never overwritten).

Scope is enforced on the server (`server/attendance.ts`): managers and supervisors see their direct reports (`memberships.reports_to`); HR and admins see everyone; a person outside the caller's reports is a 404. Decisions follow the approvals engine (above). Rates are only readable with `payroll`. The HR role holds `approvals`, so HR members use the inbox.

## Schedule templates (migration 051)

A template is a shift pattern with its own policy: name, department code (2–5 letters or digits), variant (0–99), start, end (an end at or before the start runs past midnight), work days (ISO, Mon = 1), unpaid break, **Late after** (grace minutes, 0–120, default 5) and **Absent after** (minutes after the start with no clock-in, 15–1440, default 240, never past the shift's end). HR picks only the department and variant; the database builds the code `Seq-Dept+Start+End+NextDay-Variant`, for example `001-HR080017000-00` (sequence 001, HR, 08:00–17:00, same day, variant 00). `web/schedule-code.ts` mirrors it for the live preview.

Templates are assigned to people or a team **from a date until the next assignment**; assigning "no template" ends one. A person's own assignment wins over their team's. A **day override** sets one person's one day to another template, custom hours, or a rest day. No rows are written per person per day: `dashboard.hr_schedule(tenant, from, to, users)` works each day out when it is read, in this order: leave; a day override; blocks placed on the weekly schedule (`hr_shifts`; the page no longer adds or removes them, the API still does); the assigned template if the day is one of its work days. Attendance, the DTR, pay periods, the weekly schedule and the clock-in shift lookup all read it. Days from templates show on the weekly schedule outlined, with the template code in the tooltip, and are changed on the Schedule templates pages. A day cell on the weekly schedule opens that person's logins for the day (docs/19-hr.md).

Assignments and overrides refuse dates inside a locked pay period and dates more than a month back or a year ahead. A template that people work today or from a later date cannot be made inactive (409 `template_in_use`); an assignment that has started cannot be withdrawn, only replaced from a later date.

## Rules (per workspace, `hr_settings`)

| Rule | Default |
| --- | --- |
| Time zone | Asia/Manila |
| Grace period | 5 minutes (0–60) |
| Night window | 22:00–06:00 |
| Night differential | +10% |
| Overtime premium | +25% |
| Rest-day premium | +30% |
| Night premium on top of overtime rates | On |
| Minimum overtime | 30 minutes (0–240) |
| Pay frequency | Twice a month (1–15, 16–end); also weekly, every two weeks (from an anchor date), monthly |
| Pay figures | Hours only, or hours and amounts |
| Currency | PHP |
| Leave allowances | Vacation 5, sick 5, emergency 3 days a year; unpaid has none |

Changing a rule recalculates every day that is not in a locked period. Locked periods keep their saved timesheets.

## How a day is counted (`server/attendance-rules.ts`)

The engine is pure: SQL turns local wall times into instants (`(day + time) AT TIME ZONE tz`) and builds each date's night window the same way, so daylight-saving changes are handled by PostgreSQL. Per person per work date:

- **Shift span**: start to end, plus one day when the end is at or before the start (overnight). Scheduled minutes are the span minus the shift's unpaid break.
- **Work**: clocked work intervals minus break intervals. A running entry counts up to now.
- **Late**: first clock-in minus shift start, counted in full when it exceeds the grace period; within it, zero.
- **Undertime**: shift end minus last clock-out when earlier. **Overbreak**: break time beyond the shift's break.
- **Regular**: work inside the span, capped at scheduled minutes.
- **Overtime**: work outside the span. Under the minimum it is ignored (not paid, not sent for approval). It counts once approved and shows as pending until then; a rejection pays none of it.
- **Rest-day work** (no shift, not on leave): all of it is overtime at the rest-day premium, same approval rule.
- **Night differential**: work minutes inside the night window, split between regular and overtime. Night minutes on overtime count in the same share as the approved overtime.
- **Absent**: a past scheduled shift with no work and no approved leave. **Leave**: an approved leave day (8 paid hours unless unpaid).

Amounts (pay figures "hours and amounts"): regular × rate; overtime × rate × (1 + overtime premium); rest day × rate × (1 + rest-day premium); night premium = night hours × rate × night rate, on overtime × (1 + premium) when stacking is on; paid leave × rate. Rounded to cents per bucket. Late, undertime and absences are simply not paid. No taxes or contributions.

Work-date attribution: a clock-in belongs to the shift that is running or starts within four hours, so 21:55 for Monday's 22:00–07:00 shift is Monday's; otherwise the local date.

## Pay periods

Periods are derived from the frequency, not stored, until one is locked. Before any lock the last six periods are open and the most recent ended one is next to lock; after a lock, periods continue from the day after it and only the earliest ended one locks next, so locked periods never leave a gap. Locking needs every correction and leave request in the period decided and nobody still clocked in; it writes one `hr_timesheets` row per person (totals, amounts, rate, under an advisory lock). Only the latest locked period reopens; reopening deletes its timesheets. Clock edits, corrections, overtime decisions and leave that touch a locked period are refused (409 `period_locked`). Overtime nobody approved before the lock is not paid.

The CSV export (`timesheets-<starts>-to-<ends>.csv`) neutralises spreadsheet formulas.

## API

All under `/api/tenants/:tenant` (writes need the app origin, `x-dashboard-action: 1` and a JSON body):

| Method and path | Permission | Purpose |
| --- | --- | --- |
| `GET time-clock` | `timeclock` | Own status, today, this period's DTR and totals, requests, allowances |
| `POST time-clock` `{action: in\|break_start\|break_end\|out}` | `timeclock` | Clock; members with `presence` also get their agent status set (available, break, offline). Clocking out sends the day's overtime for approval and returns its request id as `overtime` |
| `GET dtr/:userId/:from~:to` | own, or `attendance` in scope | DTR for up to 62 days |
| `GET attendance/:date` | `attendance` | The day's board |
| `POST dtr-corrections` | `timeclock`; for others `hr_manage` (`apply: true` edits at once, 200) | Ask to add, change or remove an entry, with a reason: 202 with the approval request |
| `POST overtime` `{workDate, userId?}` | `timeclock`; for others `hr_manage` | Send a finished day's unapproved overtime for approval: 202, or 409 `no_overtime` / `record_locked` |
| `POST leave` | `timeclock` | Ask for leave: 202 with the approval request |
| `POST approvals/:id/decide`, `POST approvals/:id/cancel` | `approvals` | Decide or withdraw (docs/27-approvals.md) |
| `GET hr-rules` / `PUT hr-rules` | `hr` / `hr_manage` | Rules and templates |
| `GET time-clock/now` | `timeclock` | The header chip: state (`in`, `break`, `late`, `absent`, `off`), worked minutes, today's shift and template |
| `GET schedule-templates` | `hr` | Templates with today's assigned counts, assignments, recent overrides, people, teams |
| `GET schedule-templates/:slug` | `hr` | A template's profile (by code, or by the sequence number of an older code) |
| `POST schedule-templates` / `PATCH schedule-templates/:id` | `hr_manage` | Create or change a template; returns `{ id, code, slug }` |
| `POST schedule-assignments` / `DELETE schedule-assignments/:id` | `hr_manage` | Assign `{ templateId \| null, userIds \| teamId, startsOn }`; withdraw one that has not started |
| `PUT schedule-overrides` / `DELETE schedule-overrides/:id` | `hr_manage` | Set or remove one person's one day |
| `POST hr-shifts/roster` | `hr_manage` | Assign a template to people over dates and weekdays |
| `PUT pay-rates/:userId` | `payroll_manage` | Hourly rate from a date |
| `GET pay-periods`, `GET pay-periods/:starts~:ends[/export]` | `payroll` | Periods, timesheets, CSV |
| `POST pay-periods/:key/lock`, `.../reopen` | `payroll_manage` | Lock or reopen |

Every write is audited (`hr.clock_*`, `hr.dtr_request`, `hr.dtr_edit`, `hr.dtr_approve|reject|cancel`, `hr.ot_approve|reject`, `hr.leave_request|approve|reject|cancel`, plus the engine's `approval.*`, `hr.template_save`, `hr.schedule_assign`, `hr.schedule_unassign`, `hr.schedule_override`, `hr.schedule_override_remove`, `hr.roster_assign`, `hr.rules`, `hr.rate`, `hr.period_lock`, `hr.period_reopen`, `hr.period_export`). Clock and decision changes emit an `attendance` event on the workspace channel; the pages also refresh every minute.

## Data

Migration `049_hr_attendance.sql` (forward-only, idempotent): `hr_settings`, `hr_shift_templates`, `hr_leave_requests`, `hr_time_entries` (one open work and one open break entry per person, at most 24 hours each), `hr_dtr_corrections`, `hr_overtime_approvals`, `hr_pay_rates`, `hr_pay_periods`, `hr_timesheets`, each with tenant RLS, the `_scope` policy and minimal grants. `hr_shifts` gains `template_id`, `break_minutes` and `leave_id`, and its `ends > starts` check becomes `ends <> starts` so shifts can cross midnight. Corrections gain a `cancelled` status. The migration also re-creates `dashboard.create_demo_tenant` from the `048_approvals` version so requested demos (docs/26) copy both the approval configuration and the HR tables. Isolation tests: `db/tests/attendance_isolation.sql`.

Migration `051_schedule_templates.sql`: `hr_shift_templates` gains `seq`, `dept_code`, `variant`, `code` (built by the `hr_template_code` trigger), `weekdays`, `grace_minutes`, `absent_after_minutes` and who changed it; new tables `hr_schedule_assignments`, `hr_schedule_overrides` and `hr_schedule_template_events` (RLS, `_scope` policies, grants); the `dashboard.hr_schedule` function (runs as the caller, so row security applies); and `create_demo_tenant` re-created to copy the new tables. The same isolation test covers them.

The file first shipped as `048_hr_attendance.sql`, which preview builds applied to the shared database. Every statement in 049 runs cleanly over what that copy created (tables, constraints, grants, seed rows), and it adds what that copy lacked (`hr_settings.ot_minimum_minutes`). The old `048_hr_attendance` row stays in `cc_schema_migrations`, harmless.

Owner-only helpers open engine requests for rows written outside the app: `dashboard.open_hr_request` (one request, with the kinds' default approvers) and `dashboard.open_hr_requests(tenant)` (every waiting correction and leave request without one). The migration runs the latter for every workspace (backfill), the seed uses both, and `create_demo_tenant` uses them so a demo copy's waiting requests, including Northstar's waiting overtime, reach its own approvers (requests themselves are never copied).

## Demo data

`scripts/seed-attendance.ts` runs after `seed-hr.ts` from `scripts/seed.ts` and `scripts/vercel-db.ts`, and only fills days that have nothing yet. Northstar pays by amounts in PHP; templates Early, Mid, Late, Night (22:00–07:00), Office and Half day; Maya Reyes works the night pattern; from next Monday the rostered people move onto the matching schedule templates (OPS Early, Late, Night; HR Office), Northstar's admin works Office from today, and HR has one custom-hours day override; the last two weeks have clocked days with a late arrival past the grace period, one within it, undertime, overbreak, approved and pending overtime, an absence, a pending correction, Ana Cruz's pending vacation and Leo Tan's approved leave (the waiting correction, vacation and Maya Reyes's overtime are open in the approvals inbox); hourly rates; the previous period locked with timesheets.

## Tests

- `tests/attendance-rules.test.ts` (unit): overnight shifts and night split, grace boundary, undertime, overbreak, overtime approved, pending, rejected and under the minimum, rest-day work, night premium stacking, leave, attribution, period derivation, amounts.
- `tests/hr.test.ts` (end to end, through `scripts/check-local.sh`): clocking and presence, DTR scope, corrections through the approvals inbox (202, self-approval 403, someone else's manager 404, cancel), overtime sent once per day and rejected, exact overtime and night figures on a rest day approved by HR, leave approved and cancelled, overnight overlap, rules, schedule templates (code, validation, assign, profile, `time-clock/now` late and rest-day override, in-use refusal, withdrawing), rosters, pay periods, rates, export, lock, reopen.
