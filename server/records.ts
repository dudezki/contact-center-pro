// Call detail records (CDR): Operations → Call records (docs/08-call-center-modules.md, "Call records").
// One row per call from dashboard.calls, with what the dialer billed (dashboard.dialer_calls) and how a voice-agent
// call connected and ended (dashboard.voice_sessions). Read-only: records come from the calls themselves.
//
// Who sees what follows the Call dashboard: the `calls` permission opens the page, agents see only calls they
// handled, everyone else sees the workspace. Customer numbers stay masked (calls.customer is stored masked; a
// dialed number is masked here); the workspace's own caller ID is shown in full. CSV export also needs `exports`.
import type { ServerResponse } from 'node:http';
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context } from './policy.ts';

const PAGE = 100;
const EXPORT_ROWS = 5000;
const ranges = { today: 0, '7d': 7, '30d': 30, '90d': 90 } as const;
const outcomes = ['answered', 'missed', 'abandoned', 'live'] as const;
type Range = keyof typeof ranges;
type Outcome = (typeof outcomes)[number];

export type CallRecord = {
  id: string; startedAt: string; answeredAt: string | null; endedAt: string | null;
  direction: 'inbound' | 'outbound'; outcome: Outcome; status: string;
  agentKind: 'human' | 'ai' | null; agent: string | null; queue: string; campaign: string | null;
  customer: string; from: string; to: string; source: 'simulated' | 'dialer' | 'voice' | 'vapi';
  waitSeconds: number | null; talkSeconds: number | null; totalSeconds: number | null;
  billedSeconds: number | null; rate: number | null; charge: number | null; endReason: string | null;
};

// +15550109999 → +1 ••• 9999: enough to recognise a number you dialed, not enough to call it.
export const maskNumber = (value: string) => value.length > 6 ? `${value.slice(0, value.length > 11 ? 2 : 1)} ••• ${value.slice(-4)}` : '•••';

const outcomeSql = `CASE WHEN c.status = 'abandoned' THEN 'abandoned'
  WHEN c.status IN ('queued', 'ringing', 'active', 'hold', 'wrap_up') THEN 'live'
  WHEN c.answered_at IS NULL THEN 'missed' ELSE 'answered' END`;

type Filters = { range: Range; direction: 'inbound' | 'outbound' | null; outcome: Outcome | null; before: { at: string; id: string } | null };

export function parseFilters(query: URLSearchParams): Filters {
  const range = (query.get('range') ?? '7d') as Range;
  const direction = query.get('direction') || null;
  const outcome = query.get('outcome') || null;
  if (!Object.hasOwn(ranges, range)) reject(400, 'invalid_range');
  if (direction && !['inbound', 'outbound'].includes(direction)) reject(400, 'invalid_direction');
  if (outcome && !(outcomes as readonly string[]).includes(outcome)) reject(400, 'invalid_outcome');
  // The cursor is the last row of the previous page: its start time and id.
  const cursor = query.get('before');
  let before: Filters['before'] = null;
  if (cursor) {
    const [at, id] = cursor.split('_');
    if (!at || !id || !Number.isFinite(Date.parse(at)) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) reject(400, 'invalid_cursor');
    before = { at: new Date(at!).toISOString(), id: id!.toLowerCase() };
  }
  return { range, direction: direction as Filters['direction'], outcome: outcome as Outcome | null, before };
}

// The WHERE clause shared by the page, its summary and the export. $1 tenant, $2 from, $3 agent scope, $4 direction,
// $5 outcome.
const scope = `c.tenant_id = $1 AND c.created_at >= $2 AND ($3::uuid IS NULL OR c.human_id = $3)
  AND ($4::text IS NULL OR c.direction = $4) AND ($5::text IS NULL OR (${outcomeSql}) = $5)`;

function since(range: Range) {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - ranges[range]);
  return start.toISOString();
}

async function dialerBilling(db: Client, tenant: string, ids: string[]) {
  const byCall = new Map<string, { caller_id: string; destination: string; billed: number | null; rate: string; charge: string | null }>();
  if (!ids.length) return byCall;
  await enterControl(db);
  const { rows } = await db.query(`SELECT DISTINCT ON (call_id) call_id, caller_id, destination, seconds AS billed, rate, charge
    FROM dashboard.dialer_calls WHERE tenant_id = $1 AND call_id = ANY($2::uuid[]) ORDER BY call_id, started_at DESC`, [tenant, ids]);
  await enterTenant(db, tenant);
  for (const { call_id: id, ...row } of rows) byCall.set(id, row);
  return byCall;
}

async function load(db: Client, tenant: string, actor: Actor, filters: Filters, limit: number) {
  const workspace = await context(db, tenant, actor.id, 'calls');
  await enterControl(db);
  const { rows: people } = await db.query(`SELECT m.user_id AS id, u.subject FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1`, [tenant]);
  const names = new Map(people.map((row) => [row.id as string, row.subject as string]));
  await enterTenant(db, tenant);
  const params = [tenant, since(filters.range), workspace.role === 'agent' ? actor.id : null, filters.direction, filters.outcome];
  const { rows } = await db.query(`SELECT c.id, c.created_at, c.answered_at, c.ended_at, c.direction, c.status, ${outcomeSql} AS outcome,
      c.agent_kind, c.human_id, a.name AS bot, q.name AS queue, p.name AS campaign, c.customer, c.voice, c.dialer,
      v.channel, v.end_reason, v.backend AS voice_backend, v.cost AS voice_cost
    FROM dashboard.calls c
    JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id)
    LEFT JOIN dashboard.ai_agents a ON (a.tenant_id, a.id) = (c.tenant_id, c.ai_agent_id)
    LEFT JOIN dashboard.campaigns p ON (p.tenant_id, p.id) = (c.tenant_id, c.campaign_id)
    LEFT JOIN LATERAL (SELECT channel, end_reason, backend, cost FROM dashboard.voice_sessions
      WHERE tenant_id = c.tenant_id AND call_id = c.id ORDER BY created_at DESC LIMIT 1) v ON true
    WHERE ${scope} AND ($6::timestamptz IS NULL OR (c.created_at, c.id) < ($6, $7::uuid))
    ORDER BY c.created_at DESC, c.id DESC LIMIT $8`,
    [...params, filters.before?.at ?? null, filters.before?.id ?? null, limit + 1]);
  // Dialer billing is kept under the control role (migration 019), still scoped to this workspace by its policy.
  const billing = await dialerBilling(db, tenant, rows.slice(0, limit).filter((row) => row.dialer).map((row) => row.id as string));
  const seconds = (from: Date | null, to: Date | null) => from && to ? Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000)) : null;
  const records: CallRecord[] = rows.slice(0, limit).map((row) => {
    Object.assign(row, billing.get(row.id) ?? {});
    const business = row.caller_id as string | null;
    const customer = row.destination ? maskNumber(row.destination) : row.customer as string;
    return {
      id: row.id, startedAt: row.created_at.toISOString(), answeredAt: row.answered_at?.toISOString() ?? null, endedAt: row.ended_at?.toISOString() ?? null,
      direction: row.direction, outcome: row.outcome, status: row.status,
      agentKind: row.agent_kind, agent: row.agent_kind === 'ai' ? row.bot : row.human_id ? names.get(row.human_id) ?? 'Former member' : null,
      queue: row.queue, campaign: row.campaign, customer,
      from: row.direction === 'inbound' ? customer : business ?? row.queue,
      to: row.direction === 'inbound' ? row.queue : customer,
      source: row.dialer ? 'dialer' : row.voice ? (row.voice_backend === 'vapi' ? 'vapi' : 'voice') : 'simulated',
      waitSeconds: seconds(row.created_at, row.answered_at ?? (row.outcome === 'live' ? null : row.ended_at)),
      talkSeconds: seconds(row.answered_at, row.ended_at),
      totalSeconds: seconds(row.created_at, row.ended_at),
      billedSeconds: row.billed ?? null, rate: row.rate == null ? null : Number(row.rate),
      // What the call cost: the dialer's charge, or what the voice provider (Vapi) reported for it.
      charge: row.charge != null ? Number(row.charge) : row.voice_cost != null ? Number(row.voice_cost) : null,
      endReason: row.end_reason ?? null,
    };
  });
  return { workspace, params, records, more: rows.length > limit };
}

export async function callRecords(db: Client, tenant: string, actor: Actor, query: URLSearchParams) {
  const filters = parseFilters(query);
  const { workspace, params, records, more } = await load(db, tenant, actor, filters, PAGE);
  // Totals for the whole filtered range, not only this page.
  const { rows: [totals] } = await db.query(`SELECT count(*)::int AS calls,
      count(*) FILTER (WHERE (${outcomeSql}) = 'answered')::int AS answered,
      count(*) FILTER (WHERE (${outcomeSql}) = 'missed')::int AS missed,
      count(*) FILTER (WHERE (${outcomeSql}) = 'abandoned')::int AS abandoned,
      round(avg(extract(epoch FROM c.answered_at - c.created_at)) FILTER (WHERE c.answered_at IS NOT NULL))::int AS "averageWait",
      round(avg(extract(epoch FROM c.ended_at - c.answered_at)) FILTER (WHERE c.answered_at IS NOT NULL AND c.ended_at IS NOT NULL))::int AS "averageTalk",
      coalesce(round(sum(extract(epoch FROM c.ended_at - c.answered_at)) FILTER (WHERE c.answered_at IS NOT NULL AND c.ended_at IS NOT NULL)), 0)::int AS "talkSeconds",
      coalesce(array_agg(c.id) FILTER (WHERE c.dialer), '{}') AS dialed,
      coalesce((SELECT sum(v.cost) FROM dashboard.voice_sessions v WHERE v.tenant_id = $1 AND v.call_id = ANY(array_agg(c.id) FILTER (WHERE c.voice))), 0)::float AS "voiceCharges"
    FROM dashboard.calls c WHERE ${scope}`, params);
  const { dialed, voiceCharges, ...summary } = totals;
  let charges = 0;
  if (dialed.length) {
    await enterControl(db);
    const { rows: [sum] } = await db.query(`SELECT coalesce(sum(charge), 0)::float AS charges FROM dashboard.dialer_calls
      WHERE tenant_id = $1 AND call_id = ANY($2::uuid[])`, [tenant, dialed]);
    charges = sum.charges;
  }
  const last = records.at(-1);
  return {
    records, totals: { ...summary, charges: charges + voiceCharges }, range: filters.range,
    next: more && last ? `${last.startedAt}_${last.id}` : null,
    scope: workspace.role === 'agent' ? 'own' : 'workspace',
    canExport: workspace.permissions.includes('exports'),
  };
}

// Spreadsheet apps run a cell that starts with = + - @ as a formula; such cells are prefixed with a quote.
const cell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export async function exportCallRecords(db: Client, res: ServerResponse, tenant: string, actor: Actor, query: URLSearchParams, correlation: string) {
  const filters = { ...parseFilters(query), before: null };
  await context(db, tenant, actor.id, 'exports');
  const { records } = await load(db, tenant, actor, filters, EXPORT_ROWS);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'call_records.export', correlation, tenant);
  const header = ['Started', 'Answered', 'Ended', 'Direction', 'Outcome', 'From', 'To', 'Agent', 'Agent type', 'Queue', 'Campaign',
    'Source', 'Wait (s)', 'Talk (s)', 'Total (s)', 'Billed (s)', 'Rate per minute', 'Charge', 'End reason', 'Call id'];
  const lines = records.map((row) => [row.startedAt, row.answeredAt, row.endedAt, row.direction, row.outcome, row.from, row.to, row.agent,
    row.agentKind, row.queue, row.campaign, row.source, row.waitSeconds, row.talkSeconds, row.totalSeconds, row.billedSeconds,
    row.rate, row.charge, row.endReason, row.id].map(cell).join(','));
  const body = '﻿' + [header.join(','), ...lines].join('\r\n') + '\r\n';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="call-records-${filters.range}-${new Date().toISOString().slice(0, 10)}.csv"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.end(body);
  return null;
}
