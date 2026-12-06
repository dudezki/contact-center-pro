<script setup lang="ts">
// A lead's page at /workspaces/:workspace/leads/:slug. CRM roles open it; managers move an open lead along here.
// The phone stays masked, as on the Leads list; the full number is on the contact's own page.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError, type LeadProfile } from './api';
import { ago, leadLabels, leadSources, openLeadStatuses, segmentLabels, stamp } from './labels';
import { toast } from './toasts';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; edit: [target: { kind: 'lead'; slug: string }]; title: [name: string] }>();

const data = ref<LeadProfile>();
const problem = ref('');
const missing = ref(false);
const busy = ref(false);
let controller = new AbortController();

const page = (section: string, slug = '') => `/workspaces/${props.tenant}/${section}${slug ? '/' + slug : ''}`;
const statusOptions: SelectOption[] = Object.entries(leadLabels).map(([value, label]) => ({ value, label, dot: 'lead-' + value }));
const open = computed(() => !!data.value && openLeadStatuses.includes(data.value.lead.status));

async function load() {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<LeadProfile>(`/api/tenants/${props.tenant}/leads/${props.slug}`, 'GET', {}, controller.signal);
    emit('title', data.value.lead.name);
    problem.value = ''; missing.value = false;
  } catch (reason) {
    if (controller.signal.aborted) return;
    missing.value = reason instanceof ApiError && [403, 404].includes(reason.status);
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

async function setStatus(status: string) {
  if (busy.value || !data.value || status === data.value.lead.status) return;
  busy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/leads/${data.value.lead.id}`, 'PATCH', { status });
    const label = leadLabels[status as keyof typeof leadLabels];
    // MQL and SQL stay in capitals.
    toast.success(`${data.value.lead.name} moved to ${label === label.toUpperCase() ? label : label.toLowerCase()}.`);
    await load();
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); }
  finally { busy.value = false; }
}

onMounted(load);
watch(() => props.slug, load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="page-head">
    <div>
      <p class="back"><a :href="page('leads')" @click.prevent="emit('navigate', page('leads'))">← All leads</a></p>
      <h1>{{ data?.lead.name ?? 'Lead' }}</h1>
      <p v-if="data" class="subtitle">{{ leadSources[data.lead.source] ?? data.lead.source }} lead · opened {{ ago(data.lead.createdAt) }}</p>
    </div>
    <div v-if="data" class="actions">
      <button v-if="data.canManage && open" class="ghost" type="button" @click="emit('edit', { kind: 'lead', slug: data.lead.slug })"><Icon name="edit" />Edit</button>
      <span v-if="data.canManage && open" class="head-select with-dot" :class="'lead-' + data.lead.status">
        <UiSelect :model-value="data.lead.status" :options="statusOptions" :disabled="busy" label="Lead status" @change="setStatus" /></span>
      <span v-else class="status" :class="'lead-' + data.lead.status">{{ leadLabels[data.lead.status] }}</span>
    </div>
  </div>

  <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page('leads')" back-label="Back to leads" @retry="load" @navigate="(url) => emit('navigate', url)" />

  <template v-if="data">
    <dl class="facts">
      <div><dt>Status</dt><dd>{{ leadLabels[data.lead.status] }}</dd></div>
      <div><dt>Source</dt><dd>{{ leadSources[data.lead.source] ?? data.lead.source }}</dd></div>
      <div><dt>Campaign</dt><dd>
        <a v-if="data.lead.campaignSlug" class="row-link" :href="page('campaigns', data.lead.campaignSlug)" @click.prevent="emit('navigate', page('campaigns', data.lead.campaignSlug!))">{{ data.lead.campaign }}</a>
        <template v-else>{{ data.lead.campaign ?? '–' }}</template></dd></div>
      <div><dt>Owner</dt><dd>{{ data.lead.owner ?? 'Unassigned' }}</dd></div>
      <div><dt>Opened</dt><dd>{{ stamp(data.lead.createdAt) }}</dd></div>
      <div><dt>Last change</dt><dd>{{ stamp(data.lead.updatedAt) }}</dd></div>
    </dl>

    <div class="block-head section-gap"><h2>Person</h2><span>{{ data.lead.doNotCall ? 'Do not call' : 'Callable' }}</span></div>
    <div class="table-wrap bleed"><table v-cards class="inbox">
      <thead><tr><th scope="col">Name</th><th scope="col" class="hide-sm">Phone</th><th scope="col" class="hide-sm">Segment</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
      <tbody><tr :class="{ inactive: data.lead.doNotCall }">
        <td><span class="subject">{{ data.lead.name }}</span><span class="meta"><span v-if="data.lead.company"><a v-if="data.lead.companySlug" :href="`/workspaces/${tenant}/companies/${data.lead.companySlug}`" @click.prevent="emit('navigate', `/workspaces/${tenant}/companies/${data.lead.companySlug}`)">{{ data.lead.company }}</a><template v-else>{{ data.lead.company }}</template></span><span v-if="data.lead.title">{{ data.lead.title }}</span></span></td>
        <td class="mono hide-sm">{{ data.lead.phone }}</td>
        <td class="hide-sm"><span class="queue-tag">{{ segmentLabels[data.lead.segment] }}</span></td>
        <td class="view-col"><a class="view-button" :href="page('contacts', data.lead.personSlug)" :aria-label="'Open contact ' + data.lead.name" data-tip="Open profile" @click.prevent="emit('navigate', page('contacts', data.lead.personSlug))"><Icon name="view" /></a></td>
      </tr></tbody>
    </table></div>

    <template v-if="data.history.length">
      <div class="block-head section-gap"><h2>Earlier leads</h2><span>{{ data.history.length }}</span></div>
      <div class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Lead</th><th scope="col" class="hide-sm">Opened</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
        <tbody><tr v-for="item in data.history" :key="item.slug">
          <td><span class="subject">{{ leadSources[item.source] ?? item.source }}</span></td>
          <td class="hide-sm muted">{{ stamp(item.createdAt) }}</td>
          <td><span class="status" :class="'lead-' + item.status">{{ leadLabels[item.status] }}</span></td>
          <td class="view-col"><a class="view-button" :href="page('leads', item.slug)" :aria-label="'Open earlier lead from ' + stamp(item.createdAt)" data-tip="Open lead" @click.prevent="emit('navigate', page('leads', item.slug))"><Icon name="view" /></a></td>
        </tr></tbody>
      </table></div>
    </template>
  </template>
</template>
