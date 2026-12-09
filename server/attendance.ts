// Attendance and pay periods (docs/28-attendance-payroll.md): the time clock, each person's daily time record (DTR),
// corrections, overtime and leave requests, the workspace's HR rules and shift templates, pay rates, and pay periods
// that HR locks into timesheet snapshots. The arithmetic lives in attendance-rules.ts; this module reads and writes.
//
// Who sees what is checked here, not by row security (which only keeps workspaces apart):
// - everyone with 'timeclock' clocks in and out and reads and asks to change their own DTR and leave;
// - 'attendance' reads other people's DTR: HR and admins everyone, managers and supervisors their direct reports;
// - leave, corrections and overtime are requests of the approvals engine (server/approvals.ts, docs/27-approvals.md):
//   this module checks and records them and says what approval does; a workspace approval rule says who decides, and
//   without one the person's manager (when they hold 'attendance_approve') and HR do. Nobody decides their own;
// - 'payroll' reads rates and pay periods, 'payroll_manage' sets rates and locks or reopens periods.
import { createHash } from 'node:crypto';
import { audit, enterControl, enterTenant, HttpError, reject, type Actor, type Client } from './db.ts';
import { context, roleCan, uuid } from './policy.ts';
import { registerKind, type KindRequest } from './approval-registry.ts';
import { submitRequest } from './approvals.ts';
import { displayName } from './names.ts';
import { emit } from './outbox.ts';
import { channels } from './realtime.ts';
import {
  addDays, amounts, datesBetween, defaultRules, evaluateDay, isDate, openPeriods, periodFor, sumDays,
  type Amounts, type DayResult, type Frequency, type Rules, type Span, type Totals
} from './attendance-rules.ts';

export type Settings = Rules & {
  timezone: string; nightStart: string; nightEnd: string; payFrequency: Frequency; periodAnchor: string;
  payMode: 'hours' | 'amounts'; currency: string; leaveAllowances: Record<string, number>;
};
export const defaultSettings: Settings = {
  ...defaultRules, timezone: 'Asia/Manila', nightStart: '22:00', nightEnd: '06:00', payFrequency: 'semi_monthly',
  periodAnchor: '2026-01-05', payMode: 'hours', currency: 'PHP', leaveAllowances: { vacation: 5, sick: 5, emergency: 3 }
};
export const leaveTypes = ['vacation', 'sick', 'emergency', 'unpaid'] as const;
const frequencies: Frequency[] = ['weekly', 'biweekly', 'semi_monthly', 'monthly'];
// A clock-in up to this long before a shift starts counts toward that shift.
const earlyWindowHours = 4;
// Paid minutes of one approved leave day.
const leaveDayMinutes = 480;

type Workspace = Awaited<ReturnType<typeof context>>;
export type Member = { id: string; name: string; slug: string | null; role: string; active: boolean; reportsTo: string | null };

// Members with names and reporting lines, read as the control role (persons are not visible to the tenant role).
export async function members(db: Client, tenant: string): Promise<Member[]> {
  const { rows } = await db.query(`SELECT m.user_id AS id, ${displayName()} AS name, m.slug, m.role, m.active, m.reports_to AS "reportsTo"
    FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY 2`, [tenant]);
  return rows as Member[];
}
// People whose attendance the caller may read: everyone for HR and admins, direct reports for managers and supervisors.
const seesEveryone = (workspace: Workspace) => workspace.permissions.includes('hr_manage');
export function visible(workspace: Workspace, actor: string, list: Member[]) {
  return list.filter((member) => member.role !== 'viewer' && (seesEveryone(workspace) || member.reportsTo === actor || member.id === actor));
}
// Who approves an HR request when no workspace approval rule covers it: the person's manager, when their role may
// approve attendance, and the members who approve for everyone (HR and admins). Any one of them decides.
async function defaultApprovers(db: Client, tenant: string, subject: string) {
  await enterControl(db);
  const all = await members(db, tenant);
  const manager = all.find((member) => member.id === subject)?.reportsTo;
  return all.filter((member) => member.active && member.id !== subject).filter((member) => roleCan(member.role, 'attendance_approve') && (member.id === manager || roleCan(member.role, 'hr_manage')))
    .map((member) => member.id);
}

// The record an overtime request locks: one per person and work date, so only one can wait at a time.
export const overtimeKey = (tenant: string, user: string, date: string) => {
  const hex = createHash('md5').update(`hr_overtime:${tenant}:${user}:${date}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
// Open approval requests by the record they lock, so a page can show "waiting" and its requester can cancel.
async function pendingApprovals(db: Client, tenant: string, lock: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const { rows } = await db.query(`SELECT record_id AS "recordId", id FROM dashboard.approval_requests
    WHERE tenant_id = $1 AND record_kind = $2 AND record_id = ANY($3::uuid[]) AND status = 'pending'`, [tenant, lock, ids]);
  return new Map(rows.map((row) => [row.recordId as string, row.id as string]));
}

// The workspace's rules, or the defaults. Runs as the tenant role.
export async function settings(db: Client, tenant: string): Promise<Settings> {
  const { rows: [row] } = await db.query(`SELECT timezone, grace_minutes AS "graceMinutes", ot_minimum_minutes AS "otMinimumMinutes", to_char(night_start, 'HH24:MI') AS "nightStart",
      to_char(night_end, 'HH24:MI') AS "nightEnd", night_rate::float AS "nightRate", ot_rate::float AS "otRate", rest_day_rate::float AS "restDayRate",
      nd_on_ot AS "ndOnOt", pay_frequency AS "payFrequency", period_anchor::text AS "periodAnchor",
      pay_mode AS "payMode", currency, leave_allowances AS "leaveAllowances"
    FROM dashboard.hr_settings WHERE tenant_id = $1`, [tenant]);
  // Overtime always counts only once approved (the approvals engine decides it); the old ot_requires_approval column
  // is no longer read.
  return row ? { ...defaultSettings, ...row, otRequiresApproval: true } as Settings : { ...defaultSettings };
}
export async function localToday(db: Client, timezone: string) {
  const { rows: [row] } = await db.query('SELECT (now() AT TIME ZONE $1)::date::text AS today', [timezone]);
  return row.today as string;
}

type Entry = { id: string; userId: string; kind: 'work' | 'break'; workDate: string; startedAt: Date; endedAt: Date | null; source: string; shiftId: string | null };
// id is set only for blocks placed on the weekly schedule; template and override blocks are worked out per day.
type ShiftRow = { id: string | null; userId: string; day: string; kind: string; starts: string; ends: string; breakMinutes: number; start: number; end: number; paid: boolean;
  source: 'schedule' | 'template' | 'override'; templateId: string | null; graceMinutes: number | null; absentAfterMinutes: number | null };
export type Range = { settings: Settings; days: Map<string, DayResult[]>; entries: Entry[]; shifts: ShiftRow[]; overtime: Map<string, { minutes: number; status: string; note: string }> };

// Every day from `from` to `to` for these people, with what they were scheduled and what they clocked. Runs as the
// tenant role and checks no permission: route handlers check first, and the seed calls it directly.
export async function computeRange(db: Client, tenant: string, from: string, to: string, userIds: string[], rules?: Settings): Promise<Range> {
  const config = rules ?? await settings(db, tenant);
  const tz = config.timezone;
  // The schedule comes from dashboard.hr_schedule (migration 051): day overrides, blocks on the weekly schedule, and
  // assigned templates, plus approved leave.
  const { rows: shifts } = await db.query(`SELECT s.id, s.user_id AS "userId", s.day::text AS day, s.kind, s.break_minutes AS "breakMinutes",
      to_char(s.starts, 'HH24:MI') AS starts, to_char(s.ends, 'HH24:MI') AS ends, s.source, s.template_id AS "templateId",
      s.grace_minutes AS "graceMinutes", s.absent_after_minutes AS "absentAfterMinutes",
      extract(epoch FROM (s.day + s.starts) AT TIME ZONE $4)::float8 * 1000 AS start,
      extract(epoch FROM (s.day + s.ends + CASE WHEN s.ends <= s.starts THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE $4)::float8 * 1000 AS "end",
      coalesce(l.paid, true) AS paid
    FROM dashboard.hr_schedule($1, $2::date, $3::date, $5::uuid[]) s
    LEFT JOIN dashboard.hr_leave_requests l ON (l.tenant_id, l.id) = ($1, s.leave_id)
    ORDER BY s.day, s.starts`, [tenant, from, to, tz, userIds]);
  const { rows: entries } = await db.query(`SELECT id, user_id AS "userId", kind, work_date::text AS "workDate", started_at AS "startedAt",
      ended_at AS "endedAt", source, shift_id AS "shiftId"
    FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND work_date BETWEEN $2::date AND $3::date AND user_id = ANY($4::uuid[])
    ORDER BY started_at`, [tenant, from, to, userIds]);
  const { rows: nights } = await db.query(`SELECT extract(epoch FROM (g.d::date + $3::time) AT TIME ZONE $5)::float8 * 1000 AS start,
      extract(epoch FROM ((g.d::date + CASE WHEN $4::time <= $3::time THEN 1 ELSE 0 END) + $4::time) AT TIME ZONE $5)::float8 * 1000 AS "end"
    FROM generate_series($1::date - 1, $2::date + 1, interval '1 day') g(d)`, [from, to, config.nightStart, config.nightEnd, tz]);
  const { rows: decisions } = await db.query(`SELECT user_id AS "userId", work_date::text AS "workDate", minutes, status, note
    FROM dashboard.hr_overtime_approvals WHERE tenant_id = $1 AND work_date BETWEEN $2::date AND $3::date AND user_id = ANY($4::uuid[])`,
    [tenant, from, to, userIds]);
  const overtime = new Map(decisions.map((row) => [`${row.userId}:${row.workDate}`, { minutes: row.minutes as number, status: row.status as string, note: row.note as string }]));
  const now = Date.now();
  const nightSpans = nights.map((row) => ({ start: Number(row.start), end: Number(row.end) }));
  const days = new Map<string, DayResult[]>();
  const typedShifts = shifts.map((row) => ({ ...row, start: Number(row.start), end: Number(row.end) })) as ShiftRow[];
  for (const user of userIds) {
    days.set(user, datesBetween(from, to).map((date) => {
      const own = typedShifts.filter((shift) => shift.userId === user && shift.day === date);
      const leaves = own.filter((shift) => shift.kind === 'leave');
      const mine = (entries as Entry[]).filter((entry) => entry.userId === user && entry.workDate === date);
      const span = (entry: Entry): Span & { open?: boolean } => ({ start: entry.startedAt.getTime(), end: entry.endedAt ? entry.endedAt.getTime() : now, open: !entry.endedAt });
      const decision = overtime.get(`${user}:${date}`);
      return evaluateDay({
        date, now, nights: nightSpans,
        shifts: own.filter((shift) => shift.kind !== 'leave').map((shift) => ({ start: shift.start, end: shift.end, breakMinutes: shift.breakMinutes,
          graceMinutes: shift.graceMinutes, absentAfterMinutes: shift.absentAfterMinutes })),
        leave: leaves.length ? { minutes: Math.min(leaveDayMinutes, Math.round(leaves.reduce((sum, shift) => sum + shift.end - shift.start, 0) / 60_000)), paid: leaves.every((shift) => shift.paid) } : null,
        work: mine.filter((entry) => entry.kind === 'work').map(span),
        breaks: mine.filter((entry) => entry.kind === 'break').map(span),
        overtime: decision ? decision.status === 'rejected' ? 'rejected' : decision.minutes : null
      }, config);
    }));
  }
  return { settings: config, days, entries: entries as Entry[], shifts: typedShifts, overtime };
}

async function lockedOn(db: Client, tenant: string, date: string) {
  const { rowCount } = await db.query('SELECT 1 FROM dashboard.hr_pay_periods WHERE tenant_id = $1 AND $2::date BETWEEN starts AND ends', [tenant, date]);
  return !!rowCount;
}
async function assertOpen(db: Client, tenant: string, date: string) {
  if (await lockedOn(db, tenant, date)) reject(409, 'period_locked');
}
const shiftLabel = (shift: { starts: string; ends: string; kind: string }) => shift.kind === 'leave' ? 'Leave' : `${shift.starts}–${shift.ends}${shift.ends <= shift.starts ? ' +1' : ''}`;
const iso = (value: Date | null) => value ? value.toISOString() : null;

// One person's days with their schedule and entries, as the pages show them.
function dtrDays(range: Range, user: string, locked: { starts: string; ends: string }[], otWaiting = new Set<string>()) {
  return (range.days.get(user) ?? []).map((day) => ({
    ...day,
    firstIn: day.firstIn ? new Date(day.firstIn).toISOString() : null,
    lastOut: day.lastOut ? new Date(day.lastOut).toISOString() : null,
    shifts: range.shifts.filter((shift) => shift.userId === user && shift.day === day.date)
      .map((shift, i) => ({ id: shift.id ?? `${shift.source}-${day.date}-${i}`, kind: shift.kind, label: shiftLabel(shift), breakMinutes: shift.breakMinutes, source: shift.source })),
    entries: range.entries.filter((entry) => entry.userId === user && entry.workDate === day.date)
      .map((entry) => ({ id: entry.id, kind: entry.kind, startedAt: iso(entry.startedAt), endedAt: iso(entry.endedAt), source: entry.source })),
    overtime: range.overtime.get(`${user}:${day.date}`) ?? null,
    otRequested: otWaiting.has(day.date),
    locked: locked.some((period) => day.date >= period.starts && day.date <= period.ends)
  }));
}
// Work dates with an overtime request waiting, for one person.
async function overtimeWaiting(db: Client, tenant: string, user: string, dates: string[]) {
  const keys = new Map(dates.map((date) => [overtimeKey(tenant, user, date), date]));
  const waiting = await pendingApprovals(db, tenant, 'hr_overtime', [...keys.keys()]);
  return new Set([...waiting.keys()].map((key) => keys.get(key)!));
}
export async function lockedPeriods(db: Client, tenant: string) {
  const { rows } = await db.query('SELECT id, starts::text, ends::text, locked_at AS "lockedAt" FROM dashboard.hr_pay_periods WHERE tenant_id = $1 ORDER BY starts DESC', [tenant]);
  return rows as { id: string; starts: string; ends: string; lockedAt: Date }[];
}
// The periods not locked yet, oldest first, and the one that may be locked next. After a lock, periods run on from
// the day after it and only the first of them locks next, so locked periods never leave a gap. Before any lock,
// the most recent ended period is the first to lock; the days before it are never put in a period.
function unlocked(config: Settings, today: string, locked: { starts: string; ends: string }[]) {
  if (locked.length) {
    const open = openPeriods(locked[0]!.ends, today, config.payFrequency, config.periodAnchor, 400);
    const first = open[0];
    return { open, lockable: first && first.ends < today ? first : null };
  }
  const open = [periodFor(today, config.payFrequency, config.periodAnchor)];
  while (open.length < 6) open.unshift(periodFor(addDays(open[0]!.starts, -1), config.payFrequency, config.periodAnchor));
  return { open, lockable: open.at(-2) ?? null };
}
function currentPeriod(config: Settings, today: string, locked: { starts: string; ends: string }[]) {
  return unlocked(config, today, locked).open.at(-1) ?? periodFor(today, config.payFrequency, config.periodAnchor);
}

// Leave days used this calendar year (approved and pending, paid types only).
async function leaveUsed(db: Client, tenant: string, user: string, year: string) {
  const { rows } = await db.query(`SELECT type, sum(days)::int AS days FROM dashboard.hr_leave_requests
    WHERE tenant_id = $1 AND user_id = $2 AND status IN ('approved', 'pending') AND paid AND extract(year FROM starts) = $3::int GROUP BY type`, [tenant, user, year]);
  return Object.fromEntries(rows.map((row) => [row.type, row.days])) as Record<string, number>;
}

// ---------- Time clock (everyone with 'timeclock') ----------

async function openEntries(db: Client, tenant: string, user: string) {
  const { rows } = await db.query(`SELECT id, kind, started_at AS "startedAt", work_date::text AS "workDate", shift_id AS "shiftId" FROM dashboard.hr_time_entries
    WHERE tenant_id = $1 AND user_id = $2 AND ended_at IS NULL FOR UPDATE`, [tenant, user]);
  return { work: rows.find((row) => row.kind === 'work'), onBreak: rows.find((row) => row.kind === 'break') };
}

export async function timeClock(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'timeclock');
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const locked = await lockedPeriods(db, tenant);
  const period = currentPeriod(config, today, locked);
  const from = period.starts < addDays(today, -6) ? period.starts : addDays(today, -6);
  const range = await computeRange(db, tenant, from, addDays(today, 1), [actor.id], config);
  const { work, onBreak } = await openEntries(db, tenant, actor.id);
  const { rows: corrections } = await db.query(`SELECT id, work_date::text AS "workDate", action, kind, started_at AS "startedAt", ended_at AS "endedAt",
      reason, status, decision_note AS "decisionNote", created_at AS "createdAt"
    FROM dashboard.hr_dtr_corrections WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 20`, [tenant, actor.id]);
  const { rows: leave } = await db.query(`SELECT id, type, starts::text, ends::text, days, paid, reason, status, decision_note AS "decisionNote", created_at AS "createdAt"
    FROM dashboard.hr_leave_requests WHERE tenant_id = $1 AND user_id = $2 ORDER BY starts DESC LIMIT 20`, [tenant, actor.id]);
  const used = await leaveUsed(db, tenant, actor.id, today.slice(0, 4));
  const waitingCorrections = await pendingApprovals(db, tenant, 'hr_dtr_correction', corrections.map((row) => row.id));
  const waitingLeave = await pendingApprovals(db, tenant, 'hr_leave', leave.map((row) => row.id));
  const days = dtrDays(range, actor.id, locked, await overtimeWaiting(db, tenant, actor.id, datesBetween(from, addDays(today, 1))));
  // The availability the clock last set (calls in progress show on the Calls page instead).
  const { rows: [presence] } = await db.query('SELECT state FROM dashboard.agent_states WHERE tenant_id = $1 AND user_id = $2', [tenant, actor.id]);
  return {
    timezone: config.timezone, today, period, graceMinutes: config.graceMinutes,
    status: onBreak ? 'break' : work ? 'working' : 'off',
    since: iso((onBreak ?? work)?.startedAt ?? null),
    workDate: work?.workDate ?? null,
    todayDay: days.find((day) => day.date === (work?.workDate ?? today)) ?? null,
    days: days.filter((day) => day.date >= period.starts && day.date <= today).reverse(),
    totals: sumDays((range.days.get(actor.id) ?? []).filter((day) => day.date >= period.starts && day.date <= today)),
    corrections: corrections.map((row) => ({ ...row, approvalId: waitingCorrections.get(row.id) ?? null })),
    leave: leave.map((row) => ({ ...row, approvalId: waitingLeave.get(row.id) ?? null })),
    allowances: Object.fromEntries(Object.entries(config.leaveAllowances).map(([type, days]) => [type, { days, used: used[type] ?? 0 }])),
    hasPresence: workspace.permissions.includes('presence'),
    presence: workspace.permissions.includes('presence') ? (presence?.state as string | undefined) ?? 'offline' : null
  };
}

// The header's My time chip (docs/28-attendance-payroll.md, "My time in the top bar"): a small read the page
// polls and refreshes on attendance events. state is in (clocked in), break, late (no clock-in past the grace
// period), absent (past the template's "absent after" time) or off (anything else: no shift, not started, done).
export async function timeClockNow(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id, 'timeclock');
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const { rows: open } = await db.query(`SELECT kind, started_at AS "startedAt", work_date::text AS "workDate" FROM dashboard.hr_time_entries
    WHERE tenant_id = $1 AND user_id = $2 AND ended_at IS NULL`, [tenant, actor.id]);
  const work = open.find((row) => row.kind === 'work'), onBreak = open.find((row) => row.kind === 'break');
  const date = (work?.workDate as string | undefined) ?? today;
  const range = await computeRange(db, tenant, date < today ? date : today, today, [actor.id], config);
  const day = range.days.get(actor.id)!.find((item) => item.date === date)!;
  const state = onBreak ? 'break' : work ? 'in' : day.status === 'absent' ? 'absent' : day.overdue ? 'late' : 'off';
  const block = range.shifts.find((shift) => shift.userId === actor.id && shift.day === date && shift.kind !== 'leave');
  let template: { code: string; name: string } | null = null;
  if (block?.templateId) {
    const { rows: [row] } = await db.query('SELECT code, name FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND id = $2', [tenant, block.templateId]);
    template = row ? { code: row.code as string, name: row.name as string } : null;
  }
  return {
    state, workDate: date, workedMinutes: day.workedMinutes, breakMinutes: day.breakMinutes,
    since: iso((onBreak ?? work)?.startedAt ?? null),
    shift: block ? { label: shiftLabel(block), breakMinutes: block.breakMinutes, starts: block.starts, template } : null,
    onLeave: day.status === 'leave', graceMinutes: block?.graceMinutes ?? config.graceMinutes
  };
}

const presenceFor: Record<string, string> = { in: 'available', break_start: 'break', break_end: 'available', out: 'offline' };

export async function clock(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'timeclock');
  const action = body.action;
  if (typeof action !== 'string' || !Object.hasOwn(presenceFor, action)) return reject(400, 'invalid_action');
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const { work, onBreak } = await openEntries(db, tenant, actor.id);
  if (action === 'in') {
    if (work) reject(409, 'already_clocked_in');
    const today = await localToday(db, config.timezone);
    // The shift this clock-in belongs to: one that is running, or starts within the early window. Only blocks placed
    // on the weekly schedule have a row to link; a template's day is linked by its work date alone.
    const { rows: [shift] } = await db.query(`SELECT s.id, s.day::text AS day FROM dashboard.hr_schedule($1, $3::date - 1, $3::date + 1, ARRAY[$2::uuid]) s
      WHERE s.kind IN ('shift', 'training')
        AND now() >= (s.day + s.starts) AT TIME ZONE $4 - make_interval(hours => $5)
        AND now() < (s.day + s.ends + CASE WHEN s.ends <= s.starts THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE $4
      ORDER BY s.day, s.starts LIMIT 1`, [tenant, actor.id, today, config.timezone, earlyWindowHours]);
    const workDate = (shift?.day as string | undefined) ?? today;
    await assertOpen(db, tenant, workDate);
    try {
      await db.query(`INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, work_date, shift_id, created_by)
        VALUES ($1, $2, 'work', now(), $3, $4, $2)`, [tenant, actor.id, workDate, shift?.id ?? null]);
    } catch (error) {
      // Two clock-ins at once: the open-entry index lets one through.
      if ((error as { code?: string }).code === '23505') reject(409, 'already_clocked_in');
      throw error;
    }
  } else {
    if (!work) reject(409, 'not_clocked_in');
    if (action === 'break_start') {
      if (onBreak) reject(409, 'already_on_break');
      await db.query(`INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, work_date, shift_id, created_by)
        VALUES ($1, $2, 'break', now(), $3, $4, $2)`, [tenant, actor.id, work.workDate, work.shiftId]);
    } else {
      if (action === 'break_end' && !onBreak) reject(409, 'not_on_break');
      // Clocking out ends a running break too. An entry never runs past 24 hours.
      await db.query(`UPDATE dashboard.hr_time_entries SET ended_at = least(now(), started_at + interval '24 hours')
        WHERE tenant_id = $1 AND user_id = $2 AND ended_at IS NULL AND (kind = 'break' OR $3)`, [tenant, actor.id, action === 'out']);
    }
  }
  // Agents' availability follows the clock; their own presence control keeps working as before.
  if (workspace.permissions.includes('presence')) {
    await db.query(`INSERT INTO dashboard.agent_states (tenant_id, user_id, state) VALUES ($1, $2, $3)
      ON CONFLICT (tenant_id, user_id) DO UPDATE SET state = excluded.state, changed_at = now()`, [tenant, actor.id, presenceFor[action]]);
  }
  // Clocking out sends the day's overtime for approval. A request that cannot open (nobody to approve, one already
  // waiting) leaves the clock-out as it is: the day can still be sent from My time.
  let overtime: string | null = null;
  if (action === 'out') {
    await db.query('SAVEPOINT overtime');
    try {
      overtime = (await askOvertime(db, tenant, actor, actor.id, actor.name, work!.workDate, correlation))?.approval.id ?? null;
      await db.query('RELEASE SAVEPOINT overtime');
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      await db.query('ROLLBACK TO SAVEPOINT overtime');
    }
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, `hr.clock_${action}`, correlation, actor.id);
  emit(channels.all(tenant), 'attendance');
  return { ok: true, action, overtime };
}

// ---------- DTR and the attendance board ----------

export async function dtr(db: Client, tenant: string, actor: Actor, user: string, segment: string) {
  const workspace = await context(db, tenant, actor.id, 'timeclock');
  const [from, to] = segment.split('~');
  if (!isDate(from) || !isDate(to) || to < from || datesBetween(from, to).length > 62) return reject(400, 'invalid_period');
  const list = await members(db, tenant);
  const member = list.find((item) => item.id === user);
  if (user !== actor.id) {
    if (!workspace.permissions.includes('attendance')) reject(403, 'forbidden');
    if (!member || !visible(workspace, actor.id, list).some((item) => item.id === user)) reject(404, 'employee_not_found');
  }
  await enterTenant(db, tenant);
  const range = await computeRange(db, tenant, from, to, [user]);
  const locked = await lockedPeriods(db, tenant);
  const { rows: corrections } = await db.query(`SELECT id, work_date::text AS "workDate", entry_id AS "entryId", action, kind, started_at AS "startedAt",
      ended_at AS "endedAt", reason, status, decision_note AS "decisionNote", created_at AS "createdAt"
    FROM dashboard.hr_dtr_corrections WHERE tenant_id = $1 AND user_id = $2 AND work_date BETWEEN $3::date AND $4::date ORDER BY created_at DESC`, [tenant, user, from, to]);
  const waiting = await pendingApprovals(db, tenant, 'hr_dtr_correction', corrections.map((row) => row.id));
  return {
    employee: member ? { id: member.id, name: member.name, slug: member.slug, role: member.role } : null,
    timezone: range.settings.timezone, from, to,
    canEdit: user !== actor.id && workspace.permissions.includes('hr_manage'),
    days: dtrDays(range, user, locked, await overtimeWaiting(db, tenant, user, datesBetween(from, to))).reverse(),
    totals: sumDays(range.days.get(user) ?? []),
    corrections: corrections.map((row) => ({ ...row, approvalId: waiting.get(row.id) ?? null }))
  };
}

export async function board(db: Client, tenant: string, actor: Actor, date: string) {
  const workspace = await context(db, tenant, actor.id, 'attendance');
  if (!isDate(date)) return reject(400, 'invalid_date');
  const people = visible(workspace, actor.id, await members(db, tenant)).filter((member) => member.active);
  await enterTenant(db, tenant);
  const { rows: off } = await db.query("SELECT user_id FROM dashboard.hr_employees WHERE tenant_id = $1 AND status = 'offboarded'", [tenant]);
  const staff = people.filter((member) => !off.some((row) => row.user_id === member.id));
  const range = await computeRange(db, tenant, date, date, staff.map((member) => member.id));
  const { rows: breaks } = await db.query("SELECT user_id FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND kind = 'break' AND ended_at IS NULL", [tenant]);
  const rows = staff.map((member) => {
    const day = range.days.get(member.id)![0]!;
    const shifts = range.shifts.filter((shift) => shift.userId === member.id && shift.day === date);
    return {
      id: member.id, name: member.name, slug: member.slug, role: member.role,
      status: day.status === 'on_clock' && breaks.some((row) => row.user_id === member.id) ? 'on_break' : day.status,
      shift: shifts.map(shiftLabel).join(', ') || null,
      firstIn: day.firstIn ? new Date(day.firstIn).toISOString() : null, lastOut: day.lastOut ? new Date(day.lastOut).toISOString() : null,
      lateMinutes: day.lateMinutes, workedMinutes: day.workedMinutes, otPendingMinutes: day.otPendingMinutes, ndMinutes: day.ndMinutes + day.ndOtMinutes
    };
  });
  const count = (...statuses: string[]) => rows.filter((row) => statuses.includes(row.status)).length;
  return {
    date, timezone: range.settings.timezone, rows,
    counts: { scheduled: rows.filter((row) => row.shift && row.status !== 'leave').length, onClock: count('on_clock', 'on_break'), onBreak: count('on_break'),
      late: rows.filter((row) => row.lateMinutes).length, absent: count('absent'), notIn: count('not_in'), leave: count('leave') }
  };
}

// ---------- Corrections ----------

const instant = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 40) return reject(400, 'invalid_time');
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return reject(400, 'invalid_time');
  return at;
};
const note = (value: unknown, max = 500) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.trim().length > max) return reject(400, 'invalid_note');
  return value.trim();
};

// Applies an add, change or removal to a person's entries. Overlapping entries of the same kind are refused.
async function applyCorrection(db: Client, tenant: string, decider: string, user: string, workDate: string,
  change: { action: string; entryId: string | null; kind: string; startedAt: Date | null; endedAt: Date | null }) {
  if (change.action !== 'add') {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND id = $2 AND user_id = $3', [tenant, change.entryId, user]);
    if (!rowCount) reject(409, 'entry_gone');
  }
  if (change.action === 'remove') {
    await db.query('DELETE FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND id = $2', [tenant, change.entryId]);
    return null;
  }
  const { rows: [clash] } = await db.query(`SELECT 1 FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND user_id = $2 AND kind = $3
      AND id IS DISTINCT FROM $4::uuid AND started_at < $6 AND coalesce(ended_at, now()) > $5`, [tenant, user, change.kind, change.entryId, change.startedAt, change.endedAt]);
  if (clash) reject(409, 'entry_overlaps');
  if (change.action === 'change') {
    await db.query(`UPDATE dashboard.hr_time_entries SET started_at = $3, ended_at = $4, source = 'correction', edited_by = $5, edited_at = now()
      WHERE tenant_id = $1 AND id = $2`, [tenant, change.entryId, change.startedAt, change.endedAt, decider]);
    return change.entryId;
  }
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, ended_at, work_date, source, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, 'correction', $7) RETURNING id`, [tenant, user, change.kind, change.startedAt, change.endedAt, workDate, decider]);
  return row.id as string;
}

// A person asks to change their own DTR; the request waits in the approvals inbox (202). HR may file one for someone
// else and, with `apply: true`, apply it at once (recorded as an approved correction they decided).
export async function requestCorrection(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'timeclock');
  const user = body.userId === undefined ? actor.id : uuid(body.userId);
  const list = await members(db, tenant);
  const member = list.find((item) => item.id === user);
  if (user !== actor.id) {
    if (!workspace.permissions.includes('hr_manage')) reject(403, 'forbidden');
    if (!member) reject(404, 'employee_not_found');
  }
  const apply = body.apply === true;
  if (apply && user === actor.id) reject(403, 'own_request');
  if (!isDate(body.workDate)) return reject(400, 'invalid_date');
  const action = body.action;
  if (action !== 'add' && action !== 'change' && action !== 'remove') return reject(400, 'invalid_action');
  const kind = body.kind ?? 'work';
  if (kind !== 'work' && kind !== 'break') return reject(400, 'invalid_kind');
  const reason = note(body.reason);
  if (!reason) reject(400, 'reason_required');
  const entryId = action === 'add' ? null : uuid(body.entryId);
  let startedAt: Date | null = null, endedAt: Date | null = null;
  if (action !== 'remove') {
    startedAt = instant(body.startedAt); endedAt = instant(body.endedAt);
    const span = endedAt.getTime() - startedAt.getTime();
    if (span <= 0 || span > 86_400_000) reject(400, 'invalid_span');
    // An entry lies near its work date: from the day before to two days after.
    const day = Date.parse(body.workDate + 'T00:00:00Z');
    if (startedAt.getTime() < day - 86_400_000 || startedAt.getTime() > day + 2 * 86_400_000) reject(400, 'invalid_span');
  }
  await enterTenant(db, tenant);
  await assertOpen(db, tenant, body.workDate);
  if (entryId) {
    const { rows: [entry] } = await db.query(`SELECT kind, started_at, ended_at FROM dashboard.hr_time_entries
      WHERE tenant_id = $1 AND id = $2 AND user_id = $3 AND work_date = $4`, [tenant, entryId, user, body.workDate]);
    if (!entry) reject(404, 'entry_not_found');
    if (entry.kind !== kind) reject(400, 'invalid_kind');
    if (entry.ended_at === null) reject(409, 'entry_open');
    // A removal keeps the times it removes, so the record reads the same later.
    if (action === 'remove') { startedAt = entry.started_at; endedAt = entry.ended_at; }
  }
  const { rows: [{ pending }] } = await db.query("SELECT count(*)::int AS pending FROM dashboard.hr_dtr_corrections WHERE tenant_id = $1 AND user_id = $2 AND status = 'pending'", [tenant, user]);
  if (!apply && pending >= 20) reject(409, 'too_many_pending');
  if (apply) {
    await assertNoRequest(db, tenant, user, body.workDate, entryId);
    await applyCorrection(db, tenant, actor.id, user, body.workDate, { action, entryId, kind, startedAt, endedAt });
  }
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.hr_dtr_corrections (tenant_id, user_id, work_date, entry_id, action, kind, started_at, ended_at,
      reason, status, requested_by, decided_by, decided_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [tenant, user, body.workDate, action === 'remove' && apply ? null : entryId, action, kind, startedAt, endedAt, reason,
     apply ? 'approved' : 'pending', actor.id, apply ? actor.id : null, apply ? new Date() : null]);
  await enterControl(db);
  await audit(db, actor.id, tenant, apply ? 'hr.dtr_edit' : 'hr.dtr_request', correlation, row.id);
  emit(channels.all(tenant), 'attendance');
  if (apply) return { id: row.id as string, status: 'approved' };
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const at = (value: Date | null) => value ? clockTime(value, config.timezone) : '';
  return submitRequest(db, tenant, actor, {
    entity: 'hr.dtr_correction', recordId: row.id, subjectUser: user, label: `${member?.name ?? actor.name}, ${body.workDate}`,
    data: { correctionId: row.id },
    details: { workDate: body.workDate, change: `${actionLabels[action]} ${kind === 'break' ? 'break' : 'work'} ${at(startedAt)}–${at(endedAt)}`, reason }
  }, correlation);
}

const actionLabels: Record<string, string> = { add: 'Add', change: 'Change to', remove: 'Remove' };
const clockTime = (value: Date, timezone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(value);

// HR's direct edit waits while an employee's request for the same entry is open, so a decision never applies over it.
async function assertNoRequest(db: Client, tenant: string, user: string, workDate: string, entryId: string | null) {
  if (!entryId) return;
  const { rowCount } = await db.query(`SELECT 1 FROM dashboard.hr_dtr_corrections WHERE tenant_id = $1 AND user_id = $2 AND work_date = $3
    AND entry_id = $4 AND status = 'pending'`, [tenant, user, workDate, entryId]);
  if (rowCount) reject(409, 'record_locked');
}

// Locks a request's row and checks it still waits: approval closes the engine request as failed otherwise.
async function pendingRow(db: Client, sql: string, tenant: string, id: unknown) {
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(sql, [tenant, id]);
  if (!row) return reject(409, 'request_gone');
  if (row.status !== 'pending') reject(409, 'request_decided');
  return row;
}
const correctionRow = `SELECT user_id AS "userId", work_date::text AS "workDate", entry_id AS "entryId", action, kind, started_at AS "startedAt",
  ended_at AS "endedAt", status FROM dashboard.hr_dtr_corrections WHERE tenant_id = $1 AND id = $2 FOR UPDATE`;

registerKind({
  entity: 'hr.dtr_correction', module: 'HR', label: 'Time record correction', readAction: 'attendance', lock: 'hr_dtr_correction',
  fields: [{ key: 'workDate', label: 'Work date' }, { key: 'change', label: 'Change' }, { key: 'reason', label: 'Reason' }],
  defaultApprovers,
  async apply(db, request) {
    const row = await pendingRow(db, correctionRow, request.tenant, request.data.correctionId);
    await assertOpen(db, request.tenant, row.workDate);
    await applyCorrection(db, request.tenant, request.decidedBy, row.userId, row.workDate, row);
    await db.query(`UPDATE dashboard.hr_dtr_corrections SET status = 'approved', decided_by = $3, decided_at = now(), decision_note = $4,
        entry_id = CASE WHEN action = 'remove' THEN NULL ELSE entry_id END WHERE tenant_id = $1 AND id = $2`,
      [request.tenant, request.data.correctionId, request.decidedBy, (request.reason ?? '').slice(0, 500)]);
    await decided(db, request, 'hr.dtr_approve', request.data.correctionId as string);
  },
  async reject(db, request) {
    await closeRow(db, request, 'hr_dtr_corrections', request.data.correctionId, 'hr.dtr_reject');
  }
});

// A request closed without applying: the row records who closed it and why.
async function closeRow(db: Client, request: KindRequest & { outcome: 'rejected' | 'cancelled' }, table: 'hr_dtr_corrections' | 'hr_leave_requests', id: unknown, action: string) {
  await enterTenant(db, request.tenant);
  await db.query(`UPDATE dashboard.${table} SET status = $3, decided_by = $4, decided_at = now(), decision_note = $5
    WHERE tenant_id = $1 AND id = $2 AND status = 'pending'`, [request.tenant, id, request.outcome, request.decidedBy, (request.reason ?? '').slice(0, 500)]);
  await decided(db, request, request.outcome === 'cancelled' ? action.replace(/_reject$/, '_cancel') : action, id as string);
}
async function decided(db: Client, request: KindRequest, action: string, id: string) {
  await enterControl(db);
  await audit(db, request.decidedBy, request.tenant, action, request.correlation, id);
  emit(channels.all(request.tenant), 'attendance');
  await enterTenant(db, request.tenant);
}

// ---------- Overtime ----------

// Asks for approval of a finished day's overtime: the person themself, or HR for them. Clocking out asks on its own
// (askOvertime); this covers days changed later, such as by a correction.
export async function requestOvertime(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'timeclock');
  const user = body.userId === undefined ? actor.id : uuid(body.userId);
  if (user !== actor.id && !workspace.permissions.includes('hr_manage')) reject(403, 'forbidden');
  if (!isDate(body.workDate)) return reject(400, 'invalid_date');
  const member = (await members(db, tenant)).find((item) => item.id === user);
  if (!member) return reject(404, 'employee_not_found');
  await enterTenant(db, tenant);
  const held = await askOvertime(db, tenant, actor, user, member.name, body.workDate, correlation);
  if (!held) reject(409, 'no_overtime');
  return held;
}

// Opens an overtime request for one finished day with overtime nobody has approved yet; null when there is none.
async function askOvertime(db: Client, tenant: string, actor: Actor, user: string, name: string, date: string, correlation: string) {
  if (await lockedOn(db, tenant, date)) return null;
  const range = await computeRange(db, tenant, date, date, [user]);
  const day = range.days.get(user)![0]!;
  const approved = range.overtime.get(`${user}:${date}`);
  if (day.open || !day.otWorkedMinutes || (approved && approved.status === 'approved' && approved.minutes >= day.otWorkedMinutes)) return null;
  return submitRequest(db, tenant, actor, {
    entity: 'hr.overtime', recordId: overtimeKey(tenant, user, date), subjectUser: user, label: `${name}, ${date}`,
    data: { userId: user, workDate: date },
    details: { workDate: date, overtime: `${(day.otWorkedMinutes / 60).toFixed(2)} h${day.restDay ? ' (rest day)' : ''}` }
  }, correlation);
}

registerKind({
  entity: 'hr.overtime', module: 'HR', label: 'Overtime', readAction: 'attendance', lock: 'hr_overtime',
  fields: [{ key: 'workDate', label: 'Work date' }, { key: 'overtime', label: 'Overtime' }],
  defaultApprovers,
  // Approves the day's overtime as it stands when decided, so a correction made while it waited is included.
  async apply(db, request) {
    const user = request.data.userId as string, date = request.data.workDate as string;
    await enterTenant(db, request.tenant);
    await assertOpen(db, request.tenant, date);
    const day = (await computeRange(db, request.tenant, date, date, [user])).days.get(user)![0]!;
    if (day.open) reject(409, 'still_on_clock');
    if (!day.otWorkedMinutes) reject(409, 'no_overtime');
    await recordOvertime(db, request, day.otWorkedMinutes, 'approved');
    await decided(db, request, 'hr.ot_approve', user);
  },
  async reject(db, request) {
    if (request.outcome === 'cancelled') return;
    await enterTenant(db, request.tenant);
    await recordOvertime(db, request, 0, 'rejected');
    await decided(db, request, 'hr.ot_reject', request.data.userId as string);
  }
});
async function recordOvertime(db: Client, request: KindRequest, minutes: number, status: 'approved' | 'rejected') {
  await db.query(`INSERT INTO dashboard.hr_overtime_approvals (tenant_id, user_id, work_date, minutes, status, decided_by, note)
    VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (tenant_id, user_id, work_date)
    DO UPDATE SET minutes = excluded.minutes, status = excluded.status, decided_by = excluded.decided_by, decided_at = now(), note = excluded.note`,
    [request.tenant, request.data.userId, request.data.workDate, minutes, status, request.decidedBy, (request.reason ?? '').slice(0, 500)]);
}

// ---------- Leave ----------

export async function requestLeave(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'timeclock');
  const type = body.type;
  if (typeof type !== 'string' || !(leaveTypes as readonly string[]).includes(type)) return reject(400, 'invalid_type');
  if (!isDate(body.starts) || !isDate(body.ends) || body.ends < body.starts) return reject(400, 'invalid_date');
  const days = datesBetween(body.starts, body.ends).length;
  if (days > 30 || body.starts.slice(0, 4) !== body.ends.slice(0, 4)) reject(400, 'invalid_date');
  const reason = note(body.reason);
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  if (body.starts < addDays(today, -30)) reject(400, 'invalid_date');
  await assertOpen(db, tenant, body.starts);
  const { rowCount: overlapping } = await db.query(`SELECT 1 FROM dashboard.hr_leave_requests WHERE tenant_id = $1 AND user_id = $2
    AND status IN ('pending', 'approved') AND starts <= $4::date AND ends >= $3::date`, [tenant, actor.id, body.starts, body.ends]);
  if (overlapping) reject(409, 'leave_overlaps');
  const paid = type !== 'unpaid';
  if (paid) {
    const allowance = Number(config.leaveAllowances[type] ?? 0);
    const used = (await leaveUsed(db, tenant, actor.id, body.starts.slice(0, 4)))[type] ?? 0;
    if (used + days > allowance) reject(409, 'allowance_exceeded');
  }
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.hr_leave_requests (tenant_id, user_id, type, starts, ends, days, paid, reason, requested_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $2) RETURNING id`, [tenant, actor.id, type, body.starts, body.ends, days, paid, reason]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.leave_request', correlation, row.id);
  emit(channels.all(tenant), 'attendance');
  const label = `${leaveLabels[type]} leave, ${days} ${days === 1 ? 'day' : 'days'}`;
  return submitRequest(db, tenant, actor, {
    entity: 'hr.leave', recordId: row.id, label: `${actor.name}, ${label.toLowerCase()}`, data: { leaveId: row.id },
    details: { type: label, dates: body.starts === body.ends ? body.starts : `${body.starts} to ${body.ends}`, paid: paid ? 'Paid' : 'Unpaid', reason }
  }, correlation);
}
const leaveLabels: Record<string, string> = { vacation: 'Vacation', sick: 'Sick', emergency: 'Emergency', unpaid: 'Unpaid' };

registerKind({
  entity: 'hr.leave', module: 'HR', label: 'Leave', readAction: 'attendance', lock: 'hr_leave',
  fields: [{ key: 'type', label: 'Leave' }, { key: 'dates', label: 'Dates' }, { key: 'paid', label: 'Pay' }, { key: 'reason', label: 'Reason' }],
  defaultApprovers,
  // Approval puts leave blocks on the schedule, one per day, linked to the request.
  async apply(db, request) {
    const row = await pendingRow(db, `SELECT user_id AS "userId", starts::text, ends::text, status FROM dashboard.hr_leave_requests
      WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, request.tenant, request.data.leaveId);
    await assertOpen(db, request.tenant, row.starts);
    await db.query(`INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, kind, created_by, leave_id)
      SELECT $1, $2, d::date, '09:00', '17:00', 'leave', $5, $6 FROM generate_series($3::date, $4::date, interval '1 day') d
      WHERE NOT EXISTS (SELECT 1 FROM dashboard.hr_shifts s WHERE s.tenant_id = $1 AND s.user_id = $2 AND s.day = d::date AND s.kind = 'leave')`,
      [request.tenant, row.userId, row.starts, row.ends, request.decidedBy, request.data.leaveId]);
    await db.query(`UPDATE dashboard.hr_leave_requests SET status = 'approved', decided_by = $3, decided_at = now(), decision_note = $4
      WHERE tenant_id = $1 AND id = $2`, [request.tenant, request.data.leaveId, request.decidedBy, (request.reason ?? '').slice(0, 500)]);
    await decided(db, request, 'hr.leave_approve', request.data.leaveId as string);
  },
  async reject(db, request) {
    await closeRow(db, request, 'hr_leave_requests', request.data.leaveId, 'hr.leave_reject');
  }
});

// ---------- HR rules and shift templates ----------

export async function hrRules(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'hr');
  await enterTenant(db, tenant);
  // Shift templates moved to their own pages (server/schedules.ts, /schedule-templates).
  return { canManage: workspace.permissions.includes('hr_manage'), rules: await settings(db, tenant), leaveTypes };
}

const isTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const rate = (value: unknown, max: number) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return reject(400, 'invalid_premium');
  return Math.round(value * 10_000) / 10_000;
};

export async function saveHrRules(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  await enterTenant(db, tenant);
  const next = { ...await settings(db, tenant) };
  if (body.timezone !== undefined) {
    if (typeof body.timezone !== 'string' || body.timezone.length > 64) reject(400, 'invalid_timezone');
    const { rowCount } = await db.query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [body.timezone]);
    if (!rowCount) reject(400, 'invalid_timezone');
    next.timezone = body.timezone as string;
  }
  if (body.graceMinutes !== undefined) {
    if (!Number.isInteger(body.graceMinutes) || (body.graceMinutes as number) < 0 || (body.graceMinutes as number) > 60) reject(400, 'invalid_grace');
    next.graceMinutes = body.graceMinutes as number;
  }
  if (body.otMinimumMinutes !== undefined) {
    if (!Number.isInteger(body.otMinimumMinutes) || (body.otMinimumMinutes as number) < 0 || (body.otMinimumMinutes as number) > 240) reject(400, 'invalid_ot_minimum');
    next.otMinimumMinutes = body.otMinimumMinutes as number;
  }
  for (const key of ['nightStart', 'nightEnd'] as const) {
    if (body[key] !== undefined) { if (!isTime(body[key])) reject(400, 'invalid_night_window'); next[key] = body[key] as string; }
  }
  if (next.nightStart === next.nightEnd) reject(400, 'invalid_night_window');
  if (body.nightRate !== undefined) next.nightRate = rate(body.nightRate, 2);
  if (body.otRate !== undefined) next.otRate = rate(body.otRate, 3);
  if (body.restDayRate !== undefined) next.restDayRate = rate(body.restDayRate, 3);
  if (body.ndOnOt !== undefined) { if (typeof body.ndOnOt !== 'boolean') reject(400, 'invalid_rules'); next.ndOnOt = body.ndOnOt as boolean; }
  if (body.payFrequency !== undefined) {
    if (!frequencies.includes(body.payFrequency as Frequency)) reject(400, 'invalid_frequency');
    next.payFrequency = body.payFrequency as Frequency;
  }
  if (body.periodAnchor !== undefined) { if (!isDate(body.periodAnchor)) reject(400, 'invalid_date'); next.periodAnchor = body.periodAnchor as string; }
  if (body.payMode !== undefined) {
    if (body.payMode !== 'hours' && body.payMode !== 'amounts') reject(400, 'invalid_pay_mode');
    next.payMode = body.payMode as 'hours' | 'amounts';
  }
  if (body.currency !== undefined) {
    if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)) reject(400, 'invalid_currency');
    next.currency = body.currency as string;
  }
  if (body.leaveAllowances !== undefined) {
    const value = body.leaveAllowances;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return reject(400, 'invalid_allowances');
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.every(([type, days]) => type !== 'unpaid' && (leaveTypes as readonly string[]).includes(type) && Number.isInteger(days) && (days as number) >= 0 && (days as number) <= 60)) reject(400, 'invalid_allowances');
    next.leaveAllowances = Object.fromEntries(entries) as Record<string, number>;
  }
  await db.query(`INSERT INTO dashboard.hr_settings (tenant_id, timezone, grace_minutes, night_start, night_end, night_rate, ot_rate, rest_day_rate, nd_on_ot,
      ot_requires_approval, pay_frequency, period_anchor, pay_mode, currency, leave_allowances, updated_by, updated_at, ot_minimum_minutes)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now(), $17)
    ON CONFLICT (tenant_id) DO UPDATE SET timezone = excluded.timezone, grace_minutes = excluded.grace_minutes, night_start = excluded.night_start,
      night_end = excluded.night_end, night_rate = excluded.night_rate, ot_rate = excluded.ot_rate, rest_day_rate = excluded.rest_day_rate,
      nd_on_ot = excluded.nd_on_ot, ot_requires_approval = excluded.ot_requires_approval, pay_frequency = excluded.pay_frequency,
      period_anchor = excluded.period_anchor, pay_mode = excluded.pay_mode, currency = excluded.currency, leave_allowances = excluded.leave_allowances,
      updated_by = excluded.updated_by, updated_at = now(), ot_minimum_minutes = excluded.ot_minimum_minutes`,
    [tenant, next.timezone, next.graceMinutes, next.nightStart, next.nightEnd, next.nightRate, next.otRate, next.restDayRate, next.ndOnOt,
     next.otRequiresApproval, next.payFrequency, next.periodAnchor, next.payMode, next.currency, JSON.stringify(next.leaveAllowances), actor.id, next.otMinimumMinutes]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.rules', correlation);
  return { rules: next };
}

// ---------- Pay rates and pay periods ----------

async function rates(db: Client, tenant: string, onDate: string) {
  const { rows } = await db.query(`SELECT DISTINCT ON (user_id) user_id AS "userId", hourly_rate::float AS rate, effective_from::text AS "effectiveFrom"
    FROM dashboard.hr_pay_rates WHERE tenant_id = $1 AND effective_from <= $2::date ORDER BY user_id, effective_from DESC`, [tenant, onDate]);
  return new Map(rows.map((row) => [row.userId as string, { rate: row.rate as number, effectiveFrom: row.effectiveFrom as string }]));
}

export async function setRate(db: Client, tenant: string, actor: Actor, user: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'payroll_manage');
  if (!(await members(db, tenant)).some((member) => member.id === user)) reject(404, 'employee_not_found');
  const value = body.hourlyRate;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000) return reject(400, 'invalid_pay_rate');
  if (!isDate(body.effectiveFrom)) return reject(400, 'invalid_date');
  await enterTenant(db, tenant);
  await db.query(`INSERT INTO dashboard.hr_pay_rates (tenant_id, user_id, effective_from, hourly_rate, set_by) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (tenant_id, user_id, effective_from) DO UPDATE SET hourly_rate = excluded.hourly_rate, set_by = excluded.set_by, created_at = now()`,
    [tenant, user, body.effectiveFrom, Math.round(value * 100) / 100, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.rate', correlation, user);
  return { userId: user, hourlyRate: Math.round(value * 100) / 100, effectiveFrom: body.effectiveFrom };
}

export async function payPeriods(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'payroll');
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const locked = await lockedPeriods(db, tenant);
  const { open: all, lockable } = unlocked(config, today, locked);
  // The latest six, and the next to lock if it is older than those.
  const open = [...new Set([...(lockable ? [lockable] : []), ...all.slice(-6)])].reverse();
  return {
    canManage: workspace.permissions.includes('payroll_manage'), today, payMode: config.payMode, currency: config.currency, frequency: config.payFrequency,
    periods: [
      ...open.map((period) => ({ key: `${period.starts}~${period.ends}`, ...period, status: 'open', ended: period.ends < today, lockable: period === lockable })),
      ...locked.slice(0, 24).map((period, i) => ({ key: `${period.starts}~${period.ends}`, starts: period.starts, ends: period.ends, status: 'locked', lockedAt: period.lockedAt, ended: true, reopenable: i === 0 }))
    ]
  };
}

type Sheet = { userId: string; name: string; slug: string | null; role: string; totals: Totals; amounts: Amounts | null; hourlyRate: number | null };

// The people a period pays: active members who are not viewers, and anyone with time or leave in it.
async function liveSheets(db: Client, tenant: string, list: Member[], from: string, to: string, config: Settings): Promise<Sheet[]> {
  const { rows: busy } = await db.query(`SELECT DISTINCT user_id FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND work_date BETWEEN $2::date AND $3::date
    UNION SELECT DISTINCT user_id FROM dashboard.hr_shifts WHERE tenant_id = $1 AND day BETWEEN $2::date AND $3::date`, [tenant, from, to]);
  const people = list.filter((member) => (member.active && member.role !== 'viewer') || busy.some((row) => row.user_id === member.id));
  const range = await computeRange(db, tenant, from, to, people.map((member) => member.id), config);
  const pay = await rates(db, tenant, to);
  return people.map((member) => {
    const totals = sumDays(range.days.get(member.id) ?? []);
    const hourly = pay.get(member.id)?.rate ?? null;
    return { userId: member.id, name: member.name, slug: member.slug, role: member.role, totals, hourlyRate: hourly,
      amounts: config.payMode === 'amounts' && hourly !== null ? amounts(totals, hourly, config) : null };
  });
}

const periodKey = (segment: string) => {
  const [starts, ends] = segment.split('~');
  if (!isDate(starts) || !isDate(ends) || ends < starts || datesBetween(starts, ends).length > 31) return reject(400, 'invalid_period');
  return { starts, ends };
};

export async function payPeriod(db: Client, tenant: string, actor: Actor, segment: string) {
  const workspace = await context(db, tenant, actor.id, 'payroll');
  const { starts, ends } = periodKey(segment);
  const list = await members(db, tenant);
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const { rows: [lock] } = await db.query(`SELECT id, pay_mode AS "payMode", currency, locked_at AS "lockedAt", locked_by AS "lockedBy"
    FROM dashboard.hr_pay_periods WHERE tenant_id = $1 AND starts = $2 AND ends = $3`, [tenant, starts, ends]);
  let sheets: Sheet[];
  if (lock) {
    const { rows } = await db.query(`SELECT user_id AS "userId", totals, amounts, hourly_rate::float AS "hourlyRate" FROM dashboard.hr_timesheets
      WHERE tenant_id = $1 AND period_id = $2`, [tenant, lock.id]);
    sheets = rows.map((row) => {
      const member = list.find((item) => item.id === row.userId);
      return { ...row, name: member?.name ?? 'Former member', slug: member?.slug ?? null, role: member?.role ?? '' } as Sheet;
    }).sort((a, b) => a.name.localeCompare(b.name));
  } else {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.hr_pay_periods WHERE tenant_id = $1 AND starts <= $3::date AND ends >= $2::date', [tenant, starts, ends]);
    if (rowCount) reject(409, 'period_locked');
    sheets = await liveSheets(db, tenant, list, starts, ends, config);
  }
  const { rows: [pending] } = await db.query(`SELECT
      (SELECT count(*)::int FROM dashboard.hr_dtr_corrections WHERE tenant_id = $1 AND status = 'pending' AND work_date BETWEEN $2::date AND $3::date) AS corrections,
      (SELECT count(*)::int FROM dashboard.hr_leave_requests WHERE tenant_id = $1 AND status = 'pending' AND starts <= $3::date AND ends >= $2::date) AS leave`,
    [tenant, starts, ends]);
  const total = (key: keyof Totals) => sheets.reduce((sum, sheet) => sum + sheet.totals[key], 0);
  return {
    key: `${starts}~${ends}`, starts, ends, status: lock ? 'locked' : 'open', lockedAt: lock?.lockedAt ?? null,
    canManage: workspace.permissions.includes('payroll_manage'),
    payMode: lock?.payMode ?? config.payMode, currency: lock?.currency ?? config.currency,
    rules: lock ? null : { nightStart: config.nightStart, nightEnd: config.nightEnd, nightRate: config.nightRate, otRate: config.otRate, restDayRate: config.restDayRate, ndOnOt: config.ndOnOt },
    pending: { ...pending, overtimeMinutes: total('otPendingMinutes') },
    sheets,
    summary: {
      regularMinutes: total('regularMinutes'), otMinutes: total('otMinutes'), restDayMinutes: total('restDayMinutes'),
      ndMinutes: total('ndMinutes') + total('ndOtMinutes') + total('ndRestDayMinutes'), lateMinutes: total('lateMinutes'), absentDays: total('absentDays'),
      amount: sheets.some((sheet) => sheet.amounts) ? Math.round(sheets.reduce((sum, sheet) => sum + (sheet.amounts?.total ?? 0), 0) * 100) / 100 : null
    }
  };
}

// Locks the earliest open period that has ended: its timesheets are written once and no longer change. Pending
// corrections or leave inside it must be decided first; overtime nobody approved is simply not paid.
export async function lockPeriod(db: Client, tenant: string, actor: Actor, segment: string, correlation: string) {
  await context(db, tenant, actor.id, 'payroll_manage');
  const { starts, ends } = periodKey(segment);
  const list = await members(db, tenant);
  await enterTenant(db, tenant);
  // One lock at a time per workspace.
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['hr_pay_periods:' + tenant]);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const locked = await lockedPeriods(db, tenant);
  if (ends >= today) reject(409, 'period_not_ended');
  const { lockable } = unlocked(config, today, locked);
  if (!lockable || lockable.starts !== starts || lockable.ends !== ends) reject(409, 'lock_in_order');
  const { rows: [pending] } = await db.query(`SELECT
      (SELECT count(*) FROM dashboard.hr_dtr_corrections WHERE tenant_id = $1 AND status = 'pending' AND work_date BETWEEN $2::date AND $3::date)
      + (SELECT count(*) FROM dashboard.hr_leave_requests WHERE tenant_id = $1 AND status = 'pending' AND starts <= $3::date AND ends >= $2::date) AS n`,
    [tenant, starts, ends]);
  if (Number(pending.n)) reject(409, 'pending_requests');
  const { rowCount: open } = await db.query('SELECT 1 FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND ended_at IS NULL AND work_date BETWEEN $2::date AND $3::date', [tenant, starts, ends]);
  if (open) reject(409, 'entries_open');
  const sheets = await liveSheets(db, tenant, list, starts, ends, config);
  const { rows: [period] } = await db.query(`INSERT INTO dashboard.hr_pay_periods (tenant_id, starts, ends, pay_mode, currency, locked_by)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [tenant, starts, ends, config.payMode, config.currency, actor.id]);
  for (const sheet of sheets) {
    await db.query(`INSERT INTO dashboard.hr_timesheets (tenant_id, period_id, user_id, totals, amounts, hourly_rate) VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenant, period.id, sheet.userId, JSON.stringify(sheet.totals), sheet.amounts ? JSON.stringify(sheet.amounts) : null, sheet.hourlyRate]);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.period_lock', correlation, period.id);
  return { id: period.id as string, starts, ends, sheets: sheets.length };
}

// Reopens the most recent locked period: its snapshots are deleted and its days can change again.
export async function reopenPeriod(db: Client, tenant: string, actor: Actor, segment: string, correlation: string) {
  await context(db, tenant, actor.id, 'payroll_manage');
  const { starts, ends } = periodKey(segment);
  await enterTenant(db, tenant);
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['hr_pay_periods:' + tenant]);
  const [latest] = await lockedPeriods(db, tenant);
  if (!latest) return reject(404, 'period_not_found');
  if (latest.starts !== starts || latest.ends !== ends) {
    // Only the latest locked period reopens, so open periods always follow the locked ones.
    if (await lockedOn(db, tenant, starts)) reject(409, 'reopen_in_order');
    reject(404, 'period_not_found');
  }
  await db.query('DELETE FROM dashboard.hr_pay_periods WHERE tenant_id = $1 AND id = $2', [tenant, latest.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.period_reopen', correlation, latest.id);
  return { starts, ends, status: 'open' };
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value);
  // Spreadsheet formulas are neutralised, quotes doubled.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const hours = (minutes: number) => (minutes / 60).toFixed(2);

export async function exportPeriod(db: Client, tenant: string, actor: Actor, segment: string, correlation: string) {
  const period = await payPeriod(db, tenant, actor, segment);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.period_export', correlation);
  const money = period.payMode === 'amounts';
  const head = ['Employee', 'Role', 'Days worked', 'Absent days', 'Regular hours', 'Late minutes', 'Undertime minutes', 'Overbreak minutes', 'Overtime hours',
    'Rest-day hours', 'Night hours', 'Night overtime hours', 'Night rest-day hours', 'Paid leave hours', 'Unpaid leave hours', 'Overtime pending hours',
    ...(money ? ['Hourly rate', 'Regular pay', 'Overtime pay', 'Rest-day pay', 'Night differential', 'Paid leave', `Total (${period.currency})`] : [])];
  const lines = period.sheets.map((sheet) => [sheet.name, sheet.role, sheet.totals.days, sheet.totals.absentDays, hours(sheet.totals.regularMinutes),
    sheet.totals.lateMinutes, sheet.totals.undertimeMinutes, sheet.totals.overbreakMinutes, hours(sheet.totals.otMinutes), hours(sheet.totals.restDayMinutes),
    hours(sheet.totals.ndMinutes), hours(sheet.totals.ndOtMinutes), hours(sheet.totals.ndRestDayMinutes), hours(sheet.totals.paidLeaveMinutes),
    hours(sheet.totals.unpaidLeaveMinutes), hours(sheet.totals.otPendingMinutes),
    ...(money ? [sheet.hourlyRate, ...(sheet.amounts ? [sheet.amounts.regular, sheet.amounts.overtime, sheet.amounts.restDay, sheet.amounts.nightDifferential, sheet.amounts.paidLeave, sheet.amounts.total] : ['', '', '', '', '', ''])] : [])]);
  return [head, ...lines].map((line) => line.map(csvCell).join(',')).join('\n') + '\n';
}

// Routes /api/tenants/:id/(time-clock|time-clock/now|attendance|dtr|dtr-corrections|overtime|leave|hr-rules|pay-rates|pay-periods).
// Decisions on leave, corrections and overtime go through approvals/:id/decide and approvals/:id/cancel.
// Returns undefined when nothing matches, so the caller answers 404.
export async function attendanceRoute(db: Client, tenant: string, actor: Actor, method: string, module: string, child: string | undefined,
  suffix: string | undefined, body: Record<string, unknown>, correlation: string) {
  if (module === 'time-clock' && child === 'now' && !suffix && method === 'GET') return timeClockNow(db, tenant, actor);
  if (module === 'time-clock' && !child) {
    if (method === 'GET') return timeClock(db, tenant, actor);
    if (method === 'POST') return clock(db, tenant, actor, body, correlation);
  }
  if (module === 'attendance' && method === 'GET' && child && !suffix) return board(db, tenant, actor, child);
  if (module === 'dtr' && method === 'GET' && child && suffix) return dtr(db, tenant, actor, uuid(child), suffix);
  if (module === 'dtr-corrections' && method === 'POST' && !child) return requestCorrection(db, tenant, actor, body, correlation);
  if (module === 'overtime' && method === 'POST' && !child) return requestOvertime(db, tenant, actor, body, correlation);
  if (module === 'leave' && method === 'POST' && !child) return requestLeave(db, tenant, actor, body, correlation);
  if (module === 'hr-rules' && !child) {
    if (method === 'GET') return hrRules(db, tenant, actor);
    if (method === 'PUT') return saveHrRules(db, tenant, actor, body, correlation);
  }
  if (module === 'pay-rates' && method === 'PUT' && child) return setRate(db, tenant, actor, uuid(child), body, correlation);
  if (module === 'pay-periods') {
    if (method === 'GET' && !child) return payPeriods(db, tenant, actor);
    if (method === 'GET' && child && !suffix) return payPeriod(db, tenant, actor, child);
    if (method === 'GET' && child && suffix === 'export') return exportPeriod(db, tenant, actor, child, correlation);
    if (method === 'POST' && child && suffix === 'lock') return lockPeriod(db, tenant, actor, child, correlation);
    if (method === 'POST' && child && suffix === 'reopen') return reopenPeriod(db, tenant, actor, child, correlation);
  }
  return undefined;
}
