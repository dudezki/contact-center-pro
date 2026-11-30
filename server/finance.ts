// Finance: qualifying points for human agents and the incentive quotes priced from them (docs/19-finance-incentives.md).
// Points come from work the platform already records; nothing here is entered by hand. The rules (points per
// unit, money per point, the qualifying threshold) are per workspace. A quote snapshots one agent's points for a
// period, so later rule changes never alter it. Finance users and admins read and approve; nobody else sees it.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';

export const metrics = [
  { key: 'calls_answered', label: 'Answered calls', unit: 'call', points: 1 },
  { key: 'conversations_resolved', label: 'Resolved conversations', unit: 'conversation', points: 2 },
  { key: 'quality_high', label: 'Scorecards at 85 or above', unit: 'scorecard', points: 5 },
  { key: 'campaign_calls', label: 'Answered campaign calls', unit: 'call', points: 1 }
] as const;
type Metric = (typeof metrics)[number]['key'];
const metricKeys = metrics.map((item) => item.key) as string[];
const scoreSql = '(e.greeting + e.accuracy + e.compliance + e.empathy + e.resolution) * 4';
const defaults = { currency: 'USD', amountPerPoint: 0.75, minPoints: 25 };

type Rules = { currency: string; amountPerPoint: number; minPoints: number; rules: { metric: Metric; points: number; active: boolean }[] };
type Period = { from: string; to: string };

const iso = (date: Date) => date.toISOString().slice(0, 10);
// The default period is the last 30 days, today included (UTC).
export function defaultPeriod(): Period {
  const to = new Date();
  return { from: iso(new Date(to.getTime() - 29 * 86_400_000)), to: iso(to) };
}
const day = (value: unknown) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || iso(new Date(value + 'T00:00:00Z')) !== value) reject(400, 'invalid_period');
  return value as string;
};
export function period(from: unknown, to: unknown): Period {
  const result = { from: day(from), to: day(to) };
  const span = (Date.parse(result.to) - Date.parse(result.from)) / 86_400_000;
  if (span < 0 || span > 366) reject(400, 'invalid_period');
  return result;
}
// Addresses carry the period as 2026-11-01~2026-11-30.
export const periodSegment = (value: string) => { const [from, to] = value.split('~'); return period(from, to); };

const money = (value: number) => Math.round(value * 100) / 100;

// The workspace's rules, with defaults for anything not saved yet. Runs as the tenant role.
async function readRules(db: Client, tenant: string): Promise<Rules> {
  const { rows: [settings] } = await db.query(`SELECT currency, amount_per_point::float AS "amountPerPoint", min_points AS "minPoints"
    FROM dashboard.finance_settings WHERE tenant_id = $1`, [tenant]);
  const { rows } = await db.query('SELECT metric, points::float AS points, active FROM dashboard.finance_point_rules WHERE tenant_id = $1', [tenant]);
  const saved = new Map(rows.map((row) => [row.metric as string, row]));
  return {
    ...(settings ?? defaults),
    rules: metrics.map((item) => ({ metric: item.key, points: saved.get(item.key)?.points ?? item.points, active: saved.get(item.key)?.active ?? true }))
  };
}

// Counts of each metric per human agent for a period. Runs as the tenant role, so RLS keeps it in the workspace.
export async function agentCounts(db: Client, tenant: string, range: Period) {
  const args = [tenant, range.from, range.to];
  const window = (column: string) => `${column} >= $2::date AND ${column} < $3::date + 1`;
  const { rows: calls } = await db.query(`SELECT human_id AS id, count(*)::int AS answered,
      count(*) FILTER (WHERE campaign_id IS NOT NULL)::int AS campaign
    FROM dashboard.calls WHERE tenant_id = $1 AND agent_kind = 'human' AND answered_at IS NOT NULL AND ${window('answered_at')}
    GROUP BY human_id`, args);
  const { rows: resolved } = await db.query(`SELECT assigned_user_id AS id, count(*)::int AS count FROM dashboard.conversations
    WHERE tenant_id = $1 AND status = 'closed' AND assigned_user_id IS NOT NULL AND ${window('opened_at')} GROUP BY assigned_user_id`, args);
  const { rows: scored } = await db.query(`SELECT e.agent_id AS id, count(*)::int AS count FROM dashboard.evaluations e
    WHERE e.tenant_id = $1 AND ${scoreSql} >= 85 AND ${window('e.created_at')} GROUP BY e.agent_id`, args);
  const result = new Map<string, Record<Metric, number>>();
  const entry = (id: string) => {
    if (!result.has(id)) result.set(id, { calls_answered: 0, conversations_resolved: 0, quality_high: 0, campaign_calls: 0 });
    return result.get(id)!;
  };
  for (const row of calls) { entry(row.id).calls_answered = row.answered; entry(row.id).campaign_calls = row.campaign; }
  for (const row of resolved) entry(row.id).conversations_resolved = row.count;
  for (const row of scored) entry(row.id).quality_high = row.count;
  return result;
}

export function price(counts: Record<Metric, number>, rules: Rules) {
  const lines = rules.rules.filter((rule) => rule.active).map((rule) => ({
    metric: rule.metric, count: counts[rule.metric] ?? 0, points: rule.points, total: money((counts[rule.metric] ?? 0) * rule.points)
  }));
  const totalPoints = money(lines.reduce((sum, line) => sum + line.total, 0));
  return { lines, totalPoints, amount: money(totalPoints * rules.amountPerPoint), qualifies: totalPoints >= rules.minPoints };
}

// Human agents: active members with the agent role. Read before entering the tenant, as other modules do.
async function humanAgents(db: Client, tenant: string, only?: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject, m.slug FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND m.active AND m.role = 'agent' AND ($2::uuid IS NULL OR m.user_id = $2) ORDER BY u.subject`, [tenant, only ?? null]);
  return rows as { id: string; subject: string; slug: string }[];
}
async function memberNames(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1`, [tenant]);
  return new Map(rows.map((row) => [row.id as string, row.subject as string]));
}

export async function points(db: Client, tenant: string, actor: Actor, range: Period = defaultPeriod()) {
  const workspace = await context(db, tenant, actor.id, 'finance');
  const agents = await humanAgents(db, tenant);
  await enterTenant(db, tenant);
  const rules = await readRules(db, tenant);
  const counts = await agentCounts(db, tenant, range);
  const { rows: quotes } = await db.query(`SELECT id, number, agent_id, status FROM dashboard.incentive_quotes
    WHERE tenant_id = $1 AND period_start = $2 AND period_end = $3`, [tenant, range.from, range.to]);
  const quoteOf = new Map(quotes.map((row) => [row.agent_id as string, { id: row.id, number: row.number, status: row.status }]));
  return {
    period: range, canManage: workspace.permissions.includes('finance_manage'), metrics, ...rules,
    agents: agents.map((agent) => {
      const own = counts.get(agent.id) ?? { calls_answered: 0, conversations_resolved: 0, quality_high: 0, campaign_calls: 0 };
      return { id: agent.id, subject: agent.subject, slug: agent.slug, counts: own, ...price(own, rules), quote: quoteOf.get(agent.id) ?? null };
    })
  };
}

const quoteColumns = `q.id, q.number, q.agent_id AS "agentId", to_char(q.period_start, 'YYYY-MM-DD') AS "from", to_char(q.period_end, 'YYYY-MM-DD') AS "to",
  q.lines, q.total_points::float AS "totalPoints", q.amount_per_point::float AS "amountPerPoint", q.amount::float AS amount, q.currency,
  q.status, q.note, q.created_by AS "createdBy", q.created_at AS "createdAt", q.updated_at AS "updatedAt", q.approved_by AS "approvedBy", q.approved_at AS "approvedAt"`;
const named = (names: Map<string, string>) => (row: Record<string, unknown>) => ({
  ...row, agent: names.get(row.agentId as string) ?? 'Former member', createdByName: names.get(row.createdBy as string) ?? '',
  approvedByName: row.approvedBy ? names.get(row.approvedBy as string) ?? '' : null
});

export async function quotes(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'finance');
  const names = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT ${quoteColumns} FROM dashboard.incentive_quotes q WHERE q.tenant_id = $1
    ORDER BY q.number DESC LIMIT 500`, [tenant]);
  return { canManage: workspace.permissions.includes('finance_manage'), metrics, quotes: rows.map(named(names)) };
}

async function readQuote(db: Client, tenant: string, number: number) {
  const { rows: [row] } = await db.query(`SELECT ${quoteColumns} FROM dashboard.incentive_quotes q WHERE q.tenant_id = $1 AND q.number = $2`, [tenant, number]);
  if (!row) reject(404, 'quote_not_found');
  return row;
}
const quoteNumber = (value: string) => {
  const match = /^inc-(\d{1,9})$/i.exec(value) ?? /^(\d{1,9})$/.exec(value);
  if (!match) return reject(404, 'quote_not_found');
  return Number(match[1]);
};

export async function quoteDetail(db: Client, tenant: string, actor: Actor, ref: string) {
  const workspace = await context(db, tenant, actor.id, 'finance');
  const names = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  return { canManage: workspace.permissions.includes('finance_manage'), metrics, quote: named(names)(await readQuote(db, tenant, quoteNumber(ref))) };
}

// Creates a draft quote for one agent and period, or refreshes the draft that exists. An approved quote is final.
// The caller has already checked finance_manage and holds the tenant lock (context), so numbering cannot race.
async function draftFor(db: Client, tenant: string, actor: Actor, agent: { id: string }, range: Period, rules: Rules, counts: Record<Metric, number>) {
  const priced = price(counts, rules);
  const { rows: [existing] } = await db.query(`SELECT id, status FROM dashboard.incentive_quotes
    WHERE tenant_id = $1 AND agent_id = $2 AND period_start = $3 AND period_end = $4`, [tenant, agent.id, range.from, range.to]);
  if (existing?.status === 'approved') reject(409, 'quote_already_approved');
  if (existing) {
    const { rows: [row] } = await db.query(`UPDATE dashboard.incentive_quotes SET lines = $3, total_points = $4, amount_per_point = $5, amount = $6,
        currency = $7, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING number`,
      [tenant, existing.id, JSON.stringify(priced.lines), priced.totalPoints, rules.amountPerPoint, priced.amount, rules.currency]);
    return { id: existing.id as string, number: row.number as number, refreshed: true };
  }
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.incentive_quotes
      (tenant_id, number, agent_id, period_start, period_end, lines, total_points, amount_per_point, amount, currency, created_by)
    VALUES ($1, (SELECT coalesce(max(number), 1000) + 1 FROM dashboard.incentive_quotes WHERE tenant_id = $1), $2, $3, $4, $5, $6, $7, $8, $9, $10)
    RETURNING id, number`,
    [tenant, agent.id, range.from, range.to, JSON.stringify(priced.lines), priced.totalPoints, rules.amountPerPoint, priced.amount, rules.currency, actor.id]);
  return { id: row.id as string, number: row.number as number, refreshed: false };
}

// body: { agentId, from, to } for one agent, or { all: true, from, to } for every qualifying agent.
export async function createQuotes(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'finance_manage');
  const range = period(body.from, body.to);
  const all = body.all === true;
  const agents = await humanAgents(db, tenant, all ? undefined : uuid(body.agentId));
  if (!all && !agents.length) reject(404, 'agent_not_found');
  await enterTenant(db, tenant);
  const rules = await readRules(db, tenant);
  const counts = await agentCounts(db, tenant, range);
  const empty = { calls_answered: 0, conversations_resolved: 0, quality_high: 0, campaign_calls: 0 };
  const created = [];
  for (const agent of agents) {
    const own = counts.get(agent.id) ?? empty;
    if (all && !price(own, rules).qualifies) continue;
    if (all) {
      const { rows: [approved] } = await db.query(`SELECT 1 FROM dashboard.incentive_quotes WHERE tenant_id = $1 AND agent_id = $2
        AND period_start = $3 AND period_end = $4 AND status = 'approved'`, [tenant, agent.id, range.from, range.to]);
      if (approved) continue;
    }
    created.push(await draftFor(db, tenant, actor, agent, range, rules, own));
  }
  // The audit log is written as the control role, as everywhere else.
  await enterControl(db);
  for (const quote of created) await audit(db, actor.id, tenant, quote.refreshed ? 'incentive.refresh' : 'incentive.create', correlation, quote.id);
  return { quotes: created };
}

// body: { note } on a draft, and/or { status: 'approved' } to approve it. Approved quotes do not change.
export async function updateQuote(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'finance_manage');
  const note = body.note;
  if (note !== undefined && (typeof note !== 'string' || note.length > 500)) reject(400, 'invalid_note');
  if (body.status !== undefined && body.status !== 'approved') reject(400, 'invalid_status');
  if (note === undefined && body.status === undefined) reject(400, 'nothing_to_change');
  await enterTenant(db, tenant);
  const approve = body.status === 'approved';
  const { rows: [row] } = await db.query(`UPDATE dashboard.incentive_quotes SET note = coalesce($3, note), updated_at = now(),
      status = CASE WHEN $4 THEN 'approved' ELSE status END,
      approved_by = CASE WHEN $4 THEN $5::uuid ELSE approved_by END, approved_at = CASE WHEN $4 THEN now() ELSE approved_at END
    WHERE tenant_id = $1 AND id = $2 AND status = 'draft' RETURNING number`,
    [tenant, id, typeof note === 'string' ? note.trim() : null, approve, actor.id]);
  if (!row) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.incentive_quotes WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    reject(rowCount ? 409 : 404, rowCount ? 'quote_already_approved' : 'quote_not_found');
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, approve ? 'incentive.approve' : 'incentive.update', correlation, id);
  const names = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  return { quote: named(names)(await readQuote(db, tenant, row.number)) };
}

export async function deleteQuote(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'finance_manage');
  await enterTenant(db, tenant);
  const { rowCount } = await db.query("DELETE FROM dashboard.incentive_quotes WHERE tenant_id = $1 AND id = $2 AND status = 'draft'", [tenant, id]);
  if (!rowCount) reject(404, 'quote_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'incentive.delete', correlation, id);
  return { deleted: true };
}

export async function rules(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'finance');
  await enterTenant(db, tenant);
  return { canManage: workspace.permissions.includes('finance_manage'), metrics, ...await readRules(db, tenant) };
}

// body: { currency, amountPerPoint, minPoints, rules: [{ metric, points, active }] }. Existing quotes keep their own snapshot.
export async function saveRules(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'finance_manage');
  const currency = body.currency;
  const rate = body.amountPerPoint;
  const min = body.minPoints;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) reject(400, 'invalid_currency');
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 10_000) reject(400, 'invalid_rate');
  if (!Number.isInteger(min) || (min as number) < 0 || (min as number) > 100_000) reject(400, 'invalid_threshold');
  const list = body.rules;
  if (!Array.isArray(list) || list.length > metrics.length) reject(400, 'invalid_rules');
  const seen = new Set<string>();
  for (const rule of list as Record<string, unknown>[]) {
    if (!rule || typeof rule !== 'object' || typeof rule.metric !== 'string' || !metricKeys.includes(rule.metric) || seen.has(rule.metric)
      || typeof rule.points !== 'number' || !Number.isFinite(rule.points) || rule.points < 0 || rule.points > 1000 || typeof rule.active !== 'boolean') {
      reject(400, 'invalid_rules');
    }
    seen.add(rule.metric as string);
  }
  await enterTenant(db, tenant);
  await db.query(`INSERT INTO dashboard.finance_settings (tenant_id, currency, amount_per_point, min_points, updated_by, updated_at)
    VALUES ($1, $2, $3, $4, $5, now()) ON CONFLICT (tenant_id) DO UPDATE SET currency = excluded.currency,
      amount_per_point = excluded.amount_per_point, min_points = excluded.min_points, updated_by = excluded.updated_by, updated_at = now()`,
    [tenant, currency, money(rate as number), min, actor.id]);
  for (const rule of list as { metric: string; points: number; active: boolean }[]) {
    await db.query(`INSERT INTO dashboard.finance_point_rules (tenant_id, metric, points, active) VALUES ($1, $2, $3, $4)
      ON CONFLICT (tenant_id, metric) DO UPDATE SET points = excluded.points, active = excluded.active`, [tenant, rule.metric, money(rule.points), rule.active]);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'finance.rules', correlation, tenant);
  await enterTenant(db, tenant);
  return { canManage: true, metrics, ...await readRules(db, tenant) };
}
