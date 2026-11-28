<script setup lang="ts">
// A CRM contact's profile page at /workspaces/:workspace/contacts/:slug. Only CRM roles can open it (the server
// checks); managers can change the calling preference and make a lead here, as on the Contacts list.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError, type ContactProfile } from './api';
import { ago, campaignLabels, enrichmentLabels, leadLabels, leadSources, segmentLabels, stamp } from './labels';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; quick: [target: { kind: 'list'; id: string }]; edit: [target: { kind: 'contact'; slug: string }]; enrich: [people: { id: string; name: string }[]]; title: [name: string] }>();

const data = ref<ContactProfile>();
const problem = ref('');
const missing = ref(false);
const notice = ref('');
const busy = ref(false);
let controller = new AbortController();

const base = () => `/api/tenants/${props.tenant}`;
const page = (section: string, slug = '') => `/workspaces/${props.tenant}/${section}${slug ? '/' + slug : ''}`;
const callableOptions: SelectOption[] = [{ value: 'ok', label: 'Callable', dot: 'ink-closed' }, { value: 'dnc', label: 'Do not call', dot: 'ink-open' }];
const contactStatus: Record<string, string> = { pending: 'To dial', dialing: 'Dialing', connected: 'Reached', no_answer: 'No answer', skipped: 'Do not call' };
const sourceLabels: Record<string, string> = { manual: 'Added by hand', import: 'Import', inbound_call: 'Inbound call', referral: 'Referral' };
const openLead = (status: string) => ['new', 'contacted', 'qualified'].includes(status);

async function load() {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<ContactProfile>(`${base()}/contacts/${props.slug}`, 'GET', {}, controller.signal);
    emit('title', data.value.person.name);
    problem.value = ''; missing.value = false;
  } catch (reason) {
    if (controller.signal.aborted) return;
    missing.value = reason instanceof ApiError && [403, 404].includes(reason.status);
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

async function act(work: () => Promise<string>) {
  if (busy.value) return;
  busy.value = true; notice.value = ''; problem.value = '';
  try { notice.value = await work(); await load(); }
  catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
  finally { busy.value = false; }
}
const setCallable = (value: string) => act(async () => {
  const doNotCall = value === 'dnc';
  await api(`${base()}/contacts/${data.value!.person.id}`, 'PATCH', { doNotCall });
  return doNotCall ? 'Marked do not call. They leave every campaign that has not reached them.' : 'They can be called again.';
});
const makeLead = () => act(async () => {
  await api(`${base()}/leads`, 'POST', { personId: data.value!.person.id });
  return `${data.value!.person.name} is now a lead.`;
});

onMounted(load);
watch(() => props.slug, load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="page-head">
    <div>
      <p class="back"><a :href="page('contacts')" @click.prevent="emit('navigate', page('contacts'))">← All contacts</a></p>
      <h1>{{ data?.person.name ?? 'Contact' }}</h1>
      <p v-if="data" class="subtitle">{{ [data.person.title, data.person.company].filter(Boolean).join(' · ') || segmentLabels[data.person.segment] }}</p>
    </div>
    <div v-if="data" class="actions">
      <button v-if="data.canManage" class="ghost" type="button" @click="emit('edit', { kind: 'contact', slug: data.person.slug })"><Icon name="edit" />Edit</button>
      <button v-if="data.canManage" class="ghost" type="button" @click="emit('enrich', [{ id: data.person.id, name: data.person.name }])"><Icon name="enrich" />Enrich</button>
      <button v-if="data.canManage && !data.person.doNotCall && !data.leads.some((lead) => openLead(lead.status))" class="ghost" type="button" :disabled="busy" @click="makeLead">Make lead</button>
      <span v-if="data.canManage" class="head-select with-dot" :class="data.person.doNotCall ? 'ink-open' : 'ink-closed'">
        <UiSelect :model-value="data.person.doNotCall ? 'dnc' : 'ok'" :options="callableOptions" :disabled="busy" label="Calling preference" @change="setCallable" /></span>
      <span v-else class="status" :class="data.person.doNotCall ? 'lead-lost' : 'lead-qualified'">{{ data.person.doNotCall ? 'Do not call' : 'Callable' }}</span>
    </div>
  </div>

  <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page('contacts')" back-label="Back to contacts" @retry="load" @navigate="(url) => emit('navigate', url)" />
  <p v-if="notice" class="notice" role="status">{{ notice }}</p>

  <template v-if="data">
    <dl class="facts">
      <div><dt>Phone</dt><dd class="mono">{{ data.person.phone }}</dd></div>
      <div><dt>Email</dt><dd>{{ data.person.email ?? '–' }}</dd></div>
      <div><dt>Segment</dt><dd>{{ segmentLabels[data.person.segment] }}</dd></div>
      <div><dt>Owner</dt><dd>{{ data.person.owner ?? 'Unassigned' }}</dd></div>
      <div><dt>Source</dt><dd>{{ sourceLabels[data.person.source] ?? data.person.source }}</dd></div>
      <div><dt>Added</dt><dd>{{ stamp(data.person.createdAt) }}</dd></div>
      <div v-if="data.person.location"><dt>Location</dt><dd>{{ data.person.location }}</dd></div>
      <div v-if="data.person.industry"><dt>Industry</dt><dd>{{ data.person.industry }}</dd></div>
      <div v-if="data.person.companySize"><dt>Company size</dt><dd>{{ data.person.companySize }} employees</dd></div>
      <div v-if="data.person.website"><dt>Website</dt><dd class="history-change"><a :href="data.person.website" target="_blank" rel="noopener noreferrer">{{ data.person.website.replace(/^https?:\/\//, '') }}</a></dd></div>
      <div v-if="data.person.linkedinUrl"><dt>LinkedIn</dt><dd class="history-change"><a :href="data.person.linkedinUrl" target="_blank" rel="noopener noreferrer">{{ data.person.linkedinUrl.replace(/^https:\/\/(www\.)?linkedin\.com/, '') }}</a></dd></div>
    </dl>

    <div class="block-head section-gap"><h2>Leads</h2><span>{{ data.leads.length }} {{ data.leads.length === 1 ? 'lead' : 'leads' }}</span></div>
    <div v-if="data.leads.length" class="table-wrap bleed"><table v-cards class="inbox">
      <thead><tr><th scope="col">Lead</th><th scope="col" class="hide-sm">Owner</th><th scope="col" class="hide-sm">Updated</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
      <tbody><tr v-for="lead in data.leads" :key="lead.id">
        <td><span class="subject">{{ leadSources[lead.source] ?? lead.source }}</span><span class="meta"><span v-if="lead.campaign">{{ lead.campaign }}</span><span>opened {{ ago(lead.createdAt) }}</span></span></td>
        <td class="hide-sm muted">{{ lead.owner ?? 'Unassigned' }}</td>
        <td class="hide-sm muted">{{ ago(lead.updatedAt) }}</td>
        <td><span class="status" :class="'lead-' + lead.status">{{ leadLabels[lead.status] }}</span></td>
        <td class="view-col"><a class="view-button" :href="page('leads', lead.slug)" :aria-label="'Open lead from ' + (leadSources[lead.source] ?? lead.source)" data-tip="Open lead" @click.prevent="emit('navigate', page('leads', lead.slug))"><Icon name="view" /></a></td>
      </tr></tbody>
    </table></div>
    <p v-else class="empty">No leads for this person yet.</p>

    <template v-if="data.campaigns.length">
      <div class="block-head section-gap"><h2>Campaign calls</h2><span>{{ data.campaigns.length }} {{ data.campaigns.length === 1 ? 'campaign' : 'campaigns' }}</span></div>
      <div class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Campaign</th><th scope="col">Dialing</th><th scope="col" class="numeric hide-sm">Attempts</th><th scope="col" class="hide-sm">Updated</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
        <tbody><tr v-for="item in data.campaigns" :key="item.slug">
          <td><span class="subject">{{ item.name }}</span><span class="meta"><span>{{ campaignLabels[item.campaignStatus] }}</span></span></td>
          <td><span class="status" :class="'contact-' + item.status">{{ contactStatus[item.status] ?? item.status }}</span></td>
          <td class="numeric hide-sm">{{ item.attempts }}</td>
          <td class="hide-sm muted">{{ ago(item.updatedAt) }}</td>
          <td class="view-col"><a class="view-button" :href="page('campaigns', item.slug)" :aria-label="'Open campaign ' + item.name" data-tip="Open campaign" @click.prevent="emit('navigate', page('campaigns', item.slug))"><Icon name="view" /></a></td>
        </tr></tbody>
      </table></div>
    </template>

    <template v-if="data.lists.length">
      <div class="block-head section-gap"><h2>Prospect lists</h2><span>{{ data.lists.length }}</span></div>
      <ul class="rows bleed">
        <li v-for="list in data.lists" :key="list.id">
          <span class="row-main"><strong>{{ list.name }}</strong></span>
          <button class="view-button" type="button" :aria-label="'Quick view of list ' + list.name" data-tip="Quick view" @click="emit('quick', { kind: 'list', id: list.id })"><Icon name="view" /></button>
        </li>
      </ul>
    </template>

    <template v-if="data.enrichment.length">
      <div class="block-head section-gap"><h2>Enrichment history</h2><span>Last enriched {{ data.person.enrichedAt ? ago(data.person.enrichedAt) : '' }}</span></div>
      <div class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Field</th><th scope="col">Change</th><th scope="col" class="hide-sm">Source</th><th scope="col" class="hide-sm">By</th><th scope="col" class="hide-sm">When</th></tr></thead>
        <tbody><tr v-for="(item, index) in data.enrichment" :key="index">
          <td><span class="subject">{{ enrichmentLabels[item.field] }}</span></td>
          <td class="history-change"><span v-if="item.from" class="muted">{{ item.from }} → </span>{{ item.to }}</td>
          <td class="hide-sm">{{ item.source }}<span v-if="item.mode === 'sandbox'" class="queue-tag">Sample data</span></td>
          <td class="hide-sm muted">{{ item.by ?? '–' }}</td>
          <td class="hide-sm muted">{{ stamp(item.at) }}</td>
        </tr></tbody>
      </table></div>
    </template>
  </template>
</template>
