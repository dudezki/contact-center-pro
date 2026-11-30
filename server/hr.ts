// HR basics (docs/19-hr.md): employee directory, onboarding and signing, team signing and weekly shift schedules.
// Every call checks the role on the server: 'hr' reads, 'hr_manage' changes (server/policy.ts).
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';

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

type Member = { id: string; subject: string; slug: string | null; role: string; active: boolean };
async function roster(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject, m.slug, m.role, m.active FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY u.subject`, [tenant]);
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
    name: (record?.name as string) ?? nameFrom(member.subject),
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
  const { rows: [week] } = await db.query(`SELECT count(*)::int AS shifts, coalesce(sum(extract(epoch FROM ends - starts)) / 3600, 0)::int AS hours
    FROM dashboard.hr_shifts WHERE tenant_id = $1 AND kind = 'shift' AND day BETWEEN $2::date AND $2::date + 6`, [tenant, weekStart(new Date().toISOString().slice(0, 10))]);
  return {
    canManage: workspace.permissions.includes('hr_manage'), steps: onboardingSteps,
    employees: members.map((member) => employee(member, files.get(member.id), teams)),
    teams: teams.map((team) => ({ ...team, members: team.memberIds.length })),
    week
  };
}

export async function employeeProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'hr');
  const members = await roster(db, tenant);
  const member = members.find((row) => row.slug === slug);
  if (!member) return reject(404, 'employee_not_found');
  await enterTenant(db, tenant);
  const [files, teams] = [await records(db, tenant), await teamRows(db, tenant)];
  const { rows: shifts } = await db.query(`SELECT id, day::text, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, kind
    FROM dashboard.hr_shifts WHERE tenant_id = $1 AND user_id = $2 AND day >= current_date - 7 ORDER BY day, starts LIMIT 40`, [tenant, member.id]);
  return { canManage: workspace.permissions.includes('hr_manage'), steps: onboardingSteps, employee: employee(member, files.get(member.id), teams), shifts };
}

// Creates or updates a member's HR record. `sign: true` records the signed agreement and ticks that step.
export async function updateEmployee(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const member = (await roster(db, tenant)).find((row) => row.id === id);
  if (!member) return reject(404, 'employee_not_found');
  const name = text(body.name, 80), title = text(body.title, 80), department = text(body.department, 60), location = text(body.location, 80);
  if (name !== undefined && !name) reject(400, 'invalid_name');
  if (body.employment !== undefined && !employment.includes(body.employment as string)) reject(400, 'invalid_employment');
  if (body.status !== undefined && !statuses.includes(body.status as string)) reject(400, 'invalid_status');
  if (body.startDate !== undefined && body.startDate !== null && !isDate(body.startDate)) reject(400, 'invalid_date');
  let onboarding: string[] | undefined;
  if (body.onboarding !== undefined) {
    if (!Array.isArray(body.onboarding) || !body.onboarding.every((step) => stepKeys.includes(step))) reject(400, 'invalid_onboarding');
    onboarding = [...new Set(body.onboarding as string[])];
  }
  await enterTenant(db, tenant);
  await db.query(`INSERT INTO dashboard.hr_employees (tenant_id, user_id, full_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [tenant, id, name || nameFrom(member.subject)]);
  const { rows: [row] } = await db.query(`UPDATE dashboard.hr_employees SET
      full_name = coalesce($3, full_name), title = coalesce($4, title), department = coalesce($5, department),
      employment = coalesce($6, employment), status = coalesce($7, status), location = coalesce($8, location),
      start_date = CASE WHEN $9::boolean THEN $10::date ELSE start_date END,
      onboarding = CASE WHEN $13::boolean THEN array(SELECT DISTINCT unnest(coalesce($11::text[], onboarding) || ARRAY['contract'])) ELSE coalesce($11::text[], onboarding) END,
      signed_at = CASE WHEN $13::boolean THEN coalesce(signed_at, now()) ELSE signed_at END,
      status = CASE WHEN $12::boolean AND status = 'onboarding' THEN 'active' ELSE coalesce($7, status) END,
      updated_at = now()
    WHERE tenant_id = $1 AND user_id = $2 RETURNING user_id`,
    [tenant, id, name || null, title ?? null, department ?? null, body.employment ?? null, body.status ?? null, location ?? null,
     body.startDate !== undefined, body.startDate ?? null, onboarding ?? null, body.activate === true, body.sign === true]);
  await enterControl(db);
  await audit(db, actor.id, tenant, body.sign === true ? 'hr.sign' : 'hr.employee_update', correlation, row.user_id);
  return { id };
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
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.teams WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenant, team]);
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
  await enterTenant(db, tenant);
  const [files, teams] = [await records(db, tenant), await teamRows(db, tenant)];
  const { rows } = await db.query(`SELECT id, user_id AS "userId", day::text, to_char(starts, 'HH24:MI') AS starts, to_char(ends, 'HH24:MI') AS ends, kind
    FROM dashboard.hr_shifts WHERE tenant_id = $1 AND day BETWEEN $2::date AND $2::date + 6 ORDER BY day, starts`, [tenant, monday]);
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(monday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });
  return {
    canManage: workspace.permissions.includes('hr_manage'), week: monday, days,
    teams: teams.map((team) => ({ id: team.id, name: team.name })),
    people: members.filter((member) => files.get(member.id)?.status !== 'offboarded').map((member) => {
      const person = employee(member, files.get(member.id), teams);
      return { id: person.id, slug: person.slug, name: person.name, role: person.role, teams: person.teams,
        shifts: rows.filter((shift) => shift.userId === member.id) };
    })
  };
}

export async function addShift(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'hr_manage');
  const user = uuid(body.userId);
  if (!(await roster(db, tenant)).some((member) => member.id === user && member.active)) reject(400, 'invalid_member');
  if (!isDate(body.day) || !isTime(body.starts) || !isTime(body.ends) || body.ends <= body.starts) reject(400, 'invalid_shift');
  const kind = body.kind ?? 'shift';
  if (!kinds.includes(kind as string)) reject(400, 'invalid_shift');
  await enterTenant(db, tenant);
  const { rows: [clash] } = await db.query(`SELECT 1 FROM dashboard.hr_shifts WHERE tenant_id = $1 AND user_id = $2 AND day = $3
    AND starts < $5::time AND ends > $4::time`, [tenant, user, body.day, body.starts, body.ends]);
  if (clash) reject(409, 'shift_overlaps');
  const { rows: [shift] } = await db.query(`INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, kind, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [tenant, user, body.day, body.starts, body.ends, kind, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'hr.shift_add', correlation, shift.id);
  return { id: shift.id as string };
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
  if (module === 'hr-teams') {
    if (method === 'POST' && !child) return saveTeam(db, tenant, actor, null, body, correlation);
    if (method === 'PUT' && child) return saveTeam(db, tenant, actor, uuid(child), body, correlation);
  }
  if (module === 'hr-shifts') {
    if (method === 'GET' && child) return schedule(db, tenant, actor, child);
    if (method === 'POST' && !child) return addShift(db, tenant, actor, body, correlation);
    if (method === 'DELETE' && child) return removeShift(db, tenant, actor, uuid(child), correlation);
  }
  return undefined;
}
