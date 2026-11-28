import pg from 'pg';

// Serverless instances each hold their own pool, so keep it small there (PG_POOL_MAX overrides).
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX ?? (process.env.VERCEL ? 3 : 10)),
});
export type Client = pg.PoolClient;
export type Actor = { id: string; subject: string };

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

export async function transaction<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SET LOCAL ROLE dashboard_control');
    const result = await work(db);
    await db.query('COMMIT');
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
