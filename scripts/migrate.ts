// Applies db/migrations in order to a hosted or local database, once each, then creates the runtime login.
// Run it as the database owner (DATABASE_ADMIN_URL), never as the runtime login the app uses.
// Locally, scripts/check-local.sh still applies the same files with psql on a disposable cluster.
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const connectionString = process.env.DATABASE_ADMIN_URL;
if (!connectionString) throw new Error('Set DATABASE_ADMIN_URL to the database owner connection string');
const runtimePassword = process.env.RUNTIME_PASSWORD;
const db = new pg.Client({ connectionString });
await db.connect();
try {
  await db.query('CREATE TABLE IF NOT EXISTS public.cc_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const applied = new Set((await db.query('SELECT name FROM public.cc_schema_migrations')).rows.map((row) => row.name));
  for (const name of (await readdir('db/migrations')).filter((file) => file.endsWith('.sql') && !file.startsWith('.')).sort()) {
    // Dotfiles are skipped: macOS writes ._name.sql metadata files beside each file on non-APFS volumes.
    if (applied.has(name)) continue;
    // Each file is applied with its tracking row in one transaction, so the files' own BEGIN/COMMIT lines
    // and psql meta-commands such as \set are left out; the transaction stops on the first error instead.
    const sql = (await readFile(`db/migrations/${name}`, 'utf8')).split('\n')
      .filter((line) => !line.startsWith('\\') && !/^(BEGIN|COMMIT);\s*$/i.test(line.trim())).join('\n');
    await db.query('BEGIN');
    try {
      await db.query(sql);
      await db.query('INSERT INTO public.cc_schema_migrations (name) VALUES ($1)', [name]);
      await db.query('COMMIT');
      console.log(`applied ${name}`);
    } catch (error) {
      await db.query('ROLLBACK');
      throw new Error(`Migration ${name} failed: ${(error as Error).message}`);
    }
  }
  const { rowCount } = await db.query("SELECT 1 FROM pg_roles WHERE rolname='dashboard_runtime'");
  if (!rowCount) {
    if (!runtimePassword || runtimePassword.length < 16) throw new Error('Set RUNTIME_PASSWORD (16+ characters) to create the dashboard_runtime login');
    await db.query(`CREATE ROLE dashboard_runtime LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${db.escapeLiteral(runtimePassword)}`);
    await db.query('GRANT dashboard_control, dashboard_tenant TO dashboard_runtime WITH INHERIT FALSE, SET TRUE');
    console.log('created dashboard_runtime');
  } else if (runtimePassword) {
    await db.query(`ALTER ROLE dashboard_runtime PASSWORD ${db.escapeLiteral(runtimePassword)}`);
    console.log('updated dashboard_runtime password');
  }
} finally {
  await db.end();
}
