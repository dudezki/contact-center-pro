// Sample AI Layer agents for the demo workspaces (docs/13-ai-layer.md). It adds them only to a workspace that has
// never had an agent (no agents and no agent audit entries), so it is safe to run on every deploy
// (scripts/vercel-db.ts) and never brings back agents an admin deleted.
import type pg from 'pg';

const samples = [
  { tenant: 'northstar', admin: 'ns-admin', name: 'Campaign analyst', tools: ['list_campaigns', 'list_leads', 'call_floor'], delegate: true,
    purpose: 'Reviews inbound and outbound campaigns: contact progress, connect rates, call results and the leads they produce.',
    instructions: 'Lead with the campaign that needs attention most and why. Compare connect rate and leads produced across campaigns. Flag any campaign that is paused, has no callable contacts left, or has a connect rate under 20%.' },
  { tenant: 'northstar', admin: 'ns-admin', name: 'QA reviewer', tools: ['quality_scorecards', 'team_performance'], delegate: false, roles: ['admin', 'manager', 'quality'],
    purpose: 'Looks at quality scorecards and agent performance to find coaching opportunities and conversations waiting for review.',
    instructions: 'Group findings by agent. Name the weakest scorecard area for each agent and one concrete coaching point. Mention how many closed conversations are still waiting to be scored.' },
  { tenant: 'northstar', admin: 'ns-admin', name: 'Floor monitor', tools: ['call_floor', 'workload_overview', 'list_conversations'], delegate: false,
    purpose: 'Watches the live call floor and the conversation queues: waiting callers, service level, abandoned calls and agent states.',
    instructions: 'Start with anything breaching target: longest wait, abandoned calls, queues under their service level. Then summarize human and AI agent states.' },
  { tenant: 'beacon', admin: 'beacon-admin', name: 'Pipeline analyst', tools: ['list_leads', 'list_contacts', 'list_prospect_lists'], delegate: false,
    purpose: 'Summarizes the CRM pipeline: leads by status and source, prospect lists and how many people on them are callable.',
    instructions: 'Report leads by status, then the best performing source. Keep it to five bullet points.' },
];

export async function seedAiAgents(db: pg.Client | pg.PoolClient) {
  let added = 0;
  for (const sample of samples) {
    const { rows: [target] } = await db.query(`SELECT t.id AS tenant, m.user_id AS admin FROM dashboard.tenants t
      JOIN dashboard.memberships m ON m.tenant_id = t.id JOIN dashboard.users u ON u.id = m.user_id AND u.subject = $2
      WHERE t.slug = $1`, [sample.tenant, sample.admin]);
    if (!target) continue;
    const { rows: [state] } = await db.query(`SELECT
        EXISTS (SELECT 1 FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND name = $2) AS present,
        EXISTS (SELECT 1 FROM dashboard.audit WHERE tenant_id = $1 AND action LIKE 'ai_agent.%') AS touched`, [target.tenant, sample.name]);
    if (state.present || state.touched) continue;
    await db.query(`INSERT INTO dashboard.ai_layer_agents (tenant_id, name, purpose, instructions, tools, allowed_roles, can_delegate, created_by, updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
      [target.tenant, sample.name, sample.purpose, sample.instructions, sample.tools, sample.roles ?? [], sample.delegate, target.admin]);
    added++;
  }
  return added;
}
