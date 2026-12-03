// Demo only (DEMO_SIMULATION=1): moves synthetic calls through their lifecycle so the
// Call dashboard has something to observe. It runs per tenant under the tenant-scoped role,
// never changes the availability people set for themselves, and only routes calls to humans
// who marked themselves available.
import { enterTenant, transaction, type Client } from './db.ts';
import { maskSql } from './crm.ts';
import { publishBarges, publishFloor } from './callcenter.ts';
import { emit } from './outbox.ts';
import { channels, realtimeEnabled } from './realtime.ts';

const live = "('ringing', 'active', 'hold', 'wrap_up')";
const pick = <T>(items: T[]) => items[Math.floor(Math.random() * items.length)];
const customer = () => `+1 (555) •••-${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;

async function tick(db: Client, tenant: string) {
  await enterTenant(db, tenant);
  // Some outbound campaign calls are never picked up.
  await db.query(`UPDATE dashboard.calls SET status = 'ended', ended_at = now()
    WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND status = 'ringing' AND campaign_id IS NOT NULL AND direction = 'outbound' AND random() < 0.25`, [tenant]);
  // Progress calls already on the floor. AI agents skip wrap-up. Real voice-agent calls (voice) end on their own.
  await db.query(`UPDATE dashboard.calls SET status = 'active', answered_at = now()
    WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND status = 'ringing' AND random() < 0.6`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'hold'
    WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND status = 'active' AND agent_kind = 'human' AND random() < 0.04`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'active'
    WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND status = 'hold' AND random() < 0.35`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = CASE WHEN agent_kind = 'ai' THEN 'ended' ELSE 'wrap_up' END, ended_at = now()
    WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND status = 'active' AND answered_at < now() - interval '40 seconds' AND random() < 0.1`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'ended'
    WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND status = 'wrap_up' AND ended_at < now() - interval '15 seconds'`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'abandoned', ended_at = now()
    WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND status = 'queued' AND created_at < now() - interval '75 seconds' AND random() < 0.15`, [tenant]);

  const { rows: queues } = await db.query('SELECT id FROM dashboard.queues WHERE tenant_id = $1', [tenant]);
  if (!queues.length) return;
  const { rows: humans } = await db.query(`SELECT s.user_id AS id FROM dashboard.agent_states s
    JOIN dashboard.memberships m ON (m.tenant_id, m.user_id) = (s.tenant_id, s.user_id)
    WHERE s.tenant_id = $1 AND s.state = 'available' AND m.active AND m.role = 'agent'
      AND NOT EXISTS (SELECT FROM dashboard.calls c WHERE c.tenant_id = s.tenant_id AND c.human_id = s.user_id AND c.status IN ${live})`, [tenant]);
  const { rows: bots } = await db.query(`SELECT a.id FROM dashboard.ai_agents a WHERE a.tenant_id = $1 AND a.active
      AND NOT EXISTS (SELECT FROM dashboard.calls c WHERE c.tenant_id = a.tenant_id AND c.ai_agent_id = a.id AND c.status IN ${live})`, [tenant]);
  const free = { human: humans.map((row) => row.id as string), ai: bots.map((row) => row.id as string) };
  // A campaign with assigned agents or teams routes human work only to them.
  const take = (allowed: readonly ('human' | 'ai')[] = ['human', 'ai'], staff?: Set<string>): { kind: 'human' | 'ai'; id: string } | undefined => {
    const pool = (kind: 'human' | 'ai') => kind === 'human' && staff ? free.human.filter((id) => staff.has(id)) : free[kind];
    const kinds = allowed.filter((kind) => pool(kind).length);
    if (!kinds.length) return undefined;
    const kind = pick(kinds);
    const id = pick(pool(kind));
    free[kind].splice(free[kind].indexOf(id), 1);
    return { kind, id };
  };
  const assign = (agent: { kind: 'human' | 'ai'; id: string }) => agent.kind === 'human' ? [agent.id, null] : [null, agent.id];

  const allowedFor = (mode: string | null) => mode === 'ai' ? ['ai'] as const : mode === 'human' ? ['human'] as const : undefined;

  const staffing = await staffOf(db, tenant);
  const campaignsChanged = await campaignsTick(db, tenant, take, staffing);

  // Route waiting calls, oldest first. An inbound campaign decides who may answer its calls.
  const { rows: waiting } = await db.query(`SELECT c.id, c.campaign_id, k.agent_mode FROM dashboard.calls c
    LEFT JOIN dashboard.campaigns k ON (k.tenant_id, k.id) = (c.tenant_id, c.campaign_id)
    WHERE c.tenant_id = $1 AND c.status = 'queued' ORDER BY c.created_at`, [tenant]);
  for (const call of waiting) {
    if (Math.random() < 0.35) continue;
    const agent = take(allowedFor(call.agent_mode), call.campaign_id ? staffing.get(call.campaign_id) : undefined);
    if (!agent && call.agent_mode) continue;
    if (!agent) break;
    await db.query(`UPDATE dashboard.calls SET status = 'ringing', agent_kind = $3, human_id = $4, ai_agent_id = $5
      WHERE tenant_id = $1 AND NOT voice AND NOT dialer AND id = $2 AND status = 'queued'`, [tenant, call.id, agent.kind, ...assign(agent)]);
  }

  // Keep the floor busy: roughly one open call per agent plus a short queue.
  const { rows: [{ open }] } = await db.query(`SELECT count(*)::int AS open FROM dashboard.calls
    WHERE tenant_id = $1 AND status IN ('queued', 'ringing', 'active', 'hold', 'wrap_up')`, [tenant]);
  const target = humans.length + bots.length + 3;
  for (let i = open; i < target && i < open + 2; i++) {
    if (Math.random() < 0.3) continue;
    const outbound = Math.random() < 0.3 ? take() : undefined;
    if (outbound) {
      await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, human_id, ai_agent_id, customer)
        VALUES ($1, $2, 'outbound', 'ringing', $3, $4, $5, $6)`, [tenant, pick(queues).id, outbound.kind, ...assign(outbound), customer()]);
    } else {
      // Calls to a queue with a live inbound campaign belong to that campaign.
      await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, customer, campaign_id)
        VALUES ($1, $2, 'inbound', 'queued', $3, (SELECT id FROM dashboard.campaigns WHERE tenant_id = $1 AND queue_id = $2
          AND direction = 'inbound' AND status = 'active'))`, [tenant, pick(queues).id, customer()]);
    }
  }
  return campaignsChanged;
}

type Take = (allowed?: readonly ('human' | 'ai')[], staff?: Set<string>) => { kind: 'human' | 'ai'; id: string } | undefined;

// The humans assigned to each campaign, directly or through a team. Campaigns with nobody assigned are left out.
async function staffOf(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT campaign_id, user_id FROM dashboard.campaign_agents WHERE tenant_id = $1
    UNION SELECT t.campaign_id, tm.user_id FROM dashboard.campaign_teams t
    JOIN dashboard.team_members tm ON (tm.tenant_id, tm.team_id) = (t.tenant_id, t.team_id) WHERE t.tenant_id = $1`, [tenant]);
  const staff = new Map<string, Set<string>>();
  for (const row of rows) staff.set(row.campaign_id, (staff.get(row.campaign_id) ?? new Set()).add(row.user_id));
  return staff;
}

// Outbound campaigns: settle finished attempts, then dial pending contacts up to each campaign's pacing.
async function campaignsTick(db: Client, tenant: string, take: Take, staffing: Map<string, Set<string>>) {
  let changed = 0;
  // An answered campaign call makes the person a lead, or moves their new lead to contacted.
  changed += (await db.query(`INSERT INTO dashboard.leads (tenant_id, person_id, status, source, campaign_id)
    SELECT DISTINCT ON (k.person_id) k.tenant_id, k.person_id, 'contacted', 'outbound_campaign', k.campaign_id FROM dashboard.campaign_contacts k
    JOIN dashboard.calls c ON (c.tenant_id, c.id) = (k.tenant_id, k.call_id)
    WHERE k.tenant_id = $1 AND k.status = 'dialing' AND c.answered_at IS NOT NULL AND c.status IN ('wrap_up', 'ended')
    ON CONFLICT (tenant_id, person_id) WHERE status IN ('new', 'contacted', 'mql', 'qualified')
    DO UPDATE SET status = 'contacted', updated_at = now() WHERE dashboard.leads.status = 'new'`, [tenant])).rowCount ?? 0;
  // A contact that was not reached gets one more attempt later.
  changed += (await db.query(`UPDATE dashboard.campaign_contacts k SET updated_at = now(),
      status = CASE WHEN c.answered_at IS NOT NULL THEN 'connected' WHEN k.attempts < 2 THEN 'pending' ELSE 'no_answer' END
    FROM dashboard.calls c
    WHERE k.tenant_id = $1 AND k.status = 'dialing' AND (c.tenant_id, c.id) = (k.tenant_id, k.call_id)
      AND c.status IN ('wrap_up', 'ended', 'abandoned')`, [tenant])).rowCount ?? 0;
  // The seeded demo campaigns (demo_loop) start their list over instead of completing, so the demo stays live.
  // Skipped contacts stay skipped; earlier calls keep their history.
  changed += (await db.query(`UPDATE dashboard.campaign_contacts k SET status = 'pending', attempts = 0, updated_at = now()
    FROM dashboard.campaigns c
    WHERE c.tenant_id = $1 AND c.direction = 'outbound' AND c.status = 'active' AND c.demo_loop
      AND (k.tenant_id, k.campaign_id) = (c.tenant_id, c.id) AND k.status IN ('connected', 'no_answer')
      AND NOT EXISTS (SELECT FROM dashboard.campaign_contacts o WHERE (o.tenant_id, o.campaign_id) = (c.tenant_id, c.id)
        AND o.status IN ('pending', 'dialing'))`, [tenant])).rowCount ?? 0;
  changed += (await db.query(`UPDATE dashboard.campaigns c SET status = 'completed', updated_at = now()
    WHERE c.tenant_id = $1 AND c.direction = 'outbound' AND c.status = 'active'
      AND NOT EXISTS (SELECT FROM dashboard.campaign_contacts k WHERE (k.tenant_id, k.campaign_id) = (c.tenant_id, c.id)
        AND k.status IN ('pending', 'dialing'))`, [tenant])).rowCount ?? 0;
  const { rows: running } = await db.query(`SELECT c.id, c.queue_id, c.agent_mode, c.ai_agent_id, c.pacing,
      (SELECT count(*)::int FROM dashboard.calls l WHERE (l.tenant_id, l.campaign_id) = (c.tenant_id, c.id) AND l.status IN ${live}) AS lines
    FROM dashboard.campaigns c WHERE c.tenant_id = $1 AND c.direction = 'outbound' AND c.status = 'active'`, [tenant]);
  for (const campaign of running) {
    for (let line = campaign.lines; line < campaign.pacing; line++) {
      // An AI dialer runs many lines at once; a human takes one call at a time.
      const human = campaign.agent_mode !== 'ai' ? take(['human'], staffing.get(campaign.id)) : undefined;
      if (!human && campaign.agent_mode === 'human') break;
      const agent = human ?? { kind: 'ai' as const, id: campaign.ai_agent_id as string };
      const { rows: [contact] } = await db.query(`SELECT k.id, k.person_id, ${maskSql('p.phone')} AS phone FROM dashboard.campaign_contacts k
        JOIN dashboard.people p ON (p.tenant_id, p.id) = (k.tenant_id, k.person_id)
        WHERE k.tenant_id = $1 AND k.campaign_id = $2 AND k.status = 'pending' AND NOT p.do_not_call
        ORDER BY k.attempts, k.id LIMIT 1 FOR UPDATE OF k SKIP LOCKED`,
        [tenant, campaign.id]);
      if (!contact) break;
      const { rows: [call] } = await db.query(`INSERT INTO dashboard.calls
          (tenant_id, queue_id, direction, status, agent_kind, human_id, ai_agent_id, customer, campaign_id, person_id)
        VALUES ($1, $2, 'outbound', 'ringing', $3, $4, $5, $6, $7, $8) RETURNING id`,
        [tenant, campaign.queue_id, agent.kind, agent.kind === 'human' ? agent.id : null, agent.kind === 'ai' ? agent.id : null,
         contact.phone, campaign.id, contact.person_id]);
      await db.query(`UPDATE dashboard.campaign_contacts SET status = 'dialing', call_id = $3, attempts = attempts + 1, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`, [tenant, contact.id, call.id]);
      changed++;
    }
  }
  return changed > 0;
}

// Live updates (server/realtime.ts): the new floor, barged calls' transcripts, and a signal for campaign pages.
// They are published when the tick's transaction commits.
async function announce(db: Client, tenant: string, campaignsChanged: boolean) {
  if (!realtimeEnabled) return;
  await publishFloor(db, tenant);
  await publishBarges(db, tenant);
  const { rows: [{ dialing }] } = await db.query(`SELECT EXISTS (SELECT FROM dashboard.calls WHERE tenant_id = $1
    AND campaign_id IS NOT NULL AND status IN ${live}) AS dialing`, [tenant]);
  if (campaignsChanged || dialing) emit(channels.all(tenant), 'campaigns');
}

export async function simulateCalls() {
  const tenants = await transaction(async (db) => (await db.query(`SELECT t.id FROM dashboard.tenants t
    JOIN dashboard.subscriptions s ON s.tenant_id = t.id
    JOIN dashboard.plans p ON (p.key, p.version) = (s.plan_key, s.plan_version)
    WHERE t.status = 'operational' AND s.status = 'active' AND 'calls' = ANY(p.modules)`)).rows);
  for (const { id } of tenants) {
    await transaction(async (db) => {
      // Skip a tenant whose previous tick is still running.
      const { rows: [lock] } = await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 1)) AS held', ['calls:' + id]);
      if (!lock.held) return;
      const campaignsChanged = await tick(db, id);
      await announce(db, id, campaignsChanged === true);
    });
  }
}
