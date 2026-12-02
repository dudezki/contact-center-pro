<script setup lang="ts">
// Finance pages (docs/19-finance-incentives.md): Agent points (qualifying points per human agent for a period, split
// into every-call, inbound and outbound tracks, with the period's lead funnel and CSAT, and generating incentive
// quotes from them), Incentive quotes (the list; a quote opens in a right-side drawer at /quotes/inc-1001) and Point
// rules (points per metric, money per point, the qualifying threshold and the incentive tiers).
// The server derives every figure and enforces who may change what (server/finance.ts).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';

type Track = 'all' | 'inbound' | 'outbound';
type Metric = { key: string; track: Track; label: string; unit: string; points: number; help: string };
type Rule = { metric: string; points: number; active: boolean };
type Tier = { name: string; minPoints: number; multiplier: number };
type Rules = { canManage: boolean; metrics: Metric[]; currency: string; amountPerPoint: number; minPoints: number; tiers: Tier[]; rules: Rule[] };
type Line = { metric: string; count: number; points: number; total: number };
type AgentRow = { id: string; subject: string; slug: string; counts: Record<string, number>; lines: Line[]; totalPoints: number; amount: number;
  qualifies: boolean; tier: Tier | null; multiplier: number; trackPoints: Record<Track, number>; nextTier: (Tier & { needed: number }) | null;
  quote: { id: string; number: number; status: 'draft' | 'approved' } | null };
type Funnel = { mql: number; sql: number; won: number; uncredited: number; csat: { ratings: number; average: number | null; positive: number } };
type PointsView = Rules & { period: { from: string; to: string }; agents: AgentRow[]; funnel: Funnel };
type Quote = { id: string; number: number; agentId: string; agent: string; from: string; to: string; lines: Line[]; totalPoints: number;
  amountPerPoint: number; amount: number; currency: string; tier: string | null; multiplier: number; status: 'draft' | 'approved'; note: string; createdByName: string; createdAt: string;
  updatedAt: string; approvedByName: string | null; approvedAt: string | null };

const props = defineProps<{ tenant: string; page: string; item: string }>();
const emit = defineEmits<{ navigate: [path: string]; drawer: [open: boolean] }>();
const base = `/api/tenants/${props.tenant}/finance`;
const problem = ref('');
const notice = ref('');
const busy = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const pageUrl = (page: string, item = '') => `/workspaces/${props.tenant}/${page}${item ? '/' + item : ''}`;

const formatMoney = (value: number, currency: string) => {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value); } catch { return `${currency} ${value.toFixed(2)}`; }
};
const num = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(2);
const day = (value: string) => new Date(value + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const span = (from: string, to: string) => `${day(from)} – ${day(to)}`;
const stamp = (value: string | null) => value ? new Date(value).toLocaleString() : '';
const code = (number: number) => `INC-${number}`;

// ---- Agent points ----
const points = ref<PointsView>();
const iso = (date: Date) => date.toISOString().slice(0, 10);
const presets = (() => {
  const today = new Date();
  const y = today.getUTCFullYear(), m = today.getUTCMonth();
  return {
    last30: { from: iso(new Date(today.getTime() - 29 * 86_400_000)), to: iso(today) },
    month: { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(today) },
    previous: { from: iso(new Date(Date.UTC(y, m - 1, 1))), to: iso(new Date(Date.UTC(y, m, 0))) }
  };
})();
const preset = ref<'last30' | 'month' | 'previous' | 'custom'>('last30');
const presetOptions: SelectOption[] = [{ value: 'last30', label: 'Last 30 days' }, { value: 'month', label: 'This month' },
  { value: 'previous', label: 'Last month' }, { value: 'custom', label: 'Custom dates' }];
const range = ref({ ...presets.last30 });
watch(preset, (value) => { if (value !== 'custom') { range.value = { ...presets[value] }; void loadPoints(); } });
const label = (metrics: Metric[] | undefined, key: string) => metrics?.find((item) => item.key === key)?.label ?? key;
const tracks: { key: Track; label: string }[] = [{ key: 'all', label: 'Every call' }, { key: 'inbound', label: 'Inbound service' }, { key: 'outbound', label: 'Outbound sales' }];
const trackOf = (metrics: Metric[] | undefined, key: string) => metrics?.find((item) => item.key === key)?.track;
// The tooltip on a track cell: each counted metric of that track, as count × points.
const trackTip = (agent: AgentRow, track: Track) => agent.lines.filter((line) => trackOf(points.value?.metrics, line.metric) === track)
  .map((line) => `${label(points.value?.metrics, line.metric)}: ${line.count} × ${num(line.points)}`).join(' · ') || 'No metrics counted';
const tierTip = (agent: AgentRow) => agent.nextTier ? `${num(agent.nextTier.needed)} more points to ${agent.nextTier.name}` : 'Top tier reached';
const multiplied = (value: number) => value > 1 ? ` × ${num(value)}` : '';
const qualifying = computed(() => (points.value?.agents ?? []).filter((agent) => agent.qualifies && agent.quote?.status !== 'approved'));

async function loadPoints() {
  problem.value = '';
  try { points.value = await api<PointsView>(`${base}/points/${range.value.from}~${range.value.to}`); }
  catch (reason) { problem.value = describe(reason); }
}
async function generate(agent?: AgentRow) {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    const result = await api<{ quotes: { number: number; refreshed: boolean }[] }>(`${base}/quotes`, 'POST',
      agent ? { agentId: agent.id, ...range.value } : { all: true, ...range.value });
    const count = result.quotes.length;
    notice.value = !count ? 'No qualifying agents without an approved quote for this period.'
      : agent ? `${result.quotes[0].refreshed ? 'Refreshed' : 'Created'} draft ${code(result.quotes[0].number)} for ${agent.subject}.`
      : `${count} draft quote${count === 1 ? '' : 's'} ready for review.`;
    await loadPoints();
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

// ---- Incentive quotes ----
const list = ref<{ canManage: boolean; metrics: Metric[]; quotes: Quote[] }>();
const statusFilter = ref<'all' | 'draft' | 'approved'>('all');
const visible = computed(() => (list.value?.quotes ?? []).filter((item) => statusFilter.value === 'all' || item.status === statusFilter.value));
const totals = computed(() => {
  const quotes = list.value?.quotes ?? [];
  const sum = (items: Quote[]) => items.reduce((total, item) => total + item.amount, 0);
  return { draft: sum(quotes.filter((item) => item.status === 'draft')), approved: sum(quotes.filter((item) => item.status === 'approved')),
    currency: quotes[0]?.currency ?? 'USD' };
});
async function loadQuotes() {
  problem.value = '';
  try { list.value = await api(`${base}/quotes`); } catch (reason) { problem.value = describe(reason); }
}

// A quote opens in a drawer; the address follows it so the link can be shared.
const open = ref<Quote>();
const canManageOpen = ref(false);
const note = ref('');
const drawerProblem = ref('');
watch(open, (value, previous) => { if (!!value !== !!previous) emit('drawer', !!value); });
async function openQuote(ref_: string, replace = true) {
  drawerProblem.value = '';
  try {
    const data = await api<{ canManage: boolean; quote: Quote }>(`${base}/quotes/${ref_}`);
    open.value = data.quote; canManageOpen.value = data.canManage; note.value = data.quote.note;
    if (replace) history.replaceState(history.state, '', pageUrl('quotes', 'inc-' + data.quote.number));
  } catch (reason) {
    if (props.page === 'quotes') { problem.value = describe(reason); history.replaceState(history.state, '', pageUrl('quotes')); }
    else problem.value = describe(reason);
  }
}
function closeQuote() {
  open.value = undefined;
  if (props.page === 'quotes') history.replaceState(history.state, '', pageUrl('quotes'));
}
async function saveQuote(approve: boolean) {
  const quote = open.value;
  if (!quote) return;
  busy.value = true; drawerProblem.value = '';
  try {
    const data = await api<{ quote: Quote }>(`${base}/quotes/${quote.id}`, 'PATCH', approve ? { note: note.value, status: 'approved' } : { note: note.value });
    open.value = data.quote;
    notice.value = approve ? `${code(data.quote.number)} approved.` : `${code(data.quote.number)} saved.`;
    if (props.page === 'quotes') await loadQuotes(); else await loadPoints();
  } catch (reason) { drawerProblem.value = describe(reason); } finally { busy.value = false; }
}
async function removeQuote() {
  const quote = open.value;
  if (!quote || !window.confirm(`Delete draft ${code(quote.number)}?`)) return;
  busy.value = true; drawerProblem.value = '';
  try {
    await api(`${base}/quotes/${quote.id}`, 'DELETE');
    notice.value = `${code(quote.number)} deleted.`;
    closeQuote();
    if (props.page === 'quotes') await loadQuotes(); else await loadPoints();
  } catch (reason) { drawerProblem.value = describe(reason); } finally { busy.value = false; }
}
const drawerMetrics = computed(() => props.page === 'quotes' ? list.value?.metrics : points.value?.metrics);

// ---- Point rules ----
const rules = ref<Rules>();
const form = ref({ currency: 'USD', amountPerPoint: 0, minPoints: 0, rules: [] as Rule[], tiers: [] as Tier[] });
const dirty = ref(false);
function resetForm() {
  if (!rules.value) return;
  form.value = { currency: rules.value.currency, amountPerPoint: rules.value.amountPerPoint, minPoints: rules.value.minPoints,
    rules: rules.value.rules.map((rule) => ({ ...rule })), tiers: rules.value.tiers.map((tier) => ({ ...tier })) };
  dirty.value = false;
}
const rulesOf = (track: Track) => form.value.rules.filter((rule) => trackOf(rules.value?.metrics, rule.metric) === track);
const help = (key: string) => rules.value?.metrics.find((item) => item.key === key)?.help ?? '';
function addTier() {
  const last = form.value.tiers[form.value.tiers.length - 1];
  form.value.tiers.push({ name: '', minPoints: (last?.minPoints ?? form.value.minPoints) + 50, multiplier: last?.multiplier ?? 1 });
  dirty.value = true;
}
function removeTier(index: number) { form.value.tiers.splice(index, 1); dirty.value = true; }
async function loadRules() {
  problem.value = '';
  try { rules.value = await api<Rules>(`${base}/rules`); resetForm(); } catch (reason) { problem.value = describe(reason); }
}
async function saveRules() {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    rules.value = await api<Rules>(`${base}/rules`, 'PUT', { ...form.value, currency: form.value.currency.toUpperCase(),
      amountPerPoint: Number(form.value.amountPerPoint), minPoints: Number(form.value.minPoints),
      rules: form.value.rules.map((rule) => ({ ...rule, points: Number(rule.points) })),
      tiers: form.value.tiers.map((tier) => ({ name: tier.name.trim(), minPoints: Number(tier.minPoints), multiplier: Number(tier.multiplier) })) });
    resetForm();
    notice.value = 'Point rules saved. New and refreshed draft quotes use them; approved quotes keep theirs.';
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

onMounted(async () => {
  if (props.page === 'points') await loadPoints();
  if (props.page === 'quotes') { await loadQuotes(); if (props.item) await openQuote(props.item, false); }
  if (props.page === 'rules') await loadRules();
});
onBeforeUnmount(() => { if (open.value) emit('drawer', false); });
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
  <p v-if="notice" class="notice" role="status">{{ notice }}</p>

  <template v-if="page === 'points'">
    <div class="finance-bar">
      <UiSelect v-model="preset" label="Period" :options="presetOptions" />
      <form v-if="preset === 'custom'" class="finance-dates" @submit.prevent="loadPoints">
        <label><span class="sr-only">From</span><input v-model="range.from" type="date" required :max="range.to"></label>
        <span aria-hidden="true">–</span>
        <label><span class="sr-only">To</span><input v-model="range.to" type="date" required :min="range.from"></label>
        <button class="ghost small">Apply</button>
      </form>
      <span v-if="points" class="hint">{{ span(points.period.from, points.period.to) }} · qualifies at {{ points.minPoints }} points ·
        {{ formatMoney(points.amountPerPoint, points.currency) }} a point</span>
      <span class="foot-spacer"></span>
      <button v-if="points?.canManage" class="primary" type="button" :disabled="busy || !qualifying.length" @click="generate()">
        Generate quotes{{ qualifying.length ? ` (${qualifying.length})` : '' }}</button>
    </div>
    <div v-if="!points && !problem" class="skeleton" role="status"><span class="sr-only">Loading points…</span><i></i><i></i></div>
    <dl v-if="points" class="kpis finance-funnel" aria-label="Lead funnel and customer ratings for the period">
      <div class="kpi"><dt>Marketing qualified</dt><dd>{{ points.funnel.mql }}</dd><span class="kpi-note">leads reached MQL</span></div>
      <div class="kpi"><dt>Sales qualified</dt><dd>{{ points.funnel.sql }}</dd><span class="kpi-note">{{ points.funnel.mql ? Math.round(points.funnel.sql / points.funnel.mql * 100) + '% of MQL' : 'leads reached SQL' }}</span></div>
      <div class="kpi"><dt>Won</dt><dd>{{ points.funnel.won }}</dd><span class="kpi-note">{{ points.funnel.uncredited ? points.funnel.uncredited + ' stages with no agent to credit' : 'leads converted' }}</span></div>
      <div class="kpi"><dt>Customer rating</dt><dd>{{ points.funnel.csat.average === null ? '–' : num(points.funnel.csat.average) }}<small v-if="points.funnel.csat.average !== null">/5</small></dd>
        <span class="kpi-note">{{ points.funnel.csat.ratings ? `${points.funnel.csat.positive} of ${points.funnel.csat.ratings} rated 4 or 5` : 'no ratings yet' }}</span></div>
    </dl>
    <div v-if="points" class="table-wrap bleed"><table v-cards class="inbox" aria-label="Agent points">
      <thead><tr><th scope="col">Agent</th>
        <th v-for="track in tracks" :key="track.key" scope="col" class="numeric hide-sm">{{ track.label }}</th>
        <th scope="col" class="numeric">Points</th><th scope="col">Tier</th><th scope="col" class="numeric">Incentive</th><th scope="col">Quote</th>
        <th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>
        <tr v-for="agent in points.agents" :key="agent.id">
          <td><span class="subject">{{ agent.subject }}</span></td>
          <td v-for="track in tracks" :key="track.key" class="numeric mono hide-sm" tabindex="0" :data-tip="trackTip(agent, track.key)">{{ num(agent.trackPoints[track.key]) }}</td>
          <td class="numeric mono"><strong>{{ num(agent.totalPoints) }}</strong></td>
          <td><span v-if="agent.tier" class="status is-ready" tabindex="0" :data-tip="tierTip(agent)">{{ agent.tier.name }}{{ multiplied(agent.multiplier) }}</span>
            <span v-else class="muted" tabindex="0" :data-tip="tierTip(agent)">–</span></td>
          <td class="numeric mono">{{ formatMoney(agent.amount, points.currency) }}</td>
          <td>
            <a v-if="agent.quote" :href="pageUrl('quotes', 'inc-' + agent.quote.number)" class="status" :class="agent.quote.status === 'approved' ? 'is-closed' : 'is-pending'"
              @click.prevent="openQuote(String(agent.quote.number), false)">{{ code(agent.quote.number) }} · {{ agent.quote.status === 'approved' ? 'Approved' : 'Draft' }}</a>
            <span v-else-if="agent.qualifies" class="status is-open">Qualifies</span>
            <span v-else class="status muted-status">Below {{ points.minPoints }}</span>
          </td>
          <td class="view-col">
            <button v-if="points.canManage && agent.quote?.status !== 'approved'" class="view-button" type="button" :disabled="busy"
              :aria-label="(agent.quote ? 'Refresh quote for ' : 'Generate quote for ') + agent.subject" :data-tip="agent.quote ? 'Refresh draft' : 'Generate quote'" @click="generate(agent)"><Icon :name="agent.quote ? 'history' : 'plus'" /></button>
          </td>
        </tr>
        <tr v-if="!points.agents.length"><td :colspan="tracks.length + 6" class="empty">No human agents in this workspace.</td></tr>
      </tbody>
    </table></div>
    <p v-if="points" class="hint section-note">Points come from the platform's own records. Every call: answered calls and closed conversations.
      Inbound service: first-contact resolutions, customer ratings of 4 or 5, and Quality scorecards of 85 or more. Outbound sales: answered
      campaign calls and leads reaching MQL, SQL and Won, credited once each to the agent who last spoke with the person. The tier reached
      multiplies the incentive. AI agents never earn points.</p>
  </template>

  <template v-else-if="page === 'quotes'">
    <div v-if="list" class="finance-bar">
      <div class="filters" role="group" aria-label="Filter by status">
        <button v-for="value in ['all', 'draft', 'approved'] as const" :key="value" class="filter" type="button" :aria-pressed="statusFilter === value" @click="statusFilter = value">
          {{ value === 'all' ? 'All' : value === 'draft' ? 'Drafts' : 'Approved' }}</button>
      </div>
      <span class="hint">{{ formatMoney(totals.draft, totals.currency) }} in drafts · {{ formatMoney(totals.approved, totals.currency) }} approved</span>
      <span class="foot-spacer"></span>
      <a class="text-action" :href="pageUrl('points')" @click.prevent="emit('navigate', pageUrl('points'))">Agent points <Icon name="arrow" /></a>
    </div>
    <div v-if="!list && !problem" class="skeleton" role="status"><span class="sr-only">Loading quotes…</span><i></i><i></i></div>
    <div v-if="list" class="table-wrap bleed"><table v-cards class="inbox" aria-label="Incentive quotes">
      <thead><tr><th scope="col">Quote</th><th scope="col">Agent</th><th scope="col" class="hide-sm">Period</th><th scope="col" class="numeric">Points</th>
        <th scope="col" class="numeric">Amount</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Open</span></th></tr></thead>
      <tbody>
        <tr v-for="quote in visible" :key="quote.id" class="finance-row" @click="openQuote(String(quote.number))">
          <td class="mono"><a :href="pageUrl('quotes', 'inc-' + quote.number)" @click.prevent.stop="openQuote(String(quote.number))">{{ code(quote.number) }}</a></td>
          <td><span class="subject">{{ quote.agent }}</span></td>
          <td class="hide-sm">{{ span(quote.from, quote.to) }}</td>
          <td class="numeric mono">{{ num(quote.totalPoints) }}</td>
          <td class="numeric mono">{{ formatMoney(quote.amount, quote.currency) }}</td>
          <td><span class="status" :class="quote.status === 'approved' ? 'is-closed' : 'is-pending'">{{ quote.status === 'approved' ? 'Approved' : 'Draft' }}</span></td>
          <td class="view-col"><button class="view-button" type="button" :aria-label="'Open ' + code(quote.number)" data-tip="Open quote" @click.stop="openQuote(String(quote.number))"><Icon name="view" /></button></td>
        </tr>
        <tr v-if="!visible.length"><td colspan="7" class="empty">{{ list.quotes.length ? 'No quotes with this status.' : 'No quotes yet. Generate them from Agent points.' }}</td></tr>
      </tbody>
    </table></div>
  </template>

  <template v-else-if="page === 'rules'">
    <div v-if="!rules && !problem" class="skeleton" role="status"><span class="sr-only">Loading rules…</span><i></i><i></i></div>
    <form v-if="rules" class="card finance-rules" @input="dirty = true" @submit.prevent="saveRules">
      <fieldset :disabled="!rules.canManage">
        <h3>Qualifying points</h3>
        <table class="rate-table">
          <thead><tr><th scope="col">Counts</th><th scope="col">Metric</th><th scope="col">Points each</th></tr></thead>
          <tbody v-for="track in tracks" :key="track.key">
            <tr class="rate-group"><th scope="rowgroup" colspan="3">{{ track.label }}</th></tr>
            <tr v-for="rule in rulesOf(track.key)" :key="rule.metric">
              <td><input v-model="rule.active" type="checkbox" :aria-label="'Count ' + label(rules.metrics, rule.metric)" @change="dirty = true"></td>
              <td>{{ label(rules.metrics, rule.metric) }}<span class="meta">{{ help(rule.metric) }}</span></td>
              <td><input v-model.number="rule.points" type="number" min="0" max="1000" step="0.25" class="mono" :aria-label="'Points for ' + label(rules.metrics, rule.metric)"></td>
            </tr>
          </tbody>
        </table>
        <h3>Pricing</h3>
        <div class="pair three">
          <label>Currency<input v-model="form.currency" required maxlength="3" pattern="[A-Za-z]{3}" class="mono" autocomplete="off"></label>
          <label>Amount a point<input v-model.number="form.amountPerPoint" required type="number" min="0" max="10000" step="0.01" class="mono"></label>
          <label>Qualifies at<span class="with-unit"><input v-model.number="form.minPoints" required type="number" min="0" max="100000" step="1"> points</span></label>
        </div>
        <p class="hint">An agent qualifies for an incentive quote once their points for the period reach the threshold. Approved quotes keep the rules they were priced with.</p>
        <h3>Incentive tiers</h3>
        <table class="rate-table tier-table">
          <thead><tr><th scope="col">Tier</th><th scope="col">From points</th><th scope="col">Multiplier</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead>
          <tbody><tr v-for="(tier, index) in form.tiers" :key="index">
            <td><input v-model="tier.name" required maxlength="30" :aria-label="'Name of tier ' + (index + 1)" autocomplete="off"></td>
            <td><input v-model.number="tier.minPoints" required type="number" min="0" max="100000" step="1" class="mono" :aria-label="'Points for tier ' + (index + 1)"></td>
            <td><input v-model.number="tier.multiplier" required type="number" min="1" max="5" step="0.05" class="mono" :aria-label="'Multiplier for tier ' + (index + 1)"></td>
            <td class="view-col"><button v-if="form.tiers.length > 1" class="view-button" type="button" :aria-label="'Remove tier ' + (tier.name || index + 1)" data-tip="Remove tier" @click="removeTier(index)"><Icon name="close" /></button></td>
          </tr></tbody>
        </table>
        <button v-if="form.tiers.length < 5" class="ghost small" type="button" @click="addTier"><Icon name="plus" /> Add tier</button>
        <p class="hint">The highest tier an agent's qualifying points reach multiplies their incentive. List tiers from the lowest; points must rise and multipliers (1 to 5) must not fall.</p>
      </fieldset>
      <div v-if="rules.canManage" class="rate-actions">
        <span class="foot-spacer"></span>
        <button v-if="dirty" class="ghost" type="button" @click="resetForm">Discard</button>
        <button class="primary" :disabled="busy || !dirty">Save rules</button>
      </div>
    </form>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="open" class="panel-layer">
        <QuickView :title="code(open.number) + ' · ' + open.agent" :problem="drawerProblem" @close="closeQuote">
          <template #eyebrow>Incentive quote · <span class="status" :class="open.status === 'approved' ? 'is-closed' : 'is-pending'">{{ open.status === 'approved' ? 'Approved' : 'Draft' }}</span></template>
          <section class="side-section">
          <dl class="facts">
            <div><dt>Period</dt><dd>{{ span(open.from, open.to) }}</dd></div>
            <div><dt>Amount</dt><dd class="mono"><strong>{{ formatMoney(open.amount, open.currency) }}</strong></dd></div>
            <div><dt>Points</dt><dd class="mono">{{ num(open.totalPoints) }} × {{ formatMoney(open.amountPerPoint, open.currency) }}{{ multiplied(open.multiplier) }}</dd></div>
            <div><dt>Tier</dt><dd>{{ open.tier ?? 'None' }}</dd></div>
            <div><dt>Created</dt><dd>{{ open.createdByName }} · {{ stamp(open.createdAt) }}</dd></div>
            <div v-if="open.approvedAt"><dt>Approved</dt><dd>{{ open.approvedByName }} · {{ stamp(open.approvedAt) }}</dd></div>
          </dl>
          <table class="rate-table quote-lines">
            <thead><tr><th scope="col">Metric</th><th scope="col" class="numeric">Count</th><th scope="col" class="numeric">Points each</th><th scope="col" class="numeric">Points</th></tr></thead>
            <tbody>
              <tr v-for="line in open.lines" :key="line.metric"><td>{{ label(drawerMetrics, line.metric) }}</td><td class="numeric mono">{{ line.count }}</td>
                <td class="numeric mono">{{ num(line.points) }}</td><td class="numeric mono">{{ num(line.total) }}</td></tr>
              <tr><th scope="row" colspan="3">Total</th><td class="numeric mono"><strong>{{ num(open.totalPoints) }}</strong></td></tr>
            </tbody>
          </table>
          </section>
          <form id="quote-form" class="side-form" @submit.prevent="saveQuote(false)">
            <label>Note<textarea v-model="note" maxlength="500" rows="3" :disabled="!canManageOpen || open.status === 'approved'"
              placeholder="For example: payroll run or adjustments to explain"></textarea></label>
          </form>
          <template #footer>
            <button v-if="canManageOpen && open.status === 'draft'" class="ghost danger" type="button" :disabled="busy" @click="removeQuote">Delete draft</button>
            <span class="foot-spacer"></span>
            <template v-if="canManageOpen && open.status === 'draft'">
              <button class="ghost" type="submit" form="quote-form" :disabled="busy || note === open.note">Save note</button>
              <button class="primary" type="button" :disabled="busy" @click="saveQuote(true)">Approve</button>
            </template>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
