// Call center modules: Call dashboard, Quality and Team performance.
// Every handler authorizes through policy.context first, reads the roster with the control role
// (user names live outside tenant scope), then switches to the tenant role for tenant-owned rows.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { clipsFor, parseClips, storeClips } from './clips.ts';
import { context, uuid } from './policy.ts';
import { transcript } from './transcript.ts';
import { emit } from './outbox.ts';
import { notify } from './notifications.ts';
import { channels, realtimeEnabled } from './realtime.ts';
import { displayName } from './names.ts';

const states = ['available', 'break', 'training', 'offline'] as const;
const criteria = ['greeting', 'accuracy', 'compliance', 'empathy', 'resolution'] as const;
const scoreSql = '(e.greeting + e.accuracy + e.compliance + e.empathy + e.resolution) * 4';
const live = "('ringing', 'active', 'hold', 'wrap_up')";
const window = "interval '12 hours'";

async function roster(db: Client, tenant: string, agentsOnly: boolean) {
  const { rows } = await db.query(`SELECT m.user_id AS id, ${displayName()} AS name, m.role FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND m.active AND ($2::boolean IS FALSE OR m.role = 'agent')
    ORDER BY 2`, [tenant, agentsOnly]);
  return rows as { id: string; name: string; role: string }[];
}

// A human's effective state: a live call wins over the availability they set themselves.
async function humanStates(db: Client, tenant: string) {
  const stored = await db.query('SELECT user_id, state, changed_at FROM dashboard.agent_states WHERE tenant_id = $1', [tenant]);
  const busy = await db.query(`SELECT DISTINCT ON (human_id) human_id, id, status, coalesce(answered_at, created_at) AS since, ended_at
    FROM dashboard.calls WHERE tenant_id = $1 AND agent_kind = 'human' AND status IN ${live}
    ORDER BY human_id, created_at DESC`, [tenant]);
  const result = new Map<string, { state: string; since: string | null; callId: string | null }>();
  for (const row of stored.rows) result.set(row.user_id, { state: row.state, since: row.changed_at, callId: null });
  for (const row of busy.rows) {
    result.set(row.human_id, {
      state: row.status === 'wrap_up' ? 'wrap_up' : 'on_call',
      since: row.status === 'wrap_up' ? row.ended_at : row.since, callId: row.id
    });
  }
  return result;
}

// The whole call floor of a workspace: agents, live calls, queues and totals for the last 12 hours. The caller has
// authorized the reader. It is computed once per change and published to every viewer (server/realtime.ts), and
// each viewer's projection (projectFloor) decides what they see. It leaves the transaction in the tenant role.
export async function floorSnapshot(db: Client, tenant: string) {
  await enterControl(db);
  const everyone = await roster(db, tenant, false);
  const humans = everyone.filter((member) => member.role === 'agent');
  await enterTenant(db, tenant);
  const stateOf = await humanStates(db, tenant);
  const { rows: bots } = await db.query(`SELECT a.id, a.name, a.purpose, a.active, a.owner_id, c.id AS "callId",
      coalesce(c.answered_at, c.created_at) AS since
    FROM dashboard.ai_agents a LEFT JOIN dashboard.calls c
      ON (c.tenant_id, c.ai_agent_id) = (a.tenant_id, a.id) AND c.status IN ${live}
    WHERE a.tenant_id = $1 ORDER BY a.name`, [tenant]);
  const names = new Map<string, string>([
    ...everyone.map((member) => [member.id, member.name] as [string, string]),
    ...bots.map((bot) => [bot.id, bot.name] as [string, string])
  ]);
  const { rows: lines } = await db.query(
    'SELECT user_id, reports_to FROM dashboard.memberships WHERE tenant_id = $1 AND active AND reports_to IS NOT NULL', [tenant]);
  const managerOf = new Map(lines.map((row) => [row.user_id as string, row.reports_to as string]));
  const ownerOf = new Map(bots.map((bot) => [bot.id as string, bot.owner_id as string | null]));
  const { rows: active } = await db.query(`SELECT c.id, c.direction, c.status, c.agent_kind AS kind,
      c.human_id, c.ai_agent_id, c.barged_by,
      coalesce(c.human_id, c.ai_agent_id) AS "agentId", q.name AS queue, c.customer,
      c.created_at AS "createdAt", c.answered_at AS "answeredAt", c.ended_at AS "endedAt"
    FROM dashboard.calls c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    WHERE c.tenant_id = $1 AND c.status IN ('queued', 'ringing', 'active', 'hold', 'wrap_up')
    ORDER BY c.created_at LIMIT 200`, [tenant]);
  const { rows: queues } = await db.query(`SELECT q.name,
      count(c.id) FILTER (WHERE c.status = 'queued')::int AS waiting,
      count(c.id) FILTER (WHERE c.status IN ${live})::int AS active,
      coalesce(extract(epoch FROM now() - min(c.created_at) FILTER (WHERE c.status = 'queued')), 0)::int AS "longestWait",
      count(c.id) FILTER (WHERE c.direction = 'inbound' AND c.answered_at IS NOT NULL)::int AS answered,
      count(c.id) FILTER (WHERE c.direction = 'inbound' AND c.answered_at - c.created_at <= interval '20 seconds')::int AS "withinTarget",
      count(c.id) FILTER (WHERE c.status = 'abandoned')::int AS abandoned,
      round(avg(extract(epoch FROM c.answered_at - c.created_at)) FILTER (WHERE c.direction = 'inbound'))::int AS "averageWait"
    FROM dashboard.queues q LEFT JOIN dashboard.calls c
      ON (c.tenant_id, c.queue_id) = (q.tenant_id, q.id) AND c.created_at > now() - ${window}
    WHERE q.tenant_id = $1 GROUP BY q.id, q.name ORDER BY q.name`, [tenant]);
  const { rows: [totals] } = await db.query(`SELECT
      count(*) FILTER (WHERE direction = 'inbound')::int AS inbound,
      count(*) FILTER (WHERE direction = 'outbound')::int AS outbound,
      count(*) FILTER (WHERE answered_at IS NOT NULL)::int AS answered,
      count(*) FILTER (WHERE answered_at IS NOT NULL AND agent_kind = 'ai')::int AS ai,
      count(*) FILTER (WHERE status = 'abandoned')::int AS abandoned,
      count(*) FILTER (WHERE direction = 'inbound' AND answered_at IS NOT NULL)::int AS "inboundAnswered",
      count(*) FILTER (WHERE direction = 'inbound' AND answered_at - created_at <= interval '20 seconds')::int AS "withinTarget",
      round(avg(extract(epoch FROM ended_at - answered_at)) FILTER (WHERE answered_at IS NOT NULL AND ended_at IS NOT NULL))::int AS "averageTalk"
    FROM dashboard.calls WHERE tenant_id = $1 AND created_at > now() - ${window}`, [tenant]);
  return {
    serverTime: new Date().toISOString(),
    agents: [
      ...humans.map((human) => ({
        id: human.id, name: human.name, kind: 'human', detail: 'Agent',
        state: stateOf.get(human.id)?.state ?? 'offline', since: stateOf.get(human.id)?.since ?? null
      })),
      ...bots.map((bot) => ({
        id: bot.id, name: bot.name, kind: 'ai', detail: bot.purpose,
        state: !bot.active ? 'offline' : bot.callId ? 'on_call' : 'available', since: bot.callId ? bot.since : null
      }))
    ],
    // humanId and lineId are for projecting a viewer's view: lineId is the one person who may barge in, the human
    // agent's manager or the AI agent's owner.
    calls: active.map(({ human_id: human, ai_agent_id: bot, barged_by: barger, ...call }) => ({
      ...call,
      agent: call.agentId ? names.get(call.agentId) ?? 'Unknown' : null,
      bargedBy: barger ? names.get(barger) ?? 'Former member' : null,
      bargedById: barger as string | null,
      humanId: human as string | null,
      lineId: (human ? managerOf.get(human) : bot ? ownerOf.get(bot) : null) ?? null,
    })),
    queues,
    totals,
    humans: humans.map((human) => human.id),
    stateOf,
  };
}

type Floor = Awaited<ReturnType<typeof floorSnapshot>>;
type Viewer = { id: string; role: string; permissions: readonly string[] };

// One viewer's floor. Agents see only the calls they are handling; everyone else sees the whole floor.
export function projectFloor(floor: Floor, viewer: Viewer) {
  const mine = floor.stateOf.get(viewer.id);
  const { humans: _humans, stateOf: _states, ...shared } = floor;
  return {
    ...shared,
    me: viewer.permissions.includes('presence')
      ? { state: mine?.state ?? 'offline', since: mine?.since ?? null, onCall: Boolean(mine?.callId) } : null,
    calls: floor.calls.filter((call) => viewer.role !== 'agent' || call.humanId === viewer.id).map(({ humanId: _human, lineId, bargedById, ...call }) => ({
      ...call,
      barging: bargedById === viewer.id,
      // Barge needs the role permission and a direct line: the human agent reports to you, or you own the AI agent.
      canBarge: viewer.permissions.includes('barge') && ['active', 'hold'].includes(call.status) && !bargedById && lineId === viewer.id,
    })),
  };
}

export async function calls(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'calls');
  return projectFloor(await floorSnapshot(db, tenant), { id: actor.id, role: workspace.role, permissions: workspace.permissions });
}

// Publishes the floor after a change: the shared floor to whole-floor viewers, and each agent's own view to them.
// Browsers project barge rights from lineId and bargedById themselves; the server still checks every barge.
export async function publishFloor(db: Client, tenant: string) {
  if (!realtimeEnabled) return;
  const floor = await floorSnapshot(db, tenant);
  const { humans, stateOf: _states, ...shared } = floor;
  emit(channels.floor(tenant), 'floor', { ...shared, calls: shared.calls.map(({ humanId: _human, ...call }) => call) });
  for (const agent of humans) {
    emit(channels.user(tenant, agent), 'floor', projectFloor(floor, { id: agent, role: 'agent', permissions: ['presence'] }));
  }
}

export async function barge(db: Client, tenant: string, actor: Actor, id: string, join: boolean, correlation: string) {
  await context(db, tenant, actor.id, 'barge');
  await enterTenant(db, tenant);
  const { rows: [call] } = await db.query(`SELECT c.status, c.agent_kind, c.human_id, c.barged_by, m.reports_to, a.owner_id
    FROM dashboard.calls c
    LEFT JOIN dashboard.memberships m ON (m.tenant_id, m.user_id) = (c.tenant_id, c.human_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    WHERE c.tenant_id = $1 AND c.id = $2 FOR UPDATE OF c`, [tenant, id]);
  if (!call) reject(404, 'call_not_found');
  const line = call.agent_kind === 'human' ? call.reports_to : call.agent_kind === 'ai' ? call.owner_id : null;
  if (line !== actor.id) reject(403, 'forbidden');
  if (join) {
    if (!['active', 'hold'].includes(call.status)) reject(409, 'call_not_live');
    if (call.barged_by && call.barged_by !== actor.id) reject(409, 'already_barged');
  } else if (call.barged_by !== actor.id) {
    reject(409, 'not_barged');
  }
  await db.query(`UPDATE dashboard.calls SET barged_by = $3, barged_at = CASE WHEN $3::uuid IS NULL THEN NULL ELSE now() END
    WHERE tenant_id = $1 AND id = $2`, [tenant, id, join ? actor.id : null]);
  await enterControl(db);
  await audit(db, actor.id, tenant, join ? 'call.barge' : 'call.barge.leave', correlation, id);
  // A human agent is told when their manager joins the call.
  if (join && call.human_id && call.barged_by !== actor.id) {
    await notify(db, tenant, call.human_id, 'call_barged', `${actor.name} joined your call`, 'They can hear the call and its transcript.', 'calls');
  }
  return { barging: join };
}

// The barge panel: status of a call you have joined, with its live transcript. Only the person on the call
// (the agent's manager or the AI agent's owner who barged in) can read it, and only while they are on it.
export async function bargeView(db: Client, tenant: string, actor: Actor, id: string) {
  await context(db, tenant, actor.id, 'barge');
  const [call] = await bargedCalls(db, tenant, id);
  if (!call) reject(404, 'call_not_found');
  if (call.line !== actor.id) reject(403, 'forbidden');
  if (call.bargedBy !== actor.id) reject(409, 'not_barged');
  return call.view;
}

// Barged calls with what their barge panel shows: one call by id, or every barged call that is live or just ended.
async function bargedCalls(db: Client, tenant: string, id?: string) {
  await enterControl(db);
  const people = new Map((await roster(db, tenant, false)).map((member) => [member.id, member.name]));
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT c.id, c.direction, c.status, c.agent_kind AS kind, c.human_id, c.barged_by,
      c.barged_at AS "bargedAt", c.created_at AS "createdAt", c.answered_at AS "answeredAt", c.ended_at AS "endedAt",
      c.customer, q.name AS queue, a.name AS bot, m.reports_to, a.owner_id, c.voice
    FROM dashboard.calls c JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    LEFT JOIN dashboard.memberships m ON (m.tenant_id, m.user_id) = (c.tenant_id, c.human_id)
    WHERE c.tenant_id = $1 AND ($2::uuid IS NULL AND c.barged_by IS NOT NULL
      AND (c.status IN ('active', 'hold') OR c.ended_at > now() - interval '15 seconds') OR c.id = $2)`, [tenant, id ?? null]);
  // A real voice-agent call (server/voice.ts) shows what was actually said; the rest are simulated.
  const spoken = new Map<string, { speaker: string; text: string; at: string }[]>();
  const voiceCalls = rows.filter((call) => call.voice).map((call) => call.id);
  if (voiceCalls.length) {
    const { rows: lines } = await db.query(`SELECT v.call_id, l.speaker, l.text, l.at FROM dashboard.voice_sessions v
      JOIN dashboard.voice_transcript_lines l ON (l.tenant_id, l.session_id) = (v.tenant_id, v.id)
      WHERE v.tenant_id = $1 AND v.call_id = ANY($2::uuid[]) ORDER BY l.seq`, [tenant, voiceCalls]);
    for (const { call_id: call, ...line } of lines) spoken.set(call, [...(spoken.get(call) ?? []), line]);
  }
  return rows.map((call) => {
    const agent = call.kind === 'ai' ? call.bot ?? 'AI agent' : people.get(call.human_id) ?? 'Agent';
    const live = ['active', 'hold'].includes(call.status);
    return {
      id: call.id as string,
      line: (call.kind === 'human' ? call.reports_to : call.kind === 'ai' ? call.owner_id : null) as string | null,
      bargedBy: call.barged_by as string | null,
      view: {
        serverTime: new Date().toISOString(),
        call: { id: call.id, direction: call.direction, status: call.status, kind: call.kind, agent, customer: call.customer,
          queue: call.queue, createdAt: call.createdAt, answeredAt: call.answeredAt, endedAt: call.endedAt, bargedAt: call.bargedAt, live, voice: call.voice as boolean },
        transcript: call.voice ? spoken.get(call.id) ?? [] : transcript(call.id, agent, call.answeredAt, call.endedAt ?? new Date()),
      },
    };
  });
}

// Pushes each barged call's panel to the person on it. Only they can subscribe to the call's channel.
export async function publishBarges(db: Client, tenant: string) {
  if (!realtimeEnabled) return;
  for (const call of await bargedCalls(db, tenant)) emit(channels.call(tenant, call.id), 'barge', call.view);
}

export async function setState(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'presence');
  const state = body.state;
  if (typeof state !== 'string' || !(states as readonly string[]).includes(state)) reject(400, 'invalid_state');
  await audit(db, actor.id, tenant, 'agent.state', correlation, actor.id);
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.agent_states (tenant_id, user_id, state)
    VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET state = excluded.state, changed_at = now()
    RETURNING state, changed_at AS since`, [tenant, actor.id, state]);
  return row;
}

export async function quality(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'quality');
  const people = new Map((await roster(db, tenant, false)).map((member) => [member.id, member.name]));
  const evaluator = workspace.permissions.includes('evaluate');
  await enterTenant(db, tenant);
  // Agents see only their own scorecards.
  const { rows: evaluations } = await db.query(`SELECT e.id, e.conversation_id AS "conversationId", c.subject, q.name AS queue,
      c.channel, e.agent_id AS "agentId", e.reviewer_id AS "reviewerId",
      e.greeting, e.accuracy, e.compliance, e.empathy, e.resolution, ${scoreSql} AS score, e.notes, e.created_at AS "createdAt"
    FROM dashboard.evaluations e
    JOIN dashboard.conversations c ON (c.tenant_id, c.id) = (e.tenant_id, e.conversation_id)
    JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    WHERE e.tenant_id = $1 AND ($2::uuid IS NULL OR e.agent_id = $2)
    ORDER BY e.created_at DESC LIMIT 100`, [tenant, workspace.role === 'agent' ? actor.id : null]);
  // Evidence tells a reviewer what they can review before opening a call: a recording, and a transcript (sample
  // recordings ship with theirs, web/callSamples.ts; voice-agent calls have the worker's).
  const pending = evaluator ? (await db.query(`SELECT c.id, c.subject, q.name AS queue, c.channel,
      c.assigned_user_id AS "agentId", c.handle_seconds AS "handleSeconds", c.opened_at AS "openedAt",
      EXISTS (SELECT 1 FROM dashboard.call_recordings r WHERE (r.tenant_id, r.call_id) = (c.tenant_id, c.call_id)) AS "hasRecording",
      EXISTS (SELECT 1 FROM dashboard.call_recordings r WHERE (r.tenant_id, r.call_id) = (c.tenant_id, c.call_id))
        OR EXISTS (SELECT 1 FROM dashboard.voice_sessions v JOIN dashboard.voice_transcript_lines l ON (l.tenant_id, l.session_id) = (v.tenant_id, v.id)
          WHERE v.tenant_id = c.tenant_id AND v.call_id = c.call_id AND v.status = 'ended') AS "hasTranscript"
    FROM dashboard.conversations c
    JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.evaluations e ON (e.tenant_id, e.conversation_id) = (c.tenant_id, c.id)
    WHERE c.tenant_id = $1 AND c.status = 'closed' AND c.assigned_user_id IS NOT NULL
      AND c.assigned_user_id <> $2 AND e.id IS NULL
    ORDER BY c.opened_at DESC LIMIT 50`, [tenant, actor.id])).rows : [];
  const named = <T extends Record<string, unknown>>(row: T) => ({
    ...row,
    agent: people.get(row.agentId as string) ?? 'Former member',
    ...(row.reviewerId ? { reviewer: people.get(row.reviewerId as string) ?? 'Former member' } : {})
  });
  const clips = await clipsFor(db, tenant, evaluations.map((row) => row.id as string));
  return { evaluations: evaluations.map((row) => ({ ...named(row), clips: clips.get(row.id) ?? [] })), pending: pending.map(named) };
}

// Review evidence is resolved from the exact call linked to the conversation.
export async function qualityEvidence(db: Client, tenant: string, actor: Actor, conversation: string) {
  await context(db, tenant, actor.id, 'evaluate');
  await enterTenant(db, tenant);
  const { rows: [target] } = await db.query(`SELECT c.call_id, r.asset_key
    FROM dashboard.conversations c
    LEFT JOIN dashboard.call_recordings r ON (r.tenant_id, r.call_id) = (c.tenant_id, c.call_id)
    WHERE c.tenant_id = $1 AND c.id = $2 AND c.status = 'closed'
      AND c.assigned_user_id IS NOT NULL AND c.assigned_user_id <> $3`, [tenant, conversation, actor.id]);
  if (!target) reject(404, 'conversation_not_found');
  if (!target.call_id) return { recording: null, transcript: [] };
  const { rows } = await db.query(`SELECT l.speaker, l.text, l.at
    FROM dashboard.voice_sessions v
    JOIN dashboard.voice_transcript_lines l ON (l.tenant_id, l.session_id) = (v.tenant_id, v.id)
    WHERE v.tenant_id = $1 AND v.call_id = $2 AND v.status = 'ended'
    ORDER BY v.started_at, l.seq LIMIT 500`, [tenant, target.call_id]);
  return { recording: target.asset_key, transcript: rows };
}

export async function evaluate(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'evaluate');
  const conversation = uuid(body.conversationId);
  const scores = body.scores as Record<string, unknown> | undefined;
  const values = criteria.map((key) => scores?.[key]);
  if (!scores || typeof scores !== 'object' || values.some((value) => !Number.isInteger(value) || (value as number) < 1 || (value as number) > 5)) {
    reject(400, 'invalid_scores');
  }
  const notes = body.notes ?? '';
  if (typeof notes !== 'string' || notes.length > 1000) reject(400, 'invalid_input');
  const clips = parseClips(body.clips);
  await enterTenant(db, tenant);
  const { rows: [target] } = await db.query(`SELECT status, assigned_user_id FROM dashboard.conversations
    WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, conversation]);
  if (!target) reject(404, 'conversation_not_found');
  if (target.status !== 'closed' || !target.assigned_user_id) reject(409, 'not_ready_for_review');
  if (target.assigned_user_id === actor.id) reject(403, 'forbidden');
  const { rows: [created] } = await db.query(`INSERT INTO dashboard.evaluations
      (tenant_id, conversation_id, agent_id, reviewer_id, greeting, accuracy, compliance, empathy, resolution, notes)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (tenant_id, conversation_id) DO NOTHING RETURNING id`,
    [tenant, conversation, target.assigned_user_id, actor.id, ...values, (notes as string).trim()]);
  if (!created) reject(409, 'already_evaluated');
  await storeClips(db, tenant, created.id, clips);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'quality.evaluate', correlation, created.id);
  const score = values.reduce<number>((sum, value) => sum + (value as number), 0) * 4;
  await notify(db, tenant, target.assigned_user_id, 'scorecard', 'A call of yours was scored', `Score ${score} from ${actor.name}.`, 'quality');
  return { id: created.id };
}

export async function performance(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id, 'performance');
  const agents = await roster(db, tenant, true);
  await enterTenant(db, tenant);
  const stateOf = await humanStates(db, tenant);
  const { rows: work } = await db.query(`SELECT assigned_user_id AS id, count(*)::int AS handled,
      count(*) FILTER (WHERE status = 'closed')::int AS closed,
      round(avg(handle_seconds))::int AS "handleSeconds"
    FROM dashboard.conversations WHERE tenant_id = $1 AND assigned_user_id IS NOT NULL GROUP BY assigned_user_id`, [tenant]);
  const { rows: scores } = await db.query(`SELECT e.agent_id AS id, count(*)::int AS evaluations,
      round(avg(${scoreSql}))::int AS score
    FROM dashboard.evaluations e WHERE e.tenant_id = $1 GROUP BY e.agent_id`, [tenant]);
  const workOf = new Map(work.map((row) => [row.id as string, row]));
  const scoreOf = new Map(scores.map((row) => [row.id as string, row]));
  return agents.map((agent) => {
    const done = workOf.get(agent.id);
    const quality = scoreOf.get(agent.id);
    return {
      id: agent.id, name: agent.name, state: stateOf.get(agent.id)?.state ?? 'offline',
      handled: done?.handled ?? 0, closed: done?.closed ?? 0, handleSeconds: done?.handleSeconds ?? null,
      score: quality?.score ?? null, evaluations: quality?.evaluations ?? 0
    };
  });
}
