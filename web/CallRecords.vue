<script setup lang="ts">
// Operations → Call records: the call detail records (CDR) for the workspace, or an agent's own calls
// (server/records.ts). Filters live in the address (?range=&direction=&outcome=) so a filtered view can be shared
// and survives a refresh. Totals cover the whole filtered range; the table loads 100 rows at a time.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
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
const directionOptions = [{ value: '', label: 'All directions' }, { value: 'inbound', label: 'Inbound', icon: 'inbound' }, { value: 'outbound', label: 'Outbound', icon: 'outbound' }];
const outcomeOptions = [{ value: '', label: 'All outcomes' }, { value: 'answered', label: 'Answered' }, { value: 'missed', label: 'Missed' },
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
let request: AbortController | undefined;

const query = (extra: Record<string, string> = {}) => {
  const params = new URLSearchParams({ range: range.value, ...(direction.value ? { direction: direction.value } : {}), ...(outcome.value ? { outcome: outcome.value } : {}), ...extra });
  return params.toString();
};
const exportUrl = computed(() => `/api/tenants/${props.tenant}/call-records/export?${query()}`);
const answeredShare = computed(() => page.value?.totals.calls ? Math.round(page.value.totals.answered / page.value.totals.calls * 100) : null);
const money = (value: number | null) => value === null ? '–' : value.toLocaleString(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 });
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
  <div class="records-page">
    <div class="toolbar records-toolbar">
      <div class="filters" role="group" aria-label="Period">
        <button v-for="item in ranges" :key="item.key" type="button" class="filter" :aria-pressed="range === item.key" @click="range = item.key">{{ item.label }}</button>
      </div>
      <UiSelect v-model="direction" label="Direction" :options="directionOptions" />
      <UiSelect v-model="outcome" label="Outcome" :options="outcomeOptions" />
      <a v-if="page?.canExport" class="ghost button-link records-export" :href="exportUrl" download><Icon name="exports" />Export CSV</a>
    </div>

    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="text-button" type="button" @click="load()">Retry</button></p>

    <dl v-if="page" class="kpis records-kpis">
      <div class="kpi"><dt>{{ page.scope === 'own' ? 'Your calls' : 'Calls' }}</dt><dd>{{ page.totals.calls.toLocaleString() }}</dd><span class="kpi-note">{{ page.totals.missed }} missed · {{ page.totals.abandoned }} abandoned</span></div>
      <div class="kpi"><dt>Answered</dt><dd>{{ answeredShare ?? '–' }}<small v-if="answeredShare !== null">%</small></dd><span class="kpi-note">{{ page.totals.answered.toLocaleString() }} calls</span></div>
      <div class="kpi"><dt>Average wait</dt><dd>{{ clock(page.totals.averageWait) }}</dd><span class="kpi-note">before answer</span></div>
      <div class="kpi"><dt>Average talk</dt><dd>{{ clock(page.totals.averageTalk) }}</dd><span class="kpi-note">{{ Math.round(page.totals.talkSeconds / 60).toLocaleString() }} min in total</span></div>
      <div class="kpi"><dt>Call charges</dt><dd>{{ money(page.totals.charges) }}</dd><span class="kpi-note">dialer and Vapi</span></div>
    </dl>

    <div v-if="rows.length" class="table-wrap bleed">
      <table v-cards class="inbox records-table">
        <thead><tr>
          <th scope="col">Started</th><th scope="col">Direction</th><th scope="col">From → To</th><th scope="col">Agent</th>
          <th scope="col" class="hide-sm">Queue</th><th scope="col">Outcome</th>
          <th scope="col" class="numeric hide-sm">Wait</th><th scope="col" class="numeric">Talk</th><th scope="col" class="numeric hide-sm">Charge</th>
        </tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td><time :datetime="row.startedAt" :title="'Started ' + full(row.startedAt) + (row.answeredAt ? '\nAnswered ' + full(row.answeredAt) : '') + (row.endedAt ? '\nEnded ' + full(row.endedAt) : '')">{{ time(row.startedAt) }}</time>
              <span class="meta"><span class="mono">#{{ row.id.slice(0, 8) }}</span><span>{{ sourceLabels[row.source] }}</span></span></td>
            <td><span class="direction" :class="row.direction"><Icon :name="row.direction" />{{ row.direction === 'inbound' ? 'Inbound' : 'Outbound' }}</span></td>
            <td><span class="records-route mono">{{ row.from }}<span aria-hidden="true"> → </span><span class="sr-only"> to </span>{{ row.to }}</span></td>
            <td><span v-if="row.agent" class="side-agent"><span class="kind" :class="'kind-' + row.agentKind" role="img" :aria-label="row.agentKind === 'ai' ? 'AI agent' : 'Human agent'" :data-tip="row.agentKind === 'ai' ? 'AI agent' : 'Human agent'"><Icon :name="row.agentKind ?? 'human'" /></span>{{ row.agent }}</span><span v-else class="muted">–</span></td>
            <td class="hide-sm"><span class="queue-tag">{{ row.queue }}</span><span v-if="row.campaign" class="meta"><span>{{ row.campaign }}</span></span></td>
            <td><span class="status" :class="'outcome-' + row.outcome">{{ outcomeLabels[row.outcome] }}</span><span v-if="row.endReason" class="meta"><span>{{ row.endReason.replace(/_/g, ' ') }}</span></span></td>
            <td class="numeric mono hide-sm">{{ clock(row.waitSeconds) }}</td>
            <td class="numeric mono">{{ clock(row.talkSeconds) }}</td>
            <td class="numeric mono hide-sm" :title="row.rate !== null ? money(row.rate) + ' per minute · ' + clock(row.billedSeconds) + ' billed' : undefined">{{ money(row.charge) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="page && !loading" class="empty">No calls match these filters.</p>
    <div v-else-if="loading && !rows.length" class="skeleton" role="status"><span class="sr-only">Loading call records…</span><i></i><i></i></div>
    <div v-if="page?.next" class="records-more">
      <button class="ghost" type="button" :disabled="loading" @click="load(true)">{{ loading ? 'Loading…' : 'Show older calls' }}</button>
    </div>
  </div>
</template>
