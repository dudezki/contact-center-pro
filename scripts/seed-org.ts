// Demo organisation chart for Northstar (docs/29-org-hierarchy.md): the Contact center layout with a CEO, a Main
// office, a Manila site with an Operations account and Team A (and a nested Team Aa), and a Cebu site, so the setup
// screen and the unit profiles have something real to show, including vacant posts.
//
// It replaces Northstar's default chart (migration 052) only while that chart is untouched: not confirmed and never
// edited by anyone. It is left unconfirmed on purpose: confirming makes memberships.reports_to follow the chart, and
// the demo's reporting lines (who may barge, whose leave a manager decides) stay as scripts/seed.ts set them until an
// admin presses Confirm. The placements match those lines anyway: the three agents sit in Team A under Nate (ns-manager),
// Ana in the Main office under the CEO. Safe on every deploy (scripts/vercel-db.ts).
import type pg from 'pg';

export async function seedOrg(db: pg.Client | pg.PoolClient) {
  const { rows: [tenant] } = await db.query("SELECT id FROM dashboard.tenants WHERE slug = 'northstar'");
  if (!tenant) return false;
  const ns = tenant.id as string;
  await db.query('SELECT dashboard.org_ensure($1)', [ns]);
  const { rows: [state] } = await db.query(`SELECT s.confirmed_at IS NOT NULL AS confirmed,
      EXISTS (SELECT FROM dashboard.org_unit_events e WHERE e.tenant_id = s.tenant_id AND e.actor_id IS NOT NULL) AS edited,
      EXISTS (SELECT FROM dashboard.org_units u WHERE u.tenant_id = s.tenant_id AND u.slug = 'manila-site') AS sampled
    FROM dashboard.org_settings s WHERE s.tenant_id = $1`, [ns]);
  if (!state || state.confirmed || state.edited || state.sampled) return false;

  const { rows: members } = await db.query(`SELECT u.subject, u.id FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND m.active`, [ns]);
  const id = new Map(members.map((row) => [row.subject as string, row.id as string]));
  const admin = id.get('ns-admin');
  if (!admin) return false;

  // The default chart goes: children before parents, then the levels.
  await db.query('DELETE FROM dashboard.org_placements WHERE tenant_id = $1', [ns]);
  await db.query('DELETE FROM dashboard.org_unit_heads WHERE tenant_id = $1', [ns]);
  await db.query(`WITH RECURSIVE tree AS (
      SELECT id, 0 AS depth FROM dashboard.org_units WHERE tenant_id = $1 AND parent_id IS NULL
      UNION ALL SELECT u.id, t.depth + 1 FROM dashboard.org_units u JOIN tree t ON u.parent_id = t.id WHERE u.tenant_id = $1)
    SELECT id FROM tree ORDER BY depth DESC`, [ns]).then(async ({ rows }) => {
    for (const row of rows) await db.query('DELETE FROM dashboard.org_units WHERE tenant_id = $1 AND id = $2', [ns, row.id]);
  });
  await db.query('DELETE FROM dashboard.org_levels WHERE tenant_id = $1', [ns]);
  await db.query("UPDATE dashboard.org_settings SET layout = 'contact_center' WHERE tenant_id = $1", [ns]);

  const level: string[] = [];
  for (const [position, name, nests] of [[0, 'CEO', false], [1, 'Site', false], [2, 'Account / LOB', false], [3, 'Team', true]] as const) {
    const { rows: [row] } = await db.query('INSERT INTO dashboard.org_levels (tenant_id, position, name, nests) VALUES ($1, $2, $3, $4) RETURNING id', [ns, position, name, nests]);
    level.push(row.id as string);
  }
  const unit = async (slug: string, name: string, code: string | null, depth: number, parent: string | null,
    extra: { executive?: boolean; defaultHome?: boolean; expected?: number; about?: string } = {}) => {
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.org_units (tenant_id, slug, name, code, level_id, parent_id, executive, default_home,
        expected_people, about, created_by, updated_by, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, now() - interval '60 days', now() - interval '60 days') RETURNING id`,
      [ns, slug, name, code, level[depth], parent, extra.executive ?? false, extra.defaultHome ?? false, extra.expected ?? null, extra.about ?? '', admin]);
    return row.id as string;
  };
  const ceo = await unit('ceo', 'CEO', null, 0, null, { about: 'The top of the chart. Every reporting line ends here.' });
  const office = await unit('main-office', 'Main office', 'MO', 1, ceo, { executive: true, expected: 6,
    about: 'Head office: the CEO\'s own team, HR and Finance. Shown first on the chart.' });
  const manila = await unit('manila-site', 'Manila site', 'MNL', 1, ceo, { expected: 40,
    about: 'The Manila operations site. Its head stays home in the site and approves the whole branch.' });
  const ops = await unit('operations', 'Operations', 'OPS', 2, manila, { expected: 30,
    about: 'Inbound and outbound operations on the Manila floor. The head post is vacant, so the site head stands in.' });
  const teamA = await unit('team-a', 'Team A', 'A', 3, ops, { expected: 14,
    about: 'A dialing team on the Manila floor. Its head approves the team\'s requests and sees their attendance.' });
  const teamAa = await unit('team-aa', 'Team Aa', 'AA', 3, teamA, { expected: 6, about: 'A new team nested under Team A, still hiring.' });
  await unit('cebu-site', 'Cebu site', 'CEB', 1, ceo, { expected: 8, about: 'The second site, opening next quarter.' });
  const general = await unit('general', 'General', 'GEN', 3, ceo, { defaultHome: true, about: 'Where people sit until they are placed in a unit.' });

  const since = "current_date - 60";
  const head = (unitId: string, subject: string) => db.query(`INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on, created_by)
    VALUES ($1, $2, $3, ${since}, $4)`, [ns, unitId, id.get(subject), admin]);
  await head(ceo, 'ns-admin');
  await head(office, 'ns-admin');
  if (id.has('ns-manager')) { await head(manila, 'ns-manager'); await head(teamA, 'ns-manager'); }
  const place = async (subject: string, unitId: string) => {
    if (!id.has(subject)) return;
    await db.query(`INSERT INTO dashboard.org_placements (tenant_id, user_id, unit_id, starts_on, created_by) VALUES ($1, $2, $3, ${since}, $4)`,
      [ns, id.get(subject), unitId, admin]);
  };
  for (const subject of ['ns-admin', 'ns-hr', 'ns-finance', 'ana.cruz']) await place(subject, office);
  for (const subject of ['ns-manager', 'ns-quality']) await place(subject, manila);
  for (const subject of ['ns-agent', 'maya.reyes', 'leo.tan']) await place(subject, teamA);

  for (const unitId of [ceo, office, manila, ops, teamA, teamAa, general]) {
    await db.query(`INSERT INTO dashboard.org_unit_events (tenant_id, unit_id, summary, created_at) VALUES ($1, $2, 'Created with the sample chart', now() - interval '60 days')`, [ns, unitId]);
  }
  await db.query(`INSERT INTO dashboard.org_unit_events (tenant_id, unit_id, summary, created_at) SELECT $1, u.id, 'Created with the sample chart', now() - interval '60 days'
    FROM dashboard.org_units u WHERE u.tenant_id = $1 AND u.slug = 'cebu-site'`, [ns]);
  return true;
}
