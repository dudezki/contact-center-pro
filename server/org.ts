// The organisation chart (docs/29-org-hierarchy.md, docs/30-approval-resolvers.md "PR A"): a workspace's layout of
// levels, its units with a dated head each, and each person's dated home unit. Settings › Organisation edits it.
//
// Who may do what: 'hr_manage' (HR and admins) reads and changes the chart. Row security keeps workspaces apart;
// these checks decide everything else. The database refuses a loop, a unit that is not deeper than its parent and a
// level change that would break either (migration 052); this module turns those refusals into clear errors.
//
// Before the admin confirms, anything may change, including the layout. Afterwards only the safe changes of docs/29
// decision 14 are allowed: renaming and adding levels, letting a level nest, moving people and units, changing heads.
// Every write ends with dashboard.org_sync_reports_to, which refuses two heads reporting to each other and, once the
// chart is confirmed, keeps memberships.reports_to equal to each person's nearest head, so approvals, attendance and
// the call floor follow the chart without reading it themselves.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { emit } from './outbox.ts';
import { channels } from './realtime.ts';
import { localToday, members, settings, type Member } from './attendance.ts';
import { isDate } from './attendance-rules.ts';

export const presets = {
  contact_center: {
    label: 'Contact center', description: 'The default. Sites hold accounts or lines of business, and teams under them.',
    levels: [{ name: 'CEO', nests: false }, { name: 'Site', nests: false }, { name: 'Account / LOB', nests: false }, { name: 'Team', nests: true }]
  },
  corporate: {
    label: 'Corporate', description: 'Head office teams that divide by department, not by site.',
    levels: [{ name: 'CEO', nests: false }, { name: 'Department', nests: false }, { name: 'Team', nests: true }]
  },
  small_team: {
    label: 'Small team', description: 'One owner and the rest. Levels can be renamed on the next step.',
    levels: [{ name: 'Owner', nests: false }, { name: 'Team', nests: true }]
  }
} as const;
type Layout = keyof typeof presets;
const isLayout = (value: unknown): value is Layout => typeof value === 'string' && Object.hasOwn(presets, value);

type Level = { id: string; position: number; name: string; nests: boolean };
type UnitRow = {
  id: string; slug: string; name: string; code: string | null; levelId: string; parentId: string | null; executive: boolean; defaultHome: boolean;
  expected: number | null; about: string; createdAt: Date; createdBy: string | null; updatedAt: Date; updatedBy: string | null;
  headId: string | null; headSince: string | null; headRow: boolean;
};
type Placement = { userId: string; unitId: string; since: string | null };

const text = (value: unknown, max: number, code: string, required = true) => {
  if (value === null && !required) return '';
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) return reject(400, code);
  return value.trim();
};
const unitCode = (value: unknown) => {
  if (value === null || value === '') return null;
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z0-9]{1,5}$/.test(code)) return reject(400, 'invalid_unit_code');
  return code;
};
const day = (value: unknown, fallback: string) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (!isDate(value) || value < '2000-01-01') return reject(400, 'invalid_start_date');
  return value;
};
const changed = (tenant: string) => emit(channels.all(tenant), 'org');

// ---------- Reading the chart ----------

// Everything the setup screen and the profile pages need, as of the workspace's today. Runs as the tenant role;
// people come from `people` (read earlier as the control role).
async function chart(db: Client, tenant: string, today: string, people: Member[]) {
  const { rows: [config] } = await db.query(`SELECT layout, confirmed_at AS "confirmedAt", confirmed_by AS "confirmedBy" FROM dashboard.org_settings WHERE tenant_id = $1`, [tenant]);
  const { rows: levels } = await db.query(`SELECT id, position, name, nests FROM dashboard.org_levels WHERE tenant_id = $1 ORDER BY position`, [tenant]) as { rows: Level[] };
  const { rows: units } = await db.query(`SELECT u.id, u.slug, u.name, u.code, u.level_id AS "levelId", u.parent_id AS "parentId", u.executive, u.default_home AS "defaultHome",
      u.expected_people AS expected, u.about, u.created_at AS "createdAt", u.created_by AS "createdBy", u.updated_at AS "updatedAt", u.updated_by AS "updatedBy",
      h.user_id AS "headId", h.starts_on::text AS "headSince", h.id IS NOT NULL AS "headRow"
    FROM dashboard.org_units u
    LEFT JOIN LATERAL (SELECT x.id, x.user_id, x.starts_on FROM dashboard.org_unit_heads x WHERE (x.tenant_id, x.unit_id) = (u.tenant_id, u.id) AND x.starts_on <= $2::date
      ORDER BY x.starts_on DESC, x.created_at DESC LIMIT 1) h ON true
    WHERE u.tenant_id = $1`, [tenant, today]) as { rows: UnitRow[] };
  const active = people.filter((member) => member.active && member.role !== 'viewer');
  const { rows: placed } = await db.query(`SELECT m.user_id AS "userId", dashboard.org_home_unit($1, m.user_id, $2::date) AS "unitId",
      (SELECT p.starts_on::text FROM dashboard.org_placements p WHERE p.tenant_id = $1 AND p.user_id = m.user_id AND p.starts_on <= $2::date
        ORDER BY p.starts_on DESC, p.created_at DESC LIMIT 1) AS since
    FROM unnest($3::uuid[]) AS m(user_id)`, [tenant, today, active.map((member) => member.id)]) as { rows: Placement[] };
  return { config: config as { layout: Layout; confirmedAt: Date | null; confirmedBy: string | null } | undefined, levels, units, placed, active };
}
type Chart = Awaited<ReturnType<typeof chart>>;

// The shape the screens read: each unit with its level, head (or the head standing in for a vacant post), how many
// people sit there and in its whole branch, and how many are expected.
function shapeChart(data: Chart, people: Member[]) {
  const name = (id: string | null) => people.find((member) => member.id === id)?.name ?? null;
  const byId = new Map(data.units.map((unit) => [unit.id, unit]));
  const children = (id: string) => data.units.filter((unit) => unit.parentId === id);
  const direct = (id: string) => data.placed.filter((item) => item.unitId === id).length;
  const branch = (id: string): number => direct(id) + children(id).reduce((sum, child) => sum + branch(child.id), 0);
  const activeHead = (unit: UnitRow) => unit.headId && data.active.some((member) => member.id === unit.headId) ? unit.headId : null;
  // A vacant post's stand-in: the nearest head above (decision 4).
  const standIn = (unit: UnitRow): UnitRow | null => {
    let cursor = unit.parentId ? byId.get(unit.parentId) : undefined;
    for (let steps = 0; cursor && steps < 50; steps++) {
      if (activeHead(cursor)) return cursor;
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return null;
  };
  const levelOf = (unit: UnitRow) => data.levels.find((level) => level.id === unit.levelId)!;
  const units = data.units
    .sort((a, b) => levelOf(a).position - levelOf(b).position || Number(b.executive) - Number(a.executive) || Number(a.defaultHome) - Number(b.defaultHome) || a.name.localeCompare(b.name))
    .map((unit) => {
      const head = activeHead(unit);
      const stand = head ? null : standIn(unit);
      return {
        id: unit.id, slug: unit.slug, name: unit.name, code: unit.code, levelId: unit.levelId, level: levelOf(unit).name, depth: levelOf(unit).position,
        parentId: unit.parentId, executive: unit.executive, defaultHome: unit.defaultHome, expected: unit.expected, about: unit.about,
        head: head ? { id: head, name: name(head) ?? 'Former member', since: unit.headSince } : null,
        standIn: stand ? { unitId: stand.id, unit: stand.name, name: name(stand.headId) } : null,
        placed: direct(unit.id), branch: branch(unit.id)
      };
    });
  const placements = data.placed.map((item) => ({ userId: item.userId, unitId: item.unitId, since: item.since }));
  return {
    layout: data.config?.layout ?? 'contact_center', confirmed: !!data.config?.confirmedAt, confirmedAt: data.config?.confirmedAt ?? null,
    confirmedBy: name(data.config?.confirmedBy ?? null),
    levels: data.levels.map((level) => ({ ...level, units: data.units.filter((unit) => unit.levelId === level.id).length })),
    units,
    people: data.active.map((member) => {
      const placement = placements.find((item) => item.userId === member.id);
      return { id: member.id, name: member.name, slug: member.slug, role: member.role, unitId: placement?.unitId ?? null, since: placement?.since ?? null };
    }),
    counts: {
      levels: data.levels.length, units: units.length, headsSet: units.filter((unit) => unit.head).length,
      placed: data.placed.filter((item) => !units.find((unit) => unit.id === item.unitId)?.defaultHome).length, people: data.active.length
    }
  };
}

async function load(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'hr_manage');
  // A workspace created after migration 052 gets its default chart the first time anyone opens it.
  await db.query('SELECT dashboard.org_ensure($1)', [tenant]);
  const people = await members(db, tenant);
  await enterTenant(db, tenant);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  return { workspace, people, today, data: await chart(db, tenant, today, people) };
}

export async function orgChart(db: Client, tenant: string, actor: Actor) {
  const { workspace, people, today, data } = await load(db, tenant, actor);
  return {
    canManage: workspace.permissions.includes('hr_manage'), today,
    presets: Object.entries(presets).map(([key, preset]) => ({ key, label: preset.label, description: preset.description, levels: preset.levels.map((level) => level.name) })),
    ...shapeChart(data, people)
  };
}

// One unit's profile by its slug (H05–H07): its place on the chart, head, branch or members, and history.
export async function unitProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const { workspace, people, today, data } = await load(db, tenant, actor);
  const shaped = shapeChart(data, people);
  const unit = shaped.units.find((item) => item.slug === slug.toLowerCase());
  if (!unit) return reject(404, 'unit_not_found');
  const raw = data.units.find((item) => item.id === unit.id)!;
  const name = (id: string | null) => people.find((member) => member.id === id)?.name ?? null;
  const parent = shaped.units.find((item) => item.id === unit.parentId) ?? null;
  // The site (level 1) this unit sits in, for "under Operations · Manila site branch".
  let site = parent;
  while (site && site.depth > 1) site = shaped.units.find((item) => item.id === site!.parentId) ?? null;
  const children = shaped.units.filter((item) => item.parentId === unit.id);
  const branchIds = new Set<string>([unit.id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const item of shaped.units) if (item.parentId && branchIds.has(item.parentId) && !branchIds.has(item.id)) { branchIds.add(item.id); grew = true; }
  }
  const branchUnits = shaped.units.filter((item) => branchIds.has(item.id));
  const { rows: events } = await db.query(`SELECT summary, created_at AS "createdAt", actor_id AS "actorId" FROM dashboard.org_unit_events
    WHERE tenant_id = $1 AND unit_id = $2 ORDER BY created_at DESC LIMIT 30`, [tenant, unit.id]);
  // Members are the people whose home unit this is; a head who sits elsewhere (a VP heading a site) is shown as head only.
  const memberList = shaped.people.filter((person) => person.unitId === unit.id)
    .map((person) => ({ ...person, isHead: unit.head?.id === person.id }))
    .sort((a, b) => Number(b.isHead) - Number(a.isHead) || a.name.localeCompare(b.name));
  return {
    canManage: workspace.permissions.includes('hr_manage'), today, confirmed: shaped.confirmed,
    unit: { ...unit, parent: parent ? { id: parent.id, slug: parent.slug, name: parent.name, level: parent.level } : null,
      site: site && site.id !== unit.id && site.id !== parent?.id ? { slug: site.slug, name: site.name } : null },
    children,
    members: memberList,
    stats: {
      placed: unit.branch, expected: unit.expected ?? unit.branch,
      headsSet: branchUnits.filter((item) => item.head).length, units: branchUnits.length,
      vacant: branchUnits.filter((item) => !item.head).length
    },
    ownership: { createdAt: raw.createdAt, createdBy: name(raw.createdBy), updatedAt: raw.updatedAt, updatedBy: name(raw.updatedBy) },
    events: events.map((row) => ({ summary: row.summary as string, at: row.createdAt as Date, by: name(row.actorId) })),
    // For the unit drawer opened from the profile.
    levels: shaped.levels, units: shaped.units.map(({ id, name: unitName, depth, levelId, parentId }) => ({ id, name: unitName, depth, levelId, parentId })), people: shaped.people
  };
}

// ---------- Writes ----------

async function event(db: Client, tenant: string, unit: string, actor: string, summary: string) {
  await db.query('INSERT INTO dashboard.org_unit_events (tenant_id, unit_id, actor_id, summary) VALUES ($1, $2, $3, $4)', [tenant, unit, actor, summary.slice(0, 300)]);
}

// Runs a write as the tenant role, then checks the chart's shape, refuses a reporting loop and (once confirmed)
// syncs reports_to, all in the same transaction, so a refused change leaves nothing behind.
async function write<T>(db: Client, tenant: string, actor: Actor, action: string, correlation: string, work: (ctx: { today: string; confirmed: boolean; people: Member[] }) => Promise<T>) {
  await context(db, tenant, actor.id, 'hr_manage');
  await db.query('SELECT dashboard.org_ensure($1)', [tenant]);
  const people = await members(db, tenant);
  await enterTenant(db, tenant);
  // One chart change at a time per workspace: the shape checks read sibling rows.
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['org:' + tenant]);
  const config = await settings(db, tenant);
  const today = await localToday(db, config.timezone);
  const { rows: [org] } = await db.query('SELECT confirmed_at IS NOT NULL AS confirmed FROM dashboard.org_settings WHERE tenant_id = $1', [tenant]);
  let result: T;
  try {
    result = await work({ today, confirmed: !!org?.confirmed, people });
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
    await enterControl(db);
    await db.query('SELECT dashboard.org_sync_reports_to($1)', [tenant]);
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    if (message === 'org_cycle') reject(409, 'org_cycle');
    if (message === 'org_level_order' || message === 'org_root_level') reject(400, 'org_level_order');
    if (message === 'org_level_in_use') reject(409, 'org_level_in_use');
    if (message === 'org_head_loop' || message === 'reports_to_loop') reject(409, 'org_head_loop');
    if (message === 'org_too_deep') reject(400, 'org_too_deep');
    if (code === '23505') reject(409, 'org_unit_exists');
    if (code === '23503') reject(409, 'org_in_use');
    if (code === '23514') reject(400, 'invalid_org_change');
    throw error;
  }
  await audit(db, actor.id, tenant, action, correlation, tenant);
  changed(tenant);
  return result;
}

// Before confirmation, switching layout keeps a half-built tree: the levels are renamed and re-nested in place, and
// each unit keeps its depth, except that units on the old bottom level go to the new bottom level and anything
// deeper than the new layout allows lands on its bottom level (every preset's bottom level nests, so that is valid).
export async function setLayout(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  if (!isLayout(body.layout)) return reject(400, 'invalid_layout');
  const layout = body.layout;
  return write(db, tenant, actor, 'org.layout', correlation, async ({ confirmed }) => {
    if (confirmed) reject(409, 'org_confirmed');
    const wanted = presets[layout].levels;
    const { rows: levels } = await db.query('SELECT id, position FROM dashboard.org_levels WHERE tenant_id = $1 ORDER BY position', [tenant]) as { rows: Level[] };
    const ids = levels.map((level) => level.id);
    for (let i = levels.length; i < wanted.length; i++) {
      const { rows: [row] } = await db.query('INSERT INTO dashboard.org_levels (tenant_id, position, name, nests) VALUES ($1, $2, $3, $4) RETURNING id',
        [tenant, i, wanted[i]!.name, wanted[i]!.nests]);
      ids.push(row.id as string);
    }
    for (let i = 0; i < wanted.length; i++) {
      await db.query('UPDATE dashboard.org_levels SET name = $3, nests = $4 WHERE tenant_id = $1 AND id = $2', [tenant, ids[i], wanted[i]!.name, wanted[i]!.nests]);
    }
    const oldBottom = levels.length - 1;
    const newBottom = wanted.length - 1;
    const target = levels.map((level) => ids[level.position === oldBottom ? newBottom : Math.min(level.position, newBottom)]!);
    // One statement, so the shape check sees the whole moved tree at once.
    await db.query(`UPDATE dashboard.org_units u SET level_id = m.target FROM unnest($2::uuid[], $3::uuid[]) AS m(source, target)
      WHERE u.tenant_id = $1 AND u.level_id = m.source AND m.source <> m.target`, [tenant, levels.map((level) => level.id), target]);
    const removed = ids.slice(wanted.length);
    if (removed.length) await db.query('DELETE FROM dashboard.org_levels WHERE tenant_id = $1 AND id = ANY ($2::uuid[])', [tenant, removed]);
    await db.query('UPDATE dashboard.org_settings SET layout = $2, updated_by = $3, updated_at = now() WHERE tenant_id = $1', [tenant, layout, actor.id]);
    return { layout };
  });
}

// Rename a level, or let it nest in itself. Turning nesting off while units nest on it is refused by the database.
export async function updateLevel(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  return write(db, tenant, actor, 'org.level_save', correlation, async () => {
    const { rows: [level] } = await db.query('SELECT name, nests FROM dashboard.org_levels WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenant, id]);
    if (!level) return reject(404, 'level_not_found');
    const name = body.name === undefined ? level.name : text(body.name, 40, 'invalid_level_name');
    if (body.nests !== undefined && typeof body.nests !== 'boolean') reject(400, 'invalid_level');
    const nests = body.nests === undefined ? level.nests : body.nests;
    await db.query('UPDATE dashboard.org_levels SET name = $3, nests = $4 WHERE tenant_id = $1 AND id = $2', [tenant, id, name, nests]);
    return { id };
  });
}

// Add a level below `after` (default: at the bottom). Never above the top level: the top unit stays the top.
// Existing units keep their levels (decision 14: "Yes, as optional").
export async function addLevel(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  const name = text(body.name, 40, 'invalid_level_name');
  if (body.nests !== undefined && typeof body.nests !== 'boolean') reject(400, 'invalid_level');
  return write(db, tenant, actor, 'org.level_add', correlation, async () => {
    const { rows: levels } = await db.query('SELECT id, position FROM dashboard.org_levels WHERE tenant_id = $1 ORDER BY position', [tenant]) as { rows: Level[] };
    if (levels.length >= 10) reject(409, 'too_many_levels');
    const after = body.after ? levels.find((level) => level.id === uuid(body.after)) : levels.at(-1);
    if (!after) return reject(404, 'level_not_found');
    const position = after.position + 1;
    await db.query('UPDATE dashboard.org_levels SET position = position + 1 WHERE tenant_id = $1 AND position >= $2', [tenant, position]);
    const { rows: [row] } = await db.query('INSERT INTO dashboard.org_levels (tenant_id, position, name, nests) VALUES ($1, $2, $3, $4) RETURNING id',
      [tenant, position, name, body.nests === true]);
    return { id: row.id as string };
  });
}

// Remove a level no unit uses; never the top level. Positions below it move up.
export async function removeLevel(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  return write(db, tenant, actor, 'org.level_remove', correlation, async () => {
    const { rows: [level] } = await db.query('SELECT position FROM dashboard.org_levels WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenant, id]);
    if (!level) return reject(404, 'level_not_found');
    if (level.position === 0) reject(409, 'org_level_in_use');
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.org_units WHERE tenant_id = $1 AND level_id = $2 LIMIT 1', [tenant, id]);
    if (rowCount) reject(409, 'org_level_in_use');
    await db.query('DELETE FROM dashboard.org_levels WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    await db.query('UPDATE dashboard.org_levels SET position = position - 1 WHERE tenant_id = $1 AND position > $2', [tenant, level.position]);
    return { id };
  });
}

// Create or change a unit: name, code, parent, level, expected people, about, the executive flag, and its head from
// a start date (null head = the post is vacant from that date).
export async function saveUnit(db: Client, tenant: string, actor: Actor, id: string | null, body: Record<string, unknown>, correlation: string) {
  return write(db, tenant, actor, 'org.unit_save', correlation, async ({ today, people }) => {
    type Current = { name: string; code: string | null; levelId: string; parentId: string | null; executive: boolean; expected: number | null; about: string; defaultHome: boolean };
    let before: Current | undefined;
    if (id) {
      ({ rows: [before] } = await db.query(`SELECT name, code, level_id AS "levelId", parent_id AS "parentId", executive, expected_people AS expected, about,
          default_home AS "defaultHome" FROM dashboard.org_units WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, id]) as { rows: Current[] });
      if (!before) return reject(404, 'unit_not_found');
    }
    const has = (key: string) => body[key] !== undefined || !id;
    const name = has('name') ? text(body.name, 60, 'invalid_unit_name') : before!.name;
    const code = body.code !== undefined ? unitCode(body.code) : before?.code ?? null;
    const about = body.about !== undefined ? text(body.about, 600, 'invalid_about', false) : before?.about ?? '';
    let expected = before?.expected ?? null;
    if (body.expected !== undefined) {
      if (body.expected !== null && (!Number.isInteger(body.expected) || (body.expected as number) < 0 || (body.expected as number) > 100000)) reject(400, 'invalid_expected_people');
      expected = body.expected as number | null;
    }
    if (body.executive !== undefined && typeof body.executive !== 'boolean') reject(400, 'invalid_unit');
    const executive = body.executive === undefined ? before?.executive ?? false : body.executive as boolean;
    // The top unit never moves; every other unit needs a parent.
    let parentId = before?.parentId ?? null;
    if (body.parentId !== undefined && !(before && before.parentId === null)) parentId = uuid(body.parentId);
    if (!id && !parentId) reject(400, 'invalid_parent');
    const { rows: levels } = await db.query('SELECT id, position, nests FROM dashboard.org_levels WHERE tenant_id = $1 ORDER BY position', [tenant]) as { rows: Level[] };
    let levelId = before?.levelId ?? null;
    if (body.levelId !== undefined && !(before && before.parentId === null)) levelId = uuid(body.levelId);
    if (!levelId && parentId) {
      // A new unit defaults to the level under its parent's, or the parent's own when that is the bottom and nests.
      const { rows: [parent] } = await db.query(`SELECT l.position, l.nests FROM dashboard.org_units u JOIN dashboard.org_levels l ON (l.tenant_id, l.id) = (u.tenant_id, u.level_id)
        WHERE u.tenant_id = $1 AND u.id = $2`, [tenant, parentId]);
      if (!parent) return reject(404, 'unit_not_found');
      levelId = (levels.find((level) => level.position === parent.position + 1) ?? (parent.nests ? levels.find((level) => level.position === parent.position) : undefined))?.id ?? null;
      if (!levelId) reject(400, 'org_level_order');
    }
    if (executive && !before?.executive) await db.query('UPDATE dashboard.org_units SET executive = false WHERE tenant_id = $1 AND executive', [tenant]);
    if (!id) {
      const { rows: [row] } = await db.query(`INSERT INTO dashboard.org_units (tenant_id, slug, name, code, level_id, parent_id, executive, expected_people, about, created_by, updated_by)
        VALUES ($1, dashboard.org_unit_slug($1, $2), $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`, [tenant, name, code, levelId, parentId, executive, expected, about, actor.id]);
      id = row.id as string;
      await event(db, tenant, id, actor.id, 'Unit created');
    } else {
      await db.query(`UPDATE dashboard.org_units SET name = $3, code = $4, level_id = $5, parent_id = $6, executive = $7, expected_people = $8, about = $9,
          updated_by = $10, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [tenant, id, name, code, levelId, parentId, executive, expected, about, actor.id]);
      const b = before!;
      const unitName = async (unit: string | null) => unit ? (await db.query('SELECT name FROM dashboard.org_units WHERE tenant_id = $1 AND id = $2', [tenant, unit])).rows[0]?.name as string : '';
      const notes = [
        b.name !== name && `Renamed from ${b.name} to ${name}`,
        b.code !== code && `Code changed to ${code ?? 'none'}`,
        b.parentId !== parentId && `Moved under ${await unitName(parentId)}`,
        b.levelId !== levelId && 'Level changed',
        b.expected !== expected && `Expected people changed to ${expected ?? 'as placed'}`,
        b.executive !== executive && (executive ? 'Made the executive unit' : 'No longer the executive unit'),
        b.about !== about && 'About changed'
      ].filter(Boolean) as string[];
      for (const summary of notes) await event(db, tenant, id, actor.id, summary);
    }
    if (body.head !== undefined) {
      const head = body.head === null ? null : uuid(body.head);
      if (head && !people.some((member) => member.id === head && member.active)) reject(400, 'invalid_head');
      const since = day(body.headSince, today);
      const { rows: [current] } = await db.query(`SELECT user_id FROM dashboard.org_unit_heads WHERE tenant_id = $1 AND unit_id = $2 AND starts_on <= $3::date
        ORDER BY starts_on DESC, created_at DESC LIMIT 1`, [tenant, id, since]);
      if (!current || current.user_id !== head) {
        await db.query(`INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on, created_by) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (tenant_id, unit_id, starts_on) DO UPDATE SET user_id = excluded.user_id, created_by = excluded.created_by, created_at = now()`,
          [tenant, id, head, since, actor.id]);
        const who = people.find((member) => member.id === head)?.name;
        await event(db, tenant, id, actor.id, head ? `${who} became the head from ${since}` : `Head post vacant from ${since}`);
      }
    }
    const { rows: [saved] } = await db.query('SELECT slug FROM dashboard.org_units WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    return { id, slug: saved.slug as string };
  });
}

// Remove a unit that holds no units and nobody's home; never the top unit or General.
export async function removeUnit(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  return write(db, tenant, actor, 'org.unit_remove', correlation, async ({ today }) => {
    const { rows: [unit] } = await db.query('SELECT parent_id AS "parentId", default_home AS "defaultHome" FROM dashboard.org_units WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenant, id]);
    if (!unit) return reject(404, 'unit_not_found');
    if (!unit.parentId || unit.defaultHome) reject(409, 'unit_required');
    const { rowCount: kids } = await db.query('SELECT 1 FROM dashboard.org_units WHERE tenant_id = $1 AND parent_id = $2 LIMIT 1', [tenant, id]);
    if (kids) reject(409, 'unit_has_units');
    const { rows: [home] } = await db.query(`SELECT count(*)::int AS n FROM dashboard.memberships m WHERE m.tenant_id = $1 AND m.active
      AND dashboard.org_home_unit($1, m.user_id, $3::date) = $2`, [tenant, id, today]);
    const { rowCount: later } = await db.query('SELECT 1 FROM dashboard.org_placements WHERE tenant_id = $1 AND unit_id = $2 AND starts_on > $3::date LIMIT 1', [tenant, id, today]);
    if (home.n || later) reject(409, 'unit_has_people');
    await db.query('DELETE FROM dashboard.org_units WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    return { id };
  });
}

// Place a person in a unit (their home unit) from a date.
export async function place(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  const user = uuid(body.userId);
  const unit = uuid(body.unitId);
  return write(db, tenant, actor, 'org.place', correlation, async ({ today, people }) => {
    if (!people.some((member) => member.id === user && member.active)) reject(404, 'member_not_found');
    const since = day(body.startsOn, today);
    const { rows: [target] } = await db.query('SELECT name FROM dashboard.org_units WHERE tenant_id = $1 AND id = $2', [tenant, unit]);
    if (!target) return reject(404, 'unit_not_found');
    const { rows: [from] } = await db.query('SELECT u.id, u.name FROM dashboard.org_units u WHERE u.tenant_id = $1 AND u.id = dashboard.org_home_unit($1, $2, $3::date)', [tenant, user, since]);
    if (from?.id === unit) return { userId: user, unitId: unit };
    await db.query(`INSERT INTO dashboard.org_placements (tenant_id, user_id, unit_id, starts_on, created_by) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (tenant_id, user_id, starts_on) DO UPDATE SET unit_id = excluded.unit_id, created_by = excluded.created_by, created_at = now()`,
      [tenant, user, unit, since, actor.id]);
    const who = people.find((member) => member.id === user)?.name ?? 'Someone';
    await event(db, tenant, unit, actor.id, `${who} joined${from ? ` from ${from.name}` : ''} on ${since}`);
    if (from) await event(db, tenant, from.id, actor.id, `${who} moved to ${target.name} on ${since}`);
    return { userId: user, unitId: unit };
  });
}

// Confirm the chart (decision 13): the layout is fixed from now on and reports_to follows the chart.
export async function confirm(db: Client, tenant: string, actor: Actor, correlation: string) {
  return write(db, tenant, actor, 'org.confirm', correlation, async ({ confirmed }) => {
    if (confirmed) reject(409, 'org_confirmed');
    await db.query('UPDATE dashboard.org_settings SET confirmed_at = now(), confirmed_by = $2, updated_by = $2, updated_at = now() WHERE tenant_id = $1', [tenant, actor.id]);
    return { confirmed: true };
  });
}

export async function orgRoute(db: Client, tenant: string, actor: Actor, method: string, part: string | undefined, child: string | undefined,
  body: Record<string, unknown>, correlation: string) {
  if (!part && method === 'GET') return orgChart(db, tenant, actor);
  if (part === 'layout' && !child && method === 'PUT') return setLayout(db, tenant, actor, body, correlation);
  if (part === 'confirm' && !child && method === 'POST') return confirm(db, tenant, actor, correlation);
  if (part === 'placements' && !child && method === 'PUT') return place(db, tenant, actor, body, correlation);
  if (part === 'levels') {
    if (method === 'POST' && !child) return addLevel(db, tenant, actor, body, correlation);
    if (method === 'PATCH' && child) return updateLevel(db, tenant, actor, uuid(child), body, correlation);
    if (method === 'DELETE' && child) return removeLevel(db, tenant, actor, uuid(child), correlation);
  }
  if (part === 'units') {
    if (method === 'POST' && !child) return saveUnit(db, tenant, actor, null, body, correlation);
    if (method === 'GET' && child) return unitProfile(db, tenant, actor, child);
    if (method === 'PATCH' && child) return saveUnit(db, tenant, actor, uuid(child), body, correlation);
    if (method === 'DELETE' && child) return removeUnit(db, tenant, actor, uuid(child), correlation);
  }
  return undefined;
}
