// Runs during the Vercel build. When the project has a database (for example Neon added from Vercel's
// Storage tab, which sets DATABASE_URL to the owner login), it applies migrations, creates or updates the
// restricted dashboard_runtime login the app connects as, and seeds the demo once, on an empty database.
// The seeded demo passwords are printed once, in that first build's log.
import pg from 'pg';
import { runtimePassword } from '../server/db.ts';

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
await db.end();
if (users === 0) {
  console.log('vercel-db: seeding the demo. These are the demo passwords; they are not shown again:');
  await import('./seed.ts');
} else {
  console.log('vercel-db: demo data already present, not re-seeding.');
}
console.log('vercel-db: database ready');
