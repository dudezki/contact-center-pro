// Schedule templates (docs/28-attendance-payroll.md, "Schedule templates"): shift patterns with their own late and
// absent policy, assigned to people or teams from a date, with single-day overrides. Nothing here writes a person's
// days one by one: dashboard.hr_schedule (migration 051) works each day out when attendance reads it.
//
// Who may do what: 'hr' reads the templates and their profiles, 'hr_manage' changes them. Row security keeps
// workspaces apart; these checks decide everything else.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { emit } from './outbox.ts';
import { channels } from './realtime.ts';
import { computeRange, localToday, lockedPeriods, members, settings, type Member } from './attendance.ts';
import { addDays, isDate } from './attendance-rules.ts';

const isTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const minutesOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const span = (starts: string, ends: string) => (minutesOf(ends) - minutesOf(starts) + 1440) % 1440 || 1440;
const int = (value: unknown, min: number, max: number, code: string) => {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) return reject(400, code);
  return value as number;
};
// "4 h", "90 min": how a policy duration reads in the change history.
const duration = (minutes: number) => minutes % 60 === 0 ? `${minutes / 60} h` : minutes > 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
const dayNames = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const weekdayLabel = (days: number[]) => {
  const sorted = [...days].sort((a, b) => a - b);
  const run = sorted.length > 2 && sorted.every((day, i) => i === 0 || day === sorted[i - 1]! + 1);
  return run ? `${dayNames[sorted[0]!]}–${dayNames[sorted.at(-1)!]}` : sorted.map((day) => dayNames[day]).join(', ');
};
const hoursLabel = (starts: string, ends: string) => `${starts}–${ends}${ends <= starts ? ' +1' : ''}`;

type Template = {
  id: string; seq: number; code: string; name: string; deptCode: string; variant: number; starts: string; ends: string;
  weekdays: number[]; breakMinutes: number; graceMinutes: number; absentAfterMinutes: number; active: boolean;
  createdAt: Date; createdBy: string | null; updatedAt: Date; updatedBy: string | null;
};
const columns = `id, seq, code, name, dept_code AS "deptCode", variant, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends,
  weekdays::int[] AS weekdays, break_minutes AS "breakMinutes", grace_minutes AS "graceMinutes", absent_after_minutes AS "absentAfterMinutes", active,
  created_at AS "createdAt", created_by AS "createdBy", updated_at AS "updatedAt", updated_by AS "updatedBy"`;
const shape = (row: Template) => ({
  id: row.id, seq: row.seq, code: row.code, slug: row.code.toLowerCase(), name: row.name, deptCode: row.deptCode, variant: row.variant,
  starts: row.starts, ends: row.ends, overnight: row.ends <= row.starts, hours: hoursLabel(row.starts, row.ends),
  weekdays: row.weekdays, days: weekdayLabel(row.weekdays), breakMinutes: row.breakMinutes, graceMinutes: row.graceMinutes,
  absentAfterMinutes: row.absentAfterMinutes, active: row.active
});

// Who works each template on `date`: the person's own latest assignment from that date back, else their teams'
// latest. Same order as dashboard.hr_schedule. Runs as the tenant role.
async function resolved(db: Client, tenant: string, date: string) {
  const { rows } = await db.query(`SELECT m.user_id AS "userId", coalesce(own.template_id, team.template_id) AS "templateId",
      CASE WHEN own.id IS NOT NULL THEN NULL ELSE team.team_id END AS "teamId", coalesce(own.starts_on, team.starts_on)::text AS since
    FROM dashboard.memberships m
    LEFT JOIN LATERAL (SELECT a.id, a.template_id, a.starts_on FROM dashboard.hr_schedule_assignments a
      WHERE a.tenant_id = m.tenant_id AND a.user_id = m.user_id AND a.starts_on <= $2::date ORDER BY a.starts_on DESC LIMIT 1) own ON true
    LEFT JOIN LATERAL (SELECT a.template_id, a.team_id, a.starts_on FROM dashboard.hr_schedule_assignments a
      JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (a.tenant_id, a.team_id)
      WHERE a.tenant_id = m.tenant_id AND tm.user_id = m.user_id AND a.starts_on <= $2::date ORDER BY a.starts_on DESC, a.created_at DESC LIMIT 1) team ON true
    WHERE m.tenant_id = $1 AND m.active AND m.role <> 'viewer' AND coalesce(own.id, team.team_id) IS NOT NULL`, [tenant, date]);
  return rows as { userId: string; templateId: string | null; teamId: string | null; since: string }[];
}
async function teams(db: Client, tenant: string) {
  const { rows } = await db.query('SELECT id, name FROM dashboard.teams WHERE tenant_id = $1 ORDER BY name', [tenant]);
  return rows as { id: string; name: string }[];
}
async function event(db: Client, tenant: string, template: string, actor: string, summary: string) {
  await db.query('INSERT INTO dashboard.hr_schedule_template_events (tenant_id, template_id, actor_id, summary) VALUES ($1, $2, $3, $4)',
    [tenant, template, actor, summary.slice(0, 300)]);
}
const changed = (tenant: string) => emit(channels.all(tenant), 'attendance');

// ---------- Reads ----------

export async function listTemplates(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'hr');
  const people = await members(db, tenant);
  const name = (id: string | null) => people.find((member) => member.id === id)?.name ?? null;
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const { rows } = await db.query(`SELECT ${columns} FROM dashboard.hr_shift_templates WHERE tenant_id = $1 ORDER BY active DESC, seq`, [tenant]);
  const now = await resolved(db, tenant, today);
  const teamList = await teams(db, tenant);
  const { rows: assignments } = await db.query(`SELECT a.id, a.template_id AS "templateId", a.user_id AS "userId", a.team_id AS "teamId", a.starts_on::text AS "startsOn",
      a.created_at AS "createdAt" FROM dashboard.hr_schedule_assignments a WHERE a.tenant_id = $1 ORDER BY a.starts_on DESC, a.created_at DESC LIMIT 200`, [tenant]);
  const { rows: overrides } = await db.query(`SELECT o.id, o.user_id AS "userId", o.day::text AS day, o.kind, o.template_id AS "templateId",
      to_char(o.starts, 'HH24:MI') AS starts, to_char(o.ends, 'HH24:MI') AS ends, o.reason
    FROM dashboard.hr_schedule_overrides o WHERE o.tenant_id = $1 AND o.day >= $2::date - 7 ORDER BY o.day, o.created_at LIMIT 200`, [tenant, today]);
  const templates = (rows as Template[]).map((row) => ({
    ...shape(row),
    people: now.filter((item) => item.templateId === row.id).length,
    teams: [...new Set(now.filter((item) => item.templateId === row.id && item.teamId).map((item) => item.teamId))].length
  }));
  const label = (id: string | null) => { const t = (rows as Template[]).find((row) => row.id === id); return t ? { id: t.id, code: t.code, slug: t.code.toLowerCase(), name: t.name } : null; };
  return {
    canManage: workspace.permissions.includes('hr_manage'), today, templates,
    departments: [...new Set((rows as Template[]).map((row) => row.deptCode))].sort(),
    teams: teamList,
    people: people.filter((member) => member.active && member.role !== 'viewer').map((member) => ({ id: member.id, name: member.name, slug: member.slug })),
    assignments: assignments.map((row) => ({
      id: row.id, startsOn: row.startsOn, template: label(row.templateId), upcoming: row.startsOn > today,
      subject: row.userId ? { kind: 'person', id: row.userId, name: name(row.userId) ?? 'Former member' }
        : { kind: 'team', id: row.teamId, name: teamList.find((team) => team.id === row.teamId)?.name ?? 'Removed team' }
    })),
    overrides: overrides.map((row) => ({
      id: row.id, day: row.day, kind: row.kind, reason: row.reason, person: { id: row.userId, name: name(row.userId) ?? 'Former member' },
      template: label(row.templateId), hours: row.kind === 'custom' ? hoursLabel(row.starts, row.ends) : null
    }))
  };
}

// One template's profile by its slug (the code in lower case). An older link still finds the template by its
// sequence number after the code changed with the hours.
export async function templateProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'hr');
  const people = await members(db, tenant);
  const who = (id: string | null) => people.find((member) => member.id === id) ?? null;
  await enterTenant(db, tenant);
  const seq = /^(\d{1,4})-/.exec(slug)?.[1];
  const { rows: [row] } = await db.query(`SELECT ${columns} FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND (lower(code) = lower($2) OR seq = $3::int)
    ORDER BY lower(code) = lower($2) DESC LIMIT 1`, [tenant, slug.slice(0, 40), seq ? Number(seq) : -1]);
  if (!row) return reject(404, 'template_not_found');
  const template = row as Template;
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const teamList = await teams(db, tenant);
  const now = (await resolved(db, tenant, today)).filter((item) => item.templateId === template.id);
  const ids = now.map((item) => item.userId).slice(0, 200);
  const { rows: upcoming } = await db.query(`SELECT id, user_id AS "userId", team_id AS "teamId", starts_on::text AS "startsOn"
    FROM dashboard.hr_schedule_assignments WHERE tenant_id = $1 AND template_id = $2 AND starts_on > $3::date ORDER BY starts_on`, [tenant, template.id, today]);
  const { rows: overrides } = await db.query(`SELECT o.id, o.user_id AS "userId", o.day::text AS day, o.kind, o.template_id AS "templateId",
      to_char(o.starts, 'HH24:MI') AS starts, to_char(o.ends, 'HH24:MI') AS ends, o.reason, t.code AS "templateCode"
    FROM dashboard.hr_schedule_overrides o LEFT JOIN dashboard.hr_shift_templates t ON (t.tenant_id, t.id) = (o.tenant_id, o.template_id)
    WHERE o.tenant_id = $1 AND o.day >= $2::date - 30 AND (o.template_id = $3 OR o.user_id = ANY($4::uuid[])) ORDER BY o.day DESC LIMIT 60`,
    [tenant, today, template.id, ids]);
  const { rows: variants } = await db.query(`SELECT code, name, active FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND id <> $2
    AND dept_code = $3 AND starts = $4::time AND ends = $5::time ORDER BY seq`, [tenant, template.id, template.deptCode, template.starts, template.ends]);
  const { rows: events } = await db.query(`SELECT actor_id AS "actorId", summary, created_at AS at FROM dashboard.hr_schedule_template_events
    WHERE tenant_id = $1 AND template_id = $2 ORDER BY created_at DESC LIMIT 20`, [tenant, template.id]);
  // Today's status of the people on it, and the last 30 days of the days this template scheduled.
  const todays = ids.length ? await computeRange(db, tenant, today, today, ids, config) : null;
  const { rows: breaks } = await db.query("SELECT user_id FROM dashboard.hr_time_entries WHERE tenant_id = $1 AND kind = 'break' AND ended_at IS NULL AND user_id = ANY($2::uuid[])", [tenant, ids]);
  const past = ids.length ? await computeRange(db, tenant, addDays(today, -30), addDays(today, -1), ids, config) : null;
  const stats = { days: 0, onTime: 0, late: 0, absent: 0 };
  for (const user of ids) for (const day of past?.days.get(user) ?? []) {
    if (!past!.shifts.some((shift) => shift.userId === user && shift.day === day.date && shift.templateId === template.id && shift.kind !== 'leave')) continue;
    if (day.status === 'leave' || day.status === 'rest') continue;
    stats.days++;
    if (day.status === 'absent') stats.absent++;
    else if (day.lateMinutes) stats.late++;
    else if (day.workedMinutes) stats.onTime++;
  }
  const state = (user: string) => {
    const day = todays?.days.get(user)?.[0];
    if (!day) return 'off';
    if (day.open) return breaks.some((item) => item.user_id === user) ? 'break' : 'in';
    return day.status === 'absent' ? 'absent' : day.overdue ? 'late' : day.status === 'leave' ? 'leave' : day.status === 'rest' ? 'rest' : 'off';
  };
  const person = (id: string) => { const member = who(id); return { id, name: member?.name ?? 'Former member', slug: member?.slug ?? null }; };
  const teamName = (id: string | null) => teamList.find((team) => team.id === id)?.name ?? null;
  const ref = (id: string | null) => { const member = who(id); return member ? member.name : null; };
  return {
    canManage: workspace.permissions.includes('hr_manage'), today,
    template: { ...shape(template), createdAt: template.createdAt, createdBy: ref(template.createdBy), updatedAt: template.updatedAt, updatedBy: ref(template.updatedBy) },
    assigned: now.map((item) => ({ ...person(item.userId), since: item.since, team: teamName(item.teamId), state: state(item.userId) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    upcoming: upcoming.map((item) => ({ id: item.id, startsOn: item.startsOn, subject: item.userId ? { kind: 'person', ...person(item.userId) } : { kind: 'team', id: item.teamId, name: teamName(item.teamId) ?? 'Removed team' } })),
    overrides: overrides.map((item) => ({ id: item.id, day: item.day, kind: item.kind, reason: item.reason, person: person(item.userId),
      hours: item.kind === 'custom' ? hoursLabel(item.starts, item.ends) : null, templateCode: item.templateCode, past: item.day < today })),
    variants, stats,
    updates: events.map((item) => ({ summary: item.summary, at: item.at, actor: ref(item.actorId) ?? 'System' }))
  };
}

// ---------- Changes (hr_manage) ----------

const weekdays = (value: unknown) => {
  if (!Array.isArray(value) || !value.length || value.length > 7 || !value.every((day) => Number.isInteger(day) && day >= 1 && day <= 7) || new Set(value).size !== value.length) {
    return reject(400, 'invalid_weekdays');
  }
  return [...value].sort((a, b) => a - b) as number[];
};

export async function saveTemplate(db: Client, tenant: string, actor: Actor, id: string | null, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const has = (key: string) => body[key] !== undefined || !id;
  const next: Record<string, unknown> = {};
  if (has('name')) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 40) reject(400, 'invalid_name');
    next.name = (body.name as string).trim();
  }
  if (has('deptCode')) {
    const code = typeof body.deptCode === 'string' ? body.deptCode.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{2,5}$/.test(code)) reject(400, 'invalid_department');
    next.deptCode = code;
  }
  if (has('variant')) next.variant = int(body.variant ?? 0, 0, 99, 'invalid_variant');
  for (const key of ['starts', 'ends'] as const) if (has(key)) { if (!isTime(body[key])) reject(400, 'invalid_shift'); next[key] = body[key]; }
  if (has('weekdays')) next.weekdays = weekdays(body.weekdays ?? [1, 2, 3, 4, 5]);
  if (has('breakMinutes')) next.breakMinutes = int(body.breakMinutes ?? 60, 0, 180, 'invalid_break');
  if (has('graceMinutes')) next.graceMinutes = int(body.graceMinutes ?? 5, 0, 120, 'invalid_late_after');
  if (has('absentAfterMinutes')) next.absentAfterMinutes = int(body.absentAfterMinutes ?? 240, 15, 1440, 'invalid_absent_after');
  if (body.active !== undefined) { if (typeof body.active !== 'boolean') reject(400, 'invalid_template_policy'); next.active = body.active; }
  await enterTenant(db, tenant);
  let before: Template | undefined;
  if (id) {
    ({ rows: [before] } = await db.query(`SELECT ${columns} FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, id]) as { rows: Template[] });
    if (!before) return reject(404, 'template_not_found');
  }
  const merged = { ...(before ?? {}), ...next } as Template;
  if (merged.starts === merged.ends) reject(400, 'invalid_shift');
  if (merged.breakMinutes >= span(merged.starts, merged.ends)) reject(400, 'invalid_break');
  if (merged.absentAfterMinutes < merged.graceMinutes) reject(400, 'invalid_absent_after');
  // Retiring a template people still work (or will from a later date) would quietly empty their schedule.
  if (before?.active && next.active === false) {
    const config = await settings(db, tenant);
    const today = await localToday(db, config.timezone);
    const working = (await resolved(db, tenant, today)).some((item) => item.templateId === id);
    const { rowCount: later } = await db.query('SELECT 1 FROM dashboard.hr_schedule_assignments WHERE tenant_id = $1 AND template_id = $2 AND starts_on > $3::date', [tenant, id, today]);
    if (working || later) reject(409, 'template_in_use');
  }
  try {
    if (!id) {
      // One new template at a time per workspace, so two never take the same sequence number.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['hr_shift_templates:' + tenant]);
      const { rows: [row] } = await db.query(`INSERT INTO dashboard.hr_shift_templates (tenant_id, name, dept_code, variant, starts, ends, weekdays, break_minutes,
          grace_minutes, absent_after_minutes, created_by, updated_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING id, code`,
        [tenant, merged.name, merged.deptCode, merged.variant, merged.starts, merged.ends, merged.weekdays, merged.breakMinutes, merged.graceMinutes, merged.absentAfterMinutes, actor.id]);
      id = row.id as string;
      await event(db, tenant, id, actor.id, 'Template created');
    } else {
      await db.query(`UPDATE dashboard.hr_shift_templates SET name = $3, dept_code = $4, variant = $5, starts = $6, ends = $7, weekdays = $8, break_minutes = $9,
          grace_minutes = $10, absent_after_minutes = $11, active = $12, updated_by = $13, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [tenant, id, merged.name, merged.deptCode, merged.variant, merged.starts, merged.ends, merged.weekdays, merged.breakMinutes, merged.graceMinutes,
         merged.absentAfterMinutes, merged.active, actor.id]);
      const b = before!;
      const notes = [
        b.name !== merged.name && `Renamed from ${b.name} to ${merged.name}`,
        (b.starts !== merged.starts || b.ends !== merged.ends) && `Hours changed from ${hoursLabel(b.starts, b.ends)} to ${hoursLabel(merged.starts, merged.ends)}`,
        b.weekdays.join() !== merged.weekdays.join() && `Work days changed from ${weekdayLabel(b.weekdays)} to ${weekdayLabel(merged.weekdays)}`,
        b.breakMinutes !== merged.breakMinutes && `Break changed from ${b.breakMinutes} to ${merged.breakMinutes} min`,
        b.graceMinutes !== merged.graceMinutes && `Late after changed from ${b.graceMinutes} to ${merged.graceMinutes} min`,
        b.absentAfterMinutes !== merged.absentAfterMinutes && `Absent after changed from ${duration(b.absentAfterMinutes)} to ${duration(merged.absentAfterMinutes)}`,
        (b.deptCode !== merged.deptCode || b.variant !== merged.variant) && `Department or variant changed (was ${b.code})`,
        b.active !== merged.active && (merged.active ? 'Made active' : 'Made inactive')
      ].filter(Boolean) as string[];
      for (const summary of notes) await event(db, tenant, id, actor.id, summary);
    }
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '23505') reject(409, 'template_exists');
    if (code === '23514') reject(400, 'invalid_template_policy');
    throw error;
  }
  const { rows: [saved] } = await db.query('SELECT code FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.template_save', correlation, id);
  changed(tenant);
  return { id, code: saved.code as string, slug: (saved.code as string).toLowerCase() };
}

// A date whose schedule may still change: not inside a locked pay period (their timesheets are final).
async function assertOpenFrom(db: Client, tenant: string, date: string) {
  const [latest] = await lockedPeriods(db, tenant);
  if (latest && latest.ends >= date) reject(409, 'period_locked');
}

// Assigns a template (or none, to end one) to people or a team from a date until their next assignment. Assigning
// the same person or team again on the same date replaces that assignment.
export async function assign(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  if (!isDate(body.startsOn)) return reject(400, 'invalid_date');
  const template = body.templateId === null ? null : uuid(body.templateId);
  const list = await members(db, tenant);
  let users: string[] = [], team: string | null = null;
  if (body.teamId !== undefined && body.teamId !== null) team = uuid(body.teamId);
  else {
    users = Array.isArray(body.userIds) ? [...new Set(body.userIds.map(uuid))] : reject(400, 'invalid_assignees');
    if (!users.length || users.length > 500 || !users.every((user) => list.some((member: Member) => member.id === user && member.active))) reject(400, 'invalid_assignees');
  }
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  // Back-dating rewrites past days' schedule; a month back covers a late setup, and locked periods never change.
  if (body.startsOn < addDays(today, -31) || body.startsOn > addDays(today, 366)) reject(400, 'invalid_date');
  await assertOpenFrom(db, tenant, body.startsOn);
  let name: string | null = null;
  if (template) {
    const { rows: [row] } = await db.query('SELECT code, name, active FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND id = $2', [tenant, template]);
    if (!row) return reject(404, 'template_not_found');
    if (!row.active) reject(409, 'template_inactive');
    name = row.name as string;
  }
  let teamName = '';
  if (team) {
    const { rows: [row] } = await db.query('SELECT name FROM dashboard.teams WHERE tenant_id = $1 AND id = $2', [tenant, team]);
    if (!row) return reject(404, 'team_not_found');
    teamName = row.name as string;
    await db.query(`INSERT INTO dashboard.hr_schedule_assignments (tenant_id, template_id, team_id, starts_on, created_by) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (tenant_id, team_id, starts_on) WHERE team_id IS NOT NULL DO UPDATE SET template_id = excluded.template_id, created_by = excluded.created_by, created_at = now()`,
      [tenant, template, team, body.startsOn, actor.id]);
  }
  for (const user of users) {
    await db.query(`INSERT INTO dashboard.hr_schedule_assignments (tenant_id, template_id, user_id, starts_on, created_by) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (tenant_id, user_id, starts_on) WHERE user_id IS NOT NULL DO UPDATE SET template_id = excluded.template_id, created_by = excluded.created_by, created_at = now()`,
      [tenant, template, user, body.startsOn, actor.id]);
  }
  const names = users.map((user) => list.find((member) => member.id === user)!.name);
  const whom = team ? `team ${teamName}` : names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ');
  if (template) await event(db, tenant, template, actor.id, `Assigned to ${whom} from ${body.startsOn}`);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.schedule_assign', correlation, template);
  changed(tenant);
  return { assigned: team ? 1 : users.length, startsOn: body.startsOn, template: name };
}

// Only an assignment that has not started yet can be taken back; one that has started is ended by assigning
// another template (or none) from a later date, so past days keep the schedule they had.
export async function removeAssignment(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const { rows: [row] } = await db.query('SELECT starts_on::text AS "startsOn", template_id AS "templateId" FROM dashboard.hr_schedule_assignments WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!row) return reject(404, 'assignment_not_found');
  if (row.startsOn <= today) reject(409, 'assignment_started');
  await db.query('DELETE FROM dashboard.hr_schedule_assignments WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (row.templateId) await event(db, tenant, row.templateId, actor.id, `Assignment from ${row.startsOn} withdrawn`);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.schedule_unassign', correlation, id);
  changed(tenant);
  return { ok: true };
}

// Sets one person's one day: another template, custom hours, or a rest day. Saving again replaces it.
export async function saveOverride(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const user = uuid(body.userId);
  const person = (await members(db, tenant)).find((member) => member.id === user && member.active);
  if (!person) return reject(400, 'invalid_assignees');
  if (!isDate(body.day)) return reject(400, 'invalid_date');
  const kind = body.kind;
  if (kind !== 'template' && kind !== 'custom' && kind !== 'rest') return reject(400, 'invalid_override');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : body.reason === undefined ? '' : reject(400, 'invalid_note');
  if (reason.length > 200) reject(400, 'invalid_note');
  let template: string | null = null, starts: string | null = null, ends: string | null = null, breakMinutes = 0;
  if (kind === 'template') template = uuid(body.templateId);
  if (kind === 'custom') {
    if (!isTime(body.starts) || !isTime(body.ends) || body.starts === body.ends) reject(400, 'invalid_shift');
    starts = body.starts as string; ends = body.ends as string;
    breakMinutes = int(body.breakMinutes ?? 0, 0, 180, 'invalid_break');
    if (breakMinutes >= span(starts, ends)) reject(400, 'invalid_break');
  }
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  if (body.day < addDays(today, -31) || body.day > addDays(today, 366)) reject(400, 'invalid_date');
  await assertOpenFrom(db, tenant, body.day);
  let label = 'rest day';
  if (template) {
    const { rows: [row] } = await db.query('SELECT code, active FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND id = $2', [tenant, template]);
    if (!row) return reject(404, 'template_not_found');
    if (!row.active) reject(409, 'template_inactive');
    label = row.code as string;
  }
  if (starts && ends) label = hoursLabel(starts, ends);
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.hr_schedule_overrides (tenant_id, user_id, day, kind, template_id, starts, ends, break_minutes, reason, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (tenant_id, user_id, day) DO UPDATE SET kind = excluded.kind, template_id = excluded.template_id, starts = excluded.starts, ends = excluded.ends,
      break_minutes = excluded.break_minutes, reason = excluded.reason, created_by = excluded.created_by, created_at = now() RETURNING id`,
    [tenant, user, body.day, kind, template, starts, ends, breakMinutes, reason, actor.id]);
  // The change shows on the template the person normally works that day, and on the one they switch to.
  const usual = (await resolved(db, tenant, body.day)).find((item) => item.userId === user)?.templateId;
  for (const target of new Set([usual, template].filter(Boolean) as string[])) {
    await event(db, tenant, target, actor.id, `Day override: ${person.name}, ${body.day}, ${label}`);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.schedule_override', correlation, row.id);
  changed(tenant);
  return { id: row.id as string };
}

export async function removeOverride(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query('SELECT day::text AS day FROM dashboard.hr_schedule_overrides WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!row) return reject(404, 'override_not_found');
  await assertOpenFrom(db, tenant, row.day);
  await db.query('DELETE FROM dashboard.hr_schedule_overrides WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.schedule_override_remove', correlation, id);
  changed(tenant);
  return { ok: true };
}

// Routes /api/tenants/:id/(schedule-templates|schedule-assignments|schedule-overrides)[/:child]. Undefined when nothing
// matches, so the caller answers 404.
export async function scheduleRoute(db: Client, tenant: string, actor: Actor, method: string, module: string, child: string | undefined,
  body: Record<string, unknown>, correlation: string) {
  if (module === 'schedule-templates') {
    if (method === 'GET' && !child) return listTemplates(db, tenant, actor);
    if (method === 'GET' && child) return templateProfile(db, tenant, actor, child);
    if (method === 'POST' && !child) return saveTemplate(db, tenant, actor, null, body, correlation);
    if (method === 'PATCH' && child) return saveTemplate(db, tenant, actor, uuid(child), body, correlation);
  }
  if (module === 'schedule-assignments') {
    if (method === 'POST' && !child) return assign(db, tenant, actor, body, correlation);
    if (method === 'DELETE' && child) return removeAssignment(db, tenant, actor, uuid(child), correlation);
  }
  if (module === 'schedule-overrides') {
    if (method === 'PUT' && !child) return saveOverride(db, tenant, actor, body, correlation);
    if (method === 'DELETE' && child) return removeOverride(db, tenant, actor, uuid(child), correlation);
  }
  return undefined;
}
