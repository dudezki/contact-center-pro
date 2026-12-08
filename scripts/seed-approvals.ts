// Demo approval setup for Northstar (docs/27-approvals.md): two approver groups, a default profile and a two-step
// "Finance review" profile, and three rules that show what can be gated. The rules are added switched off, so the
// demo (and the end-to-end checks that edit contacts, quotes and members) behave as before until an admin turns
// one on under Settings → Approvals. Added once, while Northstar has no approval profile, so it is safe on every
// deploy (scripts/vercel-db.ts) and never undoes an admin's own setup.
import type pg from 'pg';

export async function seedApprovals(db: pg.Client | pg.PoolClient) {
  const { rows: [tenant] } = await db.query("SELECT id FROM dashboard.tenants WHERE slug = 'northstar'");
  if (!tenant) return 0;
  const ns = tenant.id as string;
  const { rowCount: done } = await db.query('SELECT 1 FROM dashboard.approval_flows WHERE tenant_id = $1 LIMIT 1', [ns]);
  if (done) return 0;
  const { rows: members } = await db.query(`SELECT u.subject, u.id FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND m.active`, [ns]);
  const id = new Map(members.map((row) => [row.subject as string, row.id as string]));
  const admin = id.get('ns-admin');
  if (!admin) return 0;
  const who = (...subjects: string[]) => subjects.map((subject) => id.get(subject)).filter((user): user is string => !!user);

  const group = async (name: string, description: string, people: string[]) => {
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.approval_groups (tenant_id, name, description, created_by, updated_by)
      VALUES ($1, $2, $3, $4, $4) RETURNING id`, [ns, name, description, admin]);
    await db.query('INSERT INTO dashboard.approval_group_members (tenant_id, group_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [ns, row.id, people]);
    return row.id as string;
  };
  const leads = await group('CRM leads', 'Floor leads who own contact data quality.', who('ns-manager', 'ns-admin'));
  const finance = await group('Finance approvers', 'People who sign off on money owed to agents.', who('ns-finance', 'ns-admin'));

  const flow = async (name: string, isDefault: boolean, about: { description: string; reason: string; context: string },
    steps: { name: string; groupId?: string; userId?: string; mode?: 'any' | 'all' }[]) => {
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.approval_flows (tenant_id, name, is_default, description, reason, context,
        owner_id, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $7) RETURNING id`,
      [ns, name, isDefault, about.description, about.reason, about.context, admin]);
    for (const [index, step] of steps.entries()) {
      await db.query(`INSERT INTO dashboard.approval_flow_steps (tenant_id, flow_id, position, name, approver_group_id, approver_user_id, mode)
        VALUES ($1, $2, $3, $4, $5, $6, $7)`, [ns, row.id, index + 1, step.name, step.groupId ?? null, step.userId ?? null, step.mode ?? 'any']);
    }
    await db.query("INSERT INTO dashboard.approval_flow_events (tenant_id, flow_id, actor_id, summary) VALUES ($1, $2, $3, 'Created this profile')", [ns, row.id, admin]);
    return row.id as string;
  };
  await flow('Standard sign-off', true, {
    description: 'One check by a floor lead before a sensitive record change applies.',
    reason: 'Do-not-call flags and role changes have compliance and access consequences.',
    context: 'Rules that name no profile use this one.'
  }, [{ name: 'Lead review', groupId: leads }]);
  const review = await flow('Finance review', false, {
    description: 'Money owed to agents: finance checks it, then the director signs off.',
    reason: 'A deleted incentive quote removes a payout an agent may be counting on.',
    context: 'The director step is the final approval.'
  }, [{ name: 'Finance check', groupId: finance }, { name: 'Director sign-off', userId: admin }]);

  const rule = (entity: string, action: string, field: string | null, flowId: string | null) => db.query(`INSERT INTO dashboard.approval_rules
    (tenant_id, entity, action, field, flow_id, active, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, false, $6, $6)`,
    [ns, entity, action, field, flowId, admin]);
  await rule('crm.contact', 'update', 'doNotCall', null);
  await rule('finance.quote', 'delete', null, review);
  await rule('members.member', 'update', 'role', null);
  return 1;
}
