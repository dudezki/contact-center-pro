// Basic mode: the Command Center's fallback when the workspace has no language model (no platform key and no
// provider chosen in Settings, Integrations). It answers common questions with fixed rules instead of a model.
//
// It runs the same read-only tools the model would, as the caller, so it can only report what the caller's role
// and plan already open in the app. Questions are matched by keywords to topics; anything else gets a short list
// of what basic mode can answer. Nothing here calls an external service.

export type Topic = 'briefing' | 'conversations' | 'calls' | 'campaigns' | 'leads' | 'quality' | 'performance' | 'prospecting' | 'contacts';

// Which assistant tool each topic reads. A topic is offered only when the caller may use its tool.
export const topicTools: Record<Exclude<Topic, 'briefing'>, string> = {
  conversations: 'workload_overview', calls: 'call_floor', campaigns: 'list_campaigns', leads: 'list_leads',
  quality: 'quality_scorecards', performance: 'team_performance', prospecting: 'list_prospect_lists', contacts: 'list_contacts',
};

const patterns: [Exclude<Topic, 'briefing'>, RegExp][] = [
  ['calls', /\b(calls?|call floor|floor|queues?|wait(ing)?|abandon\w*|service level|sla|hold)\b/i],
  ['campaigns', /\bcampaigns?\b/i],
  ['performance', /\b(perform\w*|coach\w*|top|best|worst|team|handle time|aht)\b/i],
  ['quality', /\b(quality|scores?|scorecards?|reviews?|evaluat\w*)\b/i],
  ['leads', /\b(leads?|follow[ -]?ups?|pipeline|qualified|convert\w*)\b/i],
  ['prospecting', /\b(prospect\w*|lists?)\b/i],
  ['contacts', /\b(contacts?|people|customers?|do not call|dnc)\b/i],
  ['conversations', /\b(conversations?|inbox|tickets?|open|pending|closed|backlog|workload)\b/i],
];
const briefing = /\b(brief\w*|summar\w*|overview|status|today|update|how('s| is| are)? (my|the|things|we)|what('s| is) (happening|going on))\b/i;

// Picks the topics a question is about, limited to what the caller can see. A briefing covers the main ones.
export function topicsFor(question: string, available: Set<string>): Topic[] {
  const can = (topic: Exclude<Topic, 'briefing'>) => available.has(topicTools[topic]);
  const found = patterns.filter(([topic, pattern]) => pattern.test(question) && can(topic)).map(([topic]) => topic);
  // "open" or "pending" alone means conversations only when nothing more specific was asked about.
  const topics = found.length > 1 && !/\b(conversations?|inbox|tickets?)\b/i.test(question) ? found.filter((topic) => topic !== 'conversations') : found;
  if (topics.length) return topics.slice(0, 3);
  return briefing.test(question) ? ['briefing'] : [];
}

const n = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
const plural = (count: number, word: string, many = word + 's') => `${count} ${count === 1 ? word : many}`;
const clock = (seconds: unknown) => {
  const value = Math.max(0, Math.round(n(seconds)));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};
const list = <T>(value: unknown, key?: string): T[] => {
  const items = key && value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : value;
  return Array.isArray(items) ? items as T[] : [];
};
const cell = (value: unknown) => String(value ?? '–').replace(/[|\n\r]/g, ' ').slice(0, 60);

type Row = Record<string, unknown>;

// Each formatter turns one tool's result into a few lines of Markdown that the Command Center renders.
export const formatters: Record<Exclude<Topic, 'briefing'>, (data: unknown, agent: boolean) => string> = {
  conversations(data, agent) {
    const counts = list<Row>(data, 'counts');
    const count = (status: string) => n(counts.find((item) => item.status === status)?.count);
    const queues = list<Row>(data, 'queues').sort((a, b) => n(b.count) - n(a.count));
    const lines = [`**Conversations${agent ? ' assigned to you' : ''}:** ${count('open')} open, ${count('pending')} pending, ${count('closed')} closed.`];
    if (queues.length) lines.push(`Busiest queue: **${cell(queues[0]!.name)}** with ${plural(n(queues[0]!.count), 'conversation')}.`);
    return lines.join('\n');
  },
  calls(data, agent) {
    const calls = list<Row>(data, 'calls');
    const queues = list<Row>(data, 'queues');
    const waiting = calls.filter((call) => call.status === 'queued').length;
    const live = calls.length - waiting;
    const longest = queues.reduce((max, queue) => Math.max(max, n(queue.longestWait)), 0);
    const busiest = [...queues].sort((a, b) => n(b.waiting) - n(a.waiting) || n(b.longestWait) - n(a.longestWait))[0];
    const totals = (data as Row)?.totals as Row | undefined;
    const lines = [`**${agent ? 'Your calls' : 'Call floor'}:** ${plural(live, 'live call')}, ${waiting} waiting${waiting ? `, longest wait ${clock(longest)}` : ''}.`];
    if (busiest && n(busiest.waiting) > 0) lines.push(`Needs attention: **${cell(busiest.name)}** has ${plural(n(busiest.waiting), 'caller')} waiting.`);
    else if (queues.length) lines.push('No queue has callers waiting right now.');
    if (totals && n(totals.inbound) + n(totals.outbound) > 0) {
      const answered = n(totals.inboundAnswered);
      const level = answered ? Math.round(n(totals.withinTarget) / answered * 100) : null;
      lines.push(`Today: ${n(totals.inbound)} inbound, ${n(totals.outbound)} outbound, ${n(totals.abandoned)} abandoned${level === null ? '' : `, ${level}% answered within target`}.`);
    }
    return lines.join('\n');
  },
  campaigns(data) {
    const campaigns = list<Row>(data, 'campaigns');
    const active = campaigns.filter((item) => item.status === 'active');
    if (!campaigns.length) return '**Campaigns:** none yet.';
    const lines = [`**Campaigns:** ${active.length} active of ${campaigns.length}.`];
    if (active.length) {
      lines.push('', '| Campaign | Live | Calls | Connected | Pending |', '| --- | --- | --- | --- | --- |',
        ...active.slice(0, 6).map((item) => `| ${cell(item.name)} | ${n(item.live)} | ${n(item.calls)} | ${n(item.connected)} | ${n(item.pending)} |`));
    }
    return lines.join('\n');
  },
  leads(data) {
    const leads = list<Row>(data, 'leads').length ? list<Row>(data, 'leads') : list<Row>(data);
    const open = leads.filter((item) => ['new', 'contacted', 'mql', 'qualified'].includes(String(item.status)));
    const by = (status: string) => leads.filter((item) => item.status === status).length;
    // mql is marketing qualified; qualified is the sales-qualified (SQL) stage.
    const stage = (status: unknown) => status === 'qualified' ? 'SQL' : status === 'mql' ? 'MQL' : String(status);
    const rank = (status: unknown) => status === 'qualified' ? 0 : status === 'mql' ? 1 : 2;
    const lines = [`**Leads:** ${open.length} open (${by('new')} new, ${by('contacted')} contacted, ${by('mql')} MQL, ${by('qualified')} SQL), ${by('converted')} converted, ${by('lost')} lost.`];
    const first = [...open].sort((a, b) => rank(a.status) - rank(b.status)
      || String(a.updatedAt ?? '').localeCompare(String(b.updatedAt ?? ''))).slice(0, 5);
    if (first.length) lines.push('Follow up first (SQL, then MQL, then longest untouched):', ...first.map((item) => `- ${cell(item.name)}${item.company ? `, ${cell(item.company)}` : ''} (${cell(stage(item.status))})`));
    return lines.join('\n');
  },
  quality(data, agent) {
    const evaluations = list<Row>(data, 'evaluations');
    const pending = list<Row>(data, 'pending');
    if (!evaluations.length) return `**Quality:** no scorecards yet${pending.length ? `, ${plural(pending.length, 'conversation')} waiting to be scored` : ''}.`;
    const average = Math.round(evaluations.reduce((sum, item) => sum + n(item.score), 0) / evaluations.length);
    const areas = ['greeting', 'accuracy', 'compliance', 'empathy', 'resolution'] as const;
    const weakest = areas.map((area) => ({ area, value: evaluations.reduce((sum, item) => sum + n(item[area]), 0) / evaluations.length }))
      .sort((a, b) => a.value - b.value)[0]!;
    const lines = [`**Quality:** ${agent ? 'your' : 'team'} average is ${average}% across ${plural(evaluations.length, 'scorecard')}.`,
      `Lowest area: **${weakest.area}**.`];
    if (pending.length) lines.push(`${plural(pending.length, 'conversation')} waiting to be scored.`);
    return lines.join('\n');
  },
  performance(data) {
    const agents = list<Row>(data).filter((item) => n(item.handled) > 0 || item.score !== null);
    if (!agents.length) return '**Team performance:** no handled conversations yet.';
    const scored = agents.filter((item) => typeof item.score === 'number').sort((a, b) => n(b.score) - n(a.score));
    const busiest = [...agents].sort((a, b) => n(b.handled) - n(a.handled))[0]!;
    const lines = [`**Team performance:** ${plural(agents.length, 'agent')} with activity. Most handled: **${cell(busiest.subject)}** (${n(busiest.handled)}).`];
    if (scored.length) {
      lines.push(`Top quality: **${cell(scored[0]!.subject)}** (${n(scored[0]!.score)}%).`);
      if (scored.length > 1) lines.push(`Could use coaching: **${cell(scored.at(-1)!.subject)}** (${n(scored.at(-1)!.score)}%).`);
    }
    return lines.join('\n');
  },
  prospecting(data) {
    const lists = list<Row>(data, 'lists').length ? list<Row>(data, 'lists') : list<Row>(data);
    if (!lists.length) return '**Prospecting:** no prospect lists yet.';
    return [`**Prospecting:** ${plural(lists.length, 'list')}.`,
      ...lists.slice(0, 5).map((item) => `- ${cell(item.name)}: ${n(item.people)} people, ${n(item.callable)} callable, ${n(item.leads)} leads`)].join('\n');
  },
  contacts(data) {
    const people = list<Row>(data, 'people').length ? list<Row>(data, 'people') : list<Row>(data);
    const dnc = people.filter((item) => item.doNotCall).length;
    return `**Contacts:** ${plural(people.length, 'person', 'people')}, ${dnc} marked do not call.`;
  },
};

export function help(available: Set<string>) {
  const topics = (Object.keys(topicTools) as (keyof typeof topicTools)[]).filter((topic) => available.has(topicTools[topic]));
  return ['I’m in basic mode, so I answer common questions from your workspace data. Try asking about:',
    ...topics.map((topic) => `- ${topic === 'performance' ? 'team performance' : topic}`), '- a quick briefing'].join('\n');
}
