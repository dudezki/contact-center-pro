import { enterTenant, lockTenant, reject, type Client } from './db.ts';

export const uuid = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    return reject(400, 'invalid_id');
  }
  return value.toLowerCase();
};

const roles = {
  admin: ['overview', 'conversations', 'update', 'analytics', 'exports', 'members'],
  supervisor: ['overview', 'conversations', 'analytics', 'exports'],
  agent: ['overview', 'conversations', 'update'],
  viewer: ['overview', 'conversations', 'analytics']
} as const;

type Role = keyof typeof roles;
type Action = (typeof roles)[Role][number];
export const isRole = (value: unknown): value is Role => typeof value === 'string' && Object.hasOwn(roles, value);

const requiredModule: Record<Action, string | null> = {
  overview: 'overview', conversations: 'conversations', update: 'conversations',
  analytics: 'analytics', exports: 'exports', members: null
};

export async function platform(db: Client, actor: string, role: string) {
  const { rowCount } = await db.query(
    'SELECT 1 FROM dashboard.platform_grants WHERE user_id=$1 AND role=$2 AND active FOR SHARE', [actor, role]);
  if (!rowCount) reject(403, 'forbidden');
}

export async function context(db: Client, tenant: string, actor: string, action?: Action) {
  const member = await db.query(
    'SELECT 1 FROM dashboard.memberships WHERE tenant_id=$1 AND user_id=$2 AND active', [tenant, actor]);
  if (!member.rowCount) reject(404, 'workspace_not_found');
  // A common lock gives membership, subscription and export changes a consistent order.
  if (!await lockTenant(db, tenant)) reject(404, 'workspace_not_found');
  const { rows: [row] } = await db.query(`
    SELECT t.display_name, t.slug, t.status AS tenant_status, m.role,
           s.plan_key, s.plan_version, s.status, s.revision, p.modules, p.seats
    FROM dashboard.tenants t
    JOIN dashboard.memberships m ON m.tenant_id=t.id AND m.user_id=$2 AND m.active
    LEFT JOIN dashboard.subscriptions s ON s.tenant_id=t.id
    LEFT JOIN dashboard.plans p ON (p.key,p.version)=(s.plan_key,s.plan_version)
    WHERE t.id=$1`, [tenant, actor]);
  if (!row || !isRole(row.role)) reject(404, 'workspace_not_found');
  if (row.tenant_status !== 'operational' || row.status !== 'active') reject(403, 'workspace_unavailable');
  const permissions = (roles[row.role as Role] as readonly Action[]).filter(
    (item) => !requiredModule[item] || row.modules.includes(requiredModule[item]));
  if (action && !permissions.includes(action)) reject(403, 'forbidden');
  return {
    id: tenant, displayName: row.display_name as string, role: row.role as Role,
    plan: row.plan_key as string, seats: row.seats as number,
    modules: (row.modules as string[]).filter((module) => module !== 'voice' && permissions.includes(module as Action)),
    permissions
  };
}

export async function tenantAction(db: Client, tenant: string, actor: string, action: Action) {
  const workspace = await context(db, tenant, actor, action);
  await enterTenant(db, tenant);
  return workspace;
}
