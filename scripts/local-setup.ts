// Sets up the local copy against the Docker database (docker-compose.yml, docs/18-run-locally.md):
// waits for PostgreSQL, applies new migrations, creates the dashboard_runtime login, seeds the demo once, and
// writes .env (runtime connection, local secrets) and .local/demo-accounts.json (the demo sign-ins).
// Safe to run again: migrations apply once, the seed runs only on an empty database, and .env keeps its values.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import { seedCampaigns } from './seed-campaigns.ts';
import { seedNames } from './seed-names.ts';
import { seedOrg } from './seed-org.ts';
import { passwordHash } from '../server/auth.ts';

const admin = process.env.LOCAL_DATABASE_ADMIN_URL ?? 'postgresql://cc_owner:local-only-owner-password@127.0.0.1:55432/contact_center';
const host = new URL(admin);
if (!['127.0.0.1', 'localhost'].includes(host.hostname)) throw new Error('local-setup only runs against a database on this machine');

// .env: keep what is there, add what is missing.
const env = new Map<string, string>();
const lines = existsSync('.env') ? readFileSync('.env', 'utf8').split('\n') : [];
for (const line of lines) { const match = /^([A-Z0-9_]+)=(.*)$/.exec(line); if (match) env.set(match[1]!, match[2]!); }
const fresh = (bytes = 24) => randomBytes(bytes).toString('base64url');
const runtimePassword = env.get('LOCAL_RUNTIME_PASSWORD') ?? fresh();
const defaults: [string, string][] = [
  ['DATABASE_URL', `postgresql://dashboard_runtime:${runtimePassword}@127.0.0.1:${host.port || 5432}/contact_center`],
  ['LOCAL_RUNTIME_PASSWORD', runtimePassword],
  ['HOST', '127.0.0.1'], ['PORT', '4173'], ['APP_ORIGIN', 'http://127.0.0.1:4173'],
  ['DEMO_AUTH', '1'], ['DEMO_SIMULATION', '1'],
  ['INTEGRATIONS_SECRET', fresh(32)],
  // Voice agents: the app signs worker tokens with this. Add LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET
  // (or connect LiveKit in Telephony) to make real test calls.
  ['VOICE_AGENT_SECRET', fresh(36)],
  // Shared demo password: every demo account uses it and the sign-in picker fills it in (as on the hosted demo).
  // Anyone who can open the page can then sign in as any account. Set DEMO_AUTH_PUBLIC=0 to keep the seeded
  // per-account passwords instead.
  ['DEMO_AUTH_PUBLIC', '1'], ['DEMO_PASSWORD', fresh(12)],
];
const setting = (key: string) => env.get(key) ?? defaults.find(([name]) => name === key)?.[1];
const added = defaults.filter(([key]) => !env.has(key));
if (added.length) {
  const text = [...lines.filter((line, index) => line || index < lines.length - 1), ...(lines.length ? [''] : []),
    '# Added by npm run local:setup', ...added.map(([key, value]) => `${key}=${value}`)].join('\n') + '\n';
  writeFileSync('.env', text, { mode: 0o600 });
  console.log(`.env: added ${added.map(([key]) => key).join(', ')}`);
}

// Wait for the container to accept connections (docker compose up -d returns before it does).
const db = new pg.Client({ connectionString: admin });
for (let attempt = 0; ; attempt++) {
  try { await db.connect(); break; } catch (error) {
    if (attempt >= 60) throw new Error(`The local database is not reachable at ${host.host}. Start it with: docker compose up -d db`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
await db.end();

const run = (script: string, extra: Record<string, string>) => {
  const result = spawnSync(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, DATABASE_ADMIN_URL: admin, ...extra } });
  if (result.status !== 0) { process.stdout.write(result.stdout); throw new Error(`${script} failed`); }
  return result.stdout.toString();
};
process.stdout.write(run('scripts/migrate.ts', { RUNTIME_PASSWORD: env.get('LOCAL_RUNTIME_PASSWORD') ?? runtimePassword }));

const check = new pg.Client({ connectionString: admin });
await check.connect();
const { rows: [{ count }] } = await check.query('SELECT count(*)::int AS count FROM dashboard.tenants');
await check.end();
if (count === 0) {
  const accounts = run('scripts/seed.ts', {});
  mkdirSync('.local', { recursive: true, mode: 0o700 });
  writeFileSync('.local/demo-accounts.json', accounts, { mode: 0o600 });
  console.log('Seeded the demo. Sign-ins are in .local/demo-accounts.json (keep it private).');
} else {
  console.log('Demo data already present; left as it is. Sign-ins are in .local/demo-accounts.json.');
  // Demo additions made after the first seed (as scripts/vercel-db.ts does on Vercel); each adds nothing a second time.
  const owner = new pg.Client({ connectionString: admin });
  await owner.connect();
  try {
    await owner.query('BEGIN');
    const campaigns = await seedCampaigns(owner);
    const renamed = await seedNames(owner);
    const chart = await seedOrg(owner);
    await owner.query('COMMIT');
    if (campaigns) console.log(`Added ${campaigns} demo campaigns.`);
    if (renamed) console.log(`Gave ${renamed} demo accounts their full names.`);
    if (chart) console.log('Added the demo organisation chart (Settings › Organisation).');
  } catch (error) { await owner.query('ROLLBACK'); throw error; }
  finally { await owner.end(); }
}

// Shared demo password (DEMO_AUTH_PUBLIC=1): apply it to every demo account, as scripts/vercel-db.ts does on Vercel,
// and keep .local/demo-accounts.json in step with it.
const shared = setting('DEMO_AUTH_PUBLIC') === '1' ? setting('DEMO_PASSWORD') : undefined;
if (shared) {
  const owner = new pg.Client({ connectionString: admin });
  await owner.connect();
  try {
    // Logins of requested demos (server/demo.ts) keep their own password.
    const { rows } = await owner.query(`SELECT user_id FROM dashboard.demo_credentials
      WHERE user_id NOT IN (SELECT user_id FROM dashboard.demo_accounts)`);
    for (const { user_id } of rows) {
      const salt = randomBytes(16).toString('hex');
      await owner.query('UPDATE dashboard.demo_credentials SET salt=$2, password_hash=$3 WHERE user_id=$1', [user_id, salt, await passwordHash(shared, salt)]);
    }
    console.log(`All ${rows.length} demo accounts share DEMO_PASSWORD; the sign-in picker fills it in.`);
  } finally {
    await owner.end();
  }
  if (existsSync('.local/demo-accounts.json')) {
    const accounts = JSON.parse(readFileSync('.local/demo-accounts.json', 'utf8')) as { password?: string }[];
    writeFileSync('.local/demo-accounts.json', JSON.stringify(accounts.map((account) => ({ ...account, password: shared })), null, 2) + '\n', { mode: 0o600 });
  }
}
console.log('Ready. Run: npm run build && npm start, then open http://127.0.0.1:4173');
