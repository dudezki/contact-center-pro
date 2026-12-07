<script setup lang="ts">
// A company's record page at /workspaces/:workspace/companies/:slug (docs/24-companies.md). It follows the contact
// page (web/ContactPage.vue): details on the left, the activity of the company's contacts in the middle, and a rail
// of related records on the right. A company has no notes or calls of its own: calls, conversations and notes are
// its contacts', each titled with the contact's name. Managers (canManage) edit the logo, name and web pages in the
// Edit profile drawer (the pencil beside the name, web/ProfileEditor.vue), the other details in place (ContactField
// against PATCH /companies/:id), link and unlink contacts, add the contacts to an outbound campaign they run or save
// them as a prospect list, and enrich them. The server checks every one of those again.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import CompanyLinks from './CompanyLinks.vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import ProfileState from './ProfileState.vue';
import ProfileEditor, { type ProfileLink } from './ProfileEditor.vue';
import OverflowTabs from './OverflowTabs.vue';
import ContactField, { type FieldDef } from './ContactField.vue';
import type { QuickTarget } from './QuickDetails.vue';
import { api, ApiError, type CampaignBoard, type CompanyProfile, type ContactActivity } from './api';
import { ago, campaignLabels, leadLabels, leadSources, stamp } from './labels';
import { initials as nameInitials } from './chat';
import { bandLabel, factorText } from './fit';
import { toast } from './toasts';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; quick: [target: QuickTarget]; enrich: [people: { id: string; name: string }[]]; title: [name: string]; drawer: [open: boolean] }>();

const data = ref<CompanyProfile>();
const problem = ref('');
const missing = ref(false);
const busy = ref(false);
const filter = ref<'all' | 'calls' | 'conversations' | 'notes'>('all');
const linkPick = ref('');
const campaignPick = ref('');
const campaigns = ref<CampaignBoard['campaigns']>([]);
let controller = new AbortController();

const base = () => `/api/tenants/${props.tenant}`;
const page = (section: string, slug = '') => `/workspaces/${props.tenant}/${section}${slug ? '/' + slug : ''}`;
const callStatus: Record<string, string> = { queued: 'Waiting', ringing: 'Ringing', active: 'Live', hold: 'On hold', wrap_up: 'Wrap-up', ended: 'Ended', abandoned: 'Abandoned' };
const talkStatus: Record<string, string> = { open: 'Open', pending: 'Pending', closed: 'Closed' };

const groups: Record<typeof filter.value, ContactActivity['kind'][] | null> = { all: null, calls: ['call'], conversations: ['conversation'], notes: ['note'] };
const count = (key: typeof filter.value) => (data.value?.activity ?? []).filter((item) => !groups[key] || groups[key]!.includes(item.kind)).length;
const filters = computed(() => ([['all', 'All'], ['calls', 'Calls'], ['conversations', 'Conversations'], ['notes', 'Contact notes']] as const)
  .map(([key, label]) => ({ key, label, count: count(key) })));
const shown = computed(() => (data.value?.activity ?? []).filter((item) => !groups[filter.value] || groups[filter.value]!.includes(item.kind)));
const setFilter = (key: string) => { filter.value = key as typeof filter.value; };

// The company's details, edited in place like a contact's. PATCH and history go to the company, not a contact.
const sizeOptions: SelectOption[] = ['1-10', '11-50', '51-200', '201-1000', '1001+'].map((value) => ({ value, label: `${value} employees` }));
const empty = computed(() => data.value?.canManage ? 'Add' : '–');
const patchUrl = computed(() => `${base()}/companies/${data.value?.company.id}`);
const historyUrl = computed(() => `${base()}/companies/${data.value?.company.id}/history`);
// The web pages, edited in the Edit profile drawer and shown as icon links under the name.
const editing = ref(false);
const profileLinks = computed<ProfileLink[]>(() => {
  const company = data.value?.company;
  if (!company) return [];
  return [
    { key: 'website', label: 'Website', icon: 'globe', value: company.website, placeholder: 'https://example.com' },
    { key: 'linkedinUrl', label: 'LinkedIn', icon: 'linkedin', value: company.linkedinUrl, placeholder: 'https://www.linkedin.com/company/name' },
    { key: 'facebookUrl', label: 'Facebook', icon: 'facebook', value: company.facebookUrl, placeholder: 'https://www.facebook.com/name' },
    { key: 'instagramUrl', label: 'Instagram', icon: 'instagram', value: company.instagramUrl, placeholder: 'https://www.instagram.com/name' },
    { key: 'youtubeUrl', label: 'YouTube', icon: 'youtube', value: company.youtubeUrl, placeholder: 'https://www.youtube.com/@name' },
    { key: 'xUrl', label: 'X', icon: 'x', value: company.xUrl, placeholder: 'https://x.com/name' }
  ];
});
watch(editing, (open) => emit('drawer', open));
function profileSaved() { editing.value = false; void load(); }
function photoChanged(url: string | null) { if (data.value) data.value.company.photo = url; }
const aboutFields = computed<FieldDef[]>(() => {
  const company = data.value?.company;
  if (!company) return [];
  return [
    // Industry is picked from the workspace's list, the same list contacts used, so it is spelled one way.
    { field: 'industry', key: 'industry', label: 'Industry', raw: company.industry, display: company.industry ?? empty.value, input: 'select', clearable: true,
      options: data.value!.industries.map((name) => ({ value: name, label: name })), create: { noun: 'industry', max: 80, add: addIndustry } },
    { field: 'company_size', key: 'companySize', label: 'Size', raw: company.companySize, display: company.companySize ? `${company.companySize} employees` : empty.value,
      input: 'select', options: sizeOptions, clearable: true, format: (value) => `${value} employees` },
    { field: 'location', key: 'location', label: 'Location', raw: company.location, display: company.location ?? empty.value, max: 120, clearable: true }
  ];
});
async function addIndustry(name: string) {
  const result = await api<{ name: string; created: boolean }>(`${base()}/industries`, 'POST', { name });
  if (result.created) toast.success(`${result.name} added to this workspace’s industries.`);
  return result.name;
}

// Contacts that are not linked yet, for the Link picker. Their primary company shows beside the name.
const linkOptions = computed<SelectOption[]>(() => {
  const linked = new Set(data.value?.contacts.map((item) => item.id));
  return (data.value?.people ?? []).filter((item) => !linked.has(item.id))
    .map((item) => ({ value: item.id, label: item.name, detail: item.company ?? undefined, icon: 'contacts' }));
});
// Outbound campaigns this person runs and that still dial.
const campaignOptions = computed<SelectOption[]>(() => campaigns.value.filter((item) => item.canEdit && item.direction === 'outbound' && item.status !== 'completed')
  .map((item) => ({ value: item.id, label: item.name, detail: campaignLabels[item.status], icon: 'outbound' })));
const callable = computed(() => (data.value?.contacts ?? []).filter((item) => !item.doNotCall));
const openLeads = computed(() => (data.value?.contacts ?? []).filter((item) => item.leadStatus).length);
const initials = computed(() => nameInitials(data.value?.company.name ?? ''));
// Fit: the best-scoring profile shows its factors; the rest are one line each. Unscored ones come last (server order).
const bestFit = computed(() => data.value?.fits.find((item) => item.score !== null) ?? null);
const factorMark = { match: 'check', miss: 'close', unknown: 'minus' } as const;

function icon(item: ContactActivity) {
  if (item.kind === 'call') return item.call?.direction === 'outbound' ? 'outbound' : 'inbound';
  return item.kind === 'conversation' ? 'conversations' : 'note';
}
function badge(item: ContactActivity): [string, string] | null {
  if (!item.status) return null;
  if (item.kind === 'call') return [callStatus[item.status] ?? item.status, item.status === 'ended' ? 'is-canceled' : item.status === 'abandoned' ? 'is-open' : 'is-closed'];
  if (item.kind === 'conversation') return [talkStatus[item.status] ?? item.status, 'is-' + item.status];
  return null;
}

async function load() {
  controller.abort(); controller = new AbortController();
  const signal = controller.signal;
  try {
    const next = await api<CompanyProfile>(`${base()}/companies/${props.slug}`, 'GET', {}, signal);
    const board = next.canCampaign ? await api<CampaignBoard>(`${base()}/campaigns?direction=outbound`, 'GET', {}, signal) : undefined;
    if (signal.aborted) return;
    data.value = next; campaigns.value = board?.campaigns ?? [];
    emit('title', next.company.name);
    problem.value = ''; missing.value = false;
  } catch (reason) {
    if (signal.aborted) return;
    missing.value = reason instanceof ApiError && [403, 404].includes(reason.status);
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

async function act(work: () => Promise<string>) {
  if (busy.value) return;
  busy.value = true;
  try { toast.success(await work()); await load(); }
  catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); }
  finally { busy.value = false; }
}
const companyContacts = () => `${base()}/companies/${data.value!.company.id}/contacts`;
const link = () => act(async () => {
  const person = data.value!.people.find((item) => item.id === linkPick.value);
  const result = await api<{ primary: boolean }>(companyContacts(), 'POST', { personId: linkPick.value });
  linkPick.value = '';
  return `${person?.name ?? 'Contact'} linked${result.primary ? ' as their primary company' : ''}.`;
});
const makePrimary = (item: CompanyProfile['contacts'][number]) => act(async () => {
  await api(companyContacts(), 'POST', { personId: item.id, primary: true });
  return `${data.value!.company.name} is now ${item.name}’s primary company.`;
});
const unlink = (item: CompanyProfile['contacts'][number]) => act(async () => {
  await api(companyContacts(), 'DELETE', { personId: item.id });
  return `${item.name} removed from ${data.value!.company.name}.`;
});
const addToCampaign = () => act(async () => {
  const campaign = campaigns.value.find((item) => item.id === campaignPick.value);
  const result = await api<{ added: number; skipped: number }>(`${base()}/campaigns/${campaignPick.value}/contacts`, 'POST',
    { personIds: callable.value.map((item) => item.id) });
  campaignPick.value = '';
  return `${result.added} added to ${campaign?.name ?? 'the campaign'}.` + (result.skipped ? ` ${result.skipped} skipped: already on it or marked do not call.` : '');
});
const saveList = () => act(async () => {
  const name = `${data.value!.company.name} contacts`.slice(0, 80);
  const result = await api<{ people: number }>(`${base()}/prospecting`, 'POST', { name, personIds: data.value!.contacts.map((item) => item.id).slice(0, 300) });
  return `Prospect list “${name}” saved with ${result.people} ${result.people === 1 ? 'person' : 'people'}.`;
});
function fieldSaved() { void load(); }

onMounted(load);
watch(() => props.slug, () => { filter.value = 'all'; linkPick.value = ''; campaignPick.value = ''; void load(); });
onBeforeUnmount(() => { controller.abort(); if (editing.value) emit('drawer', false); });
</script>

<template>
  <div class="contact-profile has-rail">
    <div class="record-main">
      <header class="record-head">
        <div class="record-title">
          <p class="back"><a :href="page('companies')" @click.prevent="emit('navigate', page('companies'))">← All companies</a></p>
          <div class="record-name">
            <template v-if="data">
              <button v-if="data.canManage" type="button" class="record-avatar-edit" aria-label="Edit profile" @click="editing = true">
                <img v-if="data.company.photo" class="record-avatar company-avatar" :src="data.company.photo" alt="">
                <span v-else class="record-avatar company-avatar" aria-hidden="true">{{ initials }}</span>
              </button>
              <img v-else-if="data.company.photo" class="record-avatar company-avatar" :src="data.company.photo" alt="">
              <span v-else class="record-avatar company-avatar" aria-hidden="true">{{ initials }}</span>
            </template>
            <div>
              <h1 class="record-heading"><span>{{ data?.company.name ?? 'Company' }}</span><button v-if="data?.canManage" type="button" class="name-edit"
                aria-label="Edit profile" data-tip="Edit profile" @click="editing = true"><Icon name="edit" /></button></h1>
              <p v-if="data" class="subtitle">{{ [data.company.industry, data.company.location].filter(Boolean).join(' · ') || `${data.contacts.length} ${data.contacts.length === 1 ? 'contact' : 'contacts'}` }}</p>
              <CompanyLinks v-if="data" :company="data.company" :name="data.company.name" website />
            </div>
          </div>
        </div>
        <section v-if="data" class="record-compose" aria-label="Activity">
          <h2 class="sr-only">Activity</h2>
          <OverflowTabs :items="filters" :model-value="filter" :max="4" label="Show activity" @update:model-value="setFilter" />
          <p class="company-feed-note">Calls, conversations and notes of the {{ data.contacts.length }} {{ data.contacts.length === 1 ? 'contact' : 'contacts' }} at {{ data.company.name }}. Notes are written on each contact’s page.</p>
        </section>
      </header>

      <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page('companies')" back-label="Back to companies" @retry="load" @navigate="(url) => emit('navigate', url)" />

      <div v-if="data" class="record" role="region" aria-label="Company activity and details" tabindex="0">
        <section class="record-about" aria-labelledby="record-about" tabindex="0">
          <h2 id="record-about" class="record-label">About</h2>
          <dl class="record-props">
            <ContactField v-for="def in aboutFields" :key="def.field" :def="def" :can-edit="data.canManage" :tenant="tenant" :person-id="data.company.id"
              :patch-url="patchUrl" :history-url="historyUrl" @saved="fieldSaved" />
            <div class="prop"><dt>Contacts</dt><dd>{{ data.contacts.length }} · {{ openLeads }} with an open lead</dd></div>
            <div class="prop"><dt>Added by</dt><dd>{{ data.company.createdBy ?? 'From contacts’ company names' }}</dd></div>
            <div class="prop"><dt>Created</dt><dd>{{ stamp(data.company.createdAt) }}</dd></div>
          </dl>
        </section>

        <section class="record-feed" aria-label="Activity timeline">
          <ol v-if="shown.length" class="timeline">
            <li v-for="item in shown" :key="item.kind + item.id" :class="'tl-' + item.kind">
              <span class="tl-mark" aria-hidden="true"><Icon :name="icon(item)" /></span>
              <div class="tl-body">
                <div class="tl-head">
                  <strong>{{ item.title }}</strong>
                  <span v-if="badge(item)" class="status" :class="badge(item)![1]">{{ badge(item)![0] }}</span>
                  <span v-if="item.kind === 'conversation' && item.score != null" class="tl-score">Score {{ item.score }}</span>
                </div>
                <p v-if="item.body" class="tl-text">{{ item.body }}</p>
                <p v-if="item.detail" class="tl-detail">{{ item.detail }}</p>
                <p class="tl-meta"><time :datetime="item.at" :title="stamp(item.at)">{{ ago(item.at) }}</time><template v-if="item.kind === 'note' && item.by"> · {{ item.by }}</template></p>
              </div>
              <button v-if="item.kind === 'call' || item.kind === 'conversation'" class="view-button" type="button" :aria-label="'Quick view of ' + item.title" data-tip="Quick view"
                @click="emit('quick', { kind: item.kind, id: item.id })"><Icon name="view" /></button>
            </li>
          </ol>
          <p v-else class="empty">{{ data.contacts.length ? 'Nothing here yet.' : 'Link contacts to see their calls and conversations here.' }}</p>
        </section>
      </div>
    </div>

    <aside v-if="data" class="record-rail" aria-label="Related records" tabindex="0">
      <h2 v-if="data.fits.length" class="rail-label">Fit</h2>
      <section v-if="data.fits.length" class="rail-card" aria-labelledby="company-fit">
        <header class="rail-card-head">
          <span class="rail-icon tone-pine" aria-hidden="true"><Icon name="target" /></span>
          <h3 id="company-fit">Ideal-customer fit</h3>
        </header>
        <div v-if="bestFit" class="fit-best">
          <p class="fit-best-head"><span class="fit-pill" :class="'band-' + bestFit.band"><b>{{ bestFit.score }}</b>{{ bandLabel[bestFit.band] }}</span>
            <span class="fit-target">{{ bestFit.label }}<span class="meta">{{ bestFit.kind === 'campaign' ? 'Campaign' + (bestFit.client ? ' · ' + bestFit.client : '') : 'Workspace profile' }}</span></span></p>
          <ul class="fit-factors">
            <li v-for="factor in bestFit.factors" :key="factor.key" :class="'is-' + factor.status">
              <span class="fit-mark" aria-hidden="true"><Icon :name="factorMark[factor.status]" /></span>
              <span><span class="sr-only">{{ factor.status === 'match' ? 'Matches' : factor.status === 'miss' ? 'Does not match' : 'Unknown' }}: </span>{{ factorText(factor) }}</span>
            </li>
          </ul>
        </div>
        <ul class="rail-rows">
          <li v-for="item in data.fits.filter((fit) => fit !== bestFit)" :key="item.key">
            <div><strong :title="item.label">{{ item.label }}</strong><span class="meta"><span>{{ item.kind === 'campaign' ? 'Campaign' + (item.client ? ' · ' + item.client : '') : 'Workspace profile' }}</span></span></div>
            <span class="fit-pill" :class="'band-' + item.band"><b v-if="item.score !== null">{{ item.score }}</b>{{ bandLabel[item.band] }}</span>
          </li>
        </ul>
        <footer v-if="!bestFit" class="rail-card-foot"><span>Add industry, size or location to score this company.</span></footer>
      </section>
      <h2 class="rail-label">Related</h2>
      <section class="rail-card" aria-labelledby="related-contacts">
        <header class="rail-card-head">
          <span class="rail-icon tone-blue" aria-hidden="true"><Icon name="contacts" /></span>
          <h3 id="related-contacts">Contacts</h3><span class="rail-count">{{ data.contacts.length }}</span>
        </header>
        <ul v-if="data.contacts.length" class="rail-rows">
          <li v-for="item in data.contacts" :key="item.id">
            <div><a :href="page('contacts', item.slug)" :title="item.name" @click.prevent="emit('navigate', page('contacts', item.slug))">{{ item.name }}</a>
              <span class="meta" :title="[item.title, item.email].filter(Boolean).join(' · ')"><span v-if="item.title">{{ item.title }}</span><span v-if="item.doNotCall">Do not call</span><span v-else-if="item.leadStatus">{{ leadLabels[item.leadStatus] }} lead</span><span v-if="!item.title && !item.doNotCall && !item.leadStatus">{{ item.email ?? 'No email' }}</span></span></div>
            <span v-if="item.primary" class="rail-chip" title="This is the contact’s primary company">Primary</span>
            <span v-if="data.canManage" class="rail-actions">
              <button v-if="!item.primary" class="view-button" type="button" :disabled="busy" :aria-label="'Make this ' + item.name + '’s primary company'" data-tip="Make primary" @click="makePrimary(item)"><Icon name="check" /></button>
              <button class="view-button" type="button" :disabled="busy" :aria-label="'Remove ' + item.name + ' from this company'" data-tip="Remove" @click="unlink(item)"><Icon name="close" /></button>
            </span>
          </li>
        </ul>
        <p v-else class="rail-empty">No contacts linked yet.</p>
        <footer v-if="data.canManage && linkOptions.length" class="rail-card-foot rail-pick">
          <UiSelect v-model="linkPick" variant="chip" label="Contact to link" placeholder="Link a contact…" :options="linkOptions" />
          <button class="ghost small" type="button" :disabled="busy || !linkPick" @click="link"><Icon name="plus" />Link</button>
        </footer>
      </section>
      <section class="rail-card" aria-labelledby="related-leads">
        <header class="rail-card-head">
          <span class="rail-icon tone-signal" aria-hidden="true"><Icon name="leads" /></span>
          <h3 id="related-leads">Leads</h3><span class="rail-count">{{ data.leads.length }}</span>
        </header>
        <ul v-if="data.leads.length" class="rail-rows">
          <li v-for="lead in data.leads" :key="lead.id">
            <div><a :href="page('leads', lead.slug)" :title="lead.name" @click.prevent="emit('navigate', page('leads', lead.slug))">{{ lead.name }}</a>
              <span class="meta"><span>{{ leadSources[lead.source] ?? lead.source }}</span><span>{{ lead.owner ?? 'Unassigned' }}</span><span>opened {{ ago(lead.createdAt) }}</span></span></div>
            <span class="status" :class="'lead-' + lead.status">{{ leadLabels[lead.status] }}</span>
          </li>
        </ul>
        <p v-else class="rail-empty">No leads yet.</p>
      </section>
      <section class="rail-card" aria-labelledby="related-campaigns">
        <header class="rail-card-head">
          <span class="rail-icon tone-blue" aria-hidden="true"><Icon name="campaigns" /></span>
          <h3 id="related-campaigns">Campaigns</h3><span class="rail-count">{{ data.campaigns.length }}</span>
        </header>
        <ul v-if="data.campaigns.length" class="rail-rows">
          <li v-for="item in data.campaigns" :key="item.slug">
            <div><a :href="page('campaigns', item.slug)" :title="item.name" @click.prevent="emit('navigate', page('campaigns', item.slug))">{{ item.name }}</a>
              <span class="meta"><span>{{ campaignLabels[item.campaignStatus] }}</span><span>{{ item.reached }} of {{ item.people }} reached</span></span></div>
          </li>
        </ul>
        <p v-else class="rail-empty">No contact here is in a campaign.</p>
        <footer v-if="campaignOptions.length && callable.length" class="rail-card-foot rail-pick">
          <UiSelect v-model="campaignPick" variant="chip" label="Campaign" placeholder="Add contacts to…" :options="campaignOptions" />
          <button class="ghost small" type="button" :disabled="busy || !campaignPick" :aria-label="`Add ${callable.length} callable contacts to the campaign`" @click="addToCampaign"><Icon name="plus" />Add {{ callable.length }}</button>
        </footer>
      </section>
      <section class="rail-card" aria-labelledby="related-lists">
        <header class="rail-card-head">
          <span class="rail-icon tone-violet" aria-hidden="true"><Icon name="prospecting" /></span>
          <h3 id="related-lists">Prospect lists</h3><span class="rail-count">{{ data.lists.length }}</span>
        </header>
        <ul v-if="data.lists.length" class="rail-rows">
          <li v-for="list in data.lists" :key="list.id">
            <div><strong :title="list.name">{{ list.name }}</strong><span class="meta"><span>{{ list.people }} from {{ data.company.name }}</span></span></div>
            <button class="view-button" type="button" :aria-label="'Quick view of list ' + list.name" data-tip="Quick view" @click="emit('quick', { kind: 'list', id: list.id })"><Icon name="view" /></button>
          </li>
        </ul>
        <p v-else class="rail-empty">No contact here is on a list.</p>
        <footer v-if="data.canManage && data.contacts.length" class="rail-card-foot">
          <span>Every contact, as a new list</span>
          <button class="ghost small" type="button" :disabled="busy" @click="saveList"><Icon name="prospecting" />Save list</button>
        </footer>
      </section>

      <template v-if="data.canManage && data.contacts.length">
        <h2 class="rail-label">Integrations</h2>
        <section class="rail-card" aria-labelledby="integration-enrich">
          <header class="rail-card-head">
            <span class="rail-icon tone-pine" aria-hidden="true"><Icon name="enrich" /></span>
            <h3 id="integration-enrich">Enrichment</h3>
          </header>
          <footer class="rail-card-foot">
            <span>Industry, size and website land here</span>
            <button class="ghost small" type="button" @click="emit('enrich', data.contacts.slice(0, 100).map((item) => ({ id: item.id, name: item.name })))"><Icon name="enrich" />Enrich</button>
          </footer>
        </section>
      </template>
    </aside>
    <Teleport to="body">
      <Transition name="slide">
        <div v-if="editing && data" class="panel-layer">
          <ProfileEditor :tenant="tenant" kind="companies" :id="data.company.id" :name="data.company.name" :photo="data.company.photo" :links="profileLinks"
            @close="editing = false" @saved="profileSaved" @photo="photoChanged" />
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
