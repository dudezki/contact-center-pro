<script setup lang="ts">
// An employee's profile at /workspaces/:workspace/directory/:slug, in the contact profile's layout (ContactPage):
// basic details in the header and the left column, edited in place with per-field history (ContactField); the
// activity feed in the center with full-width tabs that overflow into "…"; connections on the right (reporting
// line, teams, this week's schedule, campaigns). Name and contact details live on the person record shared with
// the sign-in (db/migrations/026_persons.sql); work details on the workspace's HR record. The server checks 'hr'
// to read and 'hr_manage' to change (server/hr.ts).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import ContactField, { type FieldDef } from './ContactField.vue';
import Icon from './Icon.vue';
import OverflowTabs from './OverflowTabs.vue';
import ProfileState from './ProfileState.vue';
import { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { ago, campaignLabels, roleLabel, stamp } from './labels';

type Step = { key: string; label: string };
type Employee = {
  id: string; slug: string | null; subject: string; role: string; active: boolean; name: string; firstName: string | null; lastName: string | null;
  email: string | null; phone: string | null; avatarUrl: string | null; title: string; department: string; employment: string | null; status: string;
  location: string; startDate: string | null; onboarding: string[]; signedAt: string | null; teams: { id: string; name: string }[];
};
type Activity = { kind: 'note' | 'change' | 'signed' | 'shift' | 'started'; id: string; at: string; title: string; body?: string; by: string | null;
  from?: string | null; to?: string | null; day?: string; starts?: string; ends?: string };
type Profile = {
  canManage: boolean; steps: Step[]; employee: Employee; reportsTo: { name: string; slug: string | null } | null;
  reports: { name: string; slug: string | null; role: string }[]; shifts: { id: string; day: string; starts: string; ends: string; kind: string }[];
  campaigns: { name: string; slug: string; status: string; manages: boolean }[]; activity: Activity[];
};

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string] }>();

const data = ref<Profile>();
const problem = ref('');
const missing = ref(false);
const notice = ref('');
const busy = ref(false);
const draft = ref('');
const noteProblem = ref('');
const saving = ref(false);
const noteLimit = 2000;
let controller = new AbortController();
const base = () => `/api/tenants/${props.tenant}`;
const page = (section: string, slug = '') => `/workspaces/${props.tenant}/${section}${slug ? '/' + slug : ''}`;

async function load() {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<Profile>(`${base()}/hr-employees/${props.slug}`, 'GET', {}, controller.signal);
    emit('title', data.value.employee.name);
    problem.value = ''; missing.value = false;
  } catch (reason) {
    if (controller.signal.aborted) return;
    missing.value = reason instanceof ApiError && [403, 404].includes(reason.status);
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}
onMounted(load);
watch(() => props.slug, load);
onBeforeUnmount(() => controller.abort());

const statusLabels: Record<string, string> = { onboarding: 'Onboarding', active: 'Active', on_leave: 'On leave', offboarded: 'Offboarded', not_on_file: 'Not on file' };
const statusClass: Record<string, string> = { onboarding: 'is-pending', active: 'is-closed', on_leave: 'is-open', offboarded: 'muted-status', not_on_file: 'muted-status' };
const employmentLabels: Record<string, string> = { full_time: 'Full time', part_time: 'Part time', contractor: 'Contractor' };
const kindLabels: Record<string, string> = { shift: 'Shift', training: 'Training', leave: 'Leave' };
const fieldLabels: Record<string, string> = { full_name: 'Name', first_name: 'First name', last_name: 'Last name', email: 'Work email', phone: 'Phone',
  title: 'Job title', department: 'Department', employment: 'Employment', status: 'Status', location: 'Location', start_date: 'Start date', signed: 'Agreement', onboarding: 'Onboarding' };
const options = (labels: Record<string, string>, skip: string[] = []): SelectOption[] =>
  Object.entries(labels).filter(([value]) => !skip.includes(value)).map(([value, label]) => ({ value, label }));
const formatChange = (field: string, value: string | null | undefined) => value == null ? 'empty'
  : field === 'employment' ? employmentLabels[value] ?? value : field === 'status' ? statusLabels[value] ?? value : value;

// Fields: key is what PATCH /hr-employees/:id takes, field is the history key.
const empty = computed(() => data.value?.canManage ? 'Add' : '–');
const field = (fieldKey: string, key: string, raw: string | null, extra: Partial<FieldDef> = {}): FieldDef =>
  ({ field: fieldKey, key, label: fieldLabels[fieldKey]!, raw, display: raw ?? empty.value, clearable: true, max: 80, ...extra });
const headFields = computed<FieldDef[]>(() => {
  const e = data.value?.employee;
  if (!e) return [];
  return [
    field('email', 'email', e.email, { input: 'email', max: 254, href: e.email ? 'mailto:' + e.email : undefined }),
    field('phone', 'phone', e.phone, { input: 'tel', max: 40, mono: true, href: e.phone ? 'tel:' + e.phone.replace(/[^+\d]/g, '') : undefined }),
    field('title', 'title', e.title || null),
    field('department', 'department', e.department || null, { max: 60 })
  ];
});
const aboutFields = computed<FieldDef[]>(() => {
  const e = data.value?.employee;
  if (!e) return [];
  return [
    field('full_name', 'name', e.name, { clearable: false }),
    field('first_name', 'firstName', e.firstName, { max: 40 }),
    field('last_name', 'lastName', e.lastName, { max: 40 }),
    field('status', 'status', e.status === 'not_on_file' ? null : e.status, { input: 'select', clearable: false, options: options(statusLabels, ['not_on_file']),
      display: statusLabels[e.status]!, format: (v) => statusLabels[v] ?? v }),
    field('employment', 'employment', e.employment, { input: 'select', clearable: false, options: options(employmentLabels),
      display: e.employment ? employmentLabels[e.employment]! : empty.value, format: (v) => employmentLabels[v] ?? v }),
    field('start_date', 'startDate', e.startDate, { input: 'date', mono: true }),
    field('location', 'location', e.location || null)
  ];
});
const patchUrl = computed(() => `${base()}/hr-employees/${data.value?.employee.id}`);
const historyUrl = computed(() => `${base()}/hr-history/${data.value?.employee.id}`);
function fieldSaved() { notice.value = ''; void load(); }

async function patch(body: Record<string, unknown>, message: string) {
  if (!data.value || busy.value) return;
  busy.value = true; problem.value = '';
  try { await api(patchUrl.value, 'PATCH', body); notice.value = message; await load(); }
  catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Nothing was changed.'; }
  finally { busy.value = false; }
}
function toggleStep(key: string, on: boolean) {
  const steps = data.value!.employee.onboarding.filter((step) => step !== key).concat(on ? [key] : []);
  void patch({ onboarding: steps }, '');
}

// Activity feed with full-width tabs.
const filter = ref<'all' | 'notes' | 'changes' | 'schedule' | 'onboarding'>('all');
const groups: Record<typeof filter.value, ((item: Activity) => boolean) | null> = {
  all: null, notes: (item) => item.kind === 'note', changes: (item) => item.kind === 'change' && !['signed', 'onboarding'].includes(item.title),
  schedule: (item) => item.kind === 'shift', onboarding: (item) => ['signed', 'started'].includes(item.kind) || (item.kind === 'change' && ['signed', 'onboarding', 'status'].includes(item.title))
};
const count = (key: typeof filter.value) => (data.value?.activity ?? []).filter((item) => !groups[key] || groups[key]!(item)).length;
const filters = computed(() => ([['all', 'All'], ['notes', 'Notes'], ['changes', 'Profile changes'], ['schedule', 'Schedule'], ['onboarding', 'Onboarding']] as const)
  .map(([key, label]) => ({ key, label, count: count(key) })));
const shown = computed(() => (data.value?.activity ?? []).filter((item) => !groups[filter.value] || groups[filter.value]!(item)));
const setFilter = (key: string) => { filter.value = key as typeof filter.value; };
const dayLabel = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const icon = (item: Activity) => ({ note: 'note', change: 'edit', signed: 'check', shift: 'schedule', started: 'human' })[item.kind];
const title = (item: Activity) => item.kind === 'change' ? `${fieldLabels[item.title] ?? item.title} changed`
  : item.kind === 'shift' ? `${kindLabels[item.title] ?? 'Shift'} scheduled` : item.title;

async function addNote() {
  const body = draft.value.trim();
  if (!body || saving.value || !data.value) return;
  saving.value = true; noteProblem.value = '';
  try { await api(`${base()}/hr-notes/${data.value.employee.id}`, 'POST', { body }); draft.value = ''; await load(); }
  catch (reason) { noteProblem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Your note was not saved.'; }
  finally { saving.value = false; }
}
const noteKey = (event: KeyboardEvent) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void addNote(); } };

const initials = computed(() => (data.value?.employee.name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join(''));
const monday = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();
const thisWeek = computed(() => (data.value?.shifts ?? []).filter((shift) => shift.day >= monday && shift.day <= new Date(Date.parse(monday) + 6 * 864e5).toISOString().slice(0, 10)));
</script>

<template>
  <div class="contact-profile">
    <header class="record-head">
      <div class="record-title">
        <p class="back"><a :href="page('directory')" @click.prevent="emit('navigate', page('directory'))">← Directory</a></p>
        <div class="record-name">
          <img v-if="data?.employee.avatarUrl" class="record-avatar" :src="data.employee.avatarUrl" alt="">
          <span v-else-if="data" class="record-avatar" aria-hidden="true">{{ initials }}</span>
          <div>
            <h1>{{ data?.employee.name ?? 'Employee' }}</h1>
            <p v-if="data" class="subtitle">{{ [data.employee.title, data.employee.department].filter(Boolean).join(' · ') || roleLabel(data.employee.role) }}</p>
          </div>
        </div>
        <dl v-if="data" class="record-basics">
          <ContactField v-for="def in headFields" :key="def.field" :def="def" :can-edit="data.canManage" :tenant="tenant" :person-id="data.employee.id"
            :patch-url="patchUrl" :history-url="historyUrl" @saved="fieldSaved" />
        </dl>
      </div>
      <section v-if="data" class="record-compose" aria-label="Activity">
        <h2 class="sr-only">Activity</h2>
        <OverflowTabs :items="filters" :model-value="filter" label="Show activity" @update:model-value="setFilter" />
        <form v-if="data.canManage" class="note-compose" @submit.prevent="addNote">
          <label class="sr-only" for="hr-note">Add an HR note</label>
          <textarea id="hr-note" v-model="draft" :maxlength="noteLimit" rows="2" placeholder="Add an HR note about this person…" @keydown="noteKey"></textarea>
          <div class="note-compose-foot">
            <span class="hint">Visible to HR and admins in this workspace. Notes can’t be edited.</span>
            <button class="primary small" :disabled="saving || !draft.trim()">{{ saving ? 'Saving…' : 'Save note' }}</button>
          </div>
          <p v-if="noteProblem" class="alert" role="alert">{{ noteProblem }}</p>
        </form>
      </section>
      <div v-if="data" class="actions record-tools">
        <button v-if="data.canManage && !data.employee.signedAt" class="ghost" type="button" :disabled="busy" @click="patch({ sign: true }, 'Signature recorded.')"><Icon name="check" />Record signature</button>
        <a class="ghost button-link" :href="page('schedule')" @click.prevent="emit('navigate', page('schedule'))"><Icon name="schedule" />Schedule</a>
        <span class="status" :class="statusClass[data.employee.status]">{{ statusLabels[data.employee.status] }}</span>
      </div>
    </header>

    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page('directory')" back-label="Back to the directory" @retry="load" @navigate="(url) => emit('navigate', url)" />
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <div v-if="data" class="record" role="region" aria-label="Employee activity and details" tabindex="0">
      <section class="record-about" aria-labelledby="hr-about" tabindex="0">
        <h2 id="hr-about" class="record-label">About</h2>
        <dl class="record-props">
          <ContactField v-for="def in aboutFields" :key="def.field" :def="def" :can-edit="data.canManage" :tenant="tenant" :person-id="data.employee.id"
            :patch-url="patchUrl" :history-url="historyUrl" @saved="fieldSaved" />
          <div class="prop"><dt>Workspace role</dt><dd>{{ roleLabel(data.employee.role) }}</dd></div>
          <div class="prop"><dt>Sign-in</dt><dd class="mono">{{ data.employee.subject }}</dd></div>
          <div class="prop"><dt>Agreement</dt><dd>{{ data.employee.signedAt ? 'Signed ' + stamp(data.employee.signedAt) : 'Not signed' }}</dd></div>
        </dl>
        <div class="record-label-row section-gap"><h2 class="record-label">Onboarding</h2><span>{{ data.employee.onboarding.length }}/{{ data.steps.length }}</span></div>
        <ul class="related-list onboarding-steps">
          <li v-for="step in data.steps" :key="step.key">
            <label class="check"><input type="checkbox" :checked="data.employee.onboarding.includes(step.key)" :disabled="!data.canManage || busy"
              @change="toggleStep(step.key, ($event.target as HTMLInputElement).checked)"> {{ step.label }}</label>
          </li>
        </ul>
      </section>

      <section class="record-feed" aria-label="Activity timeline">
        <ol v-if="shown.length" class="timeline">
          <li v-for="item in shown" :key="item.kind + item.id" :class="'tl-' + item.kind">
            <span class="tl-mark" aria-hidden="true"><Icon :name="icon(item)" /></span>
            <div class="tl-body">
              <div class="tl-head"><strong>{{ title(item) }}</strong>
                <span v-if="item.kind === 'shift'" class="shift-kind" :class="'kind-' + item.title"><span class="mono">{{ item.title === 'leave' ? 'Leave' : item.starts + '–' + item.ends }}</span></span></div>
              <p v-if="item.body" class="tl-text">{{ item.body }}</p>
              <p v-if="item.kind === 'change'" class="tl-detail"><span class="muted">{{ formatChange(item.title, item.from) }} → </span>{{ formatChange(item.title, item.to) }}</p>
              <p v-if="item.kind === 'shift'" class="tl-detail">{{ dayLabel(item.day!) }}</p>
              <p class="tl-meta"><time :datetime="item.at" :title="stamp(item.at)">{{ ago(item.at) }}</time><template v-if="item.by"> · {{ item.by }}</template></p>
            </div>
          </li>
        </ol>
        <p v-else class="empty">{{ filter === 'notes' ? 'No notes yet.' : 'Nothing here yet.' }}</p>
      </section>

      <aside class="record-related" aria-label="Connections" tabindex="0">
        <section aria-labelledby="hr-line">
          <div class="record-label-row"><h2 id="hr-line" class="record-label">Reports to</h2></div>
          <ul v-if="data.reportsTo" class="related-list">
            <li><div><a v-if="data.reportsTo.slug" :href="page('directory', data.reportsTo.slug)" @click.prevent="emit('navigate', page('directory', data.reportsTo!.slug!))">{{ data.reportsTo.name }}</a><strong v-else>{{ data.reportsTo.name }}</strong></div></li>
          </ul>
          <p v-else class="related-empty">Nobody.</p>
        </section>
        <section v-if="data.reports.length" aria-labelledby="hr-reports">
          <div class="record-label-row"><h2 id="hr-reports" class="record-label">Direct reports</h2><span>{{ data.reports.length }}</span></div>
          <ul class="related-list">
            <li v-for="item in data.reports" :key="item.name"><div><a v-if="item.slug" :href="page('directory', item.slug)" @click.prevent="emit('navigate', page('directory', item.slug!))">{{ item.name }}</a>
              <span class="meta"><span>{{ roleLabel(item.role) }}</span></span></div></li>
          </ul>
        </section>
        <section aria-labelledby="hr-teams">
          <div class="record-label-row"><h2 id="hr-teams" class="record-label">Teams</h2><span>{{ data.employee.teams.length }}</span></div>
          <ul v-if="data.employee.teams.length" class="related-list">
            <li v-for="team in data.employee.teams" :key="team.id"><div><a :href="page('teams')" @click.prevent="emit('navigate', page('teams'))">{{ team.name }}</a></div></li>
          </ul>
          <p v-else class="related-empty">Not on a team.</p>
        </section>
        <section aria-labelledby="hr-week">
          <div class="record-label-row"><h2 id="hr-week" class="record-label">This week</h2><span>{{ thisWeek.length }}</span></div>
          <ul v-if="thisWeek.length" class="related-list">
            <li v-for="shift in thisWeek" :key="shift.id"><div><strong>{{ dayLabel(shift.day) }}</strong></div>
              <span class="shift-kind" :class="'kind-' + shift.kind"><span class="mono">{{ shift.kind === 'leave' ? 'Leave' : shift.starts + '–' + shift.ends }}</span></span></li>
          </ul>
          <p v-else class="related-empty">Nothing scheduled.</p>
        </section>
        <section v-if="data.campaigns.length" aria-labelledby="hr-campaigns">
          <div class="record-label-row"><h2 id="hr-campaigns" class="record-label">Campaigns</h2><span>{{ data.campaigns.length }}</span></div>
          <ul class="related-list">
            <li v-for="item in data.campaigns" :key="item.slug"><div><strong>{{ item.name }}</strong>
              <span class="meta"><span>{{ item.manages ? 'Manager' : 'Agent' }}</span><span>{{ campaignLabels[item.status] }}</span></span></div></li>
          </ul>
        </section>
      </aside>
    </div>
  </div>
</template>
