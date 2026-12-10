// Runs during the Vercel build. When the project has a database (for example Neon added from Vercel's
// Storage tab, which sets DATABASE_URL to the owner login), it applies migrations, creates or updates the
// restricted dashboard_runtime login the app connects as, and seeds the demo once, on an empty database.
// The seeded demo passwords are printed once, in that first build's log.
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { passwordHash } from '../server/auth.ts';
import { demoPassword, runtimePassword } from '../server/db.ts';

const app = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
const admin = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL_UNPOOLED ?? process.env.POSTGRES_URL_NON_POOLING ?? app;
if (!app || !admin) {
  console.warn('vercel-db: no DATABASE_URL, so the database was not set up. Add a Postgres database to the project and redeploy.');
  process.exit(0);
}
if (new URL(admin).username === 'dashboard_runtime') {
  console.log('vercel-db: DATABASE_URL is the runtime login, so migrations are left to npm run db:migrate.');
  process.exit(0);
}
const source = ['DATABASE_ADMIN_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING', 'DATABASE_URL', 'POSTGRES_URL'].find((name) => process.env[name]);
console.log(`vercel-db: setting up the database from ${source} on ${new URL(admin).hostname}`);
process.env.DATABASE_ADMIN_URL = admin;
process.env.RUNTIME_PASSWORD = runtimePassword(decodeURIComponent(new URL(app).password));
await import('./migrate.ts');

const db = new pg.Client({ connectionString: admin });
await db.connect();
const { rows: [{ users }] } = await db.query('SELECT count(*)::int AS users FROM dashboard.users');
// Databases seeded before Data Hub existed get its sample directory once (it adds nothing when filled).
if (users) {
  const added = await (await import('./seed-data-hub.ts')).seedDataHub(db);
  if (added) console.log(`vercel-db: added ${added} sample Data Hub records.`);
  const agents = await (await import('./seed-ai-agents.ts')).seedAiAgents(db);
  if (agents) console.log(`vercel-db: added ${agents} sample assistants.`);
  // The Finance demo account; on a public demo its password is replaced by the shared one below.
  for (const account of await (await import('./seed-finance.ts')).seedFinance(db)) console.log(`vercel-db: added ${account.user}: ${account.password}`);
  const hr = await (await import('./seed-hr.ts')).seedHr(db);
  if (hr.shifts || hr.credentials.length) console.log(`vercel-db: HR demo: ${hr.shifts} shifts${hr.credentials.length ? ', added ns-hr' : ''}.`);
  // Attendance (migration 048): rules, templates, two weeks of clocked time, rates and a locked pay period.
  const time = await (await import('./seed-attendance.ts')).seedAttendance(db);
  if (time.entries) console.log(`vercel-db: attendance demo: ${time.entries} clocked entries.`);
  const campaigns = await (await import('./seed-campaigns.ts')).seedCampaigns(db);
  if (campaigns) console.log(`vercel-db: added ${campaigns} demo campaigns.`);
  const renamed = await (await import('./seed-names.ts')).seedNames(db);
  if (renamed) console.log(`vercel-db: gave ${renamed} demo accounts their full names.`);
  // Company names written since migration 043 ran (by code that still wrote people.company) become companies too.
  const { rows: [{ linked }] } = await db.query('SELECT dashboard.companies_from_contacts() AS linked');
  if (linked) console.log(`vercel-db: linked ${linked} contacts to companies.`);
  // Company details and ideal customer profiles for the demo companies (migration 045); fills only what is empty.
  const icp = await (await import('./seed-icp.ts')).seedIcp(db);
  if (icp) console.log(`vercel-db: filled ${icp} demo company details and ideal customer profiles.`);
  // The demo approval setup (migration 048): groups, profiles and switched-off rules, added once.
  if (await (await import('./seed-approvals.ts')).seedApprovals(db)) console.log('vercel-db: added the demo approval profiles.');
  // The demo organisation chart (migration 052), replacing Northstar's default chart once while nobody has edited it.
  if (await (await import('./seed-org.ts')).seedOrg(db)) console.log('vercel-db: added the demo organisation chart.');
}
await db.end();
if (users === 0) {
  console.log('vercel-db: seeding the demo. On a public demo the per-account passwords below are replaced by the shared one.');
  await import('./seed.ts');
} else {
  console.log('vercel-db: demo data already present, not re-seeding.');
}
// The function defaults DEMO_AUTH and DEMO_AUTH_PUBLIC to 1 (scripts/build-vercel.ts), so the build does too.
const shared = demoPassword({ ...process.env, DEMO_AUTH: process.env.DEMO_AUTH ?? '1', DEMO_AUTH_PUBLIC: process.env.DEMO_AUTH_PUBLIC ?? '1' });
if (shared) {
  const owner = new pg.Client({ connectionString: admin });
  await owner.connect();
  try {
    // Logins of requested demos (server/demo.ts) keep the password their requester was sent.
    const { rows } = await owner.query(`SELECT user_id FROM dashboard.demo_credentials
      WHERE user_id NOT IN (SELECT user_id FROM dashboard.demo_accounts)`);
    for (const { user_id } of rows) {
      const salt = randomBytes(16).toString('hex');
      await owner.query('UPDATE dashboard.demo_credentials SET salt=$2, password_hash=$3 WHERE user_id=$1', [user_id, salt, await passwordHash(shared, salt)]);
    }
    console.log(`vercel-db: public demo, so all ${rows.length} demo accounts share the password the sign-in picker fills in.`);
  } finally {
    await owner.end();
  }
}
console.log('vercel-db: database ready');
