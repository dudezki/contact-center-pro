<script setup lang="ts">
// The CRM's Companies list at /workspaces/:workspace/companies (docs/24-companies.md). Anyone with CRM access reads
// it; admins and managers (the server's crm_manage, sent as canManage) add companies here, and edit them on the
// company's own page (web/CompanyPage.vue). Two views share the page, each with its own address:
//   Companies        each company with its web pages, details and how well it fits an ideal customer profile;
//   Ideal customers  (?view=ideal-customers) the workspace's own profiles (web/IdealCustomers.vue).
// "Fit for" picks what the list is scored against: a workspace profile, or a live campaign's profile (that campaign
// client's customers). The server scores; the page only shows and filters. Adding opens the shared drawer (QuickView).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import CompanyLinks from './CompanyLinks.vue';
import Icon from './Icon.vue';
import IdealCustomers from './IdealCustomers.vue';
import QuickView from './QuickView.vue';
import TablePager from './TablePager.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type CompanyList, type FitBand } from './api';
import { initials, tone } from './chat';
import { bandLabel, factorText, sizeText, targetLabel } from './fit';
import { toast } from './toasts';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();

type View = 'companies' | 'ideal-customers';
const readView = (): View => new URLSearchParams(location.search).get('view') === 'ideal-customers' ? 'ideal-customers' : 'companies';
const view = ref<View>(readView());
const data = ref<CompanyList>();
const problem = ref('');
const loading = ref(false);
const search = ref('');
const industry = ref('');
const band = ref<FitBand | ''>('');
const fitFor = ref('');
const page = ref(1);
const pageSize = 25;
const creating = ref(false);
const busy = ref(false);
const formProblem = ref('');
const sizeOptions: SelectOption[] = [{ value: '', label: 'Not set' },
  ...['1-10', '11-50', '51-200', '201-1000', '1001+'].map((value) => ({ value, label: sizeText(value) }))];
const blank = () => ({ name: '', industry: '', companySize: '', website: '', location: '' });
const form = ref(blank());
let controller = new AbortController();

const base = () => `/api/tenants/${props.tenant}`;
const pageUrl = (slug = '') => `/workspaces/${props.tenant}/companies${slug ? '/' + slug : ''}`;
const viewUrl = (next: View) => pageUrl() + (next === 'ideal-customers' ? '?view=ideal-customers' : '');
const shortSite = (value: string | null) => value?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') ?? '';
const enriched = (value: string | null) => value ? new Date(value).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';

// Industry filter: every industry a company here holds, most used first.
const industryOptions = computed<SelectOption[]>(() => {
  const counts = new Map<string, number>();
  for (const item of data.value?.companies ?? []) if (item.industry) counts.set(item.industry, (counts.get(item.industry) ?? 0) + 1);
  return [{ value: '', label: 'Any' }, ...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, label: value, detail: String(count) }))];
});
const target = computed(() => data.value?.fitTargets.find((item) => item.key === data.value?.fitFor) ?? null);
const fitOptions = computed<SelectOption[]>(() => (data.value?.fitTargets ?? []).map((item) => ({ value: item.key, label: targetLabel(item),
  detail: item.kind === 'campaign' ? 'Campaign' : 'Workspace', icon: item.kind === 'campaign' ? 'campaigns' : 'target' })));
const bands = computed(() => {
  const counts: Record<FitBand, number> = { strong: 0, partial: 0, off: 0, unknown: 0 };
  for (const item of data.value?.companies ?? []) if (item.fit) counts[item.fit.band]++;
  return (['strong', 'partial', 'off', 'unknown'] as FitBand[]).map((key) => ({ key, label: bandLabel[key], count: counts[key] }));
});
const shown = computed(() => {
  const query = search.value.trim().toLowerCase();
  return (data.value?.companies ?? []).filter((item) => (!industry.value || item.industry === industry.value)
    && (!band.value || item.fit?.band === band.value)
    && (!query || [item.name, item.industry, item.location, item.website].some((value) => value?.toLowerCase().includes(query))));
});
const paged = computed(() => shown.value.slice((page.value - 1) * pageSize, page.value * pageSize));
watch([search, industry, band], () => { page.value = 1; });
const totals = computed(() => ({
  contacts: (data.value?.companies ?? []).reduce((sum, item) => sum + item.contacts, 0),
  leads: (data.value?.companies ?? []).filter((item) => item.openLeads).length
}));
const industryChoices = computed<SelectOption[]>(() => [{ value: '', label: 'Not set' }, ...(data.value?.industries ?? []).map((name) => ({ value: name, label: name }))]);
// What a fit pill says when a reader hovers or a screen reader reaches it: the factors behind the score.
const fitDetail = (item: CompanyList['companies'][number]) => item.fit ? item.fit.factors.map((factor) =>
  `${factor.status === 'match' ? '✓' : factor.status === 'miss' ? '✗' : '?'} ${factorText(factor)}`).join('\n') : '';

async function load() {
  controller.abort(); controller = new AbortController();
  const signal = controller.signal;
  loading.value = true;
  try {
    const query = fitFor.value ? `?fit=${encodeURIComponent(fitFor.value)}` : '';
    const next = await api<CompanyList>(`${base()}/companies${query}`, 'GET', {}, signal);
    if (signal.aborted) return;
    data.value = next;
    fitFor.value = next.fitFor ?? '';
    problem.value = '';
  } catch (reason) {
    if (signal.aborted) return;
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  } finally { if (!signal.aborted) loading.value = false; }
}
function pickFit(value: string) {
  if (value === fitFor.value) return;
  fitFor.value = value; band.value = '';
  void load();
}

function show(next: View) {
  if (next === view.value) return;
  history.pushState(history.state, '', viewUrl(next));
  view.value = next;
  // Profiles may have changed in the other view, so the list's fit is read again.
  if (next === 'companies') void load();
}
const onPop = () => { view.value = readView(); };

function openCreate() { form.value = blank(); formProblem.value = ''; creating.value = true; }
async function create() {
  if (busy.value) return;
  busy.value = true; formProblem.value = '';
  try {
    const body = Object.fromEntries(Object.entries(form.value).map(([key, value]) => [key, value.trim() || null]));
    const created = await api<{ id: string; slug: string; name: string }>(`${base()}/companies`, 'POST', body);
    creating.value = false;
    toast.success(`${created.name} added to companies.`);
    emit('navigate', pageUrl(created.slug));
  } catch (reason) {
    formProblem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Nothing was saved.';
  } finally { busy.value = false; }
}

onMounted(() => { addEventListener('popstate', onPop); void load(); });
watch(() => props.tenant, () => {
  controller.abort();
  data.value = undefined; problem.value = ''; search.value = ''; industry.value = ''; band.value = ''; fitFor.value = ''; creating.value = false;
  view.value = readView();
  void load();
});
onBeforeUnmount(() => { controller.abort(); removeEventListener('popstate', onPop); });
</script>

<template>
  <div class="page-head">
    <div>
      <h1>Companies</h1>
      <p class="subtitle">{{ view === 'ideal-customers' ? 'Who this workspace wants as customers, and how to talk to them.'
        : data ? `${data.companies.length} companies · ${totals.contacts} linked contacts · ${totals.leads} with open leads` : 'The organisations your contacts work for.' }}</p>
    </div>
    <div v-if="data?.canManage && view === 'companies'" class="actions"><button class="primary" type="button" @click="openCreate">New company</button></div>
  </div>
  <nav class="filters" aria-label="Companies views">
    <a class="filter" :href="viewUrl('companies')" :aria-current="view === 'companies' ? 'page' : undefined" @click.prevent="show('companies')">Companies</a>
    <a class="filter" :href="viewUrl('ideal-customers')" :aria-current="view === 'ideal-customers' ? 'page' : undefined" @click.prevent="show('ideal-customers')">Ideal customers</a>
  </nav>

  <IdealCustomers v-if="view === 'ideal-customers'" :tenant="tenant" :industries="data?.industries ?? []" @changed="load" />
  <template v-else>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!data && !problem" class="skeleton" role="status"><span class="sr-only">Loading companies…</span><i></i><i></i><i></i></div>
    <template v-if="data">
      <div class="list-head bleed">
        <div class="list-tabs" role="group" :aria-label="target ? `Fit for ${targetLabel(target)}` : 'Companies'" :aria-busy="loading">
          <button type="button" class="list-tab" :aria-pressed="!band" @click="band = ''">All companies<span class="list-tab-count">{{ data.companies.length }}</span></button>
          <template v-if="target"><button v-for="item in bands" :key="item.key" type="button" class="list-tab" :aria-pressed="band === item.key" @click="band = item.key">
            <i class="fit-dot" :class="'band-' + item.key" aria-hidden="true"></i>{{ item.label }}<span class="list-tab-count">{{ item.count }}</span></button></template>
        </div>
        <label class="list-search"><span class="sr-only">Search companies</span><Icon name="view" /><input v-model="search" type="search" placeholder="Search name, industry or place"></label>
      </div>
      <div class="list-bar bleed">
        <span v-if="fitOptions.length" class="text-filter"><span class="text-filter-label">Fit for</span><UiSelect :model-value="fitFor" variant="chip" label="Fit for" :options="fitOptions" @update:model-value="pickFit" /></span>
        <span class="text-filter"><span class="text-filter-label">Industry</span><UiSelect v-model="industry" variant="chip" label="Industry" :options="industryOptions" /></span>
        <span v-if="!target && data.canManage" class="list-bar-hint muted"><Icon name="target" /> Describe your ideal customers to see which companies fit.
          <a :href="viewUrl('ideal-customers')" @click.prevent="show('ideal-customers')">Add a profile</a></span>
      </div>
      <div v-if="shown.length" class="table-wrap bleed"><table v-cards class="inbox company-table" aria-label="Companies">
        <thead><tr><th scope="col">Company</th><th v-if="target" scope="col">Fit</th><th scope="col" class="hide-sm">Industry</th><th scope="col" class="numeric">Contacts</th><th scope="col" class="numeric hide-sm">Open leads</th><th scope="col" class="hide-sm hide-md">Enriched</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
        <tbody><tr v-for="item in paged" :key="item.id">
          <td><span class="person-cell company-cell"><img v-if="item.photo" class="avatar row-avatar company-logo" :src="item.photo" alt=""><span v-else class="avatar row-avatar company-logo" :class="'tone-' + tone(item.name)" aria-hidden="true">{{ initials(item.name) }}</span>
            <span class="person-cell-text"><a class="subject company-name" :href="pageUrl(item.slug)" @click.prevent="emit('navigate', pageUrl(item.slug))">{{ item.name }}</a>
              <a v-if="item.website" class="company-site" :href="item.website" target="_blank" rel="noopener noreferrer" :aria-label="`${shortSite(item.website)} (opens in a new tab)`">{{ shortSite(item.website) }}</a>
              <span v-else class="meta">No website</span></span>
            <CompanyLinks :company="item" :name="item.name" /></span></td>
          <td v-if="target"><span v-if="item.fit" class="fit-pill" :class="'band-' + item.fit.band" :data-tip="fitDetail(item)" tabindex="0"
              :aria-label="`${bandLabel[item.fit.band]}${item.fit.score !== null ? ', ' + item.fit.score + ' of 100' : ''}. ${fitDetail(item).replace(/\n/g, '. ')}`">
            <b v-if="item.fit.score !== null">{{ item.fit.score }}</b>{{ bandLabel[item.fit.band] }}</span></td>
          <td class="hide-sm"><span class="company-facts"><span>{{ item.industry ?? '–' }}</span>
            <span v-if="item.companySize || item.location" class="meta"><span v-if="item.companySize">{{ sizeText(item.companySize) }}</span><span v-if="item.location">{{ item.location }}</span></span></span></td>
          <td class="numeric">{{ item.contacts }}</td>
          <td class="numeric hide-sm">{{ item.openLeads || '–' }}</td>
          <td class="hide-sm hide-md muted nowrap">{{ enriched(item.enrichedAt) || '–' }}</td>
          <td class="view-col"><a class="view-button" :href="pageUrl(item.slug)" :aria-label="'Open company ' + item.name" data-tip="Open company" @click.prevent="emit('navigate', pageUrl(item.slug))"><Icon name="view" /></a></td>
        </tr></tbody>
      </table></div>
      <TablePager v-if="shown.length" v-model:page="page" :total="shown.length" :page-size="pageSize" label="Company pages" class="bleed" />
      <p v-else class="empty">{{ data.companies.length ? 'No companies match.' : 'No companies yet. A contact’s company becomes one when it is set.' }}</p>
    </template>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="creating" class="panel-layer">
        <QuickView title="New company" :problem="formProblem" @close="creating = false">
          <form id="company-create-form" class="side-form create-form" @submit.prevent="create">
            <div class="form-grid">
              <label>Company name<span class="field-icon"><Icon name="companies" /><input v-model="form.name" required maxlength="120" autocomplete="off" placeholder="Northwind Traders"></span></label>
              <label>Industry <span class="hint">optional</span><UiSelect v-model="form.industry" label="Industry" :options="industryChoices" /></label>
              <label>Size <span class="hint">optional</span><UiSelect v-model="form.companySize" label="Company size" :options="sizeOptions" /></label>
              <label>Website <span class="hint">optional</span><span class="field-icon"><Icon name="globe" /><input v-model="form.website" type="url" maxlength="200" placeholder="https://example.com"></span></label>
              <label>Location <span class="hint">optional</span><input v-model="form.location" maxlength="120" placeholder="Austin, TX"></label>
            </div>
          </form>
          <template #footer>
            <button class="ghost" type="button" @click="creating = false">Cancel</button>
            <button class="primary" type="submit" form="company-create-form" :disabled="busy">{{ busy ? 'Adding…' : 'Add company' }}</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
