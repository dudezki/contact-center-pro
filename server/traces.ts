// The unified AI and platform log (docs/21-system-logs.md, db/migrations/030_runs.sql), shaped like a LangSmith trace:
// each run is one step with a trace id and a parent, so a Command Center question reads as a tree of model calls, data
// tool reads and agent hand-offs. Platform actions (the audit log), agent setup events and voice sessions are mirrored
// into the same table by database triggers; this module writes the AI runs and serves both views of the log:
// Settings, System Logs (workspace admins) and an agent's Logs tab on its profile.
//
// Privacy: inputs and outputs are kept as a 200-character preview, never whole prompts, replies or tool results.
// Retention: 90 days, pruned for the workspace each time a trace is saved.
import { randomUUID } from 'node:crypto';
import { context } from './policy.ts';
import { enterControl, enterTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { displayName } from './names.ts';

export type RunType = 'chain' | 'agent' | 'llm' | 'tool' | 'voice' | 'event';
type Status = 'running' | 'success' | 'error';
type Fields = {
  agentId?: string | null; provider?: string | null; model?: string | null; input?: unknown; output?: unknown; error?: string | null;
  inputTokens?: number; outputTokens?: number; tags?: string[]; metadata?: Record<string, unknown>;
};
type Row = Fields & { id: string; parentId: string | null; type: RunType; name: string; status: Status; startedAt: string; endedAt: string | null };

// A trace holds up to this many runs; later steps are counted in the root's metadata instead of logged.
const MAX_RUNS = 400;
const PREVIEW = 200;

export function preview(value: unknown): string | null {
  if (value == null) return null;
  const text = (typeof value === 'string' ? value : JSON.stringify(value) ?? '').replace(/\s+/g, ' ').trim();
  return text ? (text.length > PREVIEW ? text.slice(0, PREVIEW - 1) + '…' : text) : null;
}

export type Span = { readonly id: string; end(status?: 'success' | 'error', fields?: Fields): void };

export class Trace {
  private readonly rows: Row[] = [];
  private dropped = 0;
  readonly tenant: string;
  readonly id: string;
  readonly actor: string | null;
  constructor(tenant: string, id: string, actor: string | null) {
    this.tenant = tenant; this.id = id; this.actor = actor;
  }

  start(type: RunType, name: string, parent: string | null, fields: Fields = {}): Span {
    const row: Row = { ...fields, id: randomUUID(), parentId: parent, type, name: name.slice(0, 120) || type, status: 'running',
      startedAt: new Date().toISOString(), endedAt: null };
    if (this.rows.length < MAX_RUNS) this.rows.push(row); else this.dropped++;
    return {
      id: row.id,
      end(status = 'success', more = {}) {
        if (row.endedAt) return;
        Object.assign(row, more, { metadata: { ...row.metadata, ...more.metadata } });
        row.status = status;
        row.endedAt = new Date().toISOString();
      },
    };
  }

  // Saves the trace in one statement, after the answer. Runs never ended are saved as errors. Never throws: losing a
  // log line must not lose the answer.
  async save() {
    if (!this.rows.length) return;
    const now = new Date().toISOString();
    const rows = this.rows.map((row, index) => ({
      id: row.id, trace_id: this.id, parent_id: row.parentId, type: row.type, name: row.name,
      status: row.endedAt ? row.status : 'error', error: row.endedAt ? preview(row.error) : 'Did not finish',
      started_at: row.startedAt, ended_at: row.endedAt ?? now, agent_id: row.agentId ?? null, actor_id: this.actor,
      provider: row.provider?.slice(0, 60) ?? null, model: row.model?.slice(0, 100) ?? null,
      input_tokens: row.inputTokens ?? null, output_tokens: row.outputTokens ?? null,
      input: preview(row.input), output: preview(row.output), tags: (row.tags ?? []).slice(0, 10),
      metadata: index === 0 && this.dropped ? { ...row.metadata, unloggedSteps: this.dropped } : row.metadata ?? {},
    }));
    await transaction(async (db) => {
      await enterTenant(db, this.tenant);
      await db.query(`INSERT INTO dashboard.runs (tenant_id, id, trace_id, parent_id, type, name, status, error, started_at, ended_at, agent_id,
          actor_id, provider, model, input_tokens, output_tokens, input, output, tags, metadata)
        SELECT $1, r.id, r.trace_id, r.parent_id, r.type, r.name, r.status, r.error, r.started_at, r.ended_at, r.agent_id, r.actor_id, r.provider,
          r.model, r.input_tokens, r.output_tokens, r.input, r.output, r.tags, coalesce(r.metadata, '{}')
        FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, trace_id uuid, parent_id uuid, type text, name text, status text, error text,
          started_at timestamptz, ended_at timestamptz, agent_id uuid, actor_id uuid, provider text, model text, input_tokens integer,
          output_tokens integer, input text, output text, tags text[], metadata jsonb)
        ON CONFLICT DO NOTHING`, [this.tenant, JSON.stringify(rows)]);
      await db.query('SELECT dashboard.prune_runs()');
    }).catch(() => console.error('trace_save_failed', this.id));
  }
}

// ---- Reading the log ------------------------------------------------------------------------------------------

const runColumns = `r.id, r.trace_id AS "traceId", r.parent_id AS "parentId", r.type, r.name, r.status, r.error,
  r.started_at AS "startedAt", r.ended_at AS "endedAt", r.source, r.agent_id AS "agentId", r.actor_id AS "actorId", r.provider, r.model,
  r.input_tokens AS "inputTokens", r.output_tokens AS "outputTokens", r.input, r.output, r.tags, r.metadata`;
export type LogRun = {
  id: string; traceId: string; parentId: string | null; type: RunType; name: string; status: Status; error: string | null;
  startedAt: string; endedAt: string | null; source: string; agentId: string | null; actorId: string | null; provider: string | null;
  model: string | null; inputTokens: number | null; outputTokens: number | null; input: string | null; output: string | null;
  tags: string[]; metadata: Record<string, unknown>;
  // Filled in for lists: steps under this run and their tokens, the agent's and the person's names.
  steps?: number; tokens?: number; agent?: { name: string; slug: string } | null; by?: { name: string; slug: string } | null;
};

const TYPES = new Set<RunType>(['chain', 'agent', 'llm', 'tool', 'voice', 'event']);
const PAGE = 50;

// Names for agents and people in a list of runs: agents in the workspace role, people as the control role.
async function named(db: Client, tenant: string, runs: LogRun[]) {
  const agentIds = [...new Set(runs.map((run) => run.agentId).filter(Boolean))];
  const { rows: agents } = agentIds.length ? await db.query('SELECT id, name, slug FROM dashboard.ai_layer_agents WHERE tenant_id=$1 AND id = ANY($2)',
    [tenant, agentIds]) : { rows: [] };
  const people = [...new Set(runs.map((run) => run.actorId).filter(Boolean))];
  await enterControl(db);
  const { rows: members } = people.length ? await db.query(`SELECT m.user_id AS id, ${displayName()} AS name, m.slug FROM dashboard.memberships m
      JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id=$1 AND m.user_id = ANY($2)`, [tenant, people]) : { rows: [] };
  await enterTenant(db, tenant);
  for (const run of runs) {
    const agent = agents.find((row) => row.id === run.agentId);
    const person = members.find((row) => row.id === run.actorId);
    run.agent = agent ? { name: agent.name, slug: agent.slug } : null;
    run.by = person ? { name: person.name, slug: person.slug } : null;
  }
  return runs;
}

// Step counts and total tokens under each listed run (its whole subtree in the trace).
async function withTotals(db: Client, tenant: string, runs: LogRun[]) {
  if (!runs.length) return runs;
  const { rows } = await db.query(`WITH RECURSIVE tree AS (
      SELECT id AS root, id FROM dashboard.runs WHERE tenant_id=$1 AND id = ANY($2)
      UNION ALL SELECT t.root, r.id FROM dashboard.runs r JOIN tree t ON r.parent_id = t.id WHERE r.tenant_id=$1)
    SELECT t.root, count(*) - 1 AS steps, coalesce(sum(r.input_tokens), 0) + coalesce(sum(r.output_tokens), 0) AS tokens
    FROM tree t JOIN dashboard.runs r ON r.tenant_id=$1 AND r.id = t.id GROUP BY t.root`, [tenant, runs.map((run) => run.id)]);
  for (const run of runs) {
    const total = rows.find((row) => row.root === run.id);
    run.steps = Number(total?.steps ?? 0);
    run.tokens = Number(total?.tokens ?? 0) || (typeof run.metadata.tokens === 'number' ? run.metadata.tokens : 0);
  }
  return runs;
}

function filters(query: URLSearchParams) {
  const type = query.get('type');
  const status = query.get('status');
  const before = query.get('before');
  const search = query.get('q')?.trim().slice(0, 80) ?? '';
  if (type && !TYPES.has(type as RunType)) reject(400, 'invalid_type');
  if (status && !['running', 'success', 'error'].includes(status)) reject(400, 'invalid_status');
  if (before && Number.isNaN(Date.parse(before))) reject(400, 'invalid_before');
  return { type: type || null, status: status || null, before: before || null, search };
}

// GET /api/tenants/:id/logs?type=&status=&q=&before= — Settings, System Logs: the workspace's traces and events,
// newest first, top-level runs only (steps open from the trace). Workspace admins.
export async function systemLogs(db: Client, tenant: string, actor: Actor, query: URLSearchParams) {
  await context(db, tenant, actor.id, 'settings');
  await enterTenant(db, tenant);
  const { type, status, before, search } = filters(query);
  const { rows } = await db.query(`SELECT ${runColumns} FROM dashboard.runs r
      WHERE r.tenant_id=$1 AND r.parent_id IS NULL AND ($2::text IS NULL OR r.type = $2) AND ($3::text IS NULL OR r.status = $3)
        AND ($4::timestamptz IS NULL OR r.started_at < $4)
        AND ($5 = '' OR r.name ILIKE '%' || $5 || '%' OR r.input ILIKE '%' || $5 || '%' OR r.output ILIKE '%' || $5 || '%')
      ORDER BY r.started_at DESC LIMIT ${PAGE + 1}`, [tenant, type, status, before, search.replace(/[\\%_]/g, (c) => '\\' + c)]);
  const runs = rows.slice(0, PAGE) as LogRun[];
  await withTotals(db, tenant, runs);
  return { runs: await named(db, tenant, runs), more: rows.length > PAGE, retentionDays: 90 };
}

// The runs on an agent's Logs tab: hand-offs to it, its setup events and its calls. Admins see all of them; other
// members see setup events and their own hand-offs.
export async function agentRuns(db: Client, tenant: string, actor: Actor, agent: string, manage: boolean) {
  const { rows } = await db.query(`SELECT ${runColumns} FROM dashboard.runs r
      WHERE r.tenant_id=$1 AND r.agent_id=$2 AND r.type IN ('agent', 'voice', 'event')
        AND ($3 OR r.type = 'event' OR (r.type = 'agent' AND r.actor_id = $4))
      ORDER BY r.started_at DESC LIMIT 100`, [tenant, agent, manage, actor.id]);
  const runs = rows as LogRun[];
  await withTotals(db, tenant, runs);
  return named(db, tenant, runs);
}

// GET /api/tenants/:id/logs/:trace — every run in one trace, for the tree. Workspace admins and Assistants admins see any
// trace; anyone else only a trace they started (their own question).
export async function traceDetail(db: Client, tenant: string, actor: Actor, trace: string) {
  const workspace = await context(db, tenant, actor.id);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT ${runColumns} FROM dashboard.runs r WHERE r.tenant_id=$1 AND r.trace_id=$2
      ORDER BY r.started_at, r.id LIMIT 500`, [tenant, trace]);
  const admin = workspace.permissions.includes('settings') || workspace.permissions.includes('ai_manage');
  if (!rows.length || (!admin && !rows.every((row) => row.actorId === actor.id))) return reject(404, 'trace_not_found');
  return { traceId: trace, runs: await named(db, tenant, rows as LogRun[]) };
}
