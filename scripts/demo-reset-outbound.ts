// Demo only: starts outbound campaigns over, so a demo shows the numbers counting up from zero (dialing, reached,
// to dial, lines busy) while the DEMO_SIMULATION simulator works the lists again.
//
//   npm run demo:reset-outbound                       # Northstar, on the local Docker database
//   npm run demo:reset-outbound -- --workspace acme   # another workspace, by slug
//   npm run demo:reset-outbound -- --dry-run          # only print what it would reset
//   DATABASE_ADMIN_URL=... npm run demo:reset-outbound -- --yes   # a database that is not on this machine
//
// Which campaigns: every outbound campaign in the workspace that is running or paused, plus the seeded collections
// campaigns (demo_loop, migration 039), which are set running again. Completed, draft and archived campaigns are left
// alone. For each one, in one transaction:
// - its calls are deleted, with the rows that only exist for them (recordings and customer ratings cascade);
//   links from conversations, voice and dialer sessions are cleared, so those records stay;
// - every contact goes back to not yet dialed (do-not-call people stay skipped).
// Leads the campaigns created stay: they belong to the CRM and to points, not to the campaign's counters.
// Runs as the database owner (like the seed), so row-level security does not apply; the workspace filter is explicit.
import pg from 'pg';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const workspace = option('--workspace') ?? 'northstar';
const dryRun = flag('--dry-run');

const url = process.env.DATABASE_ADMIN_URL ?? process.env.LOCAL_DATABASE_ADMIN_URL
  ?? 'postgresql://cc_owner:local-only-owner-password@127.0.0.1:55432/contact_center';
const host = new URL(url).hostname;
// A hosted demo database is shared: resetting it needs an explicit --yes.
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) && !flag('--yes')) {
  console.error(`Refusing to reset a database on ${host} without --yes.`);
  process.exit(1);
}

const db = new pg.Client({ connectionString: url });
await db.connect();
try {
  await db.query('BEGIN');
  const { rows: [tenant] } = await db.query('SELECT id, display_name FROM dashboard.tenants WHERE slug = $1', [workspace]);
  if (!tenant) throw new Error(`No workspace with the slug "${workspace}".`);
  const { rows: campaigns } = await db.query(`SELECT id, name, status, demo_loop FROM dashboard.campaigns
    WHERE tenant_id = $1 AND direction = 'outbound' AND archived_at IS NULL AND (status IN ('active', 'paused') OR demo_loop)
    ORDER BY name FOR UPDATE`, [tenant.id]);
  if (!campaigns.length) {
    console.log(`No running or paused outbound campaigns in ${tenant.display_name}; nothing to reset.`);
    await db.query('ROLLBACK');
    process.exit(0);
  }
  const ids = campaigns.map((row) => row.id as string);
  const params = [tenant.id, ids];
  const calls = `SELECT id FROM dashboard.calls WHERE tenant_id = $1 AND campaign_id = ANY($2::uuid[])`;

  // Clear the links that would block deleting the calls; the records themselves stay.
  await db.query(`UPDATE dashboard.campaign_contacts SET call_id = NULL WHERE tenant_id = $1 AND call_id IN (${calls})`, params);
  await db.query(`UPDATE dashboard.conversations SET call_id = NULL WHERE tenant_id = $1 AND call_id IN (${calls})`, params);
  await db.query(`UPDATE dashboard.voice_sessions SET call_id = NULL WHERE tenant_id = $1 AND call_id IN (${calls})`, params);
  await db.query(`UPDATE dashboard.dialer_calls SET call_id = NULL WHERE tenant_id = $1 AND call_id IN (${calls})`, params);
  const deleted = (await db.query('DELETE FROM dashboard.calls WHERE tenant_id = $1 AND campaign_id = ANY($2::uuid[])', params)).rowCount ?? 0;
  const contacts = (await db.query(`UPDATE dashboard.campaign_contacts SET status = 'pending', attempts = 0, updated_at = now()
    WHERE tenant_id = $1 AND campaign_id = ANY($2::uuid[]) AND status <> 'skipped'`, params)).rowCount ?? 0;
  await db.query(`UPDATE dashboard.campaigns SET status = 'active', updated_at = now()
    WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND demo_loop AND status <> 'active'`, params);

  for (const row of campaigns) console.log(`  ${row.name} (${row.demo_loop ? 'running' : row.status})`);
  console.log(`${dryRun ? 'Would reset' : 'Reset'} ${campaigns.length} outbound campaigns in ${tenant.display_name}: `
    + `${deleted} calls removed, ${contacts} contacts back to not yet dialed.`);
  await db.query(dryRun ? 'ROLLBACK' : 'COMMIT');
  if (!dryRun) console.log('With DEMO_SIMULATION=1 the simulator starts dialing again within a few seconds.');
} catch (error) {
  await db.query('ROLLBACK').catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
