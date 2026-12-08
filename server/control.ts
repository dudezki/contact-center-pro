import { hash, token } from './auth.ts';
import { audit, enterControl, enterTenant, lockTenant, reject, type Actor, type Client } from './db.ts';
import { canExport, context, isRole, platform, uuid } from './policy.ts';
import { displayName } from './names.ts';
import { holdForApproval } from './approvals.ts';
import { register, values, type Gate } from './approval-registry.ts';

export type Input = Record<string, unknown>;

function requiredText(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return reject(400, 'invalid_input');
  return value.trim();
}

async function invalidateExports(db: Client, tenant: string, requester: string | null) {
  await enterTenant(db, tenant);
  await db.query(`UPDATE dashboard.exports SET status='canceled',artifact=NULL
    WHERE tenant_id=$1 AND status IN ('queued','ready') AND ($2::uuid IS NULL OR requester_id=$2)`,
    [tenant, requester]);
  await enterControl(db);
}

async function maybeActivate(db: Client, tenant: string) {
  await db.query(`UPDATE dashboard.tenants SET status='operational' WHERE id=$1 AND status='pending'
    AND EXISTS (SELECT FROM dashboard.memberships WHERE tenant_id=$1 AND active AND role='admin')
    AND EXISTS (SELECT FROM dashboard.subscriptions WHERE tenant_id=$1 AND status='active')`, [tenant]);
}

export async function provision(db: Client, actor: Actor, body: Input, correlation: string) {
  await platform(db, actor.id, 'provisioner');
  const key = uuid(body.requestKey);
  const name = requiredText(body.name, 100);
  const slug = requiredText(body.slug, 64);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) reject(400, 'invalid_slug');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [actor.id + key]);
  const { rows: [prior] } = await db.query(`
    SELECT tenant_id, payload = jsonb_build_object('name',$3::text,'slug',$4::text) AS matches
    FROM dashboard.provisioning_requests WHERE actor_id=$1 AND request_key=$2`, [actor.id,key,name,slug]);
  if (prior) {
    if (!prior.matches) reject(409, 'idempotency_conflict');
    await audit(db, actor.id, prior.tenant_id, 'tenant.create.retry', correlation);
    return { id: prior.tenant_id };
  }
  const { rows: [tenant] } = await db.query(`
    INSERT INTO dashboard.tenants (slug,display_name) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [slug,name]);
  if (!tenant) reject(409, 'slug_taken');
  await db.query(`INSERT INTO dashboard.provisioning_requests VALUES
    ($1,$2,jsonb_build_object('name',$3::text,'slug',$4::text),$5)`, [actor.id,key,name,slug,tenant.id]);
  await audit(db, actor.id, tenant.id, 'tenant.create', correlation);
  return tenant;
}

export async function subscribe(db: Client, actor: Actor, tenant: string, body: Input, correlation: string) {
  await platform(db, actor.id, 'subscription_admin');
  if (!await lockTenant(db, tenant)) reject(404, 'workspace_not_found');
  const plan = requiredText(body.plan, 40);
  const status = body.status;
  const revision = body.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
      (status !== 'active' && status !== 'suspended')) reject(400, 'invalid_subscription');
  const { rows: [version] } = await db.query(
    'SELECT version,modules FROM dashboard.plans WHERE key=$1 ORDER BY version DESC LIMIT 1', [plan]);
  if (!version) reject(400, 'unknown_plan');
  const { rows: [previous] } = await db.query('SELECT revision FROM dashboard.subscriptions WHERE tenant_id=$1', [tenant]);
  if ((previous?.revision ?? 0) !== revision) reject(409, 'stale_revision');
  await db.query(`INSERT INTO dashboard.subscriptions (tenant_id,plan_key,plan_version,status,revision)
    VALUES ($1,$2,$3,$4,1) ON CONFLICT (tenant_id) DO UPDATE
    SET plan_key=excluded.plan_key, plan_version=excluded.plan_version, status=excluded.status,
        revision=dashboard.subscriptions.revision+1,effective_at=now()`, [tenant,plan,version.version,status]);
  if (status === 'suspended' || !version.modules.includes('exports')) await invalidateExports(db, tenant, null);
  await maybeActivate(db, tenant);
  await db.query("INSERT INTO dashboard.policy_changes (tenant_id,kind) VALUES ($1,'subscription')", [tenant]);
  await audit(db, actor.id, tenant, 'subscription.change', correlation);
  return { revision: Number(revision) + 1 };
}

export async function invite(db: Client, actor: Actor, tenant: string, body: Input, bootstrap: boolean, correlation: string) {
  if (bootstrap) {
    await platform(db, actor.id, 'provisioner');
    const row = await lockTenant(db, tenant);
    if (!row) reject(404, 'workspace_not_found');
    const { rowCount } = await db.query(`
      SELECT 1 FROM dashboard.memberships WHERE tenant_id=$1 AND role='admin' AND active`, [tenant]);
    if (row.status !== 'pending' || rowCount) reject(409, 'bootstrap_unavailable');
    await db.query(`UPDATE dashboard.invitations SET status='canceled'
      WHERE tenant_id=$1 AND bootstrap AND status='pending' AND expires_at<=now()`, [tenant]);
    const existing = await db.query(`
      SELECT 1 FROM dashboard.invitations WHERE tenant_id=$1 AND bootstrap AND status='pending'`, [tenant]);
    if (existing.rowCount) reject(409, 'bootstrap_already_pending');
  } else {
    await context(db, tenant, actor.id, 'members');
  }
  const subject = requiredText(body.invitee, 100).toLowerCase();
  const role = bootstrap ? 'admin' : body.role;
  if (!isRole(role)) reject(400, 'invalid_role');
  const { rows: [invitee] } = await db.query(
    "SELECT id FROM dashboard.users WHERE issuer='local-synthetic' AND subject=$1", [subject]);
  if (!invitee || invitee.id === actor.id) reject(400, 'invalid_invitee');
  const raw = token();
  const { rows: [invitation] } = await db.query(`INSERT INTO dashboard.invitations
    (tenant_id,invitee_id,issuer_id,role,token_hash,expires_at,bootstrap)
    VALUES ($1,$2,$3,$4,$5,now()+interval '1 day',$6) RETURNING id`, [tenant,invitee.id,actor.id,role,hash(raw),bootstrap]);
  await audit(db, actor.id, tenant, 'invitation.issue', correlation, invitation.id);
  return { id: invitation.id, token: raw };
}

export async function cancelBootstrap(db: Client, actor: Actor, tenant: string, id: string, correlation: string) {
  await platform(db, actor.id, 'provisioner');
  if (!await lockTenant(db, tenant)) reject(404, 'workspace_not_found');
  const { rowCount } = await db.query(`UPDATE dashboard.invitations SET status='canceled'
    WHERE tenant_id=$1 AND id=$2 AND bootstrap AND status='pending'`, [tenant, id]);
  if (!rowCount) reject(404, 'invitation_not_found');
  await audit(db, actor.id, tenant, 'invitation.cancel', correlation, id);
  return { canceled: true };
}

export async function accept(db: Client, actor: Actor, body: Input, correlation: string) {
  const digest = hash(requiredText(body.token, 100));
  const { rows: [target] } = await db.query(
    'SELECT tenant_id FROM dashboard.invitations WHERE token_hash=$1 AND invitee_id=$2', [digest,actor.id]);
  if (!target) reject(404, 'invitation_not_found');
  const tenant = target.tenant_id;
  const row = await lockTenant(db, tenant);
  const { rows: [invitation] } = await db.query(`SELECT id,role,issuer_id,bootstrap FROM dashboard.invitations
    WHERE token_hash=$1 AND invitee_id=$2 AND status='pending' AND expires_at>statement_timestamp() FOR UPDATE`, [digest,actor.id]);
  if (!invitation) reject(404, 'invitation_not_found');
  const issuer = await db.query(invitation.bootstrap
    ? "SELECT 1 FROM dashboard.platform_grants WHERE user_id=$1 AND role='provisioner' AND active FOR SHARE"
    : "SELECT 1 FROM dashboard.memberships WHERE user_id=$1 AND tenant_id=$2 AND role='admin' AND active",
    invitation.bootstrap ? [invitation.issuer_id] : [invitation.issuer_id, tenant]);
  if (!issuer.rowCount) reject(404, 'invitation_not_found');
  const { rows: [capacity] } = await db.query(`
    SELECT s.status, p.seats FROM dashboard.subscriptions s JOIN dashboard.plans p
    ON (s.plan_key,s.plan_version)=(p.key,p.version) WHERE s.tenant_id=$1`, [tenant]);
  if ((!invitation.bootstrap && (row.status !== 'operational' || capacity?.status !== 'active')) ||
      (invitation.bootstrap && row.status !== 'pending')) reject(409, 'workspace_unavailable');
  const { rows: [seats] } = await db.query(`
    SELECT count(*)::int AS used, coalesce(bool_or(user_id=$2),false) AS already_active
    FROM dashboard.memberships WHERE tenant_id=$1 AND active`, [tenant, actor.id]);
  if (seats.already_active) reject(409, 'already_member');
  if (seats.used >= (capacity?.seats ?? 1)) reject(409, 'seat_limit');
  await db.query(`INSERT INTO dashboard.memberships VALUES ($1,$2,$3,true)
    ON CONFLICT (tenant_id,user_id) DO UPDATE SET role=excluded.role,active=true`, [tenant,actor.id,invitation.role]);
  await db.query("UPDATE dashboard.invitations SET status='accepted' WHERE id=$1", [invitation.id]);
  await maybeActivate(db, tenant);
  await audit(db, actor.id, tenant, 'invitation.accept', correlation, invitation.id);
  return { tenantId: tenant };
}

export async function membership(db: Client, actor: Actor, tenant: string, user: string, body: Input, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'members');
  const role = body.role;
  const active = body.active;
  if (!isRole(role) || typeof active !== 'boolean') reject(400, 'invalid_membership');
  const { rows: [existing] } = await db.query(
    'SELECT role, active FROM dashboard.memberships WHERE tenant_id=$1 AND user_id=$2', [tenant,user]);
  if (!existing) reject(404, 'member_not_found');
  if (active && !existing.active) reject(409, 'reinvite_required');
  if (existing.role === 'admin' && existing.active && (!active || role !== 'admin')) {
    const { rowCount } = await db.query(`SELECT 1 FROM dashboard.memberships
      WHERE tenant_id=$1 AND user_id<>$2 AND role='admin' AND active LIMIT 1`, [tenant,user]);
    if (!rowCount) reject(409, 'final_admin');
  }
  // Returns under the control role, which the writes below use.
  const held = await holdForApproval(db, tenant, actor, { entity: 'members.member', action: 'update', id: user, body,
    proposed: { role, active } }, correlation, gate);
  if (held) return held;
  await db.query('UPDATE dashboard.memberships SET role=$3,active=$4 WHERE tenant_id=$1 AND user_id=$2', [tenant,user,role,active]);
  if (!active || !canExport(role)) await invalidateExports(db, tenant, user);
  await db.query("INSERT INTO dashboard.policy_changes (tenant_id,user_id,kind) VALUES ($1,$2,'membership')", [tenant,user]);
  await audit(db, actor.id, tenant, 'membership.change', correlation, user);
  return { updated: true };
}

const platformRoles = ['provisioner', 'subscription_admin', 'platform_admin'];

export async function platformGrants(db: Client, actor: Actor, body: Input | null, correlation: string) {
  if (body) await db.query('SELECT pg_advisory_xact_lock(654052143)');
  await platform(db, actor.id, 'platform_admin');
  if (!body) return (await db.query(`SELECT u.subject,${displayName()} AS name,g.role,g.active FROM dashboard.platform_grants g
    JOIN dashboard.users u ON u.id=g.user_id ORDER BY 2,g.role`)).rows;
  const role = body.role;
  const active = body.active;
  if (typeof role !== 'string' || !platformRoles.includes(role) || typeof active !== 'boolean') {
    reject(400, 'invalid_platform_grant');
  }
  const subject = requiredText(body.user, 100).toLowerCase();
  const { rows: [target] } = await db.query(
    "SELECT id FROM dashboard.users WHERE issuer='local-synthetic' AND subject=$1", [subject]);
  if (!target) reject(404, 'user_not_found');
  if (!active && role === 'platform_admin') {
    const { rowCount } = await db.query(`SELECT 1 FROM dashboard.platform_grants
      WHERE user_id<>$1 AND role='platform_admin' AND active LIMIT 1`, [target.id]);
    if (!rowCount) reject(409, 'final_platform_admin');
  }
  await db.query(`INSERT INTO dashboard.platform_grants (user_id,role,active) VALUES ($1,$2,$3)
    ON CONFLICT (user_id,role) DO UPDATE SET active=excluded.active`, [target.id,role,active]);
  await audit(db, actor.id, null, 'platform_grant.change', correlation, target.id);
  return { updated: true };
}

export async function updateSettings(db: Client, actor: Actor, tenant: string, body: Input, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  const name = requiredText(body.name, 100);
  await db.query('UPDATE dashboard.tenants SET display_name=$2 WHERE id=$1', [tenant,name]);
  await audit(db, actor.id, tenant, 'tenant.settings.update', correlation);
  return { displayName: name };
}

// What this module offers to approval rules (server/approval-registry.ts, docs/27-approvals.md).
register(
  {
    // The membership's role and whether it is active. Memberships and names are read under the control role.
    entity: 'members.member', version: 1, module: 'Members', label: 'Member', actions: ['update'], readAction: 'members', lock: 'member',
    async link(db, tenant, id) {
      await enterControl(db);
      const { rows: [row] } = await db.query('SELECT slug FROM dashboard.memberships WHERE tenant_id = $1 AND user_id = $2', [tenant, id]);
      return row?.slug ? `members/${row.slug}` : null;
    },
    fields: [{ key: 'role', label: 'Role' }, { key: 'active', label: 'Active', format: 'boolean' }],
    async current(db, tenant, id) {
      await enterControl(db);
      const { rows: [row] } = await db.query(`SELECT m.role, m.active, ${displayName()} AS name FROM dashboard.memberships m
        JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2`, [tenant, id]);
      return row ? { label: row.name, values: values(row, ['role', 'active']) } : null;
    },
    apply: (db, tenant, actor, _action, id, body, correlation, gate) => membership(db, actor, tenant, id!, body, correlation, gate)
  }
);
