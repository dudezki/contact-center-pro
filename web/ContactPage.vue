<script setup lang="ts">
// A CRM contact's record page at /workspaces/:workspace/contacts/:slug. Only CRM roles can open it (the server
// checks). Three columns on wide screens: the contact's details on the left, the activity timeline with notes in
// the middle, and a full-height rail of cards on the right. The pinned head (name, tabs, note box) covers only the
// left and middle columns; the rail runs from the top bar to the bottom of the window and scrolls on its own, so
// it can hold any number of cards: related records (leads, campaigns, lists), then one card per integration that
// has touched this contact (today, each enrichment source). Actions live in the card they belong to (Make lead in
// Leads, Enrich in the enrichment cards); the rail has no buttons of its own. The notes area runs edge to edge. Everything stacks on narrow screens.
// The timeline's filter tabs sit in a full-width row at the top of the middle header column, above the note box;
// tabs that do not fit move into a "…" menu. Basic details are edited in place (ContactField) by managers, one
// field at a time in its popover. The photo, name and web pages are edited together in the Edit profile drawer,
// opened from the pencil beside the name or the photo (web/ProfileEditor.vue), and show as icon links under the name.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import ProfileState from './ProfileState.vue';
import ProfileEditor, { type ProfileLink } from './ProfileEditor.vue';
import CompanyLinks from './CompanyLinks.vue';
import OverflowTabs from './OverflowTabs.vue';
import ContactField, { type FieldDef } from './ContactField.vue';
import type { QuickTarget } from './QuickDetails.vue';
import { api, ApiError, type ContactActivity, type ContactField as FieldKey, type ContactProfile } from './api';
import { ago, campaignLabels, enrichmentLabels, leadLabels, leadSources, openLeadStatuses, segmentLabels, stamp } from './labels';
import { bandLabel } from './fit';
import { toast } from './toasts';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; quick: [target: QuickTarget]; enrich: [people: { id: string; name: string }[]]; title: [name: string]; drawer: [open: boolean] }>();

const data = ref<ContactProfile>();
const problem = ref('');
const missing = ref(false);
const busy = ref(false);
const draft = ref('');
const saving = ref(false);
const filter = ref<'all' | 'notes' | 'calls' | 'conversations' | 'crm'>('all');
let controller = new AbortController();

const base = () => `/api/tenants/${props.tenant}`;
const page = (section: string, slug = '') => `/workspaces/${props.tenant}/${section}${slug ? '/' + slug : ''}`;
const firstName = computed(() => data.value?.person.name.split(' ')[0] ?? '');
const contactStatus: Record<string, string> = { pending: 'To dial', dialing: 'Dialing', connected: 'Reached', no_answer: 'No answer', skipped: 'Do not call' };
const sourceLabels: Record<string, string> = { manual: 'Added by hand', import: 'Import', inbound_call: 'Inbound call', referral: 'Referral' };
const callStatus: Record<string, string> = { queued: 'Waiting', ringing: 'Ringing', active: 'Live', hold: 'On hold', wrap_up: 'Wrap-up', ended: 'Ended', abandoned: 'Abandoned' };
const talkStatus: Record<string, string> = { open: 'Open', pending: 'Pending', closed: 'Closed' };
const openLead = (status: string) => openLeadStatuses.includes(status);
const noteLimit = 2000;

const groups: Record<typeof filter.value, ContactActivity['kind'][] | null> = {
  all: null, notes: ['note'], calls: ['call'], conversations: ['conversation'], crm: ['campaign', 'lead', 'created']
};
const filters = computed(() => ([['all', 'All'], ['notes', 'Notes'], ['calls', 'Calls'], ['conversations', 'Conversations'], ['crm', 'Leads and campaigns']] as const)
  .map(([key, label]) => ({ key, label, count: count(key) })));
const count = (key: typeof filter.value) => (data.value?.activity ?? []).filter((item) => !groups[key] || groups[key]!.includes(item.kind)).length;
const shown = computed(() => (data.value?.activity ?? []).filter((item) => !groups[filter.value] || groups[filter.value]!.includes(item.kind)));
const setFilter = (key: string) => { filter.value = key as typeof filter.value; };

// The basic details, in the order they show. Only fields the server lets a manager change get actions.
const segmentOptions: SelectOption[] = Object.entries(segmentLabels).map(([value, label]) => ({ value, label }));
const callingOptions: SelectOption[] = [{ value: 'false', label: 'Callable', dot: 'ink-closed' }, { value: 'true', label: 'Do not call', dot: 'ink-open' }];
const empty = computed(() => data.value?.canManage ? 'Add' : '–');
const textField = (field: FieldKey, key: string, label: string, raw: string | null, extra: Partial<FieldDef> = {}): FieldDef =>
  ({ field, key, label, raw, display: raw ?? empty.value, clearable: true, max: 120, ...extra });
const contactFields = computed<FieldDef[]>(() => {
  const person = data.value?.person;
  if (!person) return [];
  return [
    textField('phone', 'phone', 'Phone', person.phone, { input: 'tel', clearable: false, max: 30, mono: true }),
    textField('email', 'email', 'Email', person.email, { input: 'email', max: 254 }),
  ];
});
const aboutFields = computed<FieldDef[]>(() => {
  const person = data.value?.person;
  if (!person) return [];
  const manage = data.value!.canManage;
  const fields: FieldDef[] = [
    textField('title', 'title', 'Job title', person.title),
    { field: 'segment', key: 'segment', label: 'Segment', raw: person.segment, display: segmentLabels[person.segment], input: 'select', options: segmentOptions,
      format: (value) => segmentLabels[value as keyof typeof segmentLabels] ?? value },
    { field: 'do_not_call', key: 'doNotCall', label: 'Calling', raw: String(person.doNotCall), display: person.doNotCall ? 'Do not call' : 'Callable',
      input: 'select', options: callingOptions, format: (value) => value === 'true' ? 'Do not call' : 'Callable' },
  ];
  // Enriched fields show when they hold a value, or always for managers so they can fill them in. Industry, size and
  // website belong to the company now, on its own page. Companies are associated in the rail, not edited here. The
  // LinkedIn page is with the other web pages, in the Edit profile drawer.
  if (manage || person.location) fields.push(textField('location', 'location', 'Location', person.location));
  return fields;
});
const editing = ref(false);
watch(editing, (open) => emit('drawer', open));
const profileLinks = computed<ProfileLink[]>(() => {
  const person = data.value?.person;
  if (!person) return [];
  return [
    { key: 'linkedinUrl', label: 'LinkedIn', icon: 'linkedin', value: person.linkedinUrl, placeholder: 'https://www.linkedin.com/in/name' },
    { key: 'facebookUrl', label: 'Facebook', icon: 'facebook', value: person.facebookUrl, placeholder: 'https://www.facebook.com/name' },
    { key: 'instagramUrl', label: 'Instagram', icon: 'instagram', value: person.instagramUrl, placeholder: 'https://www.instagram.com/name' },
    { key: 'youtubeUrl', label: 'YouTube', icon: 'youtube', value: person.youtubeUrl, placeholder: 'https://www.youtube.com/@name' },
    { key: 'xUrl', label: 'X', icon: 'x', value: person.xUrl, placeholder: 'https://x.com/name' }
  ];
});
function profileSaved() { editing.value = false; void load(); }
function photoChanged(url: string | null) { if (data.value) data.value.person.photo = url; }
function fieldSaved(field: FieldDef['field'], value: unknown) {
  if (field === 'do_not_call') toast.success(value ? 'Marked do not call. They leave every campaign that has not reached them.' : 'They can be called again.');
  void load();
}

// Integration cards in the rail: one per source that has written to this contact, newest first. A source's card
// shows its latest few changes; the rest open in place. New integrations add a group here and a card in the rail.
const modeLabels: Record<ContactProfile['enrichment'][number]['mode'], string> = { native: 'Built in', sandbox: 'Sample data', live: 'Live' };
const changePreview = 3;
const expanded = ref(new Set<string>());
const integrations = computed(() => {
  const groups = new Map<string, { name: string; mode: ContactProfile['enrichment'][number]['mode']; at: string; changes: ContactProfile['enrichment'] }>();
  for (const item of data.value?.enrichment ?? []) {
    const group = groups.get(item.source) ?? groups.set(item.source, { name: item.source, mode: item.mode, at: item.at, changes: [] }).get(item.source)!;
    group.changes.push(item);
  }
  return [...groups.values()];
});
// Rail rows keep to one line, so a web address drops its scheme and "www." (the full value is in the tooltip).
const shortValue = (value: string | null) => value?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') ?? '';
function toggleChanges(name: string) {
  const next = new Set(expanded.value);
  if (!next.delete(name)) next.add(name);
  expanded.value = next;
}

// Companies card: the contact's companies, primary first, three at a time with "View more" for the rest.
// Managers associate another company (an existing one, or a new one by name), make one primary or remove one,
// through the company endpoints (docs/24-companies.md); the server checks crm_manage on each.
const companyPreview = 3;
const allCompanies = ref(false);
const shownCompanies = computed(() => allCompanies.value ? data.value?.companies ?? [] : (data.value?.companies ?? []).slice(0, companyPreview));
const companyChoices = computed<SelectOption[]>(() => {
  const linked = new Set(data.value?.companies.map((item) => item.id));
  return (data.value?.companyOptions ?? []).filter((item) => !linked.has(item.id)).map((item) => ({ value: item.id, label: item.name, icon: 'companies' }));
});
const associating = ref(false);
const newCompany = ref(false);
const companyPick = ref('');
const companyDraft = ref('');
function startAssociating(on: boolean) { associating.value = on; newCompany.value = !companyChoices.value.length; companyPick.value = ''; companyDraft.value = ''; }
const companyLinks = (id: string) => `${base()}/companies/${id}/contacts`;
const associate = () => act(async () => {
  const person = data.value!.person;
  let id = companyPick.value, name = data.value!.companyOptions.find((item) => item.id === id)?.name ?? '';
  if (newCompany.value) {
    const typed = companyDraft.value.trim().replace(/\s+/g, ' ');
    // A name the workspace already has, in any case, is that company; otherwise it is added first.
    const known = data.value!.companyOptions.find((item) => item.name.toLowerCase() === typed.toLowerCase());
    if (known) { id = known.id; name = known.name; }
    else { const created = await api<{ id: string; name: string }>(`${base()}/companies`, 'POST', { name: typed }); id = created.id; name = created.name; }
  }
  const result = await api<{ primary: boolean }>(companyLinks(id), 'POST', { personId: person.id });
  associating.value = false;
  return `${person.name} associated with ${name}${result.primary ? ' as their primary company' : ''}.`;
});
const canAssociate = computed(() => newCompany.value ? !!companyDraft.value.trim() : !!companyPick.value);
const makePrimary = (item: ContactProfile['companies'][number]) => act(async () => {
  await api(companyLinks(item.id), 'POST', { personId: data.value!.person.id, primary: true });
  return `${item.name} is now ${data.value!.person.name}’s primary company.`;
});
const dissociate = (item: ContactProfile['companies'][number]) => act(async () => {
  await api(companyLinks(item.id), 'DELETE', { personId: data.value!.person.id });
  return `${data.value!.person.name} removed from ${item.name}.`;
});

// The rail has no action buttons of its own: Make lead sits in the Leads card and Enrich in the integration cards.
const canMakeLead = computed(() => !!data.value?.canManage && !data.value.person.doNotCall && !data.value.leads.some((lead) => openLead(lead.status)));

const initials = computed(() => (data.value?.person.name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join(''));
const lastTouch = computed(() => data.value?.activity.find((item) => item.kind === 'call' || item.kind === 'conversation'));

function icon(item: ContactActivity) {
  if (item.kind === 'call') return item.call?.direction === 'outbound' ? 'outbound' : 'inbound';
  return { note: 'note', conversation: 'conversations', campaign: 'campaigns', lead: 'leads', created: 'contacts' }[item.kind] ?? 'note';
}
function badge(item: ContactActivity): [string, string] | null {
  if (!item.status) return null;
  // Ended calls are history (grey); a caller who hung up waiting needs attention; a live call is in progress.
  if (item.kind === 'call') return [callStatus[item.status] ?? item.status, item.status === 'ended' ? 'is-canceled' : item.status === 'abandoned' ? 'is-open' : 'is-closed'];
  if (item.kind === 'conversation') return [talkStatus[item.status] ?? item.status, 'is-' + item.status];
  if (item.kind === 'lead') return [leadLabels[item.status as keyof typeof leadLabels] ?? item.status, 'lead-' + item.status];
  if (item.kind === 'campaign') return [contactStatus[item.status] ?? item.status, 'contact-' + item.status];
  return null;
}
function open(item: ContactActivity) {
  if (item.kind === 'call') emit('quick', { kind: 'call', id: item.id });
  else if (item.kind === 'conversation') emit('quick', { kind: 'conversation', id: item.id });
  else if (item.kind === 'campaign' && item.slug) emit('navigate', page('campaigns', item.slug));
  else if (item.kind === 'lead' && item.slug) emit('navigate', page('leads', item.slug));
}
const opens = (item: ContactActivity) => item.kind === 'call' || item.kind === 'conversation' || ((item.kind === 'campaign' || item.kind === 'lead') && !!item.slug);
const openLabel = (item: ContactActivity) => item.kind === 'call' || item.kind === 'conversation' ? 'Quick view of ' + item.title : 'Open ' + (item.kind === 'lead' ? 'lead' : 'campaign ' + item.title);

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
  busy.value = true;
  try { toast.success(await work()); await load(); }
  catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); }
  finally { busy.value = false; }
}
const makeLead = () => act(async () => {
  await api(`${base()}/leads`, 'POST', { personId: data.value!.person.id });
  return `${data.value!.person.name} is now a lead.`;
});

async function addNote() {
  const body = draft.value.trim();
  if (!body || saving.value || !data.value) return;
  saving.value = true;
  try {
    await api(`${base()}/contacts/${data.value.person.id}/notes`, 'POST', { body });
    draft.value = '';
    if (filter.value !== 'all' && filter.value !== 'notes') filter.value = 'all';
    await load();
  } catch (reason) {
    toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Your note was not saved.');
  } finally { saving.value = false; }
}
function noteKey(event: KeyboardEvent) {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void addNote(); }
}

onMounted(load);
watch(() => props.slug, () => { draft.value = ''; filter.value = 'all'; expanded.value = new Set(); allCompanies.value = false; associating.value = false; void load(); });
onBeforeUnmount(() => { controller.abort(); if (editing.value) emit('drawer', false); });
</script>

<template>
  <div class="contact-profile has-rail">
    <div class="record-main">
      <header class="record-head">
        <div class="record-title">
          <p class="back"><a :href="page('contacts')" @click.prevent="emit('navigate', page('contacts'))">← All contacts</a></p>
          <div class="record-name">
            <template v-if="data">
              <button v-if="data.canManage" type="button" class="record-avatar-edit" aria-label="Edit profile" @click="editing = true">
                <img v-if="data.person.photo" class="record-avatar" :src="data.person.photo" alt="">
                <span v-else class="record-avatar" aria-hidden="true">{{ initials }}</span>
              </button>
              <img v-else-if="data.person.photo" class="record-avatar" :src="data.person.photo" alt="">
              <span v-else class="record-avatar" aria-hidden="true">{{ initials }}</span>
            </template>
            <div>
              <h1 class="record-heading"><span>{{ data?.person.name ?? 'Contact' }}</span><button v-if="data?.canManage" type="button" class="name-edit"
                aria-label="Edit profile" data-tip="Edit profile" @click="editing = true"><Icon name="edit" /></button></h1>
              <p v-if="data" class="subtitle">{{ [data.person.title, data.person.company].filter(Boolean).join(' · ') || segmentLabels[data.person.segment] }}</p>
              <CompanyLinks v-if="data" :company="data.person" :name="data.person.name" />
            </div>
          </div>
          <dl v-if="data" class="record-basics">
            <ContactField v-for="def in contactFields" :key="def.field" :def="def" :can-edit="data.canManage" :tenant="tenant" :person-id="data.person.id" @saved="fieldSaved" />
          </dl>
        </div>
        <section v-if="data" class="record-compose" aria-label="Activity">
          <h2 class="sr-only">Activity</h2>
          <OverflowTabs :items="filters" :model-value="filter" :max="4" label="Show activity" @update:model-value="setFilter" />
          <form v-if="data.canNote" class="note-compose" @submit.prevent="addNote">
            <label class="sr-only" for="contact-note">Add a note</label>
            <textarea id="contact-note" v-model="draft" :maxlength="noteLimit" rows="2" placeholder="Add a note about this contact…" @keydown="noteKey"></textarea>
            <div class="note-compose-foot">
              <span class="hint" :class="{ warn: draft.length > noteLimit - 100 }">{{ draft.length > noteLimit - 300 ? `${noteLimit - draft.length} characters left` : 'Visible to everyone with CRM access. Notes can’t be edited.' }}</span>
              <button class="primary small" :disabled="saving || !draft.trim()">{{ saving ? 'Saving…' : 'Save note' }}</button>
            </div>
          </form>
        </section>
      </header>

      <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page('contacts')" back-label="Back to contacts" @retry="load" @navigate="(url) => emit('navigate', url)" />

      <div v-if="data" class="record" role="region" aria-label="Contact activity and details" tabindex="0">
        <section class="record-about" aria-labelledby="record-about" tabindex="0">
          <h2 id="record-about" class="record-label">About</h2>
          <dl class="record-props">
            <ContactField v-for="def in aboutFields" :key="def.field" :def="def" :can-edit="data.canManage" :tenant="tenant" :person-id="data.person.id" @saved="fieldSaved" />
            <div class="prop"><dt>Owner</dt><dd>{{ data.person.owner ?? 'Unassigned' }}</dd></div>
            <div class="prop"><dt>Source</dt><dd>{{ sourceLabels[data.person.source] ?? data.person.source }}</dd></div>
            <div class="prop"><dt>Last contact</dt><dd>{{ lastTouch ? ago(lastTouch.at) : 'Never' }}</dd></div>
            <div class="prop"><dt>Created</dt><dd>{{ stamp(data.person.createdAt) }}</dd></div>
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
              <component :is="item.kind === 'call' || item.kind === 'conversation' ? 'button' : 'a'" v-if="opens(item)" class="view-button"
                :type="item.kind === 'call' || item.kind === 'conversation' ? 'button' : undefined"
                :href="item.kind === 'campaign' ? page('campaigns', item.slug!) : item.kind === 'lead' ? page('leads', item.slug!) : undefined"
                :aria-label="openLabel(item)" :data-tip="item.kind === 'call' || item.kind === 'conversation' ? 'Quick view' : 'Open'"
                @click.prevent="open(item)"><Icon name="view" /></component>
            </li>
          </ol>
          <p v-else class="empty">{{ filter === 'notes' ? 'No notes yet.' : 'Nothing here yet.' }}</p>
        </section>
      </div>
    </div>

    <aside v-if="data" class="record-rail" aria-label="Related records and integrations" tabindex="0">
      <template v-if="data.talk">
        <h2 class="rail-label">Talk</h2>
        <section class="rail-card talk-card" aria-labelledby="talk-points">
          <header class="rail-card-head">
            <span class="rail-icon tone-pine" aria-hidden="true"><Icon name="target" /></span>
            <h3 id="talk-points">How to talk to {{ firstName }}</h3>
          </header>
          <div class="talk-body">
            <p class="talk-source">
              <template v-if="data.talk.source === 'campaign'">From campaign <a v-if="data.talk.slug" :href="page('campaigns', data.talk.slug)" @click.prevent="emit('navigate', page('campaigns', data.talk.slug!))">{{ data.talk.name }}</a><template v-if="data.talk.client">, for {{ data.talk.client }}’s customers</template></template>
              <template v-else>{{ data.talk.company }} fits <a :href="page('companies') + '?view=ideal-customers'" @click.prevent="emit('navigate', page('companies') + '?view=ideal-customers')">{{ data.talk.name }}</a></template>
            </p>
            <p v-if="data.talk.fit || data.talk.role" class="talk-tags">
              <span v-if="data.talk.fit" class="fit-pill" :class="'band-' + data.talk.fit.band"><b v-if="data.talk.fit.score !== null">{{ data.talk.fit.score }}</b>{{ bandLabel[data.talk.fit.band] }}</span>
              <span v-if="data.talk.role" class="rail-chip" :title="`Their title matches “${data.talk.role}”, a role this profile reaches`">Decision role</span>
            </p>
            <section v-if="data.talk.painPoints"><h4>Their pains</h4><p>{{ data.talk.painPoints }}</p></section>
            <section v-if="data.talk.valueProposition"><h4>What we offer</h4><p>{{ data.talk.valueProposition }}</p></section>
            <section v-if="data.talk.talkTrack"><h4>How to open</h4><p>{{ data.talk.talkTrack }}</p></section>
            <section v-if="data.talk.objections.length"><h4>If they say</h4>
              <dl class="talk-objections"><div v-for="pair in data.talk.objections" :key="pair.objection"><dt>“{{ pair.objection }}”</dt><dd>{{ pair.response }}</dd></div></dl></section>
            <section v-if="data.talk.disqualifiers"><h4>Not a fit when</h4><p>{{ data.talk.disqualifiers }}</p></section>
          </div>
        </section>
      </template>
      <h2 class="rail-label">Related</h2>
      <section class="rail-card" aria-labelledby="related-companies">
        <header class="rail-card-head">
          <span class="rail-icon tone-blue" aria-hidden="true"><Icon name="companies" /></span>
          <h3 id="related-companies">Companies</h3><span class="rail-count">{{ data.companies.length }}</span>
        </header>
        <ul v-if="data.companies.length" class="rail-rows">
          <li v-for="item in shownCompanies" :key="item.id">
            <div><a :href="page('companies', item.slug)" :title="item.name" @click.prevent="emit('navigate', page('companies', item.slug))">{{ item.name }}</a>
              <span v-if="item.industry || item.companySize" class="meta"><span v-if="item.industry">{{ item.industry }}</span><span v-if="item.companySize">{{ item.companySize }} employees</span></span></div>
            <span v-if="item.primary" class="rail-chip" title="Shown as this contact’s company in lists and leads">Primary</span>
            <span v-if="data.canManage" class="rail-actions">
              <button v-if="!item.primary" class="view-button" type="button" :disabled="busy" :aria-label="'Make ' + item.name + ' the primary company'" data-tip="Make primary" @click="makePrimary(item)"><Icon name="check" /></button>
              <button class="view-button" type="button" :disabled="busy" :aria-label="'Remove the association with ' + item.name" data-tip="Remove" @click="dissociate(item)"><Icon name="close" /></button>
            </span>
          </li>
        </ul>
        <p v-else class="rail-empty">No company associated yet.</p>
        <form v-if="associating" class="rail-associate" @submit.prevent="associate">
          <UiSelect v-if="!newCompany" v-model="companyPick" label="Company" placeholder="Choose a company…" :options="companyChoices" />
          <input v-else v-model="companyDraft" type="text" maxlength="120" placeholder="New company name" aria-label="New company name" autocomplete="off">
          <div class="rail-associate-foot">
            <button v-if="companyChoices.length" class="link-button" type="button" @click="newCompany = !newCompany; companyPick = ''; companyDraft = ''">{{ newCompany ? 'Choose from the list' : 'Create a new company' }}</button>
            <button class="ghost small" type="button" :disabled="busy" @click="associating = false">Cancel</button>
            <button class="primary small" :disabled="busy || !canAssociate">Associate</button>
          </div>
        </form>
        <footer v-if="(data.companies.length > companyPreview || data.canManage) && !associating" class="rail-card-foot">
          <button v-if="data.companies.length > companyPreview" class="link-button" type="button" :aria-expanded="allCompanies" @click="allCompanies = !allCompanies">
            {{ allCompanies ? 'Show fewer' : `View more (${data.companies.length - companyPreview})` }} <Icon v-if="!allCompanies" name="arrow" /></button>
          <span v-else>{{ data.companies.length ? 'Primary shows in lists and leads' : 'Not associated' }}</span>
          <button v-if="data.canManage" class="ghost small" type="button" @click="startAssociating(true)"><Icon name="plus" />Associate</button>
        </footer>
      </section>
      <section class="rail-card" aria-labelledby="related-leads">
        <header class="rail-card-head">
          <span class="rail-icon tone-signal" aria-hidden="true"><Icon name="leads" /></span>
          <h3 id="related-leads">Leads</h3><span class="rail-count">{{ data.leads.length }}</span>
        </header>
        <ul v-if="data.leads.length" class="rail-rows">
          <li v-for="lead in data.leads" :key="lead.id">
            <div><a :href="page('leads', lead.slug)" :title="leadSources[lead.source] ?? lead.source" @click.prevent="emit('navigate', page('leads', lead.slug))">{{ leadSources[lead.source] ?? lead.source }}</a>
              <span class="meta" :title="[lead.campaign, lead.owner ?? 'Unassigned', 'opened ' + ago(lead.createdAt)].filter(Boolean).join(' · ')"><span v-if="lead.campaign">{{ lead.campaign }}</span><span>{{ lead.owner ?? 'Unassigned' }}</span><span>opened {{ ago(lead.createdAt) }}</span></span></div>
            <span class="status" :class="'lead-' + lead.status">{{ leadLabels[lead.status] }}</span>
          </li>
        </ul>
        <p v-else-if="!canMakeLead" class="rail-empty">No leads yet.</p>
        <footer v-if="canMakeLead" class="rail-card-foot">
          <span>No open lead</span>
          <button class="ghost small" type="button" :disabled="busy" @click="makeLead"><Icon name="leads" />Make lead</button>
        </footer>
      </section>
      <section class="rail-card" aria-labelledby="related-campaigns">
        <header class="rail-card-head">
          <span class="rail-icon tone-blue" aria-hidden="true"><Icon name="campaigns" /></span>
          <h3 id="related-campaigns">Campaigns</h3><span class="rail-count">{{ data.campaigns.length }}</span>
        </header>
        <ul v-if="data.campaigns.length" class="rail-rows">
          <li v-for="item in data.campaigns" :key="item.slug">
            <div><a :href="page('campaigns', item.slug)" :title="item.name" @click.prevent="emit('navigate', page('campaigns', item.slug))">{{ item.name }}</a>
              <span class="meta"><span>{{ campaignLabels[item.campaignStatus] }}</span><span>{{ item.attempts }} {{ item.attempts === 1 ? 'attempt' : 'attempts' }}</span></span></div>
            <span class="status" :class="'contact-' + item.status">{{ contactStatus[item.status] ?? item.status }}</span>
          </li>
        </ul>
        <p v-else class="rail-empty">Not in any campaign.</p>
      </section>
      <section class="rail-card" aria-labelledby="related-lists">
        <header class="rail-card-head">
          <span class="rail-icon tone-violet" aria-hidden="true"><Icon name="prospecting" /></span>
          <h3 id="related-lists">Prospect lists</h3><span class="rail-count">{{ data.lists.length }}</span>
        </header>
        <ul v-if="data.lists.length" class="rail-rows">
          <li v-for="list in data.lists" :key="list.id">
            <div><strong :title="list.name">{{ list.name }}</strong></div>
            <button class="view-button" type="button" :aria-label="'Quick view of list ' + list.name" data-tip="Quick view" @click="emit('quick', { kind: 'list', id: list.id })"><Icon name="view" /></button>
          </li>
        </ul>
        <p v-else class="rail-empty">Not on any list.</p>
      </section>

      <template v-if="integrations.length || data.canManage">
        <h2 class="rail-label">Integrations</h2>
        <section v-if="!integrations.length" class="rail-card" aria-labelledby="integration-none">
          <header class="rail-card-head">
            <span class="rail-icon tone-pine" aria-hidden="true"><Icon name="enrich" /></span>
            <h3 id="integration-none">Enrichment</h3>
          </header>
          <footer class="rail-card-foot">
            <span>Not enriched yet</span>
            <button class="ghost small" type="button" @click="emit('enrich', [{ id: data.person.id, name: data.person.name }])"><Icon name="enrich" />Enrich</button>
          </footer>
        </section>
        <section v-for="(source, index) in integrations" :key="source.name" class="rail-card" :aria-labelledby="'integration-' + index">
          <header class="rail-card-head">
            <span class="rail-icon tone-pine" aria-hidden="true"><Icon name="enrich" /></span>
            <div class="rail-card-title">
              <h3 :id="'integration-' + index">{{ source.name }}</h3>
              <span>Enrichment · <time :datetime="source.at" :title="stamp(source.at)">{{ ago(source.at) }}</time></span>
            </div>
            <span class="rail-chip" :class="'mode-' + source.mode">{{ modeLabels[source.mode] }}</span>
          </header>
          <ul class="rail-rows rail-changes">
            <li v-for="(item, row) in expanded.has(source.name) ? source.changes : source.changes.slice(0, changePreview)" :key="row">
              <div><span class="rail-field">{{ enrichmentLabels[item.field] }}</span>
                <span class="history-change" :title="(item.from ? item.from + ' → ' : '') + item.to"><span v-if="item.from" class="muted">{{ shortValue(item.from) }} → </span>{{ shortValue(item.to) }}</span>
                <span class="meta"><span>{{ item.by ?? '–' }}</span><span>{{ stamp(item.at) }}</span></span></div>
            </li>
          </ul>
          <footer class="rail-card-foot">
            <button v-if="source.changes.length > changePreview" class="link-button" type="button" :aria-expanded="expanded.has(source.name)" @click="toggleChanges(source.name)">
              {{ expanded.has(source.name) ? 'Show fewer' : `Show all ${source.changes.length} changes` }}</button>
            <span v-else>{{ source.changes.length }} {{ source.changes.length === 1 ? 'field' : 'fields' }} updated</span>
            <button v-if="data.canManage" class="ghost small" type="button" @click="emit('enrich', [{ id: data.person.id, name: data.person.name }])"><Icon name="enrich" />Enrich again</button>
          </footer>
        </section>
      </template>
    </aside>
    <Teleport to="body">
      <Transition name="slide">
        <div v-if="editing && data" class="panel-layer">
          <ProfileEditor :tenant="tenant" kind="contacts" :id="data.person.id" :name="data.person.name" :photo="data.person.photo" :links="profileLinks"
            @close="editing = false" @saved="profileSaved" @photo="photoChanged" />
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
