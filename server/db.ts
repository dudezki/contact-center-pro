import { createHash } from 'node:crypto';
import pg from 'pg';
import { collect, dispatch } from './outbox.ts';

// A hosted database added through Vercel's integrations gives the app the owner login. The app never queries
// as the owner: on Vercel it swaps in the restricted dashboard_runtime login, whose password is derived from
// the owner password, or RUNTIME_PASSWORD when set (scripts/vercel-db.ts creates it during the build).
// A DATABASE_URL that already names dashboard_runtime is used as is.
export function runtimeUrl(url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL) {
  if (!url || !process.env.VERCEL) return url;
  const parsed = new URL(url);
  if (parsed.username === 'dashboard_runtime') return url;
  parsed.password = runtimePassword(decodeURIComponent(parsed.password));
  parsed.username = 'dashboard_runtime';
  return parsed.toString();
}

export function runtimePassword(ownerPassword: string) {
  return process.env.RUNTIME_PASSWORD || createHash('sha256').update(`dashboard_runtime:${ownerPassword}`).digest('base64url');
}

// Public hosted demo only (DEMO_AUTH=1 and DEMO_AUTH_PUBLIC=1): every synthetic account shares one password,
// which the sign-in picker fills in. It is DEMO_PASSWORD when set, otherwise derived from the owner password in
// DATABASE_URL so the build (scripts/vercel-db.ts) and the function agree without another secret.
export function demoPassword(env: NodeJS.ProcessEnv = process.env) {
  if (env.DEMO_AUTH !== '1' || env.DEMO_AUTH_PUBLIC !== '1') return undefined;
  // The public demo site hands out its own logins per request (server/demo.ts): no shared password there.
  if (env.DEMO_SITE_MODE === 'demo') return undefined;
  if (env.DEMO_PASSWORD) return env.DEMO_PASSWORD;
  const url = env.DATABASE_URL ?? env.POSTGRES_URL;
  if (!url) return undefined;
  const parsed = new URL(url);
  if (parsed.username === 'dashboard_runtime') return undefined;
  return createHash('sha256').update(`demo:${decodeURIComponent(parsed.password)}`).digest('base64url').slice(0, 16);
}

// Serverless instances each hold their own pool, so keep it small there (PG_POOL_MAX overrides).
export const pool = new pg.Pool({
  connectionString: runtimeUrl(),
  max: Number(process.env.PG_POOL_MAX ?? (process.env.VERCEL ? 3 : 10)),
});
export type Client = pg.PoolClient;
// subject is the sign-in name; name is the person's display name (server/names.ts), used in anything people read.
export type Actor = { id: string; subject: string; name: string };

export class HttpError extends Error {
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
  readonly status: number;
  readonly code: string;
}

export const reject = (status: number, code: string): never => { throw new HttpError(status, code); };

// `snapshot` runs the work as REPEATABLE READ: every statement sees the database as of the first one. Use it for
// work that reads many tables and must see them consistently while others write (the demo copy, server/demo.ts).
export async function transaction<T>(work: (db: Client) => Promise<T>, options: { snapshot?: boolean } = {}): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query(options.snapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
    await db.query('SET LOCAL ROLE dashboard_control');
    // Live-update events raised during the work are published only once it has committed (server/outbox.ts).
    const { result, events } = await collect(() => work(db));
    await db.query('COMMIT');
    dispatch(events);
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

export async function verifyRuntime() {
  const { rows: [account] } = await pool.query(`
    SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
           (pg_has_role(current_user, 'dashboard_control', 'USAGE') OR
            pg_has_role(current_user, 'dashboard_tenant', 'USAGE')) AS inherits_runtime,
           pg_has_role(current_user, n.nspowner, 'MEMBER') AS owns_schema,
           pg_has_role(current_user, 'dashboard_control', 'MEMBER') AS control,
           pg_has_role(current_user, 'dashboard_tenant', 'MEMBER') AS tenant
    FROM pg_roles r CROSS JOIN pg_namespace n
    WHERE r.rolname = current_user AND n.nspname = 'dashboard'`);
  if (!account || account.rolsuper || account.rolbypassrls || account.rolcreaterole ||
      account.rolcreatedb || account.inherits_runtime || account.owns_schema || !account.control || !account.tenant) {
    throw new Error('Connect with a restricted dashboard runtime login');
  }
}

export async function lockTenant(db: Client, tenant: string) {
  const { rows: [row] } = await db.query(
    'SELECT id, slug, display_name, status FROM dashboard.tenants WHERE id = $1 FOR UPDATE', [tenant]);
  return row;
}

export async function audit(db: Client, actor: string, tenant: string | null, action: string, correlation: string, target: string | null = tenant, outcome = 'success') {
  await db.query(`INSERT INTO dashboard.audit (actor_id, tenant_id, action, outcome, correlation_id, target_id)
    VALUES ($1,$2,$3,$4,$5,$6)`, [actor, tenant, action, outcome, correlation, target]);
}

export async function enterTenant(db: Client, tenant: string) {
  await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
  await db.query('SET LOCAL ROLE dashboard_tenant');
}

export async function enterControl(db: Client) {
  await db.query('SET LOCAL ROLE dashboard_control');
}
