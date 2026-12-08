// Finance: qualifying points for human agents and the incentive quotes priced from them (docs/19-finance-incentives.md).
// Points come from work the platform already records; nothing here is entered by hand. The rules (points per
// unit, money per point, the qualifying threshold) are per workspace. A quote snapshots one agent's points for a
// period, so later rule changes never alter it. Finance users and admins read and approve; nobody else sees it.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { displayName, memberNames } from './names.ts';
import { assertUnlocked, holdForApproval } from './approvals.ts';
import { register, values, type Gate } from './approval-registry.ts';

// Each metric belongs to a track: every call, inbound service or outbound sales. New metrics start with the default
// points below until a workspace saves its own.
export const metrics = [
  { key: 'calls_answered', track: 'all', label: 'Answered calls', unit: 'call', points: 1, help: 'Every call a human agent answered, inbound or outbound.' },
  { key: 'conversations_resolved', track: 'all', label: 'Resolved conversations', unit: 'conversation', points: 2, help: 'Conversations closed by the agent they were assigned to.' },
  { key: 'first_contact_resolved', track: 'inbound', label: 'First-contact resolutions', unit: 'conversation', points: 3, help: 'Closed conversations where the customer did not call or write again within 7 days.' },
  { key: 'csat_positive', track: 'inbound', label: 'Satisfied customers (CSAT 4–5)', unit: 'rating', points: 4, help: 'Customer ratings of 4 or 5 out of 5, from a survey or relayed by staff.' },
  { key: 'quality_high', track: 'inbound', label: 'Scorecards at 85 or above', unit: 'scorecard', points: 5, help: 'Quality reviews that scored 85 or more.' },
  { key: 'campaign_calls', track: 'outbound', label: 'Answered campaign calls', unit: 'call', points: 1, help: 'Outbound campaign calls the customer picked up.' },
  { key: 'leads_mql', track: 'outbound', label: 'Marketing qualified leads (MQL)', unit: 'lead', points: 3, help: 'Leads moved to MQL: interested and a fit. Credited to the agent who last spoke with them.' },
  { key: 'leads_sql', track: 'outbound', label: 'Sales qualified leads (SQL)', unit: 'lead', points: 8, help: 'Leads moved to SQL: need, budget and timing confirmed, ready for an offer.' },
  { key: 'leads_won', track: 'outbound', label: 'Won leads', unit: 'lead', points: 15, help: 'Leads converted into customers.' }
] as const;
type Metric = (typeof metrics)[number]['key'];
const emptyCounts = (): Record<Metric, number> => Object.fromEntries(metrics.map((item) => [item.key, 0])) as Record<Metric, number>;
// Incentive tiers: the highest tier whose points the agent reached sets the multiplier on the amount.
type Tier = { name: string; minPoints: number; multiplier: number };
export const defaultTiers: Tier[] = [
  { name: 'Bronze', minPoints: 25, multiplier: 1 }, { name: 'Silver', minPoints: 60, multiplier: 1.1 }, { name: 'Gold', minPoints: 120, multiplier: 1.25 }
];
const metricKeys = metrics.map((item) => item.key) as string[];
const scoreSql = '(e.greeting + e.accuracy + e.compliance + e.empathy + e.resolution) * 4';
const defaults = { currency: 'USD', amountPerPoint: 0.75, minPoints: 25 };

type Rules = { currency: string; amountPerPoint: number; minPoints: number; tiers: Tier[]; rules: { metric: Metric; points: number; active: boolean }[] };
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
// A period is whole UTC days (defaultPeriod and the Finance page's presets are UTC), so its bounds are compared as
// UTC instants: a bare date would be read in the database session's time zone and shift the window by its offset.
const utcWindow = (column: string) =>
  `${column} >= ($2::date)::timestamp AT TIME ZONE 'UTC' AND ${column} < ($3::date + 1)::timestamp AT TIME ZONE 'UTC'`;

// The workspace's rules, with defaults for anything not saved yet. Runs as the tenant role.
async function readRules(db: Client, tenant: string): Promise<Rules> {
  const { rows: [settings] } = await db.query(`SELECT currency, amount_per_point::float AS "amountPerPoint", min_points AS "minPoints", tiers
    FROM dashboard.finance_settings WHERE tenant_id = $1`, [tenant]);
  const { rows } = await db.query('SELECT metric, points::float AS points, active FROM dashboard.finance_point_rules WHERE tenant_id = $1', [tenant]);
  const saved = new Map(rows.map((row) => [row.metric as string, row]));
  const tiers = (settings?.tiers as Tier[] | undefined)?.length ? settings.tiers as Tier[] : defaultTiers;
  return {
    currency: settings?.currency ?? defaults.currency, amountPerPoint: settings?.amountPerPoint ?? defaults.amountPerPoint,
    minPoints: settings?.minPoints ?? defaults.minPoints, tiers,
    rules: metrics.map((item) => ({ metric: item.key, points: saved.get(item.key)?.points ?? item.points, active: saved.get(item.key)?.active ?? true }))
  };
}

// Counts of each metric per human agent for a period. Runs as the tenant role, so RLS keeps it in the workspace.
export async function agentCounts(db: Client, tenant: string, range: Period) {
  const args = [tenant, range.from, range.to];
  const window = utcWindow;
  const { rows: calls } = await db.query(`SELECT human_id AS id, count(*)::int AS answered,
      count(*) FILTER (WHERE campaign_id IS NOT NULL)::int AS campaign
    FROM dashboard.calls WHERE tenant_id = $1 AND agent_kind = 'human' AND answered_at IS NOT NULL AND ${window('answered_at')}
    GROUP BY human_id`, args);
  const { rows: resolved } = await db.query(`SELECT assigned_user_id AS id, count(*)::int AS count FROM dashboard.conversations
    WHERE tenant_id = $1 AND status = 'closed' AND assigned_user_id IS NOT NULL AND ${window('opened_at')} GROUP BY assigned_user_id`, args);
  const { rows: scored } = await db.query(`SELECT e.agent_id AS id, count(*)::int AS count FROM dashboard.evaluations e
    WHERE e.tenant_id = $1 AND ${scoreSql} >= 85 AND ${window('e.created_at')} GROUP BY e.agent_id`, args);
  // First-contact resolution: a closed conversation with a known customer who did not open another conversation or
  // call in within 7 days of it. Conversations without a customer cannot be judged and do not count.
  const { rows: firstContact } = await db.query(`SELECT v.assigned_user_id AS id, count(*)::int AS count FROM dashboard.conversations v
    WHERE v.tenant_id = $1 AND v.status = 'closed' AND v.assigned_user_id IS NOT NULL AND v.person_id IS NOT NULL AND ${window('v.opened_at')}
      AND NOT EXISTS (SELECT 1 FROM dashboard.conversations o WHERE o.tenant_id = v.tenant_id AND o.person_id = v.person_id AND o.id <> v.id
        AND o.opened_at > v.opened_at AND o.opened_at <= v.opened_at + interval '7 days')
      AND NOT EXISTS (SELECT 1 FROM dashboard.calls c WHERE c.tenant_id = v.tenant_id AND c.person_id = v.person_id AND c.direction = 'inbound'
        AND c.id IS DISTINCT FROM v.call_id AND c.created_at > v.opened_at AND c.created_at <= v.opened_at + interval '7 days')
    GROUP BY v.assigned_user_id`, args);
  const { rows: ratings } = await db.query(`SELECT agent_id AS id, count(*) FILTER (WHERE score >= 4)::int AS positive
    FROM dashboard.customer_ratings WHERE tenant_id = $1 AND ${window('created_at')} GROUP BY agent_id`, args);
  const { rows: stages } = await db.query(`SELECT credited_to AS id, count(*) FILTER (WHERE stage = 'mql')::int AS mql,
      count(*) FILTER (WHERE stage = 'sql')::int AS sql, count(*) FILTER (WHERE stage = 'won')::int AS won
    FROM dashboard.lead_stage_events WHERE tenant_id = $1 AND credited_to IS NOT NULL AND ${window('created_at')} GROUP BY credited_to`, args);
  const result = new Map<string, Record<Metric, number>>();
  const entry = (id: string) => {
    if (!result.has(id)) result.set(id, emptyCounts());
    return result.get(id)!;
  };
  for (const row of calls) { entry(row.id).calls_answered = row.answered; entry(row.id).campaign_calls = row.campaign; }
  for (const row of resolved) entry(row.id).conversations_resolved = row.count;
  for (const row of scored) entry(row.id).quality_high = row.count;
  for (const row of firstContact) entry(row.id).first_contact_resolved = row.count;
  for (const row of ratings) entry(row.id).csat_positive = row.positive;
  for (const row of stages) Object.assign(entry(row.id), { leads_mql: row.mql, leads_sql: row.sql, leads_won: row.won });
  return result;
}

export function price(counts: Record<Metric, number>, rules: Rules) {
  const lines = rules.rules.filter((rule) => rule.active).map((rule) => ({
    metric: rule.metric, count: counts[rule.metric] ?? 0, points: rule.points, total: money((counts[rule.metric] ?? 0) * rule.points)
  }));
  const totalPoints = money(lines.reduce((sum, line) => sum + line.total, 0));
  const track = (name: string) => money(lines.filter((line) => metrics.find((item) => item.key === line.metric)?.track === name).reduce((sum, line) => sum + line.total, 0));
  const qualifies = totalPoints >= rules.minPoints;
  // The tier applies only to a qualifying total; the next tier is the first one not reached yet.
  const tier = qualifies ? [...rules.tiers].reverse().find((item) => totalPoints >= item.minPoints) ?? null : null;
  const next = rules.tiers.find((item) => totalPoints < item.minPoints) ?? null;
  const multiplier = tier?.multiplier ?? 1;
  return {
    lines, totalPoints, qualifies, tier, multiplier,
    trackPoints: { all: track('all'), inbound: track('inbound'), outbound: track('outbound') },
    nextTier: next ? { ...next, needed: money(Math.max(next.minPoints, rules.minPoints) - totalPoints) } : null,
    amount: money(totalPoints * rules.amountPerPoint * multiplier)
  };
}

// Human agents: active members with the agent role. Read before entering the tenant, as other modules do.
async function humanAgents(db: Client, tenant: string, only?: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, ${displayName()} AS name, m.slug FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND m.active AND m.role = 'agent' AND ($2::uuid IS NULL OR m.user_id = $2) ORDER BY 2`, [tenant, only ?? null]);
  return rows as { id: string; name: string; slug: string }[];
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
      const own = counts.get(agent.id) ?? emptyCounts();
      return { id: agent.id, name: agent.name, slug: agent.slug, counts: own, ...price(own, rules), quote: quoteOf.get(agent.id) ?? null };
    }),
    funnel: await funnel(db, tenant, range)
  };
}

// The outbound funnel for the period: leads that reached each stage (credited or not), and CSAT for the inbound side.
async function funnel(db: Client, tenant: string, range: Period) {
  const { rows: [stages] } = await db.query(`SELECT count(*) FILTER (WHERE stage = 'mql')::int AS mql, count(*) FILTER (WHERE stage = 'sql')::int AS sql,
      count(*) FILTER (WHERE stage = 'won')::int AS won, count(*) FILTER (WHERE credited_to IS NULL)::int AS uncredited
    FROM dashboard.lead_stage_events WHERE tenant_id = $1 AND ${utcWindow('created_at')}`, [tenant, range.from, range.to]);
  const { rows: [csat] } = await db.query(`SELECT count(*)::int AS ratings, round(avg(score)::numeric, 2)::float AS average,
      count(*) FILTER (WHERE score >= 4)::int AS positive
    FROM dashboard.customer_ratings WHERE tenant_id = $1 AND ${utcWindow('created_at')}`, [tenant, range.from, range.to]);
  return { ...stages, csat };
}

const quoteColumns = `q.id, q.number, q.agent_id AS "agentId", to_char(q.period_start, 'YYYY-MM-DD') AS "from", to_char(q.period_end, 'YYYY-MM-DD') AS "to",
  q.lines, q.total_points::float AS "totalPoints", q.amount_per_point::float AS "amountPerPoint", q.amount::float AS amount, q.currency,
  q.tier, q.multiplier::float AS multiplier, q.status, q.note, q.created_by AS "createdBy", q.created_at AS "createdAt", q.updated_at AS "updatedAt", q.approved_by AS "approvedBy", q.approved_at AS "approvedAt"`;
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
  // A draft waiting on an approval (its note, its deletion) is not refreshed underneath it.
  if (existing) await assertUnlocked(db, tenant, 'quote', existing.id);
  if (existing) {
    const { rows: [row] } = await db.query(`UPDATE dashboard.incentive_quotes SET lines = $3, total_points = $4, amount_per_point = $5, amount = $6,
        currency = $7, tier = $8, multiplier = $9, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING number`,
      [tenant, existing.id, JSON.stringify(priced.lines), priced.totalPoints, rules.amountPerPoint, priced.amount, rules.currency, priced.tier?.name ?? null, priced.multiplier]);
    return { id: existing.id as string, number: row.number as number, refreshed: true };
  }
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.incentive_quotes
      (tenant_id, number, agent_id, period_start, period_end, lines, total_points, amount_per_point, amount, currency, created_by, tier, multiplier)
    VALUES ($1, (SELECT coalesce(max(number), 1000) + 1 FROM dashboard.incentive_quotes WHERE tenant_id = $1), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    RETURNING id, number`,
    [tenant, agent.id, range.from, range.to, JSON.stringify(priced.lines), priced.totalPoints, rules.amountPerPoint, priced.amount, rules.currency, actor.id,
     priced.tier?.name ?? null, priced.multiplier]);
  return { id: row.id as string, number: row.number as number, refreshed: false };
}

// body: { agentId, from, to } for one agent, or { all: true, from, to } for every qualifying agent.
export async function createQuotes(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'finance_manage');
  const range = period(body.from, body.to);
  const all = body.all === true;
  const agents = await humanAgents(db, tenant, all ? undefined : uuid(body.agentId));
  if (!all && !agents.length) reject(404, 'agent_not_found');
  // The whole batch is one request: priced when it is applied, with the rules and activity of that moment.
  const held = await holdForApproval(db, tenant, actor, { entity: 'finance.quote', action: 'create', body,
    proposed: { from: range.from, to: range.to }, label: `Quotes ${range.from} to ${range.to}` }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const rules = await readRules(db, tenant);
  const counts = await agentCounts(db, tenant, range);
  const created = [];
  for (const agent of agents) {
    const own = counts.get(agent.id) ?? emptyCounts();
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
export async function updateQuote(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'finance_manage');
  const note = body.note;
  if (note !== undefined && (typeof note !== 'string' || note.length > 500)) reject(400, 'invalid_note');
  if (body.status !== undefined && body.status !== 'approved') reject(400, 'invalid_status');
  if (note === undefined && body.status === undefined) reject(400, 'nothing_to_change');
  const proposed: Record<string, unknown> = {};
  if (typeof note === 'string') proposed.note = note.trim();
  if (body.status !== undefined) proposed.status = body.status;
  const held = await holdForApproval(db, tenant, actor, { entity: 'finance.quote', action: 'update', id, body, proposed }, correlation, gate);
  if (held) return held;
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

export async function deleteQuote(db: Client, tenant: string, actor: Actor, id: string, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'finance_manage');
  const held = await holdForApproval(db, tenant, actor, { entity: 'finance.quote', action: 'delete', id, body: {} }, correlation, gate);
  if (held) return held;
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

// Tiers: 1 to 5, names up to 30 characters and unique, points rising, multipliers from 1 to 5 and not falling.
export function readTiers(value: unknown): Tier[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) return reject(400, 'invalid_tiers');
  const tiers = value.map((item: Record<string, unknown>) => {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!name || name.length > 30 || !Number.isInteger(item.minPoints) || (item.minPoints as number) < 0 || (item.minPoints as number) > 100_000
      || typeof item.multiplier !== 'number' || !Number.isFinite(item.multiplier) || item.multiplier < 1 || item.multiplier > 5) reject(400, 'invalid_tiers');
    return { name, minPoints: item.minPoints as number, multiplier: money(item.multiplier as number) };
  });
  for (let index = 1; index < tiers.length; index++) {
    if (tiers[index]!.minPoints <= tiers[index - 1]!.minPoints || tiers[index]!.multiplier < tiers[index - 1]!.multiplier) reject(400, 'invalid_tiers');
  }
  if (new Set(tiers.map((tier) => tier.name.toLowerCase())).size !== tiers.length) reject(400, 'invalid_tiers');
  return tiers;
}

// body: { currency, amountPerPoint, minPoints, rules: [{ metric, points, active }], tiers?: [{ name, minPoints, multiplier }] }.
// Existing quotes keep their own snapshot.
export async function saveRules(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string, gate?: Gate) {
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
  const tiers = body.tiers === undefined ? undefined : readTiers(body.tiers);
  // One set of point rules per workspace: the locked record is the workspace itself.
  const proposed: Record<string, unknown> = { currency, amountPerPoint: money(rate as number), minPoints: min, rules: list };
  if (tiers) proposed.tiers = tiers;
  const held = await holdForApproval(db, tenant, actor, { entity: 'finance.rules', action: 'update', id: tenant, body, proposed }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  await db.query(`INSERT INTO dashboard.finance_settings (tenant_id, currency, amount_per_point, min_points, updated_by, updated_at, tiers)
    VALUES ($1, $2, $3, $4, $5, now(), coalesce($6::jsonb, '[]')) ON CONFLICT (tenant_id) DO UPDATE SET currency = excluded.currency,
      amount_per_point = excluded.amount_per_point, min_points = excluded.min_points, updated_by = excluded.updated_by, updated_at = now(),
      tiers = coalesce($6::jsonb, dashboard.finance_settings.tiers)`,
    [tenant, currency, money(rate as number), min, actor.id, tiers ? JSON.stringify(tiers) : null]);
  for (const rule of list as { metric: string; points: number; active: boolean }[]) {
    await db.query(`INSERT INTO dashboard.finance_point_rules (tenant_id, metric, points, active) VALUES ($1, $2, $3, $4)
      ON CONFLICT (tenant_id, metric) DO UPDATE SET points = excluded.points, active = excluded.active`, [tenant, rule.metric, money(rule.points), rule.active]);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'finance.rules', correlation, tenant);
  await enterTenant(db, tenant);
  return { canManage: true, metrics, ...await readRules(db, tenant) };
}

// What this module offers to approval rules (server/approval-registry.ts, docs/27-approvals.md).
register(
  {
    entity: 'finance.quote', version: 1, module: 'Finance', label: 'Incentive quote', actions: ['create', 'update', 'delete'], readAction: 'finance', lock: 'quote',
    async link(db, tenant, id) {
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query('SELECT number FROM dashboard.incentive_quotes WHERE tenant_id = $1 AND id = $2', [tenant, id]);
      return row ? `quotes/inc-${row.number}` : null;
    },
    fields: [{ key: 'note', label: 'Note' }, { key: 'status', label: 'Status' }],
    async current(db, tenant, id) {
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query(`SELECT number, note, status, amount, currency, to_char(period_start, 'YYYY-MM-DD') AS "from",
          to_char(period_end, 'YYYY-MM-DD') AS "to" FROM dashboard.incentive_quotes WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
      return row ? { label: `INC-${row.number}`, values: values(row, ['note', 'status', 'amount', 'currency', 'from', 'to']) } : null;
    },
    apply: (db, tenant, actor, action, id, body, correlation, gate) => action === 'create' ? createQuotes(db, tenant, actor, body, correlation, gate)
      : action === 'delete' ? deleteQuote(db, tenant, actor, id!, correlation, gate) : updateQuote(db, tenant, actor, id!, body, correlation, gate)
  },
  {
    // One set of point rules per workspace: the record is the workspace itself.
    entity: 'finance.rules', version: 1, module: 'Finance', label: 'Point rules', actions: ['update'], readAction: 'finance', lock: 'finance_rules',
    fields: [{ key: 'currency', label: 'Currency' }, { key: 'amountPerPoint', label: 'Amount per point' }, { key: 'minPoints', label: 'Minimum points' },
      { key: 'rules', label: 'Point values', format: 'list' }, { key: 'tiers', label: 'Tiers', format: 'list' }],
    async current(db, tenant) {
      await enterTenant(db, tenant);
      const rules = await readRules(db, tenant) as unknown as Record<string, unknown>;
      return { label: 'Point rules', values: values(rules, ['currency', 'amountPerPoint', 'minPoints', 'rules', 'tiers']) };
    },
    apply: (db, tenant, actor, _action, _id, body, correlation, gate) => saveRules(db, tenant, actor, body, correlation, gate)
  }
);
