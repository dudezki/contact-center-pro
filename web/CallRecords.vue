<script setup lang="ts">
// Operations → Call records: the call detail records (CDR) for the workspace, or an agent's own calls
// (server/records.ts). Filters live in the address (?range=&direction=&outcome=) so a filtered view can be shared
// and survives a refresh. Totals cover the whole filtered range; the table loads 100 rows at a time and pages them
// 25 at a time (web/TablePager.vue). The search only narrows the rows already loaded; the export ignores it.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';
import TablePager from './TablePager.vue';
import UiSelect from './UiSelect.vue';
import { api, ApiError } from './api';
import { clock } from './labels';

type Outcome = 'answered' | 'missed' | 'abandoned' | 'live';
type CallRecord = {
  id: string; startedAt: string; answeredAt: string | null; endedAt: string | null;
  direction: 'inbound' | 'outbound'; outcome: Outcome; status: string;
  agentKind: 'human' | 'ai' | null; agent: string | null; queue: string; campaign: string | null;
  customer: string; from: string; to: string; source: 'simulated' | 'dialer' | 'voice' | 'vapi';
  waitSeconds: number | null; talkSeconds: number | null; totalSeconds: number | null;
  billedSeconds: number | null; rate: number | null; charge: number | null; endReason: string | null;
};
type Totals = { calls: number; answered: number; missed: number; abandoned: number; averageWait: number | null; averageTalk: number | null; talkSeconds: number; charges: number };
type Page = { records: CallRecord[]; totals: Totals; next: string | null; scope: 'own' | 'workspace'; canExport: boolean };

const props = defineProps<{ tenant: string }>();
const ranges = [{ key: 'today', label: 'Today' }, { key: '7d', label: '7 days' }, { key: '30d', label: '30 days' }, { key: '90d', label: '90 days' }] as const;
const rangeOptions = ranges.map((item) => ({ value: item.key, label: item.label }));
const directionOptions = [{ value: '', label: 'All directions' }, { value: 'inbound', label: 'Inbound', icon: 'inbound' }, { value: 'outbound', label: 'Outbound', icon: 'outbound' }];
const outcomeOptions = [{ value: '', label: 'All calls' }, { value: 'answered', label: 'Answered' }, { value: 'missed', label: 'Missed' },
  { value: 'abandoned', label: 'Abandoned' }, { value: 'live', label: 'In progress' }];
const outcomeLabels: Record<Outcome, string> = { answered: 'Answered', missed: 'Missed', abandoned: 'Abandoned', live: 'In progress' };
const sourceLabels: Record<CallRecord['source'], string> = { simulated: 'Simulated', dialer: 'Dialer', voice: 'Voice agent', vapi: 'Vapi' };

const read = () => new URLSearchParams(location.search);
const range = ref(ranges.some((item) => item.key === read().get('range')) ? read().get('range')! : '7d');
const direction = ref(['inbound', 'outbound'].includes(read().get('direction') ?? '') ? read().get('direction')! : '');
const outcome = ref(outcomeOptions.some((item) => item.value && item.value === read().get('outcome')) ? read().get('outcome')! : '');
const rows = ref<CallRecord[]>([]);
const page = ref<Omit<Page, 'records'>>();
const loading = ref(false);
const problem = ref('');
const search = ref('');
const pageNumber = ref(1);
const pageSize = 25;
// Tab counts come from the totals of the last load without an outcome filter for the same period and direction,
// because the server's totals follow the outcome filter too. Until there is one, only the chosen tab shows a count.
const baseTotals = ref<{ key: string; totals: Totals }>();
const baseKey = () => `${range.value}|${direction.value}`;
let request: AbortController | undefined;

const query = (extra: Record<string, string> = {}) => {
  const params = new URLSearchParams({ range: range.value, ...(direction.value ? { direction: direction.value } : {}), ...(outcome.value ? { outcome: outcome.value } : {}), ...extra });
  return params.toString();
};
const exportUrl = computed(() => `/api/tenants/${props.tenant}/call-records/export?${query()}`);
const answeredShare = computed(() => page.value?.totals.calls ? Math.round(page.value.totals.answered / page.value.totals.calls * 100) : null);
const money = (value: number | null) => value === null ? '–' : value.toLocaleString(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const tabCount = (key: string) => {
  const base = baseTotals.value?.key === baseKey() ? baseTotals.value.totals : undefined;
  if (base) {
    const known: Record<string, number> = { '': base.calls, answered: base.answered, missed: base.missed, abandoned: base.abandoned };
    return known[key] ?? Math.max(0, base.calls - base.answered - base.missed - base.abandoned);
  }
  return key === outcome.value && page.value ? page.value.totals.calls : null;
};
const shown = computed(() => {
  const words = search.value.trim().toLowerCase();
  if (!words) return rows.value;
  return rows.value.filter((row) => [row.agent, row.from, row.to, row.queue, row.campaign, row.customer, row.id.slice(0, 8)]
    .some((value) => value?.toLowerCase().includes(words)));
});
const paged = computed(() => shown.value.slice((pageNumber.value - 1) * pageSize, pageNumber.value * pageSize));
const filtered = computed(() => range.value !== '7d' || !!direction.value);
watch(search, () => { pageNumber.value = 1; });
const time = (value: string) => new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const full = (value: string | null) => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }) : '–';

async function load(more = false) {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  problem.value = '';
  try {
    const cursor: Record<string, string> = more && page.value?.next ? { before: page.value.next } : {};
    const data = await api<Page>(`/api/tenants/${props.tenant}/call-records?${query(cursor)}`, 'GET', {}, controller.signal);
    if (controller.signal.aborted) return;
    const { records, ...rest } = data;
    rows.value = more ? [...rows.value, ...records] : records;
    page.value = rest;
    if (!more) pageNumber.value = 1;
    if (!outcome.value) baseTotals.value = { key: baseKey(), totals: rest.totals };
  } catch (reason) {
    if (controller.signal.aborted) return;
    problem.value = reason instanceof ApiError ? reason.message : 'Call records could not be loaded.';
  } finally {
    if (request === controller) loading.value = false;
  }
}

// Keep the filters in the address without adding a history entry for each change.
watch([range, direction, outcome], () => {
  history.replaceState(history.state, '', `${location.pathname}?${query()}`);
  void load();
});
onMounted(() => load());
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <!-- A fragment, so each block is a direct child of the page: the list header, bar and table run edge to edge
       (.bleed) while the KPIs keep the page gutter. -->
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="text-button" type="button" @click="load()">Retry</button></p>

  <dl v-if="page" class="kpis records-kpis">
    <div class="kpi"><dt>{{ page.scope === 'own' ? 'Your calls' : 'Calls' }}</dt><dd>{{ page.totals.calls.toLocaleString() }}</dd><span class="kpi-note">{{ page.totals.missed }} missed · {{ page.totals.abandoned }} abandoned</span></div>
    <div class="kpi"><dt>Answered</dt><dd>{{ answeredShare ?? '–' }}<small v-if="answeredShare !== null">%</small></dd><span class="kpi-note">{{ page.totals.answered.toLocaleString() }} calls</span></div>
    <div class="kpi"><dt>Average wait</dt><dd>{{ clock(page.totals.averageWait) }}</dd><span class="kpi-note">before answer</span></div>
    <div class="kpi"><dt>Average talk</dt><dd>{{ clock(page.totals.averageTalk) }}</dd><span class="kpi-note">{{ Math.round(page.totals.talkSeconds / 60).toLocaleString() }} min in total</span></div>
    <div class="kpi"><dt>Call charges</dt><dd>{{ money(page.totals.charges) }}</dd><span class="kpi-note">dialer and Vapi</span></div>
  </dl>

  <div class="list-head bleed section-gap">
    <div class="list-tabs" role="group" aria-label="Outcome">
      <button v-for="item in outcomeOptions" :key="item.value" type="button" class="list-tab" :aria-pressed="outcome === item.value" @click="outcome = item.value">
        {{ item.label }}<span v-if="tabCount(item.value) !== null" class="list-tab-count">{{ tabCount(item.value)!.toLocaleString() }}</span></button>
    </div>
    <label class="list-search"><span class="sr-only">Search loaded calls</span><Icon name="view" />
      <input v-model="search" type="search" placeholder="Search agent, number or queue"></label>
  </div>
  <div class="list-bar bleed">
    <span class="text-filter"><span class="text-filter-label">Period</span><UiSelect v-model="range" variant="chip" label="Period" :options="rangeOptions" /></span>
    <span class="text-filter"><span class="text-filter-label">Direction</span><UiSelect v-model="direction" variant="chip" label="Direction" :options="directionOptions" /></span>
    <button v-if="filtered" class="bulk-action" type="button" @click="range = '7d'; direction = ''"><Icon name="close" />Reset</button>
    <a v-if="page?.canExport" class="bulk-action push records-export" :href="exportUrl" download title="Every call in this period and filter, without the search"><Icon name="exports" />Export CSV</a>
  </div>

  <div v-if="shown.length" class="table-wrap bleed">
    <table v-cards class="inbox records-table">
      <thead><tr>
        <th scope="col">Started</th><th scope="col">Direction</th><th scope="col">From → To</th><th scope="col">Agent</th>
        <th scope="col" class="hide-sm">Queue</th><th scope="col">Outcome</th>
        <th scope="col" class="numeric hide-sm hide-md">Wait</th><th scope="col" class="numeric">Talk</th><th scope="col" class="numeric hide-sm hide-md">Charge</th>
      </tr></thead>
      <tbody>
        <tr v-for="row in paged" :key="row.id">
          <td><time class="subject" :datetime="row.startedAt" :title="'Started ' + full(row.startedAt) + (row.answeredAt ? '\nAnswered ' + full(row.answeredAt) : '') + (row.endedAt ? '\nEnded ' + full(row.endedAt) : '')">{{ time(row.startedAt) }}</time>
            <span class="meta"><span class="mono">#{{ row.id.slice(0, 8) }}</span><span>{{ sourceLabels[row.source] }}</span></span></td>
          <td><span class="direction" :class="row.direction"><Icon :name="row.direction" />{{ row.direction === 'inbound' ? 'Inbound' : 'Outbound' }}</span></td>
          <td class="records-route-cell"><span class="records-route mono" :title="row.from + ' → ' + row.to">{{ row.from }}<span aria-hidden="true"> → </span><span class="sr-only"> to </span>{{ row.to }}</span></td>
          <td><span v-if="row.agent" class="side-agent">
              <span v-if="row.agentKind === 'ai'" class="kind kind-ai" role="img" aria-label="AI agent" data-tip="AI agent"><Icon name="ai" /></span>
              <AgentAvatar v-else :name="row.agent" size="xs" />
              <span class="cell-clip" :title="row.agent">{{ row.agent }}</span></span><span v-else class="muted">–</span></td>
          <td class="hide-sm records-queue-cell"><span class="queue-tag" :title="row.queue">{{ row.queue }}</span><span v-if="row.campaign" class="meta"><span class="cell-clip" :title="row.campaign">{{ row.campaign }}</span></span></td>
          <td><span class="status soft-status" :class="'outcome-' + row.outcome">{{ outcomeLabels[row.outcome] }}</span><span v-if="row.endReason" class="meta"><span>{{ row.endReason.replace(/_/g, ' ') }}</span></span></td>
          <td class="numeric mono hide-sm hide-md">{{ clock(row.waitSeconds) }}</td>
          <td class="numeric mono">{{ clock(row.talkSeconds) }}</td>
          <td class="numeric mono hide-sm hide-md" :title="row.rate !== null ? money(row.rate) + ' per minute · ' + clock(row.billedSeconds) + ' billed' : undefined">{{ money(row.charge) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <p v-else-if="rows.length" class="empty">No loaded calls match “{{ search.trim() }}”. <button class="link-button" type="button" @click="search = ''">Clear search</button></p>
  <p v-else-if="page && !loading" class="empty">No calls match these filters.<template v-if="filtered || outcome"> <button class="link-button" type="button" @click="range = '7d'; direction = ''; outcome = ''">Show the last 7 days</button></template></p>
  <div v-else-if="loading && !rows.length" class="skeleton" role="status"><span class="sr-only">Loading call records…</span><i></i><i></i></div>
  <TablePager v-model:page="pageNumber" :total="shown.length" :page-size="pageSize" label="Call record pages" class="bleed" />
  <div v-if="page?.next" class="records-more">
    <span class="hint">{{ rows.length.toLocaleString() }} of {{ page.totals.calls.toLocaleString() }} calls loaded</span>
    <button class="ghost" type="button" :disabled="loading" @click="load(true)">{{ loading ? 'Loading…' : 'Show older calls' }}</button>
  </div>
</template>
