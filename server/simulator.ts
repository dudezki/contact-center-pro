// Local demo only (DEMO_SIMULATION=1): moves synthetic calls through their lifecycle so the
// Call dashboard has something to observe. It runs per tenant under the tenant-scoped role,
// never changes the availability people set for themselves, and only routes calls to humans
// who marked themselves available.
import { enterTenant, transaction, type Client } from './db.ts';

const live = "('ringing', 'active', 'hold', 'wrap_up')";
const pick = <T>(items: T[]) => items[Math.floor(Math.random() * items.length)];
const customer = () => `+1 (555) •••-${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;

async function tick(db: Client, tenant: string) {
  await enterTenant(db, tenant);
  // Progress calls already on the floor. AI agents skip wrap-up.
  await db.query(`UPDATE dashboard.calls SET status = 'active', answered_at = now()
    WHERE tenant_id = $1 AND status = 'ringing' AND random() < 0.6`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'hold'
    WHERE tenant_id = $1 AND status = 'active' AND agent_kind = 'human' AND random() < 0.04`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'active'
    WHERE tenant_id = $1 AND status = 'hold' AND random() < 0.35`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = CASE WHEN agent_kind = 'ai' THEN 'ended' ELSE 'wrap_up' END, ended_at = now()
    WHERE tenant_id = $1 AND status = 'active' AND answered_at < now() - interval '40 seconds' AND random() < 0.1`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'ended'
    WHERE tenant_id = $1 AND status = 'wrap_up' AND ended_at < now() - interval '15 seconds'`, [tenant]);
  await db.query(`UPDATE dashboard.calls SET status = 'abandoned', ended_at = now()
    WHERE tenant_id = $1 AND status = 'queued' AND created_at < now() - interval '75 seconds' AND random() < 0.15`, [tenant]);

  const { rows: queues } = await db.query('SELECT id FROM dashboard.queues WHERE tenant_id = $1', [tenant]);
  if (!queues.length) return;
  const { rows: humans } = await db.query(`SELECT s.user_id AS id FROM dashboard.agent_states s
    JOIN dashboard.memberships m ON (m.tenant_id, m.user_id) = (s.tenant_id, s.user_id)
    WHERE s.tenant_id = $1 AND s.state = 'available' AND m.active AND m.role = 'agent'
      AND NOT EXISTS (SELECT FROM dashboard.calls c WHERE c.tenant_id = s.tenant_id AND c.human_id = s.user_id AND c.status IN ${live})`, [tenant]);
  const { rows: bots } = await db.query(`SELECT a.id FROM dashboard.ai_agents a WHERE a.tenant_id = $1 AND a.active
      AND NOT EXISTS (SELECT FROM dashboard.calls c WHERE c.tenant_id = a.tenant_id AND c.ai_agent_id = a.id AND c.status IN ${live})`, [tenant]);
  const free = { human: humans.map((row) => row.id as string), ai: bots.map((row) => row.id as string) };
  const take = (): { kind: 'human' | 'ai'; id: string } | undefined => {
    const kinds = (['human', 'ai'] as const).filter((kind) => free[kind].length);
    if (!kinds.length) return undefined;
    const kind = pick(kinds);
    return { kind, id: free[kind].splice(Math.floor(Math.random() * free[kind].length), 1)[0] };
  };
  const assign = (agent: { kind: 'human' | 'ai'; id: string }) => agent.kind === 'human' ? [agent.id, null] : [null, agent.id];

  // Route waiting calls, oldest first.
  const { rows: waiting } = await db.query(`SELECT id FROM dashboard.calls
    WHERE tenant_id = $1 AND status = 'queued' ORDER BY created_at`, [tenant]);
  for (const call of waiting) {
    if (Math.random() < 0.35) continue;
    const agent = take();
    if (!agent) break;
    await db.query(`UPDATE dashboard.calls SET status = 'ringing', agent_kind = $3, human_id = $4, ai_agent_id = $5
      WHERE tenant_id = $1 AND id = $2 AND status = 'queued'`, [tenant, call.id, agent.kind, ...assign(agent)]);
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
      await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, customer)
        VALUES ($1, $2, 'inbound', 'queued', $3)`, [tenant, pick(queues).id, customer()]);
    }
  }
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
      if (lock.held) await tick(db, id);
    });
  }
}
