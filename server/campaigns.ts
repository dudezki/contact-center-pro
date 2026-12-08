// Calling campaigns. Inbound campaigns put a published number on a queue and only receive calls.
// Outbound campaigns dial the people on a CRM prospect list in bulk through AI agents, human agents or both.
// A campaign spans CRM and Operations: it has a manager, the agents and teams who work it, and the
// CRM contacts it dials. Admins change any campaign; managers change only the ones they manage;
// agents see only the campaigns they are assigned to, directly or through a team.
// Authorization goes through policy.context; tenant rows are read under the tenant-scoped role.
import { campaignVoice } from './voice.ts';
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { maskSql } from './crm.ts';
import { primaryCompanySql } from './companies.ts';
import { context, uuid } from './policy.ts';
import { notify } from './notifications.ts';
import { displayName } from './names.ts';
import { assertUnlocked, holdForApproval } from './approvals.ts';
import { norm } from './approval-logic.ts';
import { register, slugLink, values, type Field, type Gate } from './approval-registry.ts';

const modes = ['ai', 'human', 'blended'] as const;
const live = "('ringing', 'active', 'hold', 'wrap_up')";
const onCall = "('ringing', 'active', 'hold')";
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max + 1) : '';
const maxBatch = 300;

// Members with their role, read under the control role because user names live outside tenant scope.
async function roster(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, ${displayName()} AS name, m.role, m.active FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY 2`, [tenant]);
  return rows as { id: string; name: string; role: string; active: boolean }[];
}

// Campaigns an agent works: assigned directly or through one of their teams.
const assignedTo = (campaign: string, user: string) => `(EXISTS (SELECT FROM dashboard.campaign_agents x
    WHERE (x.tenant_id, x.campaign_id) = (${campaign}.tenant_id, ${campaign}.id) AND x.user_id = ${user})
  OR EXISTS (SELECT FROM dashboard.campaign_teams t JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (t.tenant_id, t.team_id)
    WHERE (t.tenant_id, t.campaign_id) = (${campaign}.tenant_id, ${campaign}.id) AND tm.user_id = ${user}))`;

// Locks a campaign for a change and checks the actor may change it.
export async function editable(db: Client, tenant: string, actor: Actor, role: string, id: string) {
  const { rows: [campaign] } = await db.query(`SELECT direction, status, queue_id, manager_id FROM dashboard.campaigns
    WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, id]);
  if (!campaign) reject(404, 'campaign_not_found');
  if (role !== 'admin' && campaign.manager_id !== actor.id) reject(403, 'not_campaign_manager');
  return campaign as { direction: string; status: string; queue_id: string; manager_id: string };
}
// Whether this person can open the campaign (agents: only campaigns they are assigned to), under the tenant role.
export async function campaignReadable(db: Client, tenant: string, actor: Actor, role: string, id: string) {
  const { rows: [row] } = await db.query(`SELECT 1 FROM dashboard.campaigns c WHERE c.tenant_id = $1 AND c.id = $2
    AND ($3::boolean IS FALSE OR ${assignedTo('c', '$4::uuid')})`, [tenant, id, role === 'agent', actor.id]);
  if (!row) reject(404, 'campaign_not_found');
}
// The Inbound and Outbound pages each ask for one direction (?direction=inbound|outbound); without it the list
// holds both, for pages that need every campaign (a campaign's own page, Contacts' "Add to campaign").
export async function campaigns(db: Client, tenant: string, actor: Actor, direction: string | null = null) {
  const workspace = await context(db, tenant, actor.id, 'campaigns');
  if (direction !== null && direction !== 'inbound' && direction !== 'outbound') reject(400, 'invalid_direction');
  const names = new Map((await roster(db, tenant)).map((row) => [row.id, row.name]));
  await enterTenant(db, tenant);
  const agentOnly = workspace.role === 'agent';
  const { rows } = await db.query(`SELECT c.id, c.slug, c.name, c.direction, c.status, c.agent_mode AS "agentMode", c.number, c.pacing,
      q.id AS "queueId", q.name AS queue, a.name AS "aiAgent", pl.name AS "prospectList", c.created_by AS "createdBy", c.created_at AS "createdAt", c.manager_id AS "managerId",
      (SELECT count(*)::int FROM dashboard.campaign_agents x WHERE (x.tenant_id, x.campaign_id) = (c.tenant_id, c.id)) AS agents,
      (SELECT coalesce(array_agg(t.name ORDER BY t.name), '{}') FROM dashboard.campaign_teams ct
        JOIN dashboard.teams t ON (t.tenant_id, t.id) = (ct.tenant_id, ct.team_id)
        WHERE (ct.tenant_id, ct.campaign_id) = (c.tenant_id, c.id)) AS teams,
      coalesce(k.total, 0) AS contacts, coalesce(k.pending, 0) AS pending, coalesce(k.connected, 0) AS connected,
      coalesce(k.no_answer, 0) AS "noAnswer", coalesce(k.dialing, 0) AS dialing,
      coalesce(s.calls, 0) AS calls, coalesce(s.live, 0) AS live, coalesce(s.answered, 0) AS answered,
      coalesce(s.abandoned, 0) AS abandoned, coalesce(s.ai, 0) AS ai, s.avg_wait AS "avgWait", s.avg_talk AS "avgTalk",
      coalesce(s.on_call, 0) AS "onCall", s.on_call_since AS "onCallSince",
      (SELECT coalesce(array_agg(x.user_id), '{}') FROM dashboard.campaign_agents x
        WHERE (x.tenant_id, x.campaign_id) = (c.tenant_id, c.id)) AS "agentIds"
    FROM dashboard.campaigns c
    JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    LEFT JOIN dashboard.prospect_lists pl ON (pl.tenant_id, pl.id) = (c.tenant_id, c.prospect_list_id)
    LEFT JOIN LATERAL (SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'dialing')::int AS dialing,
        count(*) FILTER (WHERE status = 'connected')::int AS connected, count(*) FILTER (WHERE status = 'no_answer')::int AS no_answer
      FROM dashboard.campaign_contacts WHERE tenant_id = c.tenant_id AND campaign_id = c.id) k ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS calls, count(*) FILTER (WHERE status IN ${live})::int AS live,
        count(*) FILTER (WHERE answered_at IS NOT NULL)::int AS answered,
        count(*) FILTER (WHERE status = 'abandoned')::int AS abandoned,
        count(*) FILTER (WHERE agent_kind = 'ai')::int AS ai,
        -- On a call now: ringing or connected (wrap-up is after the caller has gone). The longest one's start drives
        -- the "{n} on call · mm:ss" chip; the browser ticks it from serverTime.
        count(*) FILTER (WHERE status IN ${onCall})::int AS on_call,
        min(coalesce(answered_at, created_at)) FILTER (WHERE status IN ${onCall}) AS on_call_since,
        round(avg(extract(epoch FROM answered_at - created_at)) FILTER (WHERE answered_at IS NOT NULL))::int AS avg_wait,
        round(avg(extract(epoch FROM ended_at - answered_at)) FILTER (WHERE answered_at IS NOT NULL AND ended_at IS NOT NULL))::int AS avg_talk
      FROM dashboard.calls WHERE tenant_id = c.tenant_id AND campaign_id = c.id) s ON true
    WHERE c.tenant_id = $1 AND c.archived_at IS NULL AND ($2::boolean IS FALSE OR ${assignedTo('c', '$3::uuid')}) AND ($4::text IS NULL OR c.direction = $4)
    ORDER BY c.status = 'completed', c.created_at DESC`, [tenant, agentOnly, actor.id, direction]);
  const { rows: queues } = await db.query('SELECT id, name FROM dashboard.queues WHERE tenant_id = $1 ORDER BY name', [tenant]);
  const { rows: prospectLists } = await db.query(`SELECT l.id, l.name, count(p.id) FILTER (WHERE NOT p.do_not_call)::int AS callable
    FROM dashboard.prospect_lists l
    LEFT JOIN dashboard.prospect_list_members m ON (m.tenant_id, m.list_id) = (l.tenant_id, l.id)
    LEFT JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
    WHERE l.tenant_id = $1 GROUP BY l.tenant_id, l.id ORDER BY l.created_at DESC`, [tenant]);
  const { rows: aiAgents } = await db.query(`SELECT id, name, purpose FROM dashboard.ai_agents
    WHERE tenant_id = $1 AND active ORDER BY name`, [tenant]);
  return {
    canManage: workspace.permissions.includes('campaign_manage'),
    serverTime: new Date().toISOString(),
    campaigns: rows.map(({ createdBy, managerId, agentIds, ...row }) => ({
      ...row, createdBy: names.get(createdBy) ?? 'Former member', manager: names.get(managerId) ?? 'Former member',
      // Named agents for the list's avatar stack; teams are already names.
      agentNames: (agentIds as string[]).map((id) => names.get(id) ?? 'Former member').sort(),
      canEdit: workspace.permissions.includes('campaign_manage') && (workspace.role === 'admin' || managerId === actor.id)
    })),
    // Setup options are for people who create campaigns; prospect list names are CRM data.
    ...(workspace.permissions.includes('campaign_manage') ? { queues, aiAgents, prospectLists } : { queues: [], aiAgents: [], prospectLists: [] })
  };
}

export async function createCampaign(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  // Admins may name any manager; a manager always manages the campaigns they create.
  const manager = workspace.role === 'admin' && body.managerId ? uuid(body.managerId) : actor.id;
  if (manager !== actor.id) {
    const person = (await roster(db, tenant)).find((row) => row.id === manager);
    if (!person?.active || !['admin', 'manager'].includes(person.role)) reject(400, 'invalid_manager');
  }
  const name = text(body.name, 80);
  if (!name || name.length > 80) reject(400, 'invalid_name');
  const direction = body.direction;
  if (direction !== 'inbound' && direction !== 'outbound') reject(400, 'invalid_direction');
  const mode = body.agentMode;
  if (typeof mode !== 'string' || !(modes as readonly string[]).includes(mode)) reject(400, 'invalid_agent_mode');
  const queue = uuid(body.queueId);
  let number: string | null = null;
  let pacing: number | null = null;
  let aiAgent: string | null = null;
  let list: string | null = null;
  if (direction === 'inbound') {
    number = text(body.number, 30);
    if (!/^\+?[\d\s().-]{7,30}$/.test(number)) reject(400, 'invalid_number');
  } else {
    pacing = Number(body.pacing ?? 3);
    if (!Number.isInteger(pacing) || pacing < 1 || pacing > 20) reject(400, 'invalid_pacing');
    if (mode !== 'human') aiAgent = uuid(body.aiAgentId);
    list = uuid(body.prospectListId);
  }
  await enterTenant(db, tenant);
  const { rowCount: queueFound } = await db.query('SELECT 1 FROM dashboard.queues WHERE tenant_id = $1 AND id = $2', [tenant, queue]);
  if (!queueFound) reject(400, 'invalid_queue');
  if (aiAgent) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.ai_agents WHERE tenant_id = $1 AND id = $2 AND active', [tenant, aiAgent]);
    if (!rowCount) reject(400, 'invalid_ai_agent');
  }
  if (list) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.prospect_lists WHERE tenant_id = $1 AND id = $2', [tenant, list]);
    if (!rowCount) reject(400, 'invalid_prospect_list');
  }
  const held = await holdForApproval(db, tenant, actor, { entity: 'campaigns.campaign', action: 'create', body,
    proposed: { name, direction, status: 'draft' }, label: name }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.campaigns
      (tenant_id, name, direction, queue_id, agent_mode, number, ai_agent_id, pacing, prospect_list_id, created_by, manager_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, status`,
    [tenant, name, direction, queue, mode, number, aiAgent, pacing, list, actor.id, manager]);
  // Snapshot the list now, leaving out anyone marked do not call.
  const { rowCount: contacts } = list ? await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id, campaign_id, person_id)
    SELECT m.tenant_id, $2, m.person_id FROM dashboard.prospect_list_members m
    JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
    WHERE m.tenant_id = $1 AND m.list_id = $3 AND NOT p.do_not_call`, [tenant, row.id, list]) : { rowCount: 0 };
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.create', correlation, row.id);
  return { id: row.id as string, status: row.status as string, contacts: contacts ?? 0 };
}

const transitions: Record<string, string[]> = {
  active: ['draft', 'paused'], paused: ['active'], completed: ['draft', 'active', 'paused']
};

export async function updateCampaign(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  const status = body.status;
  if (typeof status !== 'string' || !Object.hasOwn(transitions, status)) reject(400, 'invalid_status');
  await enterTenant(db, tenant);
  const campaign = await editable(db, tenant, actor, workspace.role, id);
  if (!transitions[status as string].includes(campaign.status)) reject(409, 'invalid_transition');
  if (status === 'active' && campaign.direction === 'outbound') {
    const { rowCount } = await db.query(`SELECT 1 FROM dashboard.campaign_contacts
      WHERE tenant_id = $1 AND campaign_id = $2 AND status = 'pending' LIMIT 1`, [tenant, id]);
    if (!rowCount) reject(409, 'no_contacts');
  }
  if (status === 'active' && campaign.direction === 'inbound') {
    const { rowCount } = await db.query(`SELECT 1 FROM dashboard.campaigns WHERE tenant_id = $1 AND queue_id = $2
      AND direction = 'inbound' AND status = 'active' AND id <> $3`, [tenant, campaign.queue_id, id]);
    if (rowCount) reject(409, 'queue_in_use');
  }
  const held = await holdForApproval(db, tenant, actor, { entity: 'campaigns.campaign', action: 'update', id, body, proposed: { status } }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  await db.query('UPDATE dashboard.campaigns SET status = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenant, id, status]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.' + status, correlation, id);
  return { id, status };
}

// A draft copy of a campaign: its settings, manager and staffing. Outbound copies snapshot the prospect list again
// (people marked do not call since are left out); calls, results and the Setup tab are not copied.
export async function duplicateCampaign(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  await enterTenant(db, tenant);
  await editable(db, tenant, actor, workspace.role, id);
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.campaigns
      (tenant_id, name, direction, queue_id, agent_mode, number, ai_agent_id, pacing, prospect_list_id, created_by, manager_id)
    SELECT tenant_id, left('Copy of ' || name, 80), direction, queue_id, agent_mode, number, ai_agent_id, pacing, prospect_list_id, $3, manager_id
    FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2
    RETURNING id, slug, name, prospect_list_id`, [tenant, id, actor.id]);
  await db.query(`INSERT INTO dashboard.campaign_agents (tenant_id, campaign_id, user_id)
    SELECT tenant_id, $3, user_id FROM dashboard.campaign_agents WHERE tenant_id = $1 AND campaign_id = $2`, [tenant, id, row.id]);
  await db.query(`INSERT INTO dashboard.campaign_teams (tenant_id, campaign_id, team_id)
    SELECT tenant_id, $3, team_id FROM dashboard.campaign_teams WHERE tenant_id = $1 AND campaign_id = $2`, [tenant, id, row.id]);
  if (row.prospect_list_id) await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id, campaign_id, person_id)
    SELECT m.tenant_id, $2, m.person_id FROM dashboard.prospect_list_members m
    JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
    WHERE m.tenant_id = $1 AND m.list_id = $3 AND NOT p.do_not_call`, [tenant, row.id, row.prospect_list_id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.duplicate', correlation, row.id);
  return { id: row.id as string, slug: row.slug as string, name: row.name as string };
}

// Takes a campaign off the lists. A running campaign is paused or completed first, so archiving never stops calls.
export async function archiveCampaign(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  await enterTenant(db, tenant);
  await assertUnlocked(db, tenant, 'campaign', id);
  const campaign = await editable(db, tenant, actor, workspace.role, id);
  if (campaign.status === 'active') reject(409, 'campaign_running');
  await db.query('UPDATE dashboard.campaigns SET archived_at = coalesce(archived_at, now()), updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.archive', correlation, id);
  return { id, archived: true };
}

// One campaign with its staffing and contacts, opened by its slug. Agents may open only campaigns they work.
export async function campaignDetail(db: Client, tenant: string, actor: Actor, slug: string) {
  const workspace = await context(db, tenant, actor.id, 'campaigns');
  const members = await roster(db, tenant);
  const names = new Map(members.map((row) => [row.id, row.name]));
  await enterTenant(db, tenant);
  const { rows: [campaign] } = await db.query(`SELECT c.id, c.slug, c.name, c.direction, c.status, c.agent_mode AS "agentMode", c.number, c.pacing,
      q.name AS queue, a.name AS "aiAgent", pl.name AS "prospectList", c.manager_id AS "managerId", c.created_at AS "createdAt"
    FROM dashboard.campaigns c
    JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    LEFT JOIN dashboard.prospect_lists pl ON (pl.tenant_id, pl.id) = (c.tenant_id, c.prospect_list_id)
    WHERE c.tenant_id = $1 AND c.slug = $2 AND ($3::boolean IS FALSE OR ${assignedTo('c', '$4::uuid')})`,
    [tenant, slug, workspace.role === 'agent', actor.id]);
  if (!campaign) reject(404, 'campaign_not_found');
  const id = campaign.id as string;
  const { rows: agents } = await db.query('SELECT user_id AS id FROM dashboard.campaign_agents WHERE tenant_id = $1 AND campaign_id = $2', [tenant, id]);
  const { rows: assignedTeams } = await db.query('SELECT team_id AS id FROM dashboard.campaign_teams WHERE tenant_id = $1 AND campaign_id = $2', [tenant, id]);
  const { rows: teams } = await db.query(`SELECT t.id, t.name, coalesce(array_agg(tm.user_id) FILTER (WHERE tm.user_id IS NOT NULL), '{}') AS members
    FROM dashboard.teams t LEFT JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (t.tenant_id, t.id)
    WHERE t.tenant_id = $1 GROUP BY t.tenant_id, t.id ORDER BY t.name`, [tenant]);
  // Contacts show a masked number: the full phone stays on the CRM Contacts page.
  const { rows: contacts } = await db.query(`SELECT k.id, p.id AS "personId", p.slug AS "personSlug", p.full_name AS name, ${primaryCompanySql('p')} AS company, ${maskSql('p.phone')} AS phone,
      k.status, k.attempts, k.updated_at AS "updatedAt", l.status AS "leadStatus"
    FROM dashboard.campaign_contacts k
    JOIN dashboard.people p ON (p.tenant_id, p.id) = (k.tenant_id, k.person_id)
    LEFT JOIN dashboard.leads l ON (l.tenant_id, l.person_id) = (p.tenant_id, p.id) AND l.status IN ('new', 'contacted', 'mql', 'qualified')
    WHERE k.tenant_id = $1 AND k.campaign_id = $2
    ORDER BY k.status = 'pending', k.updated_at DESC, p.full_name LIMIT 1000`, [tenant, id]);
  const setup = await readSetup(db, tenant, id, names);
  const { managerId, ...rest } = campaign;
  const person = (userId: string) => ({ id: userId, name: names.get(userId) ?? 'Former member' });
  return {
    campaign: { ...rest, manager: person(managerId), managerId },
    canEdit: workspace.permissions.includes('campaign_manage') && (workspace.role === 'admin' || managerId === actor.id),
    canChangeManager: workspace.role === 'admin',
    agents: agents.map((row) => person(row.id)),
    teams: assignedTeams.map((row) => row.id as string),
    contacts,
    setup,
    voice: await campaignVoice(db, tenant, { id, direction: campaign.direction }, workspace.role),
    options: {
      // The role labels the manager picker; memberIds lets the Team tab show who a selected team already covers.
      managers: members.filter((row) => row.active && ['admin', 'manager'].includes(row.role)).map((row) => ({ ...person(row.id), role: row.role as 'admin' | 'manager' })),
      agents: members.filter((row) => row.active && row.role === 'agent').map((row) => person(row.id)),
      teams: teams.map((team) => ({ id: team.id, name: team.name, memberIds: team.members as string[], members: (team.members as string[]).map((member) => names.get(member) ?? 'Former member') }))
    }
  };
}

const ids = (value: unknown, code: string) => {
  if (!Array.isArray(value) || value.length > maxBatch) return reject(400, code);
  return [...new Set(value.map(uuid))];
};

// Replaces who manages and works a campaign.
export async function assignCampaign(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  const agents = ids(body.agentIds, 'invalid_agents');
  const teams = ids(body.teamIds, 'invalid_teams');
  const members = await roster(db, tenant);
  const active = (userId: string, roles: string[]) => members.some((row) => row.id === userId && row.active && roles.includes(row.role));
  if (!agents.every((agent) => active(agent, ['agent']))) reject(400, 'invalid_agents');
  await enterTenant(db, tenant);
  await assertUnlocked(db, tenant, 'campaign', id);
  const campaign = await editable(db, tenant, actor, workspace.role, id);
  const manager = body.managerId ? uuid(body.managerId) : campaign.manager_id;
  if (manager !== campaign.manager_id) {
    if (workspace.role !== 'admin') reject(403, 'not_campaign_manager');
    if (!active(manager, ['admin', 'manager'])) reject(400, 'invalid_manager');
  }
  const { rows: [{ found }] } = await db.query('SELECT count(*)::int AS found FROM dashboard.teams WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenant, teams]);
  if (found !== teams.length) reject(400, 'invalid_teams');
  const { rows: before } = await db.query('SELECT user_id FROM dashboard.campaign_agents WHERE tenant_id = $1 AND campaign_id = $2', [tenant, id]);
  await db.query('UPDATE dashboard.campaigns SET manager_id = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenant, id, manager]);
  await db.query('DELETE FROM dashboard.campaign_agents WHERE tenant_id = $1 AND campaign_id = $2', [tenant, id]);
  await db.query('DELETE FROM dashboard.campaign_teams WHERE tenant_id = $1 AND campaign_id = $2', [tenant, id]);
  await db.query('INSERT INTO dashboard.campaign_agents (tenant_id, campaign_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [tenant, id, agents]);
  await db.query('INSERT INTO dashboard.campaign_teams (tenant_id, campaign_id, team_id) SELECT $1, $2, unnest($3::uuid[])', [tenant, id, teams]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.assign', correlation, id);
  // The new manager and newly added agents hear about it. Team members are not told one by one.
  await enterTenant(db, tenant);
  const { rows: [named] } = await db.query('SELECT name, slug FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  const page = 'campaigns/' + named.slug;
  if (manager !== campaign.manager_id && manager !== actor.id) {
    await notify(db, tenant, manager, 'campaign_assigned', 'You now manage a campaign', named.name, page);
  }
  const had = new Set(before.map((row) => row.user_id as string));
  for (const agent of agents.filter((agent) => !had.has(agent) && agent !== actor.id)) {
    await notify(db, tenant, agent, 'campaign_assigned', 'You were added to a campaign', named.name, page);
  }
  await enterControl(db);
  return { id, managerId: manager, agents: agents.length, teams: teams.length };
}

// Adds CRM contacts to an outbound campaign, leaving out people marked do not call and people already on it.
export async function addCampaignContacts(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  const people = ids(body.personIds, 'invalid_people');
  if (!people.length) reject(400, 'invalid_people');
  await enterTenant(db, tenant);
  await assertUnlocked(db, tenant, 'campaign', id);
  const campaign = await editable(db, tenant, actor, workspace.role, id);
  if (campaign.direction !== 'outbound') reject(409, 'inbound_has_no_contacts');
  if (campaign.status === 'completed') reject(409, 'invalid_transition');
  const { rows: [{ found }] } = await db.query('SELECT count(*)::int AS found FROM dashboard.people WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenant, people]);
  if (found !== people.length) reject(400, 'invalid_people');
  const { rowCount } = await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id, campaign_id, person_id)
    SELECT p.tenant_id, $2, p.id FROM dashboard.people p WHERE p.tenant_id = $1 AND p.id = ANY($3::uuid[]) AND NOT p.do_not_call
    ON CONFLICT (tenant_id, campaign_id, person_id) DO NOTHING`, [tenant, id, people]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.contacts.add', correlation, id);
  return { added: rowCount ?? 0, skipped: people.length - (rowCount ?? 0) };
}

export async function createTeam(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'campaign_manage');
  const name = text(body.name, 60);
  if (!name || name.length > 60) reject(400, 'invalid_name');
  const members = ids(body.memberIds, 'invalid_agents');
  const roster_ = await roster(db, tenant);
  if (!members.every((member) => roster_.some((row) => row.id === member && row.active && row.role === 'agent'))) reject(400, 'invalid_agents');
  await enterTenant(db, tenant);
  const { rows: [existing] } = await db.query('SELECT 1 FROM dashboard.teams WHERE tenant_id = $1 AND lower(name) = lower($2)', [tenant, name]);
  if (existing) reject(409, 'team_exists');
  const { rows: [team] } = await db.query('INSERT INTO dashboard.teams (tenant_id, name) VALUES ($1, $2) RETURNING id', [tenant, name]);
  await db.query('INSERT INTO dashboard.team_members (tenant_id, team_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [tenant, team.id, members]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'team.create', correlation, team.id);
  return { id: team.id as string, members: members.length };
}

// Campaign setup: the script agents follow, the campaign's knowledge (the client account it works: company details,
// products and pricing, policies, FAQs, rules and documents) and its ideal customer profile. Everyone who can open
// the campaign reads it; its manager and admins change it. The old persona fields are kept in the table but no longer
// written or used: AI calls are always taken by an assistant (migration 031).
export const tones = ['professional', 'friendly', 'consultative', 'direct', 'empathetic'] as const;
export const companySizes = ['1-10', '11-50', '51-200', '201-1000', '1001-5000', '5000+'] as const;
const setupLimits = {
  objective: 500, opening: 1000, script: 8000, closing: 1000, disclosure: 1000, personaName: 60, personaLanguage: 40,
  personaInstructions: 4000, guardrails: 2000, handoff: 1000, painPoints: 2000, valueProposition: 2000, disqualifiers: 1000
} as const;
const setupLists = { questions: [12, 200], industries: [20, 60], regions: [20, 60], jobTitles: [20, 60] } as const;
type Objection = { objection: string; response: string };
export type CampaignSetup = { -readonly [K in keyof typeof setupLimits]: string } & { -readonly [K in keyof typeof setupLists]: string[] } & {
  objections: Objection[]; personaTone: typeof tones[number]; companySizes: string[];
  knowledge: Knowledge; documents: KnowledgeDocument[];
  // Only when read for a call or simulation: each document's extracted text.
  documentText?: { name: string; content: string }[];
  version: number; updatedBy: string | null; updatedAt: string | null;
};

// The campaign's knowledge: what an agent knows about the client account. Every field is optional.
const knowledgeLimits = { companyName: 120, website: 200, industry: 80, description: 2000, hours: 300, contact: 300,
  products: 4000, pricing: 4000, policies: 6000, rulesDo: 2000 } as const;
export type Knowledge = { -readonly [K in keyof typeof knowledgeLimits]: string } & { faqs: { question: string; answer: string }[] };
export type KnowledgeDocument = { id: string; name: string; type: string; size: number; pages: number | null; uploadedAt: string };
const blankKnowledge = (): Knowledge => ({ companyName: '', website: '', industry: '', description: '', hours: '', contact: '',
  products: '', pricing: '', policies: '', rulesDo: '', faqs: [] });

const blankSetup = (): CampaignSetup => ({
  objective: '', opening: '', script: '', questions: [], objections: [], closing: '', disclosure: '',
  personaName: '', personaTone: 'professional', personaLanguage: 'English', personaInstructions: '', guardrails: '', handoff: '',
  industries: [], companySizes: [], regions: [], jobTitles: [], painPoints: '', valueProposition: '', disqualifiers: '',
  knowledge: blankKnowledge(), documents: [], version: 0, updatedBy: null, updatedAt: null
});

const setupColumns = `objective, opening, script, questions, objections, closing, disclosure,
  persona_name AS "personaName", persona_tone AS "personaTone", persona_language AS "personaLanguage",
  persona_instructions AS "personaInstructions", guardrails, handoff, industries, company_sizes AS "companySizes",
  regions, job_titles AS "jobTitles", pain_points AS "painPoints", value_proposition AS "valueProposition",
  disqualifiers, knowledge, version, updated_by AS "updatedBy", updated_at AS "updatedAt"`;

// Reads under the tenant role; the caller has already been authorized for the campaign.
// `withText`: also the documents' extracted text, for a call or simulation's context (never sent to the browser).
export async function readSetup(db: Client, tenant: string, campaign: string, names: Map<string, string>, withText = false): Promise<CampaignSetup> {
  const { rows: [row] } = await db.query(`SELECT ${setupColumns} FROM dashboard.campaign_setups WHERE tenant_id = $1 AND campaign_id = $2`, [tenant, campaign]);
  const { rows: documents } = await db.query(`SELECT id, name, media_type AS type, size, pages, created_at AS "uploadedAt"${withText ? ', content' : ''}
    FROM dashboard.campaign_documents WHERE tenant_id = $1 AND campaign_id = $2 ORDER BY created_at`, [tenant, campaign]);
  const meta = documents.map(({ content: _content, ...item }) => item as KnowledgeDocument);
  const text = withText ? { documentText: documents.map((item) => ({ name: item.name as string, content: item.content as string })) } : {};
  if (!row) return { ...blankSetup(), documents: meta, ...text };
  return { ...row, knowledge: { ...blankKnowledge(), ...row.knowledge }, documents: meta, ...text, updatedBy: names.get(row.updatedBy) ?? 'Former member' };
}

// The knowledge document, validated field by field like the rest of the setup.
function parseKnowledge(value: unknown, field: (value: unknown, max: number, code: string) => string): Knowledge {
  if (value === undefined || value === null) return blankKnowledge();
  if (typeof value !== 'object' || Array.isArray(value)) return reject(400, 'invalid_knowledge');
  const body = value as Record<string, unknown>;
  const out = blankKnowledge();
  for (const [key, max] of Object.entries(knowledgeLimits) as [keyof typeof knowledgeLimits, number][]) out[key] = field(body[key], max, 'invalid_knowledge');
  if (out.website && !/^https?:\/\/[^\s]+$/i.test(out.website)) reject(400, 'invalid_website');
  const faqs = body.faqs ?? [];
  if (!Array.isArray(faqs) || faqs.length > 30) reject(400, 'invalid_faqs');
  out.faqs = (faqs as unknown[]).map((item) => {
    if (!item || typeof item !== 'object') return reject(400, 'invalid_faqs');
    const pair = item as Record<string, unknown>;
    return { question: field(pair.question, 300, 'invalid_faqs'), answer: field(pair.answer, 1500, 'invalid_faqs') };
  }).filter((pair) => pair.question || pair.answer);
  if (out.faqs.some((pair) => !pair.question || !pair.answer)) reject(400, 'invalid_faqs');
  return out;
}

// Validates the whole setup document. Text is trimmed; anything too long is refused rather than cut.
function parseSetup(body: Record<string, unknown>) {
  const out = blankSetup() as Omit<CampaignSetup, 'version' | 'updatedBy' | 'updatedAt'> & Partial<CampaignSetup>;
  const field = (value: unknown, max: number, code: string) => {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') return reject(400, code);
    const trimmed = value.trim();
    if (trimmed.length > max) reject(400, code);
    return trimmed;
  };
  for (const [key, max] of Object.entries(setupLimits) as [keyof typeof setupLimits, number][]) {
    out[key] = field(body[key], max, 'invalid_' + key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()));
  }
  out.personaLanguage ||= 'English';
  for (const [key, [maxItems, max]] of Object.entries(setupLists) as [keyof typeof setupLists, readonly [number, number]][]) {
    const code = 'invalid_' + key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
    const value = body[key] ?? [];
    if (!Array.isArray(value) || value.length > maxItems) reject(400, code);
    const items = [...new Set((value as unknown[]).map((item) => field(item, max, code)).filter(Boolean))];
    if (items.length > maxItems) reject(400, code);
    out[key] = items;
  }
  const tone = body.personaTone ?? 'professional';
  if (typeof tone !== 'string' || !(tones as readonly string[]).includes(tone)) reject(400, 'invalid_persona_tone');
  out.personaTone = tone as CampaignSetup['personaTone'];
  const sizes = body.companySizes ?? [];
  if (!Array.isArray(sizes) || !sizes.every((size) => (companySizes as readonly unknown[]).includes(size))) reject(400, 'invalid_company_sizes');
  out.companySizes = companySizes.filter((size) => (sizes as unknown[]).includes(size));
  const objections = body.objections ?? [];
  if (!Array.isArray(objections) || objections.length > 12) reject(400, 'invalid_objections');
  out.objections = (objections as unknown[]).map((item) => {
    if (!item || typeof item !== 'object') return reject(400, 'invalid_objections');
    const pair = item as Record<string, unknown>;
    return { objection: field(pair.objection, 300, 'invalid_objections'), response: field(pair.response, 1000, 'invalid_objections') };
  }).filter((pair) => pair.objection || pair.response);
  if (out.objections.some((pair) => !pair.objection || !pair.response)) reject(400, 'invalid_objections');
  out.knowledge = parseKnowledge(body.knowledge, field);
  return out;
}

// Replaces a campaign's setup. The caller sends the version they edited; a newer saved version means someone
// else changed it meanwhile, and the save is refused so their work is not overwritten.
export async function saveCampaignSetup(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  const expected = body.version;
  if (!Number.isInteger(expected) || (expected as number) < 0) reject(400, 'invalid_version');
  const setup = parseSetup(body);
  await enterTenant(db, tenant);
  await editable(db, tenant, actor, workspace.role, id);
  const { rows: [current] } = await db.query('SELECT version FROM dashboard.campaign_setups WHERE tenant_id = $1 AND campaign_id = $2', [tenant, id]);
  if ((current?.version ?? 0) !== expected) reject(409, 'setup_changed');
  const held = await holdForApproval(db, tenant, actor, { entity: 'campaigns.setup', action: 'update', id, body,
    proposed: setup as unknown as Record<string, unknown> }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const values = [tenant, id, setup.objective, setup.opening, setup.script, setup.questions, JSON.stringify(setup.objections),
    setup.closing, setup.disclosure, setup.guardrails, setup.handoff, setup.industries, setup.companySizes, setup.regions,
    setup.jobTitles, setup.painPoints, setup.valueProposition, setup.disqualifiers, JSON.stringify(setup.knowledge), actor.id];
  // The persona columns are left as they are: no longer edited or used (migration 031).
  const { rows: [saved] } = await db.query(`INSERT INTO dashboard.campaign_setups (tenant_id, campaign_id, objective, opening, script,
      questions, objections, closing, disclosure, guardrails, handoff, industries, company_sizes, regions, job_titles, pain_points,
      value_proposition, disqualifiers, knowledge, updated_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb, $20)
    ON CONFLICT (tenant_id, campaign_id) DO UPDATE SET objective = EXCLUDED.objective, opening = EXCLUDED.opening,
      script = EXCLUDED.script, questions = EXCLUDED.questions, objections = EXCLUDED.objections, closing = EXCLUDED.closing,
      disclosure = EXCLUDED.disclosure, knowledge = EXCLUDED.knowledge,
      guardrails = EXCLUDED.guardrails, handoff = EXCLUDED.handoff, industries = EXCLUDED.industries,
      company_sizes = EXCLUDED.company_sizes, regions = EXCLUDED.regions, job_titles = EXCLUDED.job_titles,
      pain_points = EXCLUDED.pain_points, value_proposition = EXCLUDED.value_proposition, disqualifiers = EXCLUDED.disqualifiers,
      version = dashboard.campaign_setups.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()
    RETURNING version, updated_at AS "updatedAt"`, values);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.setup', correlation, id);
  return { id, version: saved.version as number, updatedAt: saved.updatedAt as string };
}

// What this module offers to approval rules (server/approval-registry.ts, docs/27-approvals.md).
const setupFields: Field[] = [
  { key: 'objective', label: 'Objective' }, { key: 'opening', label: 'Opening' }, { key: 'script', label: 'Call script' },
  { key: 'questions', label: 'Questions', format: 'list' }, { key: 'objections', label: 'Objections', format: 'list' },
  { key: 'closing', label: 'Closing' }, { key: 'disclosure', label: 'Disclosure' }, { key: 'guardrails', label: 'Guardrails' },
  { key: 'handoff', label: 'Handoff' }, { key: 'knowledge', label: 'Knowledge', format: 'list' },
  { key: 'industries', label: 'Target industries', format: 'list' }, { key: 'companySizes', label: 'Target company sizes', format: 'list' },
  { key: 'regions', label: 'Target regions', format: 'list' }, { key: 'jobTitles', label: 'Target job titles', format: 'list' },
  { key: 'painPoints', label: 'Pain points' }, { key: 'valueProposition', label: 'Value proposition' }, { key: 'disqualifiers', label: 'Disqualifiers' }
];
register(
  {
    entity: 'campaigns.campaign', version: 1, module: 'Campaigns', label: 'Campaign', actions: ['create', 'update'], readAction: 'campaigns', lock: 'campaign',
    link: slugLink('campaigns', 'campaigns'),
    fields: [{ key: 'status', label: 'Status' }],
    async current(db, tenant, id) {
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query('SELECT name, status FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
      return row ? { label: row.name, values: values(row, ['status']) } : null;
    },
    apply: (db, tenant, actor, action, id, body, correlation, gate) => action === 'create'
      ? createCampaign(db, tenant, actor, body, correlation, gate) : updateCampaign(db, tenant, actor, id!, body, correlation, gate)
  },
  {
    // A campaign's setup locks the campaign itself (same record kind), so a status change and a setup change
    // cannot wait at the same time.
    entity: 'campaigns.setup', version: 1, module: 'Campaigns', label: 'Campaign setup', actions: ['update'], readAction: 'campaigns', lock: 'campaign',
    link: slugLink('campaigns', 'campaigns'),
    fields: setupFields,
    async current(db, tenant, id) {
      await enterTenant(db, tenant);
      const { rows: [campaign] } = await db.query('SELECT name FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
      if (!campaign) return null;
      const setup = await readSetup(db, tenant, id, new Map()) as unknown as Record<string, unknown>;
      return { label: `${campaign.name} setup`, values: { ...values(setup, setupFields.map((field) => field.key)), version: norm(setup.version) } };
    },
    apply: (db, tenant, actor, _action, id, body, correlation, gate) => saveCampaignSetup(db, tenant, actor, id!, body, correlation, gate)
  }
);
