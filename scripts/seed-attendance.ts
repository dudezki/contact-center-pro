// Attendance demo data for Northstar (docs/28-attendance-payroll.md): HR rules, shift templates, the last two weeks of
// shifts and clocked time with some lateness, undertime, overbreaks and overtime, a few requests waiting for a
// decision, hourly rates, and the previous pay period locked. Safe on every deploy (scripts/vercel-db.ts): settings,
// templates, rates and requests are added once, shifts only for a week that has none, clocked time only for shifts
// after a person's latest clocked day (so a seeded absence stays one), and only shifts that have already ended, so
// nobody is left clocked in.
import type pg from 'pg';
import { assigned, breakFor, patterns } from './seed-hr.ts';
import { addDays, amounts, openPeriods, periodFor, sumDays } from '../server/attendance-rules.ts';
import { computeRange, overtimeKey, settings, type Settings } from '../server/attendance.ts';
import { weekStart } from '../server/hr.ts';
import type { Client } from '../server/db.ts';

const templates: [name: string, starts: string, ends: string, breakMinutes: number][] = [
  ['Early', '06:00', '15:00', 60], ['Mid', '10:00', '19:00', 60], ['Late', '14:00', '23:00', 60],
  ['Night', '22:00', '07:00', 60], ['Office', '09:00', '18:00', 60], ['Half day', '09:00', '13:00', 0]
];
// Department codes and work days (ISO, 1 = Monday) of the templates above, matching the roster patterns in seed-hr.ts.
const templateCodes: Record<string, [dept: string, weekdays: number[]]> = {
  Early: ['OPS', [1, 2, 3, 4, 5]], Mid: ['OPS', [1, 2, 4, 5]], Late: ['OPS', [2, 3, 4, 5]], Night: ['OPS', [1, 2, 3, 4, 7]],
  Office: ['HR', [1, 2, 3, 4, 5]], 'Half day': ['HR', [6]]
};
// Who works which template from next Monday (the current and past weeks keep their placed shifts), and from today for
// the office staff with no roster, so the My time chip has a schedule to show.
const fromNextWeek: Record<string, string> = { 'ns-agent': 'Early', 'maya.reyes': 'Night', 'ana.cruz': 'Late', 'ns-manager': 'Office', 'ns-quality': 'Office', 'ns-hr': 'Office' };
// ns-finance stays unscheduled: tests/hr.test.ts counts their hours as rest-day work.
const fromToday: Record<string, string> = { 'ns-admin': 'Office' };
// Hourly rates in PHP by sign-in name; everyone else gets the agent rate.
const rateFor: Record<string, number> = { 'ns-admin': 420, 'ns-manager': 260, 'ns-quality': 175, 'ns-hr': 165, 'ns-finance': 180, 'maya.reyes': 120, 'leo.tan': 105 };
const agentRate = 95;
// What happens on a person's nth most recent past shift (0 = the latest); everything else is an ordinary day.
type Twist = { late?: number; undertime?: number; overbreak?: number; overtime?: number; overtimeDecision?: 'approved' | 'pending'; absent?: boolean; correction?: string };
const twists: Record<string, Record<number, Twist>> = {
  'ns-agent': { 1: { late: 12, correction: 'The badge reader at the door was down; I was at my desk on time.' }, 3: { late: 4 }, 5: { undertime: 45 } },
  'maya.reyes': { 1: { overtime: 60, overtimeDecision: 'pending' }, 2: { late: 7 }, 4: { overtime: 90, overtimeDecision: 'approved' } },
  'ana.cruz': { 2: { absent: true }, 4: { overbreak: 20 } },
  'ns-manager': { 1: { overbreak: 25 }, 4: { overtime: 45, overtimeDecision: 'approved' } }
};
const minute = 60_000;

export async function seedAttendance(client: pg.Client | pg.PoolClient) {
  // The read helpers are typed for pool clients; the seed's plain client answers the same queries.
  const db = client as Client;
  const { rows: [table] } = await db.query("SELECT to_regclass('dashboard.hr_time_entries') IS NOT NULL AS ready");
  if (!table.ready) return { entries: 0 };
  const { rows: [tenant] } = await db.query("SELECT id FROM dashboard.tenants WHERE slug = 'northstar'");
  if (!tenant) return { entries: 0 };
  const ns = tenant.id as string;
  const { rows: [owner] } = await db.query(`SELECT m.user_id AS id FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND u.subject IN ('ns-hr', 'ns-admin') ORDER BY u.subject = 'ns-hr' DESC LIMIT 1`, [ns]);
  if (!owner) return { entries: 0 };
  const hr = owner.id as string;

  await db.query(`INSERT INTO dashboard.hr_settings (tenant_id, pay_mode, currency) VALUES ($1, 'amounts', 'PHP') ON CONFLICT DO NOTHING`, [ns]);
  for (const [name, starts, ends, breakMinutes] of templates) {
    await db.query(`INSERT INTO dashboard.hr_shift_templates (tenant_id, name, starts, ends, break_minutes) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [ns, name, starts, ends, breakMinutes]);
  }
  const config: Settings = await settings(db, ns);
  const { rows: [{ today }] } = await db.query('SELECT (now() AT TIME ZONE $1)::date::text AS today', [config.timezone]);
  const { rows: members } = await db.query(`SELECT m.user_id AS id, u.subject FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND m.active`, [ns]);
  const ids = new Map(members.map((row) => [row.subject as string, row.id as string]));

  // Rates from the start of the year, for anyone without one.
  for (const [subject, id] of ids) {
    await db.query(`INSERT INTO dashboard.hr_pay_rates (tenant_id, user_id, effective_from, hourly_rate, set_by)
      SELECT $1, $2, '2026-01-01', $3, $4 WHERE NOT EXISTS (SELECT 1 FROM dashboard.hr_pay_rates WHERE tenant_id = $1 AND user_id = $2)`,
      [ns, id, rateFor[subject] ?? agentRate, hr]);
  }

  // The two weeks before this one get the same patterns as the schedule (scripts/seed-hr.ts), when they are empty.
  const monday = weekStart(today);
  for (const offset of [-14, -7]) {
    const week = addDays(monday, offset);
    const { rowCount } = await db.query("SELECT 1 FROM dashboard.hr_shifts WHERE tenant_id = $1 AND day BETWEEN $2::date AND $2::date + 6 AND kind <> 'leave' LIMIT 1", [ns, week]);
    if (rowCount) continue;
    for (const [subject, pattern] of Object.entries(assigned)) {
      const id = ids.get(subject);
      if (!id) continue;
      for (const [day, slot] of patterns[pattern]!.entries()) {
        if (!slot) continue;
        await db.query(`INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, kind, break_minutes) VALUES ($1, $2, $3::date + $4::int, $5, $6, 'shift', $7)`,
          [ns, id, week, day, slot[0], slot[1], breakFor(slot)]);
      }
    }
  }
  // Shifts from before migration 048 had no break recorded.
  await db.query(`UPDATE dashboard.hr_shifts SET break_minutes = 60 WHERE tenant_id = $1 AND kind = 'shift' AND break_minutes = 0 AND created_by IS NULL
    AND extract(epoch FROM ends - starts + CASE WHEN ends <= starts THEN interval '24 hours' ELSE interval '0' END) >= 21600`, [ns]);

  // Leo's leave this week becomes an approved request, so the schedule's leave blocks have a reason behind them.
  const leo = ids.get('leo.tan');
  if (leo) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.hr_leave_requests WHERE tenant_id = $1 AND user_id = $2', [ns, leo]);
    const { rows: blocks } = await db.query(`SELECT min(day)::text AS starts, max(day)::text AS ends, count(*)::int AS days FROM dashboard.hr_shifts
      WHERE tenant_id = $1 AND user_id = $2 AND kind = 'leave' AND leave_id IS NULL AND day BETWEEN $3::date AND $3::date + 6`, [ns, leo, monday]);
    if (!rowCount && blocks[0]?.starts) {
      const { rows: [leave] } = await db.query(`INSERT INTO dashboard.hr_leave_requests (tenant_id, user_id, type, starts, ends, days, paid, reason, status, requested_by, decided_by, decided_at)
        VALUES ($1, $2, 'vacation', $3, $4, $5, true, 'Family trip to Cebu.', 'approved', $2, $6, now() - interval '10 days') RETURNING id`,
        [ns, leo, blocks[0].starts, blocks[0].ends, Math.min(5, blocks[0].days), hr]);
      await db.query("UPDATE dashboard.hr_shifts SET leave_id = $3 WHERE tenant_id = $1 AND user_id = $2 AND kind = 'leave' AND leave_id IS NULL", [ns, leo, leave.id]);
    }
  }

  // Clocked time for every shift that has ended in the last two weeks and has none yet.
  const { rows: shifts } = await db.query(`SELECT s.id, s.user_id AS "userId", s.day::text AS day, s.break_minutes AS "breakMinutes",
      extract(epoch FROM (s.day + s.starts) AT TIME ZONE $3)::float8 * 1000 AS start,
      extract(epoch FROM (s.day + s.ends + CASE WHEN s.ends <= s.starts THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE $3)::float8 * 1000 AS "end"
    FROM dashboard.hr_shifts s WHERE s.tenant_id = $1 AND s.kind IN ('shift', 'training') AND s.day BETWEEN $2::date - 14 AND $2::date
      AND NOT EXISTS (SELECT 1 FROM dashboard.hr_time_entries e WHERE e.tenant_id = s.tenant_id AND e.user_id = s.user_id AND e.work_date >= s.day)
    ORDER BY s.day DESC, s.starts`, [ns, today, config.timezone]);
  const subjects = new Map([...ids].map(([subject, id]) => [id, subject]));
  const seen = new Map<string, number>();
  const period = periodFor(today, config.payFrequency, config.periodAnchor);
  let entries = 0;
  const waitingOvertime: { user: string; day: string }[] = [];
  for (const shift of shifts) {
    const start = Number(shift.start), end = Number(shift.end);
    if (end > Date.now() - 30 * minute) continue;
    const subject = subjects.get(shift.userId) ?? '';
    const index = seen.get(shift.userId) ?? 0;
    seen.set(shift.userId, index + 1);
    const twist = twists[subject]?.[index] ?? {};
    if (twist.absent) continue;
    // Requests that wait for a decision stay inside the open period, so the previous one can be locked.
    const pendingAllowed = shift.day >= period.starts;
    // Most people arrive a few minutes early and leave a few minutes late; the numbers vary by day, not at random.
    const jitter = (Number(shift.day.slice(8)) * 7 + subject.length * 3) % 6;
    const clockIn = twist.late ? start + twist.late * minute : start - (2 + jitter) * minute;
    const overtime = twist.overtime && (twist.overtimeDecision !== 'pending' || pendingAllowed) ? twist.overtime : 0;
    const clockOut = twist.undertime ? end - twist.undertime * minute : end + (overtime ? overtime : jitter % 4) * minute;
    const { rows: [work] } = await db.query(`INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, ended_at, work_date, shift_id, created_by)
      VALUES ($1, $2, 'work', to_timestamp($3 / 1000.0), to_timestamp($4 / 1000.0), $5, $6, $2) RETURNING id`, [ns, shift.userId, clockIn, clockOut, shift.day, shift.id]);
    entries++;
    if (shift.breakMinutes) {
      const breakStart = start + 4 * 60 * minute;
      await db.query(`INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, ended_at, work_date, shift_id, created_by)
        VALUES ($1, $2, 'break', to_timestamp($3 / 1000.0), to_timestamp($4 / 1000.0), $5, $6, $2)`,
        [ns, shift.userId, breakStart, breakStart + (shift.breakMinutes + (twist.overbreak ?? 0)) * minute, shift.day, shift.id]);
      entries++;
    }
    if (overtime && twist.overtimeDecision === 'approved') {
      await db.query(`INSERT INTO dashboard.hr_overtime_approvals (tenant_id, user_id, work_date, minutes, decided_by, note)
        VALUES ($1, $2, $3, $4, $5, 'Queue spike after the outage.') ON CONFLICT DO NOTHING`, [ns, shift.userId, shift.day, overtime, hr]);
    }
    if (overtime && twist.overtimeDecision === 'pending') waitingOvertime.push({ user: shift.userId, day: shift.day });
    if (twist.correction && pendingAllowed) {
      await db.query(`INSERT INTO dashboard.hr_dtr_corrections (tenant_id, user_id, work_date, entry_id, action, kind, started_at, ended_at, reason, requested_by)
        VALUES ($1, $2, $3, $4, 'change', 'work', to_timestamp($5 / 1000.0), to_timestamp($6 / 1000.0), $7, $2)`,
        [ns, shift.userId, shift.day, work.id, start, clockOut, twist.correction]);
    }
  }

  // Ana asks for two vacation days next week.
  const ana = ids.get('ana.cruz');
  if (ana) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.hr_leave_requests WHERE tenant_id = $1 AND user_id = $2', [ns, ana]);
    const starts = addDays(monday, 10);
    if (!rowCount) {
      await db.query(`INSERT INTO dashboard.hr_leave_requests (tenant_id, user_id, type, starts, ends, days, paid, reason, requested_by)
        VALUES ($1, $2, 'vacation', $3, $4, 2, true, 'Moving to a new apartment.', $2)`, [ns, ana, starts, addDays(starts, 1)]);
    }
  }

  // The waiting requests go to the approvals inbox (docs/27-approvals.md): the correction and Ana's leave from their
  // rows, and the overtime of the days seeded with it, as the person's own request.
  await db.query('SELECT dashboard.open_hr_requests($1)', [ns]);
  for (const { user, day } of waitingOvertime) {
    const minutes = (await computeRange(db, ns, day, day, [user], config)).days.get(user)![0]!.otWorkedMinutes;
    await db.query(`SELECT dashboard.open_hr_request($1::uuid, 'hr.overtime', 'hr_overtime', $5::uuid,
        (SELECT coalesce(p.full_name, 'Employee') FROM dashboard.users u LEFT JOIN dashboard.persons p ON p.id = u.person_id WHERE u.id = $2::uuid) || ', ' || $3::text,
        $2::uuid, $2::uuid, jsonb_build_object('userId', $6::text, 'workDate', $3::text), jsonb_build_object('workDate', $3::text, 'overtime', $4::text))`,
      [ns, user, day, `${(minutes / 60).toFixed(2)} h`, overtimeKey(ns, user, day), user]);
  }

  // The previous pay period, locked with its timesheets, so Pay periods shows a finished one.
  const { rowCount: anyLocked } = await db.query('SELECT 1 FROM dashboard.hr_pay_periods WHERE tenant_id = $1', [ns]);
  if (!anyLocked) {
    const previous = periodFor(addDays(period.starts, -1), config.payFrequency, config.periodAnchor);
    const open = openPeriods(null, previous.ends, config.payFrequency, config.periodAnchor)[0]!;
    const people = [...ids.values()];
    const range = await computeRange(db, ns, open.starts, open.ends, people, config);
    const { rows: rates } = await db.query(`SELECT DISTINCT ON (user_id) user_id AS "userId", hourly_rate::float AS rate FROM dashboard.hr_pay_rates
      WHERE tenant_id = $1 AND effective_from <= $2::date ORDER BY user_id, effective_from DESC`, [ns, open.ends]);
    const { rows: [locked] } = await db.query(`INSERT INTO dashboard.hr_pay_periods (tenant_id, starts, ends, pay_mode, currency, locked_by, locked_at)
      VALUES ($1, $2, $3, $4, $5, $6, ($3::date + 2)::timestamp AT TIME ZONE $7) RETURNING id`,
      [ns, open.starts, open.ends, config.payMode, config.currency, hr, config.timezone]);
    for (const id of people) {
      const totals = sumDays(range.days.get(id) ?? []);
      const rate = rates.find((row) => row.userId === id)?.rate ?? null;
      await db.query(`INSERT INTO dashboard.hr_timesheets (tenant_id, period_id, user_id, totals, amounts, hourly_rate) VALUES ($1, $2, $3, $4, $5, $6)`,
        [ns, locked.id, id, JSON.stringify(totals), config.payMode === 'amounts' && rate !== null ? JSON.stringify(amounts(totals, rate, config)) : null, rate]);
    }
  }
  await seedSchedules(db, ns, hr, today, ids);
  return { entries };
}

// Schedule templates (migration 051): codes for the seeded templates, assignments and one day override, added once.
async function seedSchedules(db: Client, ns: string, hr: string, today: string, ids: Map<string, string>) {
  const { rows: [table] } = await db.query("SELECT to_regclass('dashboard.hr_schedule_assignments') IS NOT NULL AS ready");
  if (!table.ready) return;
  for (const [name, [dept, weekdays]] of Object.entries(templateCodes)) {
    await db.query("UPDATE dashboard.hr_shift_templates SET dept_code = $3, weekdays = $4 WHERE tenant_id = $1 AND name = $2 AND dept_code = 'GEN'", [ns, name, dept, weekdays]);
  }
  const { rowCount } = await db.query('SELECT 1 FROM dashboard.hr_schedule_assignments WHERE tenant_id = $1 LIMIT 1', [ns]);
  if (rowCount) return;
  const { rows } = await db.query('SELECT id, name FROM dashboard.hr_shift_templates WHERE tenant_id = $1', [ns]);
  const template = (name: string) => rows.find((row) => row.name === name)?.id as string | undefined;
  const nextMonday = addDays(weekStart(today), 7);
  for (const [plan, from] of [[fromNextWeek, nextMonday], [fromToday, today]] as const) {
    for (const [subject, name] of Object.entries(plan)) {
      const user = ids.get(subject), id = template(name);
      if (!user || !id) continue;
      await db.query(`INSERT INTO dashboard.hr_schedule_assignments (tenant_id, template_id, user_id, starts_on, created_by) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT DO NOTHING`, [ns, id, user, from, hr]);
      await db.query(`INSERT INTO dashboard.hr_schedule_template_events (tenant_id, template_id, actor_id, summary) VALUES ($1, $2, $3, $4)`,
        [ns, id, hr, `Assigned from ${from}`]);
    }
  }
  const person = ids.get('ns-hr');
  if (person) {
    await db.query(`INSERT INTO dashboard.hr_schedule_overrides (tenant_id, user_id, day, kind, starts, ends, break_minutes, reason, created_by)
      VALUES ($1, $2, $3, 'custom', '10:00', '19:00', 60, 'Covering the late queue', $4) ON CONFLICT DO NOTHING`, [ns, person, addDays(nextMonday, 3), hr]);
  }
}
