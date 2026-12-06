<script setup lang="ts">
// The CRM's Companies list at /workspaces/:workspace/companies (docs/24-companies.md). Anyone with CRM access reads
// it; admins and managers (the server's crm_manage, sent as canManage) add companies here, and edit them on the
// company's own page (web/CompanyPage.vue). The list follows the Contacts list: a header with an industry filter and a
// search box, then the table. Adding opens the shared drawer (QuickView), never a form above the list.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import TablePager from './TablePager.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type CompanyList } from './api';
import { initials, tone } from './chat';
import { toast } from './toasts';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();

const data = ref<CompanyList>();
const problem = ref('');
const search = ref('');
const industry = ref('');
const page = ref(1);
const pageSize = 25;
const creating = ref(false);
const busy = ref(false);
const formProblem = ref('');
const sizeOptions: SelectOption[] = [{ value: '', label: 'Not set' },
  ...['1-10', '11-50', '51-200', '201-1000', '1001+'].map((value) => ({ value, label: `${value} employees` }))];
const blank = () => ({ name: '', industry: '', companySize: '', website: '', location: '' });
const form = ref(blank());
let controller = new AbortController();

const base = () => `/api/tenants/${props.tenant}`;
const pageUrl = (slug = '') => `/workspaces/${props.tenant}/companies${slug ? '/' + slug : ''}`;
const shortSite = (value: string | null) => value?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') ?? '';

// Industry filter: every industry a company here holds, most used first.
const industryOptions = computed<SelectOption[]>(() => {
  const counts = new Map<string, number>();
  for (const item of data.value?.companies ?? []) if (item.industry) counts.set(item.industry, (counts.get(item.industry) ?? 0) + 1);
  return [{ value: '', label: 'Any' }, ...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, label: value, detail: String(count) }))];
});
const shown = computed(() => {
  const query = search.value.trim().toLowerCase();
  return (data.value?.companies ?? []).filter((item) => (!industry.value || item.industry === industry.value)
    && (!query || [item.name, item.industry, item.location, item.website].some((value) => value?.toLowerCase().includes(query))));
});
const paged = computed(() => shown.value.slice((page.value - 1) * pageSize, page.value * pageSize));
watch([search, industry], () => { page.value = 1; });
const totals = computed(() => ({
  contacts: (data.value?.companies ?? []).reduce((sum, item) => sum + item.contacts, 0),
  leads: (data.value?.companies ?? []).filter((item) => item.openLeads).length
}));
const industryChoices = computed<SelectOption[]>(() => [{ value: '', label: 'Not set' }, ...(data.value?.industries ?? []).map((name) => ({ value: name, label: name }))]);

async function load() {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<CompanyList>(`${base()}/companies`, 'GET', {}, controller.signal);
    problem.value = '';
  } catch (reason) {
    if (controller.signal.aborted) return;
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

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

onMounted(load);
watch(() => props.tenant, () => { data.value = undefined; search.value = ''; industry.value = ''; creating.value = false; void load(); });
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="page-head">
    <div>
      <h1>Companies</h1>
      <p class="subtitle">{{ data ? `${data.companies.length} companies · ${totals.contacts} linked contacts · ${totals.leads} with open leads` : 'The organisations your contacts work for.' }}</p>
    </div>
    <div v-if="data?.canManage" class="actions"><button class="primary" type="button" @click="openCreate">New company</button></div>
  </div>
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
  <div v-if="!data && !problem" class="skeleton" role="status"><span class="sr-only">Loading companies…</span><i></i><i></i><i></i></div>
  <template v-if="data">
    <div class="list-head bleed">
      <span class="text-filter"><span class="text-filter-label">Industry</span><UiSelect v-model="industry" variant="chip" label="Industry" :options="industryOptions" /></span>
      <label class="list-search"><span class="sr-only">Search companies</span><Icon name="view" /><input v-model="search" type="search" placeholder="Search name, industry or place"></label>
    </div>
    <div v-if="shown.length" class="table-wrap bleed"><table v-cards class="inbox" aria-label="Companies">
      <thead><tr><th scope="col">Company</th><th scope="col" class="hide-sm">Industry</th><th scope="col" class="hide-sm hide-md">Size</th><th scope="col" class="numeric">Contacts</th><th scope="col" class="numeric hide-sm">Open leads</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
      <tbody><tr v-for="item in paged" :key="item.id">
        <td><span class="person-cell"><span class="avatar row-avatar" :class="'tone-' + tone(item.name)" aria-hidden="true">{{ initials(item.name) }}</span>
          <span class="person-cell-text"><span class="subject">{{ item.name }}</span><span class="meta"><span v-if="item.website">{{ shortSite(item.website) }}</span><span v-if="item.location" class="hide-sm">{{ item.location }}</span></span></span></span></td>
        <td class="hide-sm">{{ item.industry ?? '–' }}</td>
        <td class="hide-sm hide-md muted nowrap">{{ item.companySize ? item.companySize + ' employees' : '–' }}</td>
        <td class="numeric">{{ item.contacts }}</td>
        <td class="numeric hide-sm">{{ item.openLeads || '–' }}</td>
        <td class="view-col"><a class="view-button" :href="pageUrl(item.slug)" :aria-label="'Open company ' + item.name" data-tip="Open company" @click.prevent="emit('navigate', pageUrl(item.slug))"><Icon name="view" /></a></td>
      </tr></tbody>
    </table></div>
    <TablePager v-if="shown.length" v-model:page="page" :total="shown.length" :page-size="pageSize" label="Company pages" class="bleed" />
    <p v-else class="empty">{{ data.companies.length ? 'No companies match.' : 'No companies yet. A contact’s company becomes one when it is set.' }}</p>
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
              <label>Website <span class="hint">optional</span><span class="field-icon"><Icon name="share" /><input v-model="form.website" type="url" maxlength="200" placeholder="https://example.com"></span></label>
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
