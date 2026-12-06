<script setup lang="ts">
// Workspace Analytics (docs/25-analytics.md): live figures levelled by the signed-in person's role. The server
// (server/analytics.ts) decides the level and the scope; this page only shows the sections it sends back, so
// hiding a section here is never what keeps data private. Filters live in the address (?range=&campaign=&agent=)
// so a view can be shared and survives a refresh; a campaign or agent outside the person's scope comes back 404.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';
import UiSelect from './UiSelect.vue';
import CallChart from './AnalyticsChart.vue';
import { api, ApiError } from './api';
import { band, campaignLabels, clock } from './labels';

type Level = 'workspace' | 'team' | 'quality' | 'self' | 'summary';
type CallTotals = { calls: number; inbound: number; outbound: number; answered: number; answeredByAi: number; abandoned: number;
  inboundAnswered: number; withinTarget: number; averageWait: number | null; averageTalk: number | null };
export type Bucket = { at: string; inbound: number; outbound: number; answered: number };
type View = {
  level: Level; range: string; from: string; to: string; generatedAt: string;
  options: { campaigns: { slug: string; name: string }[]; agents: { slug: string; name: string }[] };
  filters: { campaign: { slug: string; name: string } | null; agent: { slug: string; name: string } | null };
  scope: { campaigns: number | null; people: number | null };
  calls: { totals: CallTotals; previous: CallTotals; live: number; bucket: 'hour' | 'day'; series: Bucket[] } | null;
  leads: { created: number; byStage: Record<string, number>; reached: { mql: number; sql: number; won: number }; previousReached: { mql: number; sql: number; won: number } } | null;
  quality: { scorecards: number; score: number | null; previous: { scorecards: number; score: number | null };
    criteria: Record<string, number | null>; bands: { high: number; middle: number; low: number } } | null;
  conversations: { open: number; pending: number; closed: number; queues: { name: string; count: number }[] } | null;
  campaigns: { slug: string; name: string; direction: 'inbound' | 'outbound'; status: string; calls: number; answered: number; abandoned: number; leads: number | null }[] | null;
  people: { slug: string; name: string; handled?: number; averageTalk?: number | null; won?: number | null; scorecards: number; score: number | null }[] | null;
};

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ scope: [text: string] }>();

const ranges = [{ value: 'today', label: 'Today' }, { value: '7d', label: 'Last 7 days' }, { value: '30d', label: 'Last 30 days' }, { value: '90d', label: 'Last 90 days' }];
const periodWords: Record<string, string> = { today: 'the same hours yesterday', '7d': 'the previous 7 days', '30d': 'the previous 30 days', '90d': 'the previous 90 days' };
const read = () => new URLSearchParams(location.search);
const range = ref(ranges.some((item) => item.value === read().get('range')) ? read().get('range')! : '7d');
const campaign = ref(read().get('campaign') ?? '');
const agent = ref(read().get('agent') ?? '');
const view = ref<View>();
const loading = ref(false);
const problem = ref('');
const missing = ref(false);
const allCampaigns = ref(false);
let request: AbortController | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

const query = () => new URLSearchParams({ range: range.value, ...(campaign.value ? { campaign: campaign.value } : {}), ...(agent.value ? { agent: agent.value } : {}) }).toString();
const filtered = computed(() => range.value !== '7d' || !!campaign.value || !!agent.value);

async function load(quiet = false) {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  if (!quiet) loading.value = true;
  try {
    const data = await api<View>(`/api/tenants/${props.tenant}/analytics?${query()}`, 'GET', {}, controller.signal);
    if (controller.signal.aborted) return;
    view.value = data;
    problem.value = '';
    missing.value = false;
  } catch (reason) {
    if (controller.signal.aborted) return;
    // A shared link can name a campaign or agent this person cannot see: the server answers 404 for both.
    missing.value = reason instanceof ApiError && reason.status === 404 && (!!campaign.value || !!agent.value);
    problem.value = missing.value ? 'That campaign or agent is not one you can see here.' : reason instanceof ApiError ? reason.message : 'Analytics could not be loaded.';
  } finally {
    if (request === controller) loading.value = false;
  }
}

watch([range, campaign, agent], () => {
  history.replaceState(history.state, '', `${location.pathname}?${query()}`);
  allCampaigns.value = false;
  void load();
});
// Live figures: re-read every minute while the tab is visible, keeping the current render until the answer lands.
function tick() { if (document.visibilityState === 'visible') void load(true); }
onMounted(() => { void load(); timer = setInterval(tick, 60_000); document.addEventListener('visibilitychange', tick); });
onBeforeUnmount(() => { request?.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', tick); });

const level = computed(() => view.value?.level);
const n = (value: number | null | undefined) => value == null ? '–' : value.toLocaleString();
const pct = (part: number, whole: number) => whole ? Math.round(part / whole * 100) : null;
const span = computed(() => {
  if (!view.value) return '';
  const from = new Date(view.value.from), to = new Date(view.value.to);
  const day = (date: Date) => date.toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return view.value.range === 'today' ? 'today' : `${day(from)} – ${day(to)}`;
});
const scopeText = computed(() => {
  const v = view.value;
  if (!v) return 'Figures for what your role covers.';
  const who = v.filters.agent ? v.filters.agent.name : v.filters.campaign ? v.filters.campaign.name : null;
  const base = {
    workspace: 'The whole workspace',
    team: `Your team: ${v.scope.campaigns} ${v.scope.campaigns === 1 ? 'campaign' : 'campaigns'} you manage, ${v.scope.people} ${v.scope.people === 1 ? 'agent' : 'agents'}`,
    quality: 'Scorecards across the workspace',
    self: 'Your own calls, scorecards and campaigns',
    summary: 'Workspace totals',
  }[v.level];
  return `${who ? `${base} · ${who}` : base} · ${span.value}`;
});
watch(scopeText, (text) => emit('scope', text), { immediate: true });

// "+12% vs the previous 7 days" for counts, "+3 points" for shares; nothing to compare with says so plainly.
function change(current: number | null, previous: number | null, kind: 'count' | 'points' | 'seconds') {
  const v = view.value!;
  if (previous === null || (kind === 'count' && previous === 0)) return `None in ${periodWords[v.range]}`;
  if (current === null) return '';
  const diff = kind === 'count' ? Math.round((current - previous) / previous * 100) : current - previous;
  if (diff === 0) return `Same as ${periodWords[v.range]}`;
  const sign = diff > 0 ? '+' : '−';
  const amount = kind === 'count' ? `${Math.abs(diff)}%` : kind === 'points' ? `${Math.abs(diff)} ${Math.abs(diff) === 1 ? 'point' : 'points'}` : clock(Math.abs(diff));
  return `${sign}${amount} vs ${periodWords[v.range]}`;
}

type Figure = { label: string; value: string; unit?: string; note: string };
const figures = computed<Figure[]>(() => {
  const v = view.value;
  if (!v) return [];
  if (v.calls) {
    const t = v.calls.totals, p = v.calls.previous;
    const answered = pct(t.answered, t.calls), before = pct(p.answered, p.calls);
    const service = pct(t.withinTarget, t.inboundAnswered), serviceBefore = pct(p.withinTarget, p.inboundAnswered);
    const list: Figure[] = [
      { label: v.level === 'self' ? 'Your calls' : 'Calls', value: n(t.calls), note: change(t.calls, p.calls, 'count') },
      { label: 'Answered', value: answered === null ? '–' : String(answered), unit: answered === null ? undefined : '%', note: p.calls ? change(answered, before, 'points') : `${n(t.answered)} calls` },
      { label: 'Service level', value: service === null ? '–' : String(service), unit: service === null ? undefined : '%', note: serviceBefore !== null && service !== null ? change(service, serviceBefore, 'points') : 'inbound answered in 20s' },
      { label: 'Average wait', value: clock(t.averageWait), note: 'inbound calls' },
      { label: 'Average talk', value: clock(t.averageTalk), note: 'answered calls' },
    ];
    if (v.level === 'self' && v.quality) list.push({ label: 'Quality score', value: v.quality.score === null ? '–' : String(v.quality.score), unit: v.quality.score === null ? undefined : '%', note: `${v.quality.scorecards} ${v.quality.scorecards === 1 ? 'scorecard' : 'scorecards'}` });
    else if (v.level !== 'self') { const ai = pct(t.answeredByAi, t.answered); list.push({ label: 'Handled by AI', value: ai === null ? '–' : String(ai), unit: ai === null ? undefined : '%', note: `${n(t.answeredByAi)} answered calls` }); }
    else list.push({ label: 'Abandoned', value: n(t.abandoned), note: 'callers who hung up waiting' });
    return list;
  }
  if (v.quality && v.level === 'quality') {
    const q = v.quality;
    return [
      { label: 'Scorecards', value: n(q.scorecards), note: change(q.scorecards, q.previous.scorecards, 'count') },
      { label: 'Average score', value: q.score === null ? '–' : String(q.score), unit: q.score === null ? undefined : '%', note: q.previous.score !== null && q.score !== null ? change(q.score, q.previous.score, 'points') : 'all five areas' },
      { label: '85% and up', value: n(q.bands.high), note: `of ${n(q.scorecards)} scorecards` },
      { label: 'Under 70%', value: n(q.bands.low), note: `of ${n(q.scorecards)} scorecards` },
    ];
  }
  if (v.conversations) {
    const c = v.conversations, all = c.open + c.pending + c.closed;
    return [
      { label: 'Open', value: n(c.open), note: 'waiting on the team' },
      { label: 'Pending', value: n(c.pending), note: 'waiting on the customer' },
      { label: 'Closed', value: n(c.closed), note: `of ${n(all)} in the inbox` },
      { label: 'Resolved', value: all ? String(pct(c.closed, all)) : '–', unit: all ? '%' : undefined, note: 'closed share' },
    ];
  }
  return [];
});

const stages = [
  { key: 'new', label: 'New', tone: 'viz-seq-1' }, { key: 'contacted', label: 'Contacted', tone: 'viz-seq-2' },
  { key: 'mql', label: 'MQL', tone: 'viz-seq-3' }, { key: 'qualified', label: 'SQL', tone: 'viz-seq-4' },
  { key: 'converted', label: 'Won', tone: 'viz-seq-5' }, { key: 'lost', label: 'Lost', tone: 'viz-rest' },
];
const criteria = ['greeting', 'accuracy', 'compliance', 'empathy', 'resolution'] as const;
const title = (value: string) => value[0].toUpperCase() + value.slice(1);
const statusClass: Record<string, string> = { active: 'is-closed', paused: 'is-pending', draft: 'muted-status', completed: 'muted-status' };
const shownCampaigns = computed(() => {
  const list = view.value?.campaigns ?? [];
  return allCampaigns.value ? list : list.slice(0, 8);
});
const queueTotal = computed(() => view.value?.conversations?.queues.reduce((sum, item) => sum + item.count, 0) ?? 0);
const emptyTeam = computed(() => view.value?.level === 'team' && view.value.scope.people === 0 && view.value.scope.campaigns === 0);
const campaignOptions = computed(() => [{ value: '', label: level.value === 'self' ? 'All my campaigns' : 'All campaigns' },
  ...(view.value?.options.campaigns ?? []).map((item) => ({ value: item.slug, label: item.name }))]);
const agentOptions = computed(() => [{ value: '', label: 'All agents' }, ...(view.value?.options.agents ?? []).map((item) => ({ value: item.slug, label: item.name }))]);
function reset() { range.value = '7d'; campaign.value = ''; agent.value = ''; }
const updated = computed(() => view.value ? new Date(view.value.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }}
    <button v-if="missing" class="text-button" type="button" @click="campaign = ''; agent = ''">Show everything I can see</button>
    <button v-else class="text-button" type="button" @click="load()">Retry</button></p>

  <div class="list-bar analytics-filters" role="group" aria-label="Analytics filters">
    <span class="text-filter"><span class="text-filter-label">Period</span><UiSelect v-model="range" variant="chip" label="Period" :options="ranges" /></span>
    <span v-if="view?.options.campaigns.length" class="text-filter"><span class="text-filter-label">Campaign</span><UiSelect v-model="campaign" variant="chip" label="Campaign" :options="campaignOptions" /></span>
    <span v-if="view?.options.agents.length" class="text-filter"><span class="text-filter-label">Agent</span><UiSelect v-model="agent" variant="chip" label="Agent" :options="agentOptions" /></span>
    <button v-if="filtered" class="bulk-action" type="button" @click="reset"><Icon name="close" />Reset</button>
    <span v-if="view" class="list-bar-hint muted">Updated {{ updated }} · refreshes every minute</span>
  </div>

  <div v-if="!view && loading" class="skeleton" role="status"><span class="sr-only">Loading analytics…</span><i></i><i></i></div>

  <div v-if="view" class="analytics" :class="{ refreshing: loading }" :aria-busy="loading">
    <p v-if="emptyTeam" class="notice">Nobody reports to you and you manage no campaigns yet, so there is nothing to show. Analytics follows the agents who report to you and the campaigns you manage.</p>

    <dl v-if="figures.length" class="kpis analytics-kpis" :class="{ six: figures.length === 6 }">
      <div v-for="item in figures" :key="item.label" class="kpi"><dt>{{ item.label }}</dt>
        <dd>{{ item.value }}<small v-if="item.unit">{{ item.unit }}</small></dd><span class="kpi-note">{{ item.note }}</span></div>
    </dl>

    <section v-if="view.calls" class="block" aria-labelledby="calls-by-time">
      <CallChart :series="view.calls.series" :bucket="view.calls.bucket" :heading="(level === 'self' ? 'Your calls by ' : 'Calls by ') + view.calls.bucket" heading-id="calls-by-time" />
    </section>

    <div v-if="view.campaigns || (view.people && level === 'quality') || view.leads || view.quality" class="analytics-split" :class="{ solo: !view.campaigns && !(view.people && level === 'quality') }">
      <section v-if="view.campaigns" class="block" aria-labelledby="campaign-figures">
        <div class="block-head"><h2 id="campaign-figures">{{ level === 'self' ? 'Campaigns you work' : 'Campaigns' }}</h2>
          <span>{{ level === 'self' ? 'your calls only' : view.campaigns.length + ' · by calls in the period' }}</span></div>
        <div v-if="view.campaigns.length" class="table-wrap"><table v-cards class="inbox analytics-table">
          <thead><tr><th scope="col">Campaign</th><th scope="col" class="hide-sm">Status</th><th scope="col" class="numeric">{{ level === 'self' ? 'Your calls' : 'Calls' }}</th><th scope="col" class="numeric">Answered</th><th v-if="view.leads && level !== 'self'" scope="col" class="numeric">Leads</th></tr></thead>
          <tbody><tr v-for="row in shownCampaigns" :key="row.slug">
            <td><span class="analytics-name"><span class="direction" :class="row.direction" role="img" :aria-label="row.direction === 'inbound' ? 'Inbound' : 'Outbound'" :title="row.direction === 'inbound' ? 'Inbound' : 'Outbound'"><Icon :name="row.direction" /></span>
              <button class="analytics-drill cell-clip" type="button" :title="'Show ' + row.name + ' only'" @click="campaign = row.slug">{{ row.name }}</button></span></td>
            <td class="hide-sm"><span class="status" :class="statusClass[row.status]">{{ campaignLabels[row.status] ?? title(row.status) }}</span></td>
            <td class="numeric">{{ n(row.calls) }}</td>
            <td class="numeric">{{ row.calls ? pct(row.answered, row.calls) + '%' : '–' }}</td>
            <td v-if="view.leads && level !== 'self'" class="numeric">{{ n(row.leads) }}</td>
          </tr></tbody>
        </table></div>
        <p v-else class="empty">No campaigns in your scope yet.</p>
        <button v-if="view.campaigns.length > 8" class="link-button analytics-more" type="button" @click="allCampaigns = !allCampaigns">{{ allCampaigns ? 'Show the top 8' : `Show all ${view.campaigns.length} campaigns` }}</button>
      </section>

      <section v-if="view.people && level === 'quality'" class="block" aria-labelledby="scored-agents">
        <div class="block-head"><h2 id="scored-agents">Agents</h2><span>scored in the period</span></div>
        <div class="table-wrap"><table v-cards class="inbox analytics-table">
          <thead><tr><th scope="col">Agent</th><th scope="col" class="numeric">Scorecards</th><th scope="col" class="numeric">Average score</th></tr></thead>
          <tbody><tr v-for="row in view.people" :key="row.slug">
            <td><span class="analytics-name"><AgentAvatar :name="row.name" size="xs" /><button class="analytics-drill cell-clip" type="button" :title="'Show ' + row.name + ' only'" @click="agent = row.slug">{{ row.name }}</button></span></td>
            <td class="numeric">{{ n(row.scorecards) }}</td>
            <td class="numeric"><span v-if="row.score !== null" class="status" :class="band(row.score)">{{ row.score }}%</span><span v-else class="muted">Not scored</span></td>
          </tr></tbody>
        </table></div>
      </section>

      <div class="analytics-side">
        <section v-if="view.leads" class="block" aria-labelledby="lead-figures">
          <div class="block-head"><h2 id="lead-figures">Leads</h2><span>{{ n(view.leads.created) }} created</span></div>
          <div v-if="view.leads.created" class="mix analytics-mix" role="img" :aria-label="'Leads created by stage now: ' + stages.map((s) => s.label + ' ' + view!.leads!.byStage[s.key]).join(', ')">
            <span v-for="stage in stages.filter((s) => view!.leads!.byStage[s.key])" :key="stage.key" :class="stage.tone" :style="{ flexGrow: view.leads.byStage[stage.key] }"></span>
          </div>
          <ul class="analytics-key">
            <li v-for="stage in stages" :key="stage.key"><span class="analytics-swatch" :class="stage.tone" aria-hidden="true"></span>{{ stage.label }}<strong>{{ n(view.leads.byStage[stage.key]) }}</strong></li>
          </ul>
          <dl class="kpis analytics-mini">
            <div class="kpi"><dt>Reached MQL</dt><dd>{{ n(view.leads.reached.mql) }}</dd></div>
            <div class="kpi"><dt>Reached SQL</dt><dd>{{ n(view.leads.reached.sql) }}</dd></div>
            <div class="kpi"><dt>Won</dt><dd>{{ n(view.leads.reached.won) }}</dd></div>
          </dl>
          <p class="hint">The bar shows leads created in the period by the stage they are at now. The figures count stages reached in the period{{ level === 'self' ? ' and credited to you' : '' }}.</p>
        </section>

        <section v-if="view.quality" class="block" aria-labelledby="quality-figures">
          <div class="block-head"><h2 id="quality-figures">Quality</h2><span>{{ n(view.quality.scorecards) }} {{ view.quality.scorecards === 1 ? 'scorecard' : 'scorecards' }}</span></div>
          <template v-if="view.quality.scorecards">
            <p class="analytics-score"><strong>{{ view.quality.score }}%</strong> average score</p>
            <ul class="analytics-criteria">
              <li v-for="key in criteria" :key="key"><span>{{ title(key) }}</span>
                <span class="bar-track" aria-hidden="true"><span :class="band((view.quality.criteria[key] ?? 0) * 20)" :style="{ width: (view.quality.criteria[key] ?? 0) * 20 + '%' }"></span></span>
                <strong>{{ view.quality.criteria[key]?.toFixed(1) ?? '–' }}</strong></li>
            </ul>
            <ul class="analytics-key">
              <li><span class="analytics-swatch is-closed" aria-hidden="true"></span>85% and up<strong>{{ view.quality.bands.high }}</strong></li>
              <li><span class="analytics-swatch is-pending" aria-hidden="true"></span>70–84%<strong>{{ view.quality.bands.middle }}</strong></li>
              <li><span class="analytics-swatch is-open" aria-hidden="true"></span>Under 70%<strong>{{ view.quality.bands.low }}</strong></li>
            </ul>
          </template>
          <p v-else class="empty">No scorecards in this period.</p>
        </section>
      </div>
    </div>

    <section v-if="view.people && level !== 'quality'" class="block" aria-labelledby="agent-figures">
      <div class="block-head"><h2 id="agent-figures">Agents</h2><span>{{ level === 'team' ? 'who report to you or staff your campaigns' : 'in the workspace' }}</span></div>
      <div v-if="view.people.length" class="table-wrap"><table v-cards class="inbox analytics-table">
        <thead><tr><th scope="col">Agent</th><th v-if="view.calls" scope="col" class="numeric">Calls answered</th><th v-if="view.calls" scope="col" class="numeric hide-sm">Average talk</th>
          <th v-if="view.quality" scope="col" class="numeric">Quality score</th><th v-if="view.leads" scope="col" class="numeric hide-sm">Leads won</th></tr></thead>
        <tbody><tr v-for="row in view.people" :key="row.slug">
          <td><span class="analytics-name"><AgentAvatar :name="row.name" size="xs" /><button class="analytics-drill cell-clip" type="button" :title="'Show ' + row.name + ' only'" @click="agent = row.slug">{{ row.name }}</button></span></td>
          <td v-if="view.calls" class="numeric">{{ n(row.handled) }}</td>
          <td v-if="view.calls" class="numeric hide-sm">{{ clock(row.averageTalk) }}</td>
          <td v-if="view.quality" class="numeric"><template v-if="row.score !== null">{{ row.score }}% <span class="muted">· {{ row.scorecards }}</span></template><span v-else class="muted">Not scored</span></td>
          <td v-if="view.leads" class="numeric hide-sm">{{ n(row.won) }}</td>
        </tr></tbody>
      </table></div>
      <p v-else class="empty">No agents in your scope yet.</p>
    </section>

    <section v-if="view.conversations && view.calls" class="block" aria-labelledby="conversations-now">
      <div class="block-head"><h2 id="conversations-now">Conversations now</h2><span>{{ n(view.conversations.open + view.conversations.pending + view.conversations.closed) }} in the inbox, as they stand</span></div>
      <div class="analytics-conversations">
        <div>
          <div v-if="view.conversations.open + view.conversations.pending + view.conversations.closed" class="mix" aria-hidden="true">
            <span v-for="key in (['open', 'pending', 'closed'] as const)" v-show="view.conversations[key]" :key="key" :class="'seg-' + key" :style="{ flexGrow: view.conversations[key] }"></span>
          </div>
          <ul class="analytics-key">
            <li v-for="key in (['open', 'pending', 'closed'] as const)" :key="key"><span class="analytics-swatch" :class="'seg-' + key" aria-hidden="true"></span>{{ title(key) }}<strong>{{ view.conversations[key] }}</strong></li>
          </ul>
        </div>
        <ul v-if="view.conversations.queues.length" class="analytics-queues">
          <li v-for="queue in view.conversations.queues" :key="queue.name"><span>{{ queue.name }}</span><strong>{{ queue.count }}</strong></li>
        </ul>
      </div>
    </section>
    <section v-else-if="view.conversations && view.conversations.queues.length" class="block" aria-labelledby="conversation-queues">
      <div class="block-head"><h2 id="conversation-queues">Conversations by queue</h2><span>{{ view.conversations.queues.length }} {{ view.conversations.queues.length === 1 ? 'queue' : 'queues' }}</span></div>
      <div class="table-wrap"><table v-cards class="inbox analytics-table">
        <thead><tr><th scope="col">Queue</th><th scope="col" class="numeric">Conversations</th><th scope="col" class="numeric">Share</th></tr></thead>
        <tbody><tr v-for="queue in view.conversations.queues" :key="queue.name"><td>{{ queue.name }}</td><td class="numeric">{{ queue.count }}</td><td class="numeric">{{ pct(queue.count, queueTotal) }}%</td></tr></tbody>
      </table></div>
    </section>

    <p v-if="filtered && !emptyTeam && view.calls && !view.calls.totals.calls" class="empty">No calls in this period and filter. <button class="link-button" type="button" @click="reset">Show the last 7 days</button></p>
  </div>
</template>
