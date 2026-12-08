import { enterTenant, lockTenant, reject, type Client } from './db.ts';

export const uuid = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    return reject(400, 'invalid_id');
  }
  return value.toLowerCase();
};

// Each role lists the actions it may take. An action also needs its module in the tenant's plan.
const roles = {
  admin: ['overview', 'conversations', 'update', 'assign', 'analytics', 'exports', 'members', 'crm', 'crm_manage', 'calls', 'barge', 'campaigns', 'campaign_manage', 'quality', 'evaluate', 'performance', 'settings', 'ai_manage', 'hr', 'hr_manage', 'finance', 'finance_manage', 'approvals', 'approvals_manage',
    'timeclock', 'attendance', 'attendance_approve', 'payroll', 'payroll_manage'],
  manager: ['overview', 'conversations', 'update', 'assign', 'analytics', 'exports', 'crm', 'crm_manage', 'calls', 'barge', 'campaigns', 'campaign_manage', 'quality', 'evaluate', 'performance', 'hr', 'approvals',
    'timeclock', 'attendance', 'attendance_approve'],
  supervisor: ['overview', 'conversations', 'analytics', 'exports', 'crm', 'calls', 'campaigns', 'quality', 'approvals', 'timeclock', 'attendance', 'attendance_approve'],
  // Quality analysts and agents read Analytics at their own level: scorecards, or their own work (server/analytics.ts).
  quality: ['overview', 'conversations', 'analytics', 'calls', 'quality', 'evaluate', 'approvals', 'timeclock'],
  // HR onboards and signs agents to teams, keeps the directory and sets shift schedules.
  // Attendance, rosters and pay periods too (server/attendance.ts).
  hr: ['overview', 'approvals', 'hr', 'hr_manage', 'timeclock', 'attendance', 'attendance_approve', 'payroll', 'payroll_manage'],
  agent: ['overview', 'conversations', 'update', 'analytics', 'calls', 'presence', 'campaigns', 'quality', 'approvals', 'timeclock'],
  viewer: ['overview', 'conversations', 'analytics', 'approvals'],
  // Finance reads agents' qualifying points and prices, approves and deletes incentive quotes (server/finance.ts).
  // Finance also reads pay periods and exports them; HR locks them.
  finance: ['overview', 'finance', 'finance_manage', 'approvals', 'timeclock', 'payroll']
} as const;

type Role = keyof typeof roles;
export type Action = (typeof roles)[Role][number];
export const isRole = (value: unknown): value is Role => typeof value === 'string' && Object.hasOwn(roles, value);
// Whether a role holds an action, before plan modules (an approver must be able to read what they approve).
export const roleCan = (role: unknown, action: Action) => isRole(role) && (roles[role] as readonly Action[]).includes(action);
export const canExport = (role: unknown) => isRole(role) && (roles[role] as readonly Action[]).includes('exports');

const requiredModule: Record<Action, string | null> = {
  overview: 'overview', conversations: 'conversations', update: 'conversations', assign: 'conversations',
  analytics: 'analytics', exports: 'exports', members: null, settings: null, ai_manage: null, finance: null, finance_manage: null,
  calls: 'calls', presence: 'calls', barge: 'calls', campaigns: 'campaigns', campaign_manage: 'campaigns', crm: 'crm', crm_manage: 'crm', quality: 'quality', evaluate: 'quality', performance: 'performance',
  // HR basics are on every plan for now (demo); give them a plan module when plans are priced.
  hr: null, hr_manage: null,
  // Attendance and pay periods, like HR, are on every plan for now. Managers and supervisors approve and read only
  // their direct reports (memberships.reports_to); server/attendance.ts enforces that.
  timeclock: null, attendance: null, attendance_approve: null, payroll: null, payroll_manage: null,
  // Approvals (server/approvals.ts): everyone sees their own requests and the ones they decide; admins set them up.
  approvals: null, approvals_manage: null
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
           s.plan_key, s.plan_version, s.status, s.revision, p.modules, p.seats, s.trial_ends_at,
           coalesce(s.trial_ends_at <= now(), false) AS trial_over
    FROM dashboard.tenants t
    JOIN dashboard.memberships m ON m.tenant_id=t.id AND m.user_id=$2 AND m.active
    LEFT JOIN dashboard.subscriptions s ON s.tenant_id=t.id
    LEFT JOIN dashboard.plans p ON (p.key,p.version)=(s.plan_key,s.plan_version)
    WHERE t.id=$1`, [tenant, actor]);
  if (!row || !isRole(row.role)) reject(404, 'workspace_not_found');
  if (row.tenant_status !== 'operational' || row.status !== 'active') reject(403, 'workspace_unavailable');
  // A self-serve trial (server/accounts.ts) is an active subscription with an end date; after it the workspace stays
  // closed until it is upgraded. Nothing is deleted here.
  if (row.trial_over) reject(403, 'trial_ended');
  const permissions = (roles[row.role as Role] as readonly Action[]).filter(
    (item) => !requiredModule[item] || row.modules.includes(requiredModule[item]));
  if (action && !permissions.includes(action)) reject(403, 'forbidden');
  return {
    id: tenant, displayName: row.display_name as string, role: row.role as Role,
    plan: row.plan_key as string, seats: row.seats as number,
    trialEndsAt: row.trial_ends_at ? (row.trial_ends_at as Date).toISOString() : null,
    modules: (row.modules as string[]).filter((module) => module !== 'voice' && permissions.includes(module as Action)),
    planModules: (row.modules as string[]).filter((module) => module !== 'voice'),
    permissions
  };
}

export async function tenantAction(db: Client, tenant: string, actor: string, action: Action) {
  const workspace = await context(db, tenant, actor, action);
  await enterTenant(db, tenant);
  return workspace;
}

// Readable page addresses (see db/migrations/009_slugs.sql). A malformed slug cannot name a row, so it is a 404.
export const slug = (value: unknown): string => {
  if (typeof value !== 'string' || value.length > 72 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return reject(404, 'not_found');
  return value;
};
