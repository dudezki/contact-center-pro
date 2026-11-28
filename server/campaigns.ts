// Calling campaigns. Inbound campaigns put a published number on a queue and only receive calls.
// Outbound campaigns dial a contact list in bulk through AI agents, human agents or both.
// Authorization goes through policy.context; tenant rows are read under the tenant-scoped role.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';

const modes = ['ai', 'human', 'blended'] as const;
const live = "('ringing', 'active', 'hold', 'wrap_up')";
// Requests are capped at 16 KB, which fits about 500 numbers.
const maxContacts = 500;

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max + 1) : '';

// Contact numbers are masked before they are stored; only the last four digits stay readable.
export function parseContacts(value: unknown) {
  if (typeof value !== 'string') return [];
  const seen = new Set<string>();
  const masked: string[] = [];
  for (const line of value.split(/[\n,;]+/)) {
    const raw = line.trim();
    if (!raw) continue;
    const digits = raw.replace(/\D/g, '');
    if (!/^\+?[\d\s().-]+$/.test(raw) || digits.length < 7 || digits.length > 15) reject(400, 'invalid_contacts');
    if (seen.has(digits)) continue;
    seen.add(digits);
    masked.push(`${raw.startsWith('+') ? '+' + digits.slice(0, Math.max(1, digits.length - 10)) + ' ' : ''}•••-•••-${digits.slice(-4)}`);
  }
  if (masked.length > maxContacts) reject(400, 'too_many_contacts');
  return masked;
}

export async function campaigns(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'campaigns');
  const { rows: people } = await db.query(`SELECT m.user_id AS id, u.subject FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1`, [tenant]);
  const names = new Map(people.map((row) => [row.id as string, row.subject as string]));
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT c.id, c.name, c.direction, c.status, c.agent_mode AS "agentMode", c.number, c.pacing,
      q.id AS "queueId", q.name AS queue, a.name AS "aiAgent", c.created_by AS "createdBy", c.created_at AS "createdAt",
      coalesce(k.total, 0) AS contacts, coalesce(k.pending, 0) AS pending, coalesce(k.connected, 0) AS connected,
      coalesce(k.no_answer, 0) AS "noAnswer", coalesce(k.dialing, 0) AS dialing,
      coalesce(s.calls, 0) AS calls, coalesce(s.live, 0) AS live, coalesce(s.answered, 0) AS answered,
      coalesce(s.abandoned, 0) AS abandoned, coalesce(s.ai, 0) AS ai, s.avg_wait AS "avgWait", s.avg_talk AS "avgTalk"
    FROM dashboard.campaigns c
    JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    LEFT JOIN LATERAL (SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'dialing')::int AS dialing,
        count(*) FILTER (WHERE status = 'connected')::int AS connected, count(*) FILTER (WHERE status = 'no_answer')::int AS no_answer
      FROM dashboard.campaign_contacts WHERE tenant_id = c.tenant_id AND campaign_id = c.id) k ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS calls, count(*) FILTER (WHERE status IN ${live})::int AS live,
        count(*) FILTER (WHERE answered_at IS NOT NULL)::int AS answered,
        count(*) FILTER (WHERE status = 'abandoned')::int AS abandoned,
        count(*) FILTER (WHERE agent_kind = 'ai')::int AS ai,
        round(avg(extract(epoch FROM answered_at - created_at)) FILTER (WHERE answered_at IS NOT NULL))::int AS avg_wait,
        round(avg(extract(epoch FROM ended_at - answered_at)) FILTER (WHERE answered_at IS NOT NULL AND ended_at IS NOT NULL))::int AS avg_talk
      FROM dashboard.calls WHERE tenant_id = c.tenant_id AND campaign_id = c.id) s ON true
    WHERE c.tenant_id = $1
    ORDER BY c.status = 'completed', c.created_at DESC`, [tenant]);
  const { rows: queues } = await db.query('SELECT id, name FROM dashboard.queues WHERE tenant_id = $1 ORDER BY name', [tenant]);
  const { rows: aiAgents } = await db.query(`SELECT id, name, purpose FROM dashboard.ai_agents
    WHERE tenant_id = $1 AND active ORDER BY name`, [tenant]);
  return {
    canManage: workspace.permissions.includes('campaign_manage'),
    campaigns: rows.map(({ createdBy, ...row }) => ({ ...row, createdBy: names.get(createdBy) ?? 'Former member' })),
    queues, aiAgents
  };
}

export async function createCampaign(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'campaign_manage');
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
  let contacts: string[] = [];
  if (direction === 'inbound') {
    number = text(body.number, 30);
    if (!/^\+?[\d\s().-]{7,30}$/.test(number)) reject(400, 'invalid_number');
  } else {
    pacing = Number(body.pacing ?? 3);
    if (!Number.isInteger(pacing) || pacing < 1 || pacing > 20) reject(400, 'invalid_pacing');
    if (mode !== 'human') aiAgent = uuid(body.aiAgentId);
    contacts = parseContacts(body.contacts);
  }
  await enterTenant(db, tenant);
  const { rowCount: queueFound } = await db.query('SELECT 1 FROM dashboard.queues WHERE tenant_id = $1 AND id = $2', [tenant, queue]);
  if (!queueFound) reject(400, 'invalid_queue');
  if (aiAgent) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.ai_agents WHERE tenant_id = $1 AND id = $2 AND active', [tenant, aiAgent]);
    if (!rowCount) reject(400, 'invalid_ai_agent');
  }
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.campaigns
      (tenant_id, name, direction, queue_id, agent_mode, number, ai_agent_id, pacing, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, status`,
    [tenant, name, direction, queue, mode, number, aiAgent, pacing, actor.id]);
  if (contacts.length) {
    await db.query(`INSERT INTO dashboard.campaign_contacts (tenant_id, campaign_id, phone)
      SELECT $1, $2, phone FROM unnest($3::text[]) AS phone`, [tenant, row.id, contacts]);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.create', correlation, row.id);
  return { id: row.id as string, status: row.status as string, contacts: contacts.length };
}

const transitions: Record<string, string[]> = {
  active: ['draft', 'paused'], paused: ['active'], completed: ['draft', 'active', 'paused']
};

export async function updateCampaign(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'campaign_manage');
  const status = body.status;
  if (typeof status !== 'string' || !Object.hasOwn(transitions, status)) reject(400, 'invalid_status');
  await enterTenant(db, tenant);
  const { rows: [campaign] } = await db.query(`SELECT direction, status, queue_id FROM dashboard.campaigns
    WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, id]);
  if (!campaign) reject(404, 'campaign_not_found');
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
  await db.query('UPDATE dashboard.campaigns SET status = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenant, id, status]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.' + status, correlation, id);
  return { id, status };
}
