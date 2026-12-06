// Workspace Analytics (docs/25-analytics.md): live figures from the call, campaign, lead, quality and conversation
// tables, levelled by who is asking. Nothing here is a stored snapshot: every number is aggregated per request from
// the rows the simulator, dialer, voice worker and people write.
//
// Levels follow the signed-in person's role (server/policy.ts), and the scope is applied in SQL, never in the page:
//   admin              → workspace: everything in the workspace.
//   manager/supervisor → team: the campaigns they manage, and the agents who report to them or staff those campaigns.
//   quality            → quality: scorecards across the workspace, nothing else.
//   agent              → self: their own calls, scorecards, credited lead stages and the campaigns they work.
//   viewer             → summary: workspace totals only, with no per-person or per-campaign breakdown.
// Each section also needs its plan module (calls, campaigns, crm, quality, conversations), so a plan without the
// Call dashboard still gets the conversation figures it had before.
//
// Filters: ?range=today|7d|30d|90d, ?campaign=<slug>, ?agent=<member slug>. A campaign or agent outside the
// caller's scope, or any drill-down for a level that has none, is a 404 like any object the caller cannot see.
import { enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, slug } from './policy.ts';
import { memberNames } from './names.ts';

const ranges = { today: 0, '7d': 7, '30d': 30, '90d': 90 } as const;
type Range = keyof typeof ranges;
export type Level = 'workspace' | 'team' | 'quality' | 'self' | 'summary';

const levelOf: Record<string, Level> = { admin: 'workspace', manager: 'team', supervisor: 'team', quality: 'quality', agent: 'self', viewer: 'summary' };
const live = "('ringing', 'active', 'hold', 'wrap_up')";
const scoreSql = '(e.greeting + e.accuracy + e.compliance + e.empathy + e.resolution) * 4';

export function parseRange(value: string | null): Range {
  const range = (value ?? '7d') as Range;
  if (!Object.hasOwn(ranges, range)) reject(400, 'invalid_range');
  return range;
}

// The period runs from the start of the UTC day `days` ago until now; the comparison period is the same length
// immediately before it, so "today" compares with the same hours of yesterday.
export function period(range: Range, now = new Date()) {
  const from = new Date(now);
  from.setUTCHours(0, 0, 0, 0);
  from.setUTCDate(from.getUTCDate() - ranges[range]);
  const previous = new Date(from.getTime() - (now.getTime() - from.getTime()));
  return { from: from.toISOString(), to: now.toISOString(), previous: previous.toISOString(), bucket: range === 'today' ? 'hour' : 'day' as 'hour' | 'day' };
}

type Scope = {
  // null means "no restriction" (workspace and summary levels); an array, even empty, restricts to its members.
  campaigns: string[] | null; people: string[] | null;
  campaign: string | null; agent: string | null;
};

// Calls: $1 tenant, $2 from, $3 to, $4 campaigns, $5 people, $6 campaign filter, $7 agent filter.
const callScope = (alias = 'c') => `${alias}.tenant_id = $1 AND ${alias}.created_at >= $2 AND ${alias}.created_at < $3
  AND (($4::uuid[] IS NULL AND $5::uuid[] IS NULL) OR ${alias}.campaign_id = ANY($4) OR ${alias}.human_id = ANY($5))
  AND ($6::uuid IS NULL OR ${alias}.campaign_id = $6) AND ($7::uuid IS NULL OR ${alias}.human_id = $7)`;
const params = (tenant: string, from: string, to: string, scope: Scope) =>
  [tenant, from, to, scope.campaigns, scope.people, scope.campaign, scope.agent];

async function callTotals(db: Client, tenant: string, from: string, to: string, scope: Scope) {
  const { rows: [row] } = await db.query(`SELECT count(*)::int AS calls,
      count(*) FILTER (WHERE direction = 'inbound')::int AS inbound,
      count(*) FILTER (WHERE direction = 'outbound')::int AS outbound,
      count(*) FILTER (WHERE answered_at IS NOT NULL)::int AS answered,
      count(*) FILTER (WHERE answered_at IS NOT NULL AND agent_kind = 'ai')::int AS "answeredByAi",
      count(*) FILTER (WHERE status = 'abandoned')::int AS abandoned,
      count(*) FILTER (WHERE direction = 'inbound' AND answered_at IS NOT NULL)::int AS "inboundAnswered",
      count(*) FILTER (WHERE direction = 'inbound' AND answered_at - created_at <= interval '20 seconds')::int AS "withinTarget",
      round(avg(extract(epoch FROM answered_at - created_at)) FILTER (WHERE direction = 'inbound' AND answered_at IS NOT NULL))::int AS "averageWait",
      round(avg(extract(epoch FROM ended_at - answered_at)) FILTER (WHERE answered_at IS NOT NULL AND ended_at IS NOT NULL))::int AS "averageTalk"
    FROM dashboard.calls c WHERE ${callScope()}`, params(tenant, from, to, scope));
  return row as { calls: number; inbound: number; outbound: number; answered: number; answeredByAi: number; abandoned: number;
    inboundAnswered: number; withinTarget: number; averageWait: number | null; averageTalk: number | null };
}

async function callSection(db: Client, tenant: string, window: ReturnType<typeof period>, scope: Scope) {
  const totals = await callTotals(db, tenant, window.from, window.to, scope);
  const previous = await callTotals(db, tenant, window.previous, window.from, scope);
  // One row per hour (today) or day, including empty ones, so the chart's x axis is continuous.
  const { rows: series } = await db.query(`WITH s AS (SELECT date_trunc($8, c.created_at, 'UTC') AS at,
        count(*) FILTER (WHERE c.direction = 'inbound')::int AS inbound,
        count(*) FILTER (WHERE c.direction = 'outbound')::int AS outbound,
        count(*) FILTER (WHERE c.answered_at IS NOT NULL)::int AS answered
      FROM dashboard.calls c WHERE ${callScope()} GROUP BY 1)
    SELECT b.at, coalesce(s.inbound, 0) AS inbound, coalesce(s.outbound, 0) AS outbound, coalesce(s.answered, 0) AS answered
    FROM generate_series(date_trunc($8, $2::timestamptz, 'UTC'), date_trunc($8, $3::timestamptz, 'UTC'), ('1 ' || $8)::interval) AS b(at)
    LEFT JOIN s USING (at) ORDER BY b.at`, [...params(tenant, window.from, window.to, scope), window.bucket]);
  const { rows: [now] } = await db.query(`SELECT count(*)::int AS live FROM dashboard.calls c
    WHERE c.tenant_id = $1 AND c.status IN ${live}
      AND (($2::uuid[] IS NULL AND $3::uuid[] IS NULL) OR c.campaign_id = ANY($2) OR c.human_id = ANY($3))
      AND ($4::uuid IS NULL OR c.campaign_id = $4) AND ($5::uuid IS NULL OR c.human_id = $5)`,
    [tenant, scope.campaigns, scope.people, scope.campaign, scope.agent]);
  return {
    totals, previous, live: now.live as number, bucket: window.bucket,
    series: series.map((row) => ({ at: (row.at as Date).toISOString(), inbound: row.inbound as number, outbound: row.outbound as number, answered: row.answered as number })),
  };
}

async function leadSection(db: Client, tenant: string, window: ReturnType<typeof period>, scope: Scope) {
  // Leads created in the period by the stage they are at now, plus the stages reached in the period
  // (lead_stage_events, credited to the agent who last spoke with the person).
  const leadScope = `l.tenant_id = $1 AND (($4::uuid[] IS NULL AND $5::uuid[] IS NULL) OR l.campaign_id = ANY($4) OR l.owner_id = ANY($5))
    AND ($6::uuid IS NULL OR l.campaign_id = $6) AND ($7::uuid IS NULL OR l.owner_id = $7)`;
  const { rows: stages } = await db.query(`SELECT l.status, count(*)::int AS count FROM dashboard.leads l
    WHERE ${leadScope} AND l.created_at >= $2 AND l.created_at < $3 GROUP BY l.status`, params(tenant, window.from, window.to, scope));
  const reached = async (from: string, to: string) => {
    const { rows } = await db.query(`SELECT e.stage, count(*)::int AS count FROM dashboard.lead_stage_events e
      JOIN dashboard.leads l ON (l.tenant_id, l.id) = (e.tenant_id, e.lead_id)
      WHERE e.tenant_id = $1 AND e.created_at >= $2 AND e.created_at < $3
        AND (($4::uuid[] IS NULL AND $5::uuid[] IS NULL) OR l.campaign_id = ANY($4) OR e.credited_to = ANY($5))
        AND ($6::uuid IS NULL OR l.campaign_id = $6) AND ($7::uuid IS NULL OR e.credited_to = $7)
      GROUP BY e.stage`, params(tenant, from, to, scope));
    const count = (stage: string) => (rows.find((row) => row.stage === stage)?.count as number | undefined) ?? 0;
    return { mql: count('mql'), sql: count('sql'), won: count('won') };
  };
  const created = Object.fromEntries(['new', 'contacted', 'mql', 'qualified', 'converted', 'lost']
    .map((status) => [status, (stages.find((row) => row.status === status)?.count as number | undefined) ?? 0])) as Record<string, number>;
  return {
    created: Object.values(created).reduce((sum, value) => sum + value, 0),
    byStage: created, reached: await reached(window.from, window.to), previousReached: await reached(window.previous, window.from),
  };
}

async function qualitySection(db: Client, tenant: string, window: ReturnType<typeof period>, scope: Scope) {
  // A scorecard belongs to the agent it rates; its campaign is the campaign of the call the conversation came from.
  const evalScope = `e.tenant_id = $1 AND e.created_at >= $2 AND e.created_at < $3
    AND (($4::uuid[] IS NULL AND $5::uuid[] IS NULL) OR e.agent_id = ANY($5) OR k.campaign_id = ANY($4))
    AND ($6::uuid IS NULL OR k.campaign_id = $6) AND ($7::uuid IS NULL OR e.agent_id = $7)`;
  const from = `FROM dashboard.evaluations e
    JOIN dashboard.conversations v ON (v.tenant_id, v.id) = (e.tenant_id, e.conversation_id)
    LEFT JOIN dashboard.calls k ON (k.tenant_id, k.id) = (v.tenant_id, v.call_id)`;
  const summary = async (start: string, end: string) => (await db.query(`SELECT count(*)::int AS scorecards,
      round(avg(${scoreSql}))::int AS score,
      round(avg(e.greeting), 1)::float AS greeting, round(avg(e.accuracy), 1)::float AS accuracy,
      round(avg(e.compliance), 1)::float AS compliance, round(avg(e.empathy), 1)::float AS empathy,
      round(avg(e.resolution), 1)::float AS resolution,
      count(*) FILTER (WHERE ${scoreSql} >= 85)::int AS high,
      count(*) FILTER (WHERE ${scoreSql} >= 70 AND ${scoreSql} < 85)::int AS middle,
      count(*) FILTER (WHERE ${scoreSql} < 70)::int AS low
    ${from} WHERE ${evalScope}`, params(tenant, start, end, scope))).rows[0];
  const current = await summary(window.from, window.to);
  const before = await summary(window.previous, window.from);
  return {
    scorecards: current.scorecards as number, score: current.score as number | null,
    previous: { scorecards: before.scorecards as number, score: before.score as number | null },
    criteria: { greeting: current.greeting, accuracy: current.accuracy, compliance: current.compliance, empathy: current.empathy, resolution: current.resolution } as Record<string, number | null>,
    bands: { high: current.high as number, middle: current.middle as number, low: current.low as number },
  };
}

async function conversationSection(db: Client, tenant: string, scope: Scope) {
  // Conversations are a current inbox, not a stream of events, so they are counted as they stand now.
  const where = `c.tenant_id = $1 AND ($2::uuid[] IS NULL OR c.assigned_user_id = ANY($2)) AND ($3::uuid IS NULL OR c.assigned_user_id = $3)`;
  const values = [tenant, scope.people, scope.agent];
  const { rows: status } = await db.query(`SELECT c.status, count(*)::int AS count FROM dashboard.conversations c WHERE ${where} GROUP BY 1`, values);
  const { rows: queues } = await db.query(`SELECT q.name, count(*)::int AS count FROM dashboard.conversations c
    JOIN dashboard.queues q ON (q.tenant_id, q.id) = (c.tenant_id, c.queue_id) WHERE ${where} GROUP BY q.id, q.name ORDER BY 2 DESC, 1`, values);
  const count = (key: string) => (status.find((row) => row.status === key)?.count as number | undefined) ?? 0;
  return { open: count('open'), pending: count('pending'), closed: count('closed'), queues: queues as { name: string; count: number }[] };
}

export async function analytics(db: Client, tenant: string, actor: Actor, query: URLSearchParams) {
  const workspace = await context(db, tenant, actor.id, 'analytics');
  const level = levelOf[workspace.role];
  // A role with the analytics action but no level here (none today) is refused rather than shown the workspace.
  if (!level) reject(403, 'forbidden');
  const range = parseRange(query.get('range'));
  const window = period(range);
  const has = (module: string) => workspace.planModules.includes(module);

  await enterControl(db);
  const names = await memberNames(db, tenant);
  const { rows: members } = await db.query(`SELECT user_id AS id, slug, role, reports_to AS "reportsTo" FROM dashboard.memberships
    WHERE tenant_id = $1 AND active`, [tenant]);
  await enterTenant(db, tenant);
  const agents = members.filter((member) => member.role === 'agent');
  const { rows: campaignRows } = await db.query(`SELECT c.id, c.slug, c.name, c.direction, c.status, c.manager_id AS "managerId", c.archived_at IS NOT NULL AS archived,
      ARRAY(SELECT user_id FROM dashboard.campaign_agents a WHERE (a.tenant_id, a.campaign_id) = (c.tenant_id, c.id)
        UNION SELECT m.user_id FROM dashboard.campaign_teams t JOIN dashboard.team_members m ON (m.tenant_id, m.team_id) = (t.tenant_id, t.team_id)
        WHERE (t.tenant_id, t.campaign_id) = (c.tenant_id, c.id))::text[] AS staff
    FROM dashboard.campaigns c WHERE c.tenant_id = $1 ORDER BY c.name`, [tenant]);

  // Who and what this person may see. Team: campaigns they manage, and agents who report to them or staff those
  // campaigns. Self: only themselves, on the campaigns they work.
  let campaigns = campaignRows;
  let people: string[] | null = null;
  if (level === 'team') {
    campaigns = campaignRows.filter((row) => row.managerId === actor.id);
    const staff = new Set<string>(campaigns.flatMap((row) => row.staff as string[]));
    people = agents.filter((member) => member.reportsTo === actor.id || staff.has(member.id)).map((member) => member.id as string);
  } else if (level === 'self') {
    campaigns = campaignRows.filter((row) => (row.staff as string[]).includes(actor.id));
    people = [actor.id];
  } else if (level === 'quality' || level === 'summary') {
    campaigns = [];
  }
  const peopleOptions = level === 'workspace' || level === 'quality' ? agents : agents.filter((member) => people?.includes(member.id));

  // Drill-downs. A slug that names nothing, or something outside the scope, is the same 404.
  const campaignSlug = query.get('campaign');
  const agentSlug = query.get('agent');
  const campaign = campaignSlug ? campaigns.find((row) => row.slug === slug(campaignSlug)) ?? reject(404, 'campaign_not_found') : null;
  const agent = agentSlug
    ? (level === 'summary' ? null : peopleOptions.find((row) => row.slug === slug(agentSlug))) ?? reject(404, 'agent_not_found')
    : null;

  const scope: Scope = {
    // Self: calls are the agent's own, even on a campaign they work, so no campaign widens the scope.
    campaigns: level === 'team' ? campaigns.map((row) => row.id as string) : level === 'self' ? [] : null,
    people, campaign: campaign?.id ?? null, agent: agent?.id ?? null,
  };
  const sections = {
    calls: has('calls') && level !== 'quality',
    campaigns: has('campaigns') && (level === 'workspace' || level === 'team' || level === 'self'),
    leads: has('crm') && level !== 'quality',
    quality: has('quality'),
    conversations: has('conversations') && level !== 'quality',
    // Per-person rows: for the levels that look after people. Self has its own row only, so it has none.
    people: level === 'workspace' || level === 'team' || level === 'quality',
  };

  const calls = sections.calls ? await callSection(db, tenant, window, scope) : null;
  const leads = sections.leads ? await leadSection(db, tenant, window, scope) : null;
  const quality = sections.quality ? await qualitySection(db, tenant, window, scope) : null;
  const conversations = sections.conversations ? await conversationSection(db, tenant, scope) : null;

  let campaignTable = null;
  if (sections.campaigns) {
    const { rows } = await db.query(`SELECT c.campaign_id AS id, count(*)::int AS calls,
        count(*) FILTER (WHERE c.answered_at IS NOT NULL)::int AS answered,
        count(*) FILTER (WHERE c.status = 'abandoned')::int AS abandoned
      FROM dashboard.calls c WHERE ${callScope()} AND c.campaign_id IS NOT NULL GROUP BY 1`, params(tenant, window.from, window.to, scope));
    const leadCounts = has('crm') ? (await db.query(`SELECT l.campaign_id AS id, count(*)::int AS leads
      FROM dashboard.leads l WHERE l.tenant_id = $1 AND l.created_at >= $2 AND l.created_at < $3 AND l.campaign_id = ANY($4)
        AND ($5::uuid IS NULL OR l.owner_id = $5) GROUP BY 1`,
      [tenant, window.from, window.to, campaigns.map((row) => row.id), level === 'self' ? actor.id : scope.agent])).rows : [];
    const byId = new Map(rows.map((row) => [row.id as string, row]));
    const leadsById = new Map(leadCounts.map((row) => [row.id as string, row.leads as number]));
    campaignTable = campaigns
      .filter((row) => !campaign || row.id === campaign.id)
      .filter((row) => !row.archived || byId.has(row.id))
      .map((row) => ({
        slug: row.slug as string, name: row.name as string, direction: row.direction as string, status: row.status as string,
        calls: byId.get(row.id)?.calls ?? 0, answered: byId.get(row.id)?.answered ?? 0, abandoned: byId.get(row.id)?.abandoned ?? 0,
        leads: has('crm') ? leadsById.get(row.id) ?? 0 : null,
      }))
      .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
  }

  let peopleTable = null;
  if (sections.people) {
    const rows = peopleOptions.filter((row) => !agent || row.id === agent.id);
    const ids = rows.map((row) => row.id as string);
    const work = level !== 'quality' && has('calls') ? (await db.query(`SELECT c.human_id AS id,
        count(*) FILTER (WHERE c.answered_at IS NOT NULL)::int AS handled,
        round(avg(extract(epoch FROM c.ended_at - c.answered_at)) FILTER (WHERE c.answered_at IS NOT NULL AND c.ended_at IS NOT NULL))::int AS "averageTalk"
      FROM dashboard.calls c WHERE ${callScope()} AND c.human_id = ANY($8) GROUP BY 1`, [...params(tenant, window.from, window.to, scope), ids])).rows : [];
    const scores = has('quality') ? (await db.query(`SELECT e.agent_id AS id, count(*)::int AS scorecards, round(avg(${scoreSql}))::int AS score
      FROM dashboard.evaluations e WHERE e.tenant_id = $1 AND e.created_at >= $2 AND e.created_at < $3 AND e.agent_id = ANY($4) GROUP BY 1`,
      [tenant, window.from, window.to, ids])).rows : [];
    const wins = level !== 'quality' && has('crm') ? (await db.query(`SELECT credited_to AS id, count(*)::int AS won FROM dashboard.lead_stage_events
      WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3 AND stage = 'won' AND credited_to = ANY($4) GROUP BY 1`,
      [tenant, window.from, window.to, ids])).rows : [];
    const pick = <T extends { id: string }>(list: T[], id: string) => list.find((row) => row.id === id);
    peopleTable = rows.map((row) => ({
      slug: row.slug as string, name: names.get(row.id) ?? 'Former member',
      ...(level === 'quality' ? {} : { handled: pick(work as { id: string; handled: number }[], row.id)?.handled ?? 0,
        averageTalk: pick(work as { id: string; averageTalk: number | null }[], row.id)?.averageTalk ?? null,
        won: has('crm') ? pick(wins as { id: string; won: number }[], row.id)?.won ?? 0 : null }),
      scorecards: pick(scores as { id: string; scorecards: number }[], row.id)?.scorecards ?? 0,
      score: pick(scores as { id: string; score: number | null }[], row.id)?.score ?? null,
    })).sort((a, b) => ('handled' in b ? (b.handled as number) - (a.handled as number) : 0) || b.scorecards - a.scorecards || a.name.localeCompare(b.name));
  }

  return {
    level, range, from: window.from, to: window.to, generatedAt: new Date().toISOString(),
    // What the page may offer as drill-downs: only objects inside this person's scope.
    options: {
      campaigns: level === 'summary' || level === 'quality' ? [] : campaigns.filter((row) => !row.archived).map((row) => ({ slug: row.slug as string, name: row.name as string })),
      agents: level === 'summary' || level === 'self' ? [] : peopleOptions.map((row) => ({ slug: row.slug as string, name: names.get(row.id) ?? 'Former member' }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    },
    filters: {
      campaign: campaign ? { slug: campaign.slug as string, name: campaign.name as string } : null,
      agent: agent ? { slug: agent.slug as string, name: names.get(agent.id) ?? 'Former member' } : null,
    },
    scope: { campaigns: level === 'team' || level === 'self' ? campaigns.length : null, people: people ? people.length : null },
    calls, leads, quality, conversations, campaigns: campaignTable, people: peopleTable,
  };
}
