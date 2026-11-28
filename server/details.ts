// Detail reads behind the quick view: dedicated profile pages (contacts, leads, members) looked up by slug, and
// slide-out drawers for summarized rows (conversations, calls, prospect lists, agents) looked up by id.
// Each handler authorizes like the list it opens from: policy.context checks role, plan and membership first,
// then tenant rows are read under the tenant-scoped role, so row-level security bounds every query.
import { enterTenant, reject, type Actor, type Client } from './db.ts';
import { crmRoles, maskSql } from './crm.ts';
import { context } from './policy.ts';
import { history as enrichmentHistory } from './enrichment.ts';

const openLead = "('new', 'contacted', 'qualified')";
const scoreSql = '(e.greeting + e.accuracy + e.compliance + e.empathy + e.resolution) * 4';

type Member = { id: string; subject: string; slug: string; role: string; active: boolean; reportsTo: string | null };

// Members with their slugs, read under the control role because user names live outside tenant scope.
async function roster(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject, m.slug, m.role, m.active, m.reports_to AS "reportsTo"
    FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY u.subject`, [tenant]);
  return new Map((rows as Member[]).map((row) => [row.id, row]));
}
const nameOf = (members: Map<string, Member>, id: string | null) => id ? members.get(id)?.subject ?? 'Former member' : null;

// A CRM contact's profile: who they are, their leads, the campaigns that dial them and the lists they are on.
export async function contactProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const members = await roster(db, tenant);
  await enterTenant(db, tenant);
  const { rows: [person] } = await db.query(`SELECT id, slug, full_name AS name, phone, email, company, title, segment,
      do_not_call AS "doNotCall", source, owner_id AS "ownerId", created_at AS "createdAt", updated_at AS "updatedAt",
      location, industry, company_size AS "companySize", linkedin_url AS "linkedinUrl", website, enriched_at AS "enrichedAt"
    FROM dashboard.people WHERE tenant_id = $1 AND slug = $2`, [tenant, slug]);
  if (!person) reject(404, 'person_not_found');
  const { rows: leads } = await db.query(`SELECT l.id, l.slug, l.status, l.source, c.name AS campaign, l.owner_id AS "ownerId",
      l.created_at AS "createdAt", l.updated_at AS "updatedAt"
    FROM dashboard.leads l LEFT JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (l.tenant_id, l.campaign_id)
    WHERE l.tenant_id = $1 AND l.person_id = $2 ORDER BY l.created_at DESC`, [tenant, person.id]);
  // Agents open only the campaigns they work, so campaign links are for roles that see every campaign.
  const { rows: campaigns } = await db.query(`SELECT c.name, c.slug, c.direction, c.status AS "campaignStatus",
      k.status, k.attempts, k.updated_at AS "updatedAt"
    FROM dashboard.campaign_contacts k JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (k.tenant_id, k.campaign_id)
    WHERE k.tenant_id = $1 AND k.person_id = $2 ORDER BY k.updated_at DESC`, [tenant, person.id]);
  const { rows: lists } = await db.query(`SELECT l.id, l.name FROM dashboard.prospect_list_members m
    JOIN dashboard.prospect_lists l ON (l.tenant_id, l.id) = (m.tenant_id, m.list_id)
    WHERE m.tenant_id = $1 AND m.person_id = $2 ORDER BY l.created_at DESC`, [tenant, person.id]);
  const enrichment = await enrichmentHistory(db, tenant, person.id);
  const { ownerId, ...rest } = person;
  return {
    canManage: workspace.permissions.includes('crm_manage'),
    person: { ...rest, owner: nameOf(members, ownerId) },
    enrichment: enrichment.map(({ byId, ...row }) => ({ ...row, by: nameOf(members, byId) })),
    leads: leads.map(({ ownerId: owner, ...row }) => ({ ...row, owner: nameOf(members, owner) })),
    campaigns: workspace.permissions.includes('campaigns') ? campaigns : [],
    lists
  };
}

// A lead's page: its status and origin, the person behind it (masked phone, as on the Leads list) and their other leads.
export async function leadProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const members = await roster(db, tenant);
  await enterTenant(db, tenant);
  const { rows: [lead] } = await db.query(`SELECT l.id, l.slug, l.status, l.source, l.owner_id AS "ownerId",
      l.created_at AS "createdAt", l.updated_at AS "updatedAt", c.name AS campaign, c.slug AS "campaignSlug",
      p.id AS "personId", p.slug AS "personSlug", p.full_name AS name, p.company, p.title, p.segment,
      p.do_not_call AS "doNotCall", ${maskSql('p.phone')} AS phone
    FROM dashboard.leads l
    JOIN dashboard.people p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id)
    LEFT JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (l.tenant_id, l.campaign_id)
    WHERE l.tenant_id = $1 AND l.slug = $2`, [tenant, slug]);
  if (!lead) reject(404, 'lead_not_found');
  const { rows: history } = await db.query(`SELECT slug, status, source, created_at AS "createdAt", updated_at AS "updatedAt"
    FROM dashboard.leads WHERE tenant_id = $1 AND person_id = $2 AND id <> $3 ORDER BY created_at DESC`, [tenant, lead.personId, lead.id]);
  const { ownerId, personId: _person, campaignSlug, ...rest } = lead;
  const canManage = workspace.permissions.includes('crm_manage');
  return {
    canManage,
    lead: { ...rest, ownerId, owner: nameOf(members, ownerId), campaignSlug: workspace.permissions.includes('campaigns') ? campaignSlug : null },
    history,
    // Quick edit: who can own a lead (active members with the CRM permission).
    owners: canManage ? [...members.values()].filter((row) => row.active && crmRoles.includes(row.role)).map((row) => ({ id: row.id, name: row.subject })) : []
  };
}

// A member's profile for admins: role, reporting line, teams, campaigns, workload and quality.
export async function memberProfile(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id);
  if (!workspace.permissions.includes('members')) reject(403, 'forbidden');
  const members = await roster(db, tenant);
  const member = [...members.values()].find((row) => row.slug === slug);
  if (!member) reject(404, 'member_not_found');
  const ref = (id: string) => ({ name: members.get(id)?.subject ?? 'Former member', slug: members.get(id)?.slug ?? null });
  await enterTenant(db, tenant);
  const { rows: teams } = await db.query(`SELECT t.name FROM dashboard.team_members tm
    JOIN dashboard.teams t ON (t.tenant_id, t.id) = (tm.tenant_id, tm.team_id)
    WHERE tm.tenant_id = $1 AND tm.user_id = $2 ORDER BY t.name`, [tenant, member!.id]);
  const { rows: campaigns } = await db.query(`SELECT c.name, c.slug, c.direction, c.status, c.manager_id = $2 AS manages
    FROM dashboard.campaigns c WHERE c.tenant_id = $1 AND (c.manager_id = $2
      OR EXISTS (SELECT FROM dashboard.campaign_agents x WHERE (x.tenant_id, x.campaign_id) = (c.tenant_id, c.id) AND x.user_id = $2)
      OR EXISTS (SELECT FROM dashboard.campaign_teams ct JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (ct.tenant_id, ct.team_id)
        WHERE (ct.tenant_id, ct.campaign_id) = (c.tenant_id, c.id) AND tm.user_id = $2))
    ORDER BY c.status = 'completed', c.name`, [tenant, member!.id]);
  const { rows: [work] } = await db.query(`SELECT count(*)::int AS assigned,
      count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'pending')::int AS pending,
      count(*) FILTER (WHERE status = 'closed')::int AS closed, round(avg(handle_seconds))::int AS "handleSeconds"
    FROM dashboard.conversations WHERE tenant_id = $1 AND assigned_user_id = $2`, [tenant, member!.id]);
  const { rows: [quality] } = await db.query(`SELECT count(*)::int AS evaluations, round(avg(${scoreSql}))::int AS score
    FROM dashboard.evaluations e WHERE e.tenant_id = $1 AND e.agent_id = $2`, [tenant, member!.id]);
  const { rows: bots } = await db.query('SELECT name, purpose FROM dashboard.ai_agents WHERE tenant_id = $1 AND owner_id = $2 ORDER BY name',
    [tenant, member!.id]);
  return {
    member: { id: member!.id, subject: member!.subject, slug: member!.slug, role: member!.role, active: member!.active, you: member!.id === actor.id },
    reportsTo: member!.reportsTo ? ref(member!.reportsTo) : null,
    reports: [...members.values()].filter((row) => row.reportsTo === member!.id)
      .map((row) => ({ name: row.subject, slug: row.slug, role: row.role, active: row.active })),
    teams: teams.map((row) => row.name as string),
    campaigns,
    work, quality,
    aiAgents: bots
  };
}

// Drawer: one conversation with its assignee, handle time and, for roles that read Quality, its scorecard.
// Agents open only conversations assigned to them, as on the inbox.
export async function conversationDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'conversations');
  const members = await roster(db, tenant);
  const agentOnly = workspace.role === 'agent';
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`SELECT c.id, c.status, c.subject, c.opened_at AS "openedAt", c.channel, q.name AS queue,
      c.assigned_user_id AS "assignedUserId", c.handle_seconds AS "handleSeconds"
    FROM dashboard.conversations c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    WHERE c.tenant_id = $1 AND c.id = $2 AND ($3::uuid IS NULL OR c.assigned_user_id = $3)`,
    [tenant, id, agentOnly ? actor.id : null]);
  if (!row) reject(404, 'conversation_not_found');
  let evaluation = null;
  if (workspace.permissions.includes('quality')) {
    const { rows: [scorecard] } = await db.query(`SELECT e.greeting, e.accuracy, e.compliance, e.empathy, e.resolution,
        ${scoreSql} AS score, e.notes, e.reviewer_id AS "reviewerId", e.created_at AS "createdAt"
      FROM dashboard.evaluations e WHERE e.tenant_id = $1 AND e.conversation_id = $2`, [tenant, id]);
    if (scorecard) {
      const { reviewerId, ...rest } = scorecard;
      evaluation = { ...rest, reviewer: nameOf(members, reviewerId) };
    }
  }
  return { ...row, assignee: nameOf(members, row.assignedUserId), evaluation };
}

// Drawer: one call, live or finished. Agents open only the calls they handle, as on the Call dashboard.
// The transcript stays in the barge panel, for the manager on the call.
export async function callDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'calls');
  const members = await roster(db, tenant);
  const agentOnly = workspace.role === 'agent';
  await enterTenant(db, tenant);
  const { rows: [call] } = await db.query(`SELECT c.id, c.direction, c.status, c.agent_kind AS kind, c.human_id, c.barged_by,
      c.customer, q.name AS queue, a.name AS bot, a.purpose AS "botPurpose", cp.name AS campaign, cp.slug AS "campaignSlug",
      c.created_at AS "createdAt", c.answered_at AS "answeredAt", c.ended_at AS "endedAt", c.barged_at AS "bargedAt",
      extract(epoch FROM coalesce(c.answered_at, CASE WHEN c.status = 'queued' THEN now() END, c.ended_at) - c.created_at)::int AS "waitSeconds",
      extract(epoch FROM coalesce(c.ended_at, now()) - c.answered_at)::int AS "talkSeconds"
    FROM dashboard.calls c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    LEFT JOIN dashboard.campaigns cp ON (cp.tenant_id, cp.id) = (c.tenant_id, c.campaign_id)
    WHERE c.tenant_id = $1 AND c.id = $2 AND ($3::uuid IS NULL OR c.human_id = $3)`, [tenant, id, agentOnly ? actor.id : null]);
  if (!call) reject(404, 'call_not_found');
  const { human_id: human, barged_by: barger, bot, botPurpose, campaignSlug, ...rest } = call;
  return {
    serverTime: new Date().toISOString(),
    ...rest,
    agent: call.kind === 'ai' ? bot : nameOf(members, human),
    agentDetail: call.kind === 'ai' ? botPurpose : call.kind === 'human' ? 'Human agent' : null,
    bargedBy: nameOf(members, barger),
    campaignSlug: workspace.permissions.includes('campaigns') && !agentOnly ? campaignSlug : null
  };
}

// Drawer: a prospect list's people and the campaigns that dial it.
export async function listDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const members = await roster(db, tenant);
  await enterTenant(db, tenant);
  const { rows: [list] } = await db.query(`SELECT id, name, created_by AS "createdBy", created_at AS "createdAt"
    FROM dashboard.prospect_lists WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
  if (!list) reject(404, 'list_not_found');
  const { rows: people } = await db.query(`SELECT p.slug, p.full_name AS name, p.company, p.segment, p.do_not_call AS "doNotCall",
      l.status AS "leadStatus"
    FROM dashboard.prospect_list_members m JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
    LEFT JOIN dashboard.leads l ON (l.tenant_id, l.person_id) = (p.tenant_id, p.id) AND l.status IN ${openLead}
    WHERE m.tenant_id = $1 AND m.list_id = $2 ORDER BY p.full_name LIMIT 300`, [tenant, id]);
  const { rows: campaigns } = await db.query(`SELECT name, slug, status FROM dashboard.campaigns
    WHERE tenant_id = $1 AND prospect_list_id = $2 ORDER BY created_at DESC`, [tenant, id]);
  return {
    ...list, createdBy: nameOf(members, list.createdBy), people,
    campaigns: workspace.permissions.includes('campaigns') ? campaigns : []
  };
}

// Drawer: one agent's performance, with their latest scorecards and where their conversations come from.
export async function agentDetail(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'performance');
  const members = await roster(db, tenant);
  const agent = members.get(id);
  if (!agent || agent.role !== 'agent' || !agent.active) reject(404, 'agent_not_found');
  await enterTenant(db, tenant);
  const { rows: channels } = await db.query(`SELECT channel, count(*)::int AS handled,
      count(*) FILTER (WHERE status = 'closed')::int AS closed, round(avg(handle_seconds))::int AS "handleSeconds"
    FROM dashboard.conversations WHERE tenant_id = $1 AND assigned_user_id = $2 GROUP BY channel ORDER BY channel`, [tenant, id]);
  const { rows: scorecards } = await db.query(`SELECT e.id, c.subject, ${scoreSql} AS score, e.created_at AS "createdAt"
    FROM dashboard.evaluations e JOIN dashboard.conversations c ON (c.tenant_id, c.id) = (e.tenant_id, e.conversation_id)
    WHERE e.tenant_id = $1 AND e.agent_id = $2 ORDER BY e.created_at DESC LIMIT 5`, [tenant, id]);
  const { rows: teams } = await db.query(`SELECT t.name FROM dashboard.team_members tm
    JOIN dashboard.teams t ON (t.tenant_id, t.id) = (tm.tenant_id, tm.team_id)
    WHERE tm.tenant_id = $1 AND tm.user_id = $2 ORDER BY t.name`, [tenant, id]);
  return {
    id, name: agent!.subject,
    // The member profile is for admins, who manage the roster.
    slug: workspace.permissions.includes('members') ? agent!.slug : null,
    reportsTo: nameOf(members, agent!.reportsTo),
    teams: teams.map((row) => row.name as string),
    channels, scorecards
  };
}
