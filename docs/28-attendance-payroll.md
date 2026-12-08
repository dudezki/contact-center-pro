# Attendance, DTR, shifts, night differential and pay periods

Extends [HR basics](19-hr.md) with an in-app time clock, a daily time record (DTR) per person, lateness, undertime, overbreak, overtime and night differential, corrections and leave with approval, shift templates and rosters (overnight shifts included), and pay periods with timesheets. Rules are configurable per workspace; the defaults follow the Philippine Labor Code.

Not built yet: a holiday calendar and holiday premiums, gross-to-net payroll (SSS, PhilHealth, Pag-IBIG, withholding tax), payslips, and routing HR's approvals through the workspace approval engine ([Approvals](27-approvals.md)): corrections, overtime and leave are still decided here, by the person's manager, supervisor or HR, and are shaped so the engine can take them over.

## Pages and who sees them

| Page | Address | Permission | Who has it |
| --- | --- | --- | --- |
| My time | `/workspaces/:id/time-clock` | `timeclock` | Everyone except viewers |
| Attendance (board, approvals) | `/workspaces/:id/attendance` | `attendance` | Admin, HR, manager, supervisor |
| Pay periods | `/workspaces/:id/pay-periods`, `/pay-periods/<starts>-to-<ends>` | `payroll` | Admin, HR, finance |
| HR rules | `/workspaces/:id/hr-rules` | `hr` (edit: `hr_manage`) | Admin, HR (managers read) |

- **My time** (`web/Attendance.vue`): today's shift, one primary action (Clock in → Start break / Clock out → End break), this period's totals, the DTR table, and the person's correction and leave requests. Times show in the workspace's HR time zone.
- **Attendance**: a day's board (on the clock, on break, late, absent, not in yet, on leave; previous and next day) and the Approvals tab (corrections, overtime, leave). The magnifier opens a person's last two weeks; HR can edit an entry directly from there.
- **Pay periods** (`web/Payroll.vue`): open and locked periods; a period lists one timesheet per person (hours, plus rate and gross amount when the workspace pays by amounts), Lock, Reopen and Export CSV.
- **HR rules**: the rules form and shift templates.
- **Schedule** (`web/Hr.vue`): overnight blocks read `22:00–07:00⁺¹`, the add-shift drawer offers templates and an unpaid break, and **Assign roster** adds one template for several people over a date range on chosen weekdays (clashes are skipped and counted, never overwritten).

Scope is enforced on the server (`server/attendance.ts`): managers and supervisors see and decide for their direct reports (`memberships.reports_to`); HR and admins see everyone. Nobody decides their own request (403 `own_request`); a person outside the caller's reports is a 404. Rates are only readable with `payroll`.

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
| Overtime counts only once approved | On |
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
- **Overtime**: work outside the span. Under the minimum it is ignored (not paid, not sent for approval). With approval on it counts once approved (possibly fewer minutes than worked) and shows as pending until then; a rejection pays none of it.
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
| `POST time-clock` `{action: in\|break_start\|break_end\|out}` | `timeclock` | Clock; members with `presence` also get their agent status set (available, break, offline) |
| `GET dtr/:userId/:from~:to` | own, or `attendance` in scope | DTR for up to 62 days |
| `GET attendance/:date` | `attendance` | The day's board |
| `GET attendance-approvals` | `attendance` | Pending corrections, leave, and overtime from the last 31 days |
| `POST dtr-corrections` | `timeclock`; for others `hr_manage` (`apply: true` edits at once) | Add, change or remove an entry, with a reason |
| `POST dtr-corrections/:id/decide` | `attendance_approve` | Approve or reject |
| `POST overtime` `{userId, workDate, status, minutes?}` | `attendance_approve` | Decide a day's overtime |
| `POST leave` / `POST leave/:id/decide` | `timeclock` / `attendance_approve` (own cancel with `timeclock`) | Request, approve, reject, cancel |
| `GET hr-rules` / `PUT hr-rules` | `hr` / `hr_manage` | Rules and templates |
| `POST hr-templates` / `PATCH hr-templates/:id` | `hr_manage` | Shift templates |
| `POST hr-shifts/roster` | `hr_manage` | Assign a template to people over dates and weekdays |
| `PUT pay-rates/:userId` | `payroll_manage` | Hourly rate from a date |
| `GET pay-periods`, `GET pay-periods/:starts~:ends[/export]` | `payroll` | Periods, timesheets, CSV |
| `POST pay-periods/:key/lock`, `.../reopen` | `payroll_manage` | Lock or reopen |

Every write is audited (`hr.clock_*`, `hr.dtr_request`, `hr.dtr_edit`, `hr.dtr_*`, `hr.ot_*`, `hr.leave_*`, `hr.template_save`, `hr.roster_assign`, `hr.rules`, `hr.rate`, `hr.period_lock`, `hr.period_reopen`, `hr.period_export`). Clock and decision changes emit an `attendance` event on the workspace channel; the pages also refresh every minute.

## Data

Migration `049_hr_attendance.sql` (forward-only, idempotent): `hr_settings`, `hr_shift_templates`, `hr_leave_requests`, `hr_time_entries` (one open work and one open break entry per person, at most 24 hours each), `hr_dtr_corrections`, `hr_overtime_approvals`, `hr_pay_rates`, `hr_pay_periods`, `hr_timesheets`, each with tenant RLS, the `_scope` policy and minimal grants. `hr_shifts` gains `template_id`, `break_minutes` and `leave_id`, and its `ends > starts` check becomes `ends <> starts` so shifts can cross midnight. The migration also re-creates `dashboard.create_demo_tenant` so requested demos (docs/26) copy the new tables. Isolation tests: `db/tests/attendance_isolation.sql`.

## Demo data

`scripts/seed-attendance.ts` runs after `seed-hr.ts` from `scripts/seed.ts` and `scripts/vercel-db.ts`, and only fills days that have nothing yet. Northstar pays by amounts in PHP; templates Early, Mid, Late, Night (22:00–07:00), Office and Half day; Maya Reyes works the night pattern; the last two weeks have clocked days with a late arrival past the grace period, one within it, undertime, overbreak, approved and pending overtime, an absence, a pending correction, Ana Cruz's pending vacation and Leo Tan's approved leave; hourly rates; the previous period locked with timesheets.

## Tests

- `tests/attendance-rules.test.ts` (unit): overnight shifts and night split, grace boundary, undertime, overbreak, overtime approved, pending, rejected, automatic and under the minimum, rest-day work, night premium stacking, leave, attribution, period derivation, amounts.
- `tests/hr.test.ts` (end to end, through `scripts/check-local.sh`): clocking and presence, DTR scope, corrections (self-approval 403, outside reports 404), exact overtime and night figures on a rest day, leave, overnight overlap, rules and templates, rosters, pay periods, rates, export, lock, reopen.
