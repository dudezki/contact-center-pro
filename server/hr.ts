// HR basics (docs/19-hr.md): employee directory, onboarding and signing, team signing and weekly shift schedules.
// Every call checks the role on the server: 'hr' reads, 'hr_manage' changes (server/policy.ts).
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { members as attendanceMembers, visible as attendanceVisible } from './attendance.ts';

export const onboardingSteps = [
  { key: 'contract', label: 'Agreement signed' },
  { key: 'identity', label: 'ID verified' },
  { key: 'equipment', label: 'Headset and equipment' },
  { key: 'systems', label: 'System access' },
  { key: 'training', label: 'Product training' },
  { key: 'team', label: 'Signed to a team' }
] as const;
const stepKeys: readonly string[] = onboardingSteps.map((step) => step.key);
const employment = ['full_time', 'part_time', 'contractor'];
const statuses = ['onboarding', 'active', 'on_leave', 'offboarded'];
const kinds = ['shift', 'training', 'leave'];

// A member with their person record (db/migrations/026_persons.sql). Read as the control role, after the
// caller's membership and permission were checked; persons are not visible to the tenant role.
export type Person = { personId: string | null; fullName: string | null; firstName: string | null; lastName: string | null; email: string | null; phone: string | null; avatarUrl: string | null };
type Member = { id: string; subject: string; slug: string | null; role: string; active: boolean; reportsTo: string | null } & Person;
async function roster(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject, m.slug, m.role, m.active, m.reports_to AS "reportsTo",
      u.person_id AS "personId", p.full_name AS "fullName", p.first_name AS "firstName", p.last_name AS "lastName",
      p.email, p.phone, p.avatar_url AS "avatarUrl"
    FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id LEFT JOIN dashboard.persons p ON p.id = u.person_id
    WHERE m.tenant_id = $1 ORDER BY coalesce(p.full_name, u.subject)`, [tenant]);
  return rows as Member[];
}
// A readable name for a member without an HR record: maya.reyes becomes Maya Reyes.
const nameFrom = (subject: string) => subject.split(/[.\-_]+/).filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join(' ');
const text = (value: unknown, max: number) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length > max) return reject(400, 'invalid_field');
  return value.trim();
};
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'));
const isTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
// Monday of the week that holds a date, as YYYY-MM-DD.
export function weekStart(date: string) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

async function records(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT user_id AS id, full_name AS name, title, department, employment, status, location,
      start_date::text AS "startDate", onboarding, signed_at AS "signedAt" FROM dashboard.hr_employees WHERE tenant_id = $1`, [tenant]);
  return new Map(rows.map((row) => [row.id as string, row]));
}
async function teamRows(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT t.id, t.name, coalesce(array_agg(tm.user_id) FILTER (WHERE tm.user_id IS NOT NULL), '{}') AS "memberIds"
    FROM dashboard.teams t LEFT JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (t.tenant_id, t.id)
    WHERE t.tenant_id = $1 GROUP BY t.id, t.name ORDER BY t.name`, [tenant]);
  return rows as { id: string; name: string; memberIds: string[] }[];
}
function employee(member: Member, record: Record<string, unknown> | undefined, teams: { id: string; name: string; memberIds: string[] }[]) {
  return {
    id: member.id, slug: member.slug, subject: member.subject, role: member.role, active: member.active,
    name: member.fullName ?? (record?.name as string) ?? nameFrom(member.subject),
    firstName: member.firstName, lastName: member.lastName, email: member.email, phone: member.phone, avatarUrl: member.avatarUrl,
    title: (record?.title as string) ?? '', department: (record?.department as string) ?? '',
    employment: (record?.employment as string) ?? null, status: record ? record.status as string : 'not_on_file',
    location: (record?.location as string) ?? '', startDate: (record?.startDate as string) ?? null,
    onboarding: (record?.onboarding as string[]) ?? [], signedAt: record?.signedAt ?? null,
    teams: teams.filter((team) => team.memberIds.includes(member.id)).map((team) => ({ id: team.id, name: team.name }))
  };
}

// Directory and teams in one read: the HR pages share it.
export async function directory(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'hr');
  const members = await roster(db, tenant);
  await enterTenant(db, tenant);
  const [files, teams] = [await records(db, tenant), await teamRows(db, tenant)];
  // This week's scheduled shifts, including days that come from assigned schedule templates (dashboard.hr_schedule).
  const { rows: [week] } = await db.query(`SELECT count(*)::int AS shifts, coalesce(sum(extract(epoch FROM ends - starts + CASE WHEN ends <= starts THEN interval '24 hours' ELSE interval '0' END)) / 3600, 0)::int AS hours
    FROM dashboard.hr_schedule($1, $2::date, $2::date + 6, $3::uuid[]) WHERE kind = 'shift'`,
    [tenant, weekStart(new Date().toISOString().slice(0, 10)), members.filter((member) => member.active).map((member) => member.id)]);
  return {
    canManage: workspace.permissions.includes('hr_manage'), steps: onboardingSteps,
    employees: members.map((member) => employee(member, files.get(member.id), teams)),
    teams: teams.map((team) => ({ ...team, members: team.memberIds.length })),
    week
  };
}

// Fields the profile shows and changes, with where each lives: the person (shared with the sign-in) or the
// workspace's HR record. History rows use these keys (hr_field_changes.field).
const personFields = { full_name: 'fullName', first_name: 'firstName', last_name: 'lastName', email: 'email', phone: 'phone' } as const;
const recordFields = { title: 'title', department: 'department', employment: 'employment', status: 'status', location: 'location', start_date: 'startDate' } as const;
type Snapshot = Record<string, string | null>;
async function snapshot(db: Client, tenant: string, id: string): Promise<Snapshot> {
  const member = (await roster(db, tenant)).find((row) => row.id === id)!;
  await enterTenant(db, tenant);
  const record = (await records(db, tenant)).get(id);
  await enterControl(db);
  const value = (v: unknown) => v === undefined || v === null || v === '' ? null : String(v);
  return {
    full_name: value(member.fullName), first_name: value(member.firstName), last_name: value(member.lastName), email: value(member.email), phone: value(member.phone),
    title: value(record?.title), department: value(record?.department), employment: value(record?.employment), status: value(record?.status),
    location: value(record?.location), start_date: value(record?.startDate),
    signed: record?.signedAt ? 'Signed' : null, onboarding: record ? `${(record.onboarding as string[]).length}/${onboardingSteps.length}` : null
  };
}

export async function employeeProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'hr');
  const members = await roster(db, tenant);
  const member = members.find((row) => row.slug === slug);
  if (!member) return reject(404, 'employee_not_found');
  const nameOf = (id: string | null) => { const m = members.find((row) => row.id === id); return m ? m.fullName ?? nameFrom(m.subject) : null; };
  const ref = (id: string | null) => { const m = members.find((row) => row.id === id); return m ? { name: m.fullName ?? nameFrom(m.subject), slug: m.slug } : null; };
  await enterTenant(db, tenant);
  const [files, teams] = [await records(db, tenant), await teamRows(db, tenant)];
  const { rows: shifts } = await db.query(`SELECT id, day::text, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, kind,
      created_by AS "createdBy", created_at AS "createdAt"
    FROM dashboard.hr_shifts WHERE tenant_id = $1 AND user_id = $2 AND day >= current_date - 14 ORDER BY day, starts LIMIT 60`, [tenant, member.id]);
  const { rows: changes } = await db.query(`SELECT id, field, old_value AS "from", new_value AS "to", changed_by AS "by", created_at AS at
    FROM dashboard.hr_field_changes WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 100`, [tenant, member.id]);
  const { rows: notes } = await db.query(`SELECT id, body, author_id AS "by", created_at AS at FROM dashboard.hr_notes
    WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 100`, [tenant, member.id]);
  const { rows: campaigns } = await db.query(`SELECT c.name, c.slug, c.status, c.manager_id = $2 AS manages FROM dashboard.campaigns c
    WHERE c.tenant_id = $1 AND (c.manager_id = $2
      OR EXISTS (SELECT FROM dashboard.campaign_agents x WHERE (x.tenant_id, x.campaign_id) = (c.tenant_id, c.id) AND x.user_id = $2)
      OR EXISTS (SELECT FROM dashboard.campaign_teams ct JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (ct.tenant_id, ct.team_id)
        WHERE (ct.tenant_id, ct.campaign_id) = (c.tenant_id, c.id) AND tm.user_id = $2))
    ORDER BY c.status = 'completed', c.name`, [tenant, member.id]);
  const record = files.get(member.id);
  // The activity feed: notes, field changes, the signature, shifts added and when they joined.
  const activity = [
    ...notes.map((note) => ({ kind: 'note', id: note.id, at: note.at, title: 'Note', body: note.body, by: nameOf(note.by) })),
    ...changes.map((change) => ({ kind: 'change', id: String(change.id), at: change.at, title: change.field, from: change.from, to: change.to, by: nameOf(change.by) })),
    ...(record?.signedAt ? [{ kind: 'signed', id: 'signed', at: record.signedAt, title: 'Agreement signed', by: null }] : []),
    ...shifts.map((shift) => ({ kind: 'shift', id: shift.id, at: shift.createdAt, title: shift.kind, day: shift.day, starts: shift.starts, ends: shift.ends, by: nameOf(shift.createdBy) })),
    ...(record?.startDate ? [{ kind: 'started', id: 'started', at: record.startDate + 'T09:00:00Z', title: 'Started', by: null }] : [])
  ].sort((x, y) => Date.parse(String(y.at)) - Date.parse(String(x.at)));
  return {
    canManage: workspace.permissions.includes('hr_manage'), steps: onboardingSteps,
    employee: employee(member, record, teams),
    reportsTo: ref(member.reportsTo),
    reports: members.filter((row) => row.reportsTo === member.id).map((row) => ({ name: row.fullName ?? nameFrom(row.subject), slug: row.slug, role: row.role })),
    shifts: shifts.map(({ createdBy, createdAt, ...shift }) => shift),
    campaigns, activity
  };
}

// One employee's field history, newest first, for the history button on each field.
export async function employeeHistory(db: Client, tenant: string, actor: Actor, id: string) {
  await context(db, tenant, actor.id, 'hr');
  const members = await roster(db, tenant);
  if (!members.some((row) => row.id === id)) return reject(404, 'employee_not_found');
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT field, old_value AS "from", new_value AS "to", changed_by AS "by", created_at AS at
    FROM dashboard.hr_field_changes WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 200`, [tenant, id]);
  const name = (by: string) => { const m = members.find((row) => row.id === by); return m ? m.fullName ?? nameFrom(m.subject) : 'Former member'; };
  return { changes: rows.map((row) => ({ ...row, by: name(row.by), source: 'edit', provider: null })) };
}

export async function addNote(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  if (!(await roster(db, tenant)).some((row) => row.id === id)) return reject(404, 'employee_not_found');
  const note = typeof body.body === 'string' ? body.body.trim() : '';
  if (!note || note.length > 2000) return reject(400, 'invalid_note');
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query('INSERT INTO dashboard.hr_notes (tenant_id, user_id, author_id, body) VALUES ($1, $2, $3, $4) RETURNING id', [tenant, id, actor.id, note]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.note', correlation, id);
  return { id: row.id as string };
}

// Creates or updates a member's HR record and person details. `sign: true` records the signed agreement and ticks
// that step. A field sent as null or '' is cleared, except the name. Every change lands in hr_field_changes.
export async function updateEmployee(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const member = (await roster(db, tenant)).find((row) => row.id === id);
  if (!member) return reject(404, 'employee_not_found');
  const clean = (value: unknown, max: number) => value === undefined ? undefined : value === null ? null : (text(value, max) || null);
  const name = clean(body.name, 80);
  if (body.name !== undefined && !name) reject(400, 'invalid_name');
  const person: Record<string, string | null | undefined> = {
    full_name: name, first_name: clean(body.firstName, 40), last_name: clean(body.lastName, 40), email: clean(body.email, 254), phone: clean(body.phone, 40)
  };
  if (person.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email)) reject(400, 'invalid_email');
  if (person.phone && !/^\+?[0-9 ().-]{3,40}$/.test(person.phone)) reject(400, 'invalid_phone');
  const fields: Record<string, unknown> = {
    title: clean(body.title, 80), department: clean(body.department, 60), location: clean(body.location, 80),
    employment: body.employment, status: body.status, start_date: body.startDate === '' ? null : body.startDate
  };
  if (fields.employment !== undefined && !employment.includes(fields.employment as string)) reject(400, 'invalid_employment');
  if (fields.status !== undefined && !statuses.includes(fields.status as string)) reject(400, 'invalid_status');
  if (fields.start_date !== undefined && fields.start_date !== null && !isDate(fields.start_date)) reject(400, 'invalid_date');
  let onboarding: string[] | undefined;
  if (body.onboarding !== undefined) {
    if (!Array.isArray(body.onboarding) || !body.onboarding.every((step) => stepKeys.includes(step))) reject(400, 'invalid_onboarding');
    onboarding = [...new Set(body.onboarding as string[])];
  }
  const before = await snapshot(db, tenant, id);
  // The person, as the control role. A sign-in made before migration 026 always has one now (the trigger and backfill).
  const personSet = Object.entries(person).filter(([, value]) => value !== undefined);
  if (personSet.length && member.personId) {
    await db.query(`UPDATE dashboard.persons SET ${personSet.map(([key], i) => `${key} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
      [member.personId, ...personSet.map(([, value]) => value)]);
  }
  await enterTenant(db, tenant);
  await db.query(`INSERT INTO dashboard.hr_employees (tenant_id, user_id, full_name, person_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [tenant, id, name || member.fullName || nameFrom(member.subject), member.personId]);
  const recordSet = Object.entries(fields).filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, key === 'title' || key === 'department' || key === 'location' ? value ?? '' : value] as const);
  if (name) recordSet.push(['full_name', name]);
  await db.query(`UPDATE dashboard.hr_employees SET ${recordSet.map(([key], i) => `${key} = $${i + 3}`).concat([
      `onboarding = CASE WHEN $${recordSet.length + 4}::boolean THEN array(SELECT DISTINCT unnest(coalesce($${recordSet.length + 3}::text[], onboarding) || ARRAY['contract'])) ELSE coalesce($${recordSet.length + 3}::text[], onboarding) END`,
      `signed_at = CASE WHEN $${recordSet.length + 4}::boolean THEN coalesce(signed_at, now()) ELSE signed_at END`,
      `status = CASE WHEN $${recordSet.length + 5}::boolean AND status = 'onboarding' THEN 'active' ELSE status END`,
      'updated_at = now()']).join(', ')}
    WHERE tenant_id = $1 AND user_id = $2`,
    [tenant, id, ...recordSet.map(([, value]) => value), onboarding ?? null, body.sign === true, body.activate === true && body.status === undefined]);
  await enterControl(db);
  const after = await snapshot(db, tenant, id);
  const changed = Object.keys(after).filter((key) => before[key] !== after[key]);
  if (changed.length) {
    await enterTenant(db, tenant);
    for (const key of changed) {
      await db.query('INSERT INTO dashboard.hr_field_changes (tenant_id, user_id, field, old_value, new_value, changed_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [tenant, id, key, before[key]?.slice(0, 254) ?? null, after[key]?.slice(0, 254) ?? null, actor.id]);
    }
    await enterControl(db);
  }
  await audit(db, actor.id, tenant, body.sign === true ? 'hr.sign' : 'hr.employee_update', correlation, id);
  return { id, changed };
}

// Signs agents onto a team: replaces the team's members, or creates the team when there is no id.
export async function saveTeam(db: Client, tenant: string, actor: Actor, id: string | null, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const members = await roster(db, tenant);
  const memberIds = Array.isArray(body.memberIds) ? body.memberIds.map(uuid) : reject(400, 'invalid_agents');
  if (memberIds.length > 200 || !memberIds.every((member) => members.some((row) => row.id === member && row.active))) reject(400, 'invalid_agents');
  await enterTenant(db, tenant);
  let team = id;
  if (!team) {
    const name = text(body.name, 60);
    if (!name) return reject(400, 'invalid_name');
    const { rows: [existing] } = await db.query('SELECT 1 FROM dashboard.teams WHERE tenant_id = $1 AND lower(name) = lower($2)', [tenant, name]);
    if (existing) reject(409, 'team_exists');
    team = (await db.query('INSERT INTO dashboard.teams (tenant_id, name) VALUES ($1, $2) RETURNING id', [tenant, name])).rows[0].id as string;
  } else {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.teams WHERE tenant_id = $1 AND id = $2', [tenant, team]);
    if (!rowCount) reject(404, 'team_not_found');
    await db.query('DELETE FROM dashboard.team_members WHERE tenant_id = $1 AND team_id = $2 AND NOT (user_id = ANY($3::uuid[]))', [tenant, team, memberIds]);
  }
  await db.query(`INSERT INTO dashboard.team_members (tenant_id, team_id, user_id) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING`, [tenant, team, [...new Set(memberIds)]]);
  // Joining a team ticks the onboarding step for people HR has on file.
  await db.query(`UPDATE dashboard.hr_employees SET onboarding = array(SELECT DISTINCT unnest(onboarding || ARRAY['team'])), updated_at = now()
    WHERE tenant_id = $1 AND user_id = ANY($2::uuid[]) AND NOT ('team' = ANY(onboarding))`, [tenant, memberIds]);
  await enterControl(db);
  await audit(db, actor.id, tenant, id ? 'hr.team_sign' : 'hr.team_create', correlation, team);
  return { id: team, members: memberIds.length };
}

// The weekly schedule from Monday `start`: everyone active, with their shifts that week.
export async function schedule(db: Client, tenant: string, actor: Actor, start: string) {
  const workspace = await context(db, tenant, actor.id, 'hr');
  if (!isDate(start)) return reject(400, 'invalid_date');
  const monday = weekStart(start);
  const members = (await roster(db, tenant)).filter((member) => member.active);
  // Whose logins a day cell may open (GET dtr/:user, server/attendance.ts): the same people the attendance pages show,
  // so a manager's cell for someone outside their reports is not a link that ends in 404. Read before enterTenant,
  // because names and reporting lines are control-role data.
  const readable = new Set(workspace.permissions.includes('attendance')
    ? attendanceVisible(workspace, actor.id, await attendanceMembers(db, tenant)).map((member) => member.id) : [actor.id]);
  await enterTenant(db, tenant);
  const [files, teams] = [await records(db, tenant), await teamRows(db, tenant)];
  // Every block of the week: placed ones (removable), and days from assigned templates and day overrides, which
  // change on the Schedule templates pages instead (source tells them apart).
  const { rows } = await db.query(`SELECT coalesce(s.id::text, s.source || '-' || s.user_id || '-' || s.day || '-' || s.starts) AS id, s.user_id AS "userId", s.day::text,
      to_char(s.starts, 'HH24:MI') AS starts, to_char(s.ends, 'HH24:MI') AS ends, s.kind, s.break_minutes AS "breakMinutes", s.ends <= s.starts AS overnight,
      s.template_id AS "templateId", s.source, t.code AS "templateCode"
    FROM dashboard.hr_schedule($1, $2::date, $2::date + 6, $3::uuid[]) s
    LEFT JOIN dashboard.hr_shift_templates t ON (t.tenant_id, t.id) = ($1, s.template_id)
    ORDER BY s.day, s.starts`, [tenant, monday, members.map((member) => member.id)]);
  const { rows: templates } = await db.query(`SELECT id, code, name, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, break_minutes AS "breakMinutes"
    FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND active ORDER BY seq`, [tenant]);
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(monday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });
  return {
    canManage: workspace.permissions.includes('hr_manage'), week: monday, days,
    teams: teams.map((team) => ({ id: team.id, name: team.name })), templates,
    people: members.filter((member) => files.get(member.id)?.status !== 'offboarded').map((member) => {
      const person = employee(member, files.get(member.id), teams);
      return { id: person.id, slug: person.slug, name: person.name, role: person.role, teams: person.teams,
        logins: readable.has(member.id), shifts: rows.filter((shift) => shift.userId === member.id) };
    })
  };
}

// Does a block from `starts` to `ends` on `day` (ending the next day when ends <= starts) overlap another of the
// person's blocks? Overnight blocks from the day before count too.
async function overlaps(db: Client, tenant: string, user: string, day: string, starts: string, ends: string) {
  const { rowCount } = await db.query(`SELECT 1 FROM dashboard.hr_shifts WHERE tenant_id = $1 AND user_id = $2 AND day BETWEEN $3::date - 1 AND $3::date + 1
    AND tsrange(day + starts, day + ends + CASE WHEN ends <= starts THEN interval '1 day' ELSE interval '0' END)
     && tsrange($3::date + $4::time, $3::date + $5::time + CASE WHEN $5::time <= $4::time THEN interval '1 day' ELSE interval '0' END)`,
    [tenant, user, day, starts, ends]);
  return !!rowCount;
}
type Block = { starts: string; ends: string; breakMinutes: number; templateId: string | null };
// A block from a template, or from the times given. Shifts of six hours or more include an unpaid hour unless the
// request says otherwise.
async function block(db: Client, tenant: string, body: Record<string, unknown>, kind: string): Promise<Block> {
  if (body.templateId !== undefined && body.templateId !== null) {
    const { rows: [template] } = await db.query(`SELECT id, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, break_minutes AS "breakMinutes"
      FROM dashboard.hr_shift_templates WHERE tenant_id = $1 AND id = $2 AND active`, [tenant, uuid(body.templateId)]);
    if (!template) reject(404, 'template_not_found');
    return { starts: template.starts, ends: template.ends, breakMinutes: template.breakMinutes, templateId: template.id };
  }
  if (!isTime(body.starts) || !isTime(body.ends) || body.ends === body.starts) reject(400, 'invalid_shift');
  const [a, b] = [body.starts as string, body.ends as string].map((value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3)));
  const span = (b! - a! + 1440) % 1440;
  let breakMinutes = kind === 'shift' && span >= 360 ? 60 : 0;
  if (body.breakMinutes !== undefined) {
    const value = body.breakMinutes;
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 180 || (value as number) >= span) reject(400, 'invalid_break');
    breakMinutes = value as number;
  }
  return { starts: body.starts as string, ends: body.ends as string, breakMinutes, templateId: null };
}

// Adds one block. A shift may end the next day (ends earlier than starts): a 22:00 to 06:00 night shift.
export async function addShift(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const user = uuid(body.userId);
  if (!(await roster(db, tenant)).some((member) => member.id === user && member.active)) reject(400, 'invalid_member');
  if (!isDate(body.day)) reject(400, 'invalid_shift');
  const kind = body.kind ?? 'shift';
  if (!kinds.includes(kind as string)) reject(400, 'invalid_shift');
  await enterTenant(db, tenant);
  const shape = await block(db, tenant, body, kind as string);
  if (await overlaps(db, tenant, user, body.day as string, shape.starts, shape.ends)) reject(409, 'shift_overlaps');
  const { rows: [shift] } = await db.query(`INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, kind, created_by, break_minutes, template_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, [tenant, user, body.day, shape.starts, shape.ends, kind, actor.id, shape.breakMinutes, shape.templateId]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.shift_add', correlation, shift.id);
  return { id: shift.id as string };
}

// A roster: one template for several people on chosen weekdays (0 = Monday) across a date range. Days where a person
// already has an overlapping block are skipped and counted, never overwritten.
export async function assignRoster(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const members = await roster(db, tenant);
  const userIds = Array.isArray(body.userIds) ? [...new Set(body.userIds.map(uuid))] : reject(400, 'invalid_agents');
  if (!userIds.length || userIds.length > 200 || !userIds.every((id) => members.some((row) => row.id === id && row.active))) reject(400, 'invalid_agents');
  if (!isDate(body.from) || !isDate(body.to) || body.to < body.from) return reject(400, 'invalid_date');
  const span = (Date.parse(body.to) - Date.parse(body.from)) / 86_400_000;
  if (span > 62) reject(400, 'invalid_date');
  const weekdays: unknown[] = Array.isArray(body.weekdays) ? body.weekdays : [0, 1, 2, 3, 4];
  if (!weekdays.length || !weekdays.every((day) => Number.isInteger(day) && (day as number) >= 0 && (day as number) <= 6)) reject(400, 'invalid_weekdays');
  if (!body.templateId) reject(400, 'invalid_template');
  await enterTenant(db, tenant);
  const shape = await block(db, tenant, body, 'shift');
  let added = 0, skipped = 0;
  for (let i = 0; i <= span; i++) {
    const date = new Date(body.from + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + i);
    if (!weekdays.includes((date.getUTCDay() + 6) % 7)) continue;
    const day = date.toISOString().slice(0, 10);
    for (const user of userIds) {
      if (await overlaps(db, tenant, user, day, shape.starts, shape.ends)) { skipped++; continue; }
      await db.query(`INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, kind, created_by, break_minutes, template_id)
        VALUES ($1, $2, $3, $4, $5, 'shift', $6, $7, $8)`, [tenant, user, day, shape.starts, shape.ends, actor.id, shape.breakMinutes, shape.templateId]);
      added++;
    }
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.roster_assign', correlation, shape.templateId);
  return { added, skipped };
}

export async function removeShift(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  await enterTenant(db, tenant);
  const { rowCount } = await db.query('DELETE FROM dashboard.hr_shifts WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!rowCount) reject(404, 'shift_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.shift_remove', correlation, id);
  return { ok: true };
}

// Routes /api/tenants/:id/hr-*. Returns undefined when nothing matches, so the caller answers 404.
export async function hrRoute(db: Client, tenant: string, actor: Actor, method: string, module: string, child: string | undefined, body: Record<string, unknown>, correlation: string) {
  if (module === 'hr-employees') {
    if (method === 'GET' && !child) return directory(db, tenant, actor);
    if (method === 'GET' && child) return employeeProfile(db, tenant, actor, child);
    if (method === 'PATCH' && child) return updateEmployee(db, tenant, actor, uuid(child), body, correlation);
  }
  if (module === 'hr-history' && method === 'GET' && child) return employeeHistory(db, tenant, actor, uuid(child));
  if (module === 'hr-notes' && method === 'POST' && child) return addNote(db, tenant, actor, uuid(child), body, correlation);
  if (module === 'hr-teams') {
    if (method === 'POST' && !child) return saveTeam(db, tenant, actor, null, body, correlation);
    if (method === 'PUT' && child) return saveTeam(db, tenant, actor, uuid(child), body, correlation);
  }
  if (module === 'hr-shifts') {
    if (method === 'GET' && child && child !== 'roster') return schedule(db, tenant, actor, child);
    if (method === 'POST' && !child) return addShift(db, tenant, actor, body, correlation);
    if (method === 'POST' && child === 'roster') return assignRoster(db, tenant, actor, body, correlation);
    if (method === 'DELETE' && child) return removeShift(db, tenant, actor, uuid(child), correlation);
  }
  return undefined;
}
