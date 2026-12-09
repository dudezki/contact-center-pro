<script setup lang="ts">
// HR basics (docs/19-hr.md): the employee directory with onboarding and signing, team signing and the weekly
// shift schedule. One component serves /directory, /directory/:slug, /teams and /schedule. The server checks
// the 'hr' and 'hr_manage' permissions on every call; canManage only decides which controls show.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import HrProfile from './HrProfile.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { roleLabel } from './labels';
import { toast } from './toasts';

type Step = { key: string; label: string };
type TeamRef = { id: string; name: string };
type Employee = {
  id: string; slug: string | null; subject: string; role: string; active: boolean; name: string; title: string; department: string;
  employment: string | null; status: string; location: string; startDate: string | null; onboarding: string[]; signedAt: string | null; teams: TeamRef[];
};
type Team = { id: string; name: string; memberIds: string[]; members: number };
type Directory = { canManage: boolean; steps: Step[]; employees: Employee[]; teams: Team[]; week: { shifts: number; hours: number } };
// source: 'schedule' blocks were placed here and can be removed; 'template' and 'override' days come from Schedule templates.
type Shift = { id: string; userId?: string; day: string; starts: string; ends: string; kind: string; breakMinutes?: number; overnight?: boolean; templateId?: string | null;
  source?: 'schedule' | 'template' | 'override'; templateCode?: string | null };
type Template = { id: string; code: string; name: string; starts: string; ends: string; breakMinutes: number };
type Schedule = { canManage: boolean; week: string; days: string[]; teams: TeamRef[]; templates: Template[];
  people: { id: string; slug: string | null; name: string; role: string; teams: TeamRef[]; shifts: Shift[] }[] };
type Profile = { canManage: boolean; steps: Step[]; employee: Employee; shifts: Shift[] };

const props = defineProps<{ tenant: string; page: 'directory' | 'teams' | 'schedule'; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string]; drawer: [open: boolean] }>();

const statusLabels: Record<string, string> = { onboarding: 'Onboarding', active: 'Active', on_leave: 'On leave', offboarded: 'Offboarded', not_on_file: 'Not on file' };
const statusClass: Record<string, string> = { onboarding: 'is-pending', active: 'is-closed', on_leave: 'is-open', offboarded: 'muted-status', not_on_file: 'muted-status' };
const employmentLabels: Record<string, string> = { full_time: 'Full time', part_time: 'Part time', contractor: 'Contractor' };
const kindLabels: Record<string, string> = { shift: 'Shift', training: 'Training', leave: 'Leave' };
const option = (labels: Record<string, string>, skip: string[] = []): SelectOption[] =>
  Object.entries(labels).filter(([value]) => !skip.includes(value)).map(([value, label]) => ({ value, label }));

const directory = ref<Directory>();
const schedule = ref<Schedule>();
const profile = ref<Profile>();
const problem = ref('');
const busy = ref(false);
const filter = ref('all');
let controller = new AbortController();
const base = computed(() => `/api/tenants/${props.tenant}`);
const pageUrl = (part: string, slug = '') => `/workspaces/${props.tenant}/${part}${slug ? '/' + slug : ''}`;
const today = () => new Date().toISOString().slice(0, 10);
const week = ref(today());
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function load() {
  controller.abort(); controller = new AbortController();
  const signal = controller.signal;
  try {
    if (props.page === 'directory' && props.slug) {
      return;
    } else if (props.page === 'schedule') {
      schedule.value = await api<Schedule>(`${base.value}/hr-shifts/${week.value}`, 'GET', {}, signal);
    } else {
      directory.value = await api<Directory>(`${base.value}/hr-employees`, 'GET', {}, signal);
    }
    problem.value = '';
  } catch (reason) {
    if (!signal.aborted) problem.value = describe(reason);
  }
}
onMounted(load);
watch(() => [props.page, props.slug], () => { void load(); });
onBeforeUnmount(() => controller.abort());

// Directory
const employees = computed(() => (directory.value?.employees ?? []).filter((item) => filter.value === 'all' || item.status === filter.value));
const counts = computed(() => {
  const list = directory.value?.employees ?? [];
  return { total: list.filter((item) => item.active).length, onboarding: list.filter((item) => item.status === 'onboarding').length,
    leave: list.filter((item) => item.status === 'on_leave').length, unsigned: list.filter((item) => item.active && !item.signedAt).length };
});
const filterOptions = computed(() => [{ value: 'all', label: 'Everyone' }, ...option(statusLabels)]);
const progress = (item: Employee, steps: Step[]) => `${item.onboarding.filter((key) => steps.some((step) => step.key === key)).length}/${steps.length}`;

// Employee drawer: summary and HR edits.
type EmployeeForm = { employee: Employee; name: string; title: string; department: string; employment: string; status: string; location: string; startDate: string; onboarding: string[] };
const editing = ref<EmployeeForm>();
function openEmployee(item: Employee) {
  editing.value = { employee: item, name: item.name, title: item.title, department: item.department, employment: item.employment ?? 'full_time',
    status: item.status === 'not_on_file' ? 'onboarding' : item.status, location: item.location, startDate: item.startDate ?? '', onboarding: [...item.onboarding] };
}
async function saveEmployee(sign = false) {
  const form = editing.value;
  if (!form) return;
  busy.value = true;
  try {
    await api(`${base.value}/hr-employees/${form.employee.id}`, 'PATCH', {
      name: form.name, title: form.title, department: form.department, employment: form.employment, status: form.status,
      location: form.location, startDate: form.startDate || null, onboarding: form.onboarding, sign });
    toast.success(sign ? `${form.name} signed their agreement.` : `Saved ${form.name}.`);
    editing.value = undefined;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

// Teams: sign agents on and off, or start a new team.
type TeamForm = { id: string | null; name: string; memberIds: string[] };
const teamForm = ref<TeamForm>();
const signable = computed(() => (directory.value?.employees ?? []).filter((item) => item.active && item.status !== 'offboarded'));
const nameOf = (id: string) => directory.value?.employees.find((item) => item.id === id)?.name ?? 'Former member';
function openTeam(team?: Team) { teamForm.value = { id: team?.id ?? null, name: team?.name ?? '', memberIds: [...(team?.memberIds ?? [])] }; }
async function saveTeam() {
  const form = teamForm.value;
  if (!form) return;
  busy.value = true;
  try {
    if (form.id) await api(`${base.value}/hr-teams/${form.id}`, 'PUT', { memberIds: form.memberIds });
    else await api(`${base.value}/hr-teams`, 'POST', { name: form.name, memberIds: form.memberIds });
    toast.success(`${form.name || 'Team'}: ${form.memberIds.length} signed.`);
    teamForm.value = undefined;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

// Schedule
const dayLabel = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString([], { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
const weekLabel = computed(() => schedule.value ? `${new Date(schedule.value.days[0] + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' })} – ${new Date(schedule.value.days[6] + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}` : '');
const teamFilter = ref('');
const teamOptions = computed(() => [{ value: '', label: 'All teams' }, ...(schedule.value?.teams ?? []).map((team) => ({ value: team.id, label: team.name }))]);
const rows = computed(() => (schedule.value?.people ?? []).filter((item) => !teamFilter.value || item.teams.some((team) => team.id === teamFilter.value)));
// Paid hours: an end at or before the start runs past midnight; the block's unpaid break comes off.
const minutesOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const hours = (shifts: Shift[]) => Math.round(shifts.filter((shift) => shift.kind === 'shift').reduce((sum, shift) =>
  sum + (((minutesOf(shift.ends) - minutesOf(shift.starts) + 1440) % 1440 || 1440) - (shift.breakMinutes ?? 0)) / 60, 0) * 10) / 10;
function shiftWeek(days: number) {
  const date = new Date((schedule.value?.week ?? week.value) + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  week.value = days ? date.toISOString().slice(0, 10) : today();
  void load();
}
type ShiftForm = { userId: string; name: string; day: string; starts: string; ends: string; kind: string; templateId: string; breakMinutes: number };
const shiftForm = ref<ShiftForm>();
const templateOptions = computed<SelectOption[]>(() => (schedule.value?.templates ?? []).map((item) =>
  ({ value: item.id, label: `${item.code} · ${item.name}` })));
const dayOptions = computed(() => (schedule.value?.days ?? []).map((day) => ({ value: day, label: dayLabel(day) })));
function openShift(person: { id: string; name: string }, day: string) {
  shiftForm.value = { userId: person.id, name: person.name, day, starts: '09:00', ends: '18:00', kind: 'shift', templateId: '', breakMinutes: 60 };
}
// Picking a template fills in its times and break; editing a time afterwards makes it a one-off block.
watch(() => shiftForm.value?.templateId, (id) => {
  const form = shiftForm.value, item = schedule.value?.templates.find((template) => template.id === id);
  if (form && item) { form.starts = item.starts; form.ends = item.ends; form.breakMinutes = item.breakMinutes; }
});
watch(() => [shiftForm.value?.starts, shiftForm.value?.ends], () => {
  const form = shiftForm.value, item = schedule.value?.templates.find((template) => template.id === form?.templateId);
  if (form && item && (form.starts !== item.starts || form.ends !== item.ends)) form.templateId = '';
});
async function saveShift() {
  const form = shiftForm.value;
  if (!form) return;
  busy.value = true;
  try {
    await api(`${base.value}/hr-shifts`, 'POST', form.kind === 'shift' && form.templateId
      ? { userId: form.userId, day: form.day, kind: form.kind, templateId: form.templateId }
      : { userId: form.userId, day: form.day, starts: form.starts, ends: form.ends, kind: form.kind, ...(form.kind === 'shift' ? { breakMinutes: Number(form.breakMinutes) } : {}) });
    toast.success(`Added a ${kindLabels[form.kind]!.toLowerCase()} for ${form.name}.`);
    shiftForm.value = undefined;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
async function removeShift(shift: Shift) {
  busy.value = true;
  try { await api(`${base.value}/hr-shifts/${shift.id}`, 'DELETE'); toast.success('Removed from the schedule.'); await load(); }
  catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
// Roster: one template for several people over a date range, on chosen weekdays. Clashes are skipped, not replaced.
type RosterForm = { templateId: string; userIds: string[]; from: string; to: string; weekdays: number[] };
const rosterForm = ref<RosterForm>();
const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function openRoster() {
  const days = schedule.value?.days ?? [];
  rosterForm.value = { templateId: schedule.value?.templates[0]?.id ?? '', userIds: rows.value.map((person) => person.id),
    from: days[0] ?? today(), to: days[6] ?? today(), weekdays: [0, 1, 2, 3, 4] };
}
async function saveRoster() {
  const form = rosterForm.value;
  if (!form) return;
  busy.value = true;
  try {
    const result = await api<{ added: number; skipped: number }>(`${base.value}/hr-shifts/roster`, 'POST',
      { templateId: form.templateId, userIds: form.userIds, from: form.from, to: form.to, weekdays: [...form.weekdays].sort() });
    toast.success(`Added ${result.added} ${result.added === 1 ? 'shift' : 'shifts'}${result.skipped ? `, skipped ${result.skipped} that clashed with existing blocks` : ''}.`);
    rosterForm.value = undefined;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
watch(() => !!(editing.value || teamForm.value || shiftForm.value || rosterForm.value), (open) => emit('drawer', open));
</script>

<template>
  <!-- Employee profile: the contact profile layout (web/HrProfile.vue) -->
  <HrProfile v-if="page === 'directory' && slug" :tenant="tenant" :slug="slug" @navigate="(url) => emit('navigate', url)" @title="(name) => emit('title', name)" />

  <!-- Directory and Teams share one read -->
  <template v-else-if="page === 'directory' || page === 'teams'">
    <div class="page-head">
      <div>
        <h1>{{ page === 'directory' ? 'Directory' : 'Teams' }}</h1>
        <p class="subtitle">{{ page === 'directory' ? 'Everyone in the workspace, their onboarding and whether they have signed.' : 'Sign agents onto the teams that staff campaigns and shifts.' }}</p>
      </div>
      <div v-if="page === 'teams' && directory?.canManage" class="actions"><button class="primary" type="button" @click="openTeam()">New team</button></div>
      <div v-else-if="page === 'directory'" class="actions"><UiSelect v-model="filter" label="Filter by status" :options="filterOptions" /></div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!directory && !problem" class="skeleton" role="status"><span class="sr-only">Loading…</span><i></i><i></i><i></i></div>
    <template v-if="directory && page === 'directory'">
      <dl class="kpis">
        <div class="kpi"><dt>Headcount</dt><dd>{{ counts.total }}</dd><span class="kpi-note">active members</span></div>
        <div class="kpi"><dt>Onboarding</dt><dd>{{ counts.onboarding }}</dd><span class="kpi-note">new hires in progress</span></div>
        <div class="kpi"><dt>Not signed</dt><dd>{{ counts.unsigned }}</dd><span class="kpi-note">agreements outstanding</span></div>
        <div class="kpi"><dt>Scheduled</dt><dd>{{ directory.week.hours }}<small>h</small></dd><span class="kpi-note">{{ directory.week.shifts }} shifts this week · {{ counts.leave }} on leave</span></div>
      </dl>
      <div class="table-wrap bleed section-gap"><table v-cards class="inbox" aria-label="Employees">
        <thead><tr><th scope="col">Employee</th><th scope="col" class="hide-sm">Role</th><th scope="col" class="hide-sm">Department</th><th scope="col">Status</th><th scope="col">Onboarding</th><th scope="col" class="hide-sm">Teams</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
        <tbody><tr v-for="item in employees" :key="item.id" :class="{ inactive: !item.active }">
          <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ item.name.slice(0, 1) }}</span><span><strong>{{ item.name }}</strong><span class="meta"><span>{{ item.title || roleLabel(item.role) }}</span></span></span></span></td>
          <td class="hide-sm">{{ roleLabel(item.role) }}</td>
          <td class="hide-sm">{{ item.department || '–' }}</td>
          <td><span class="status" :class="statusClass[item.status]">{{ statusLabels[item.status] }}</span></td>
          <td><span class="mono">{{ progress(item, directory.steps) }}</span> <span v-if="!item.signedAt" class="muted">· unsigned</span></td>
          <td class="hide-sm">{{ item.teams.map((team) => team.name).join(', ') || '–' }}</td>
          <td class="view-col"><span class="view-actions">
            <button class="view-button" type="button" :aria-label="'Quick view ' + item.name" data-tip="Quick view" @click="openEmployee(item)"><Icon :name="directory.canManage ? 'edit' : 'view'" /></button>
            <a v-if="item.slug" class="view-button" :href="pageUrl('directory', item.slug)" :aria-label="'Open ' + item.name" data-tip="Open profile" @click.prevent="emit('navigate', pageUrl('directory', item.slug!))"><Icon name="arrow" /></a>
          </span></td>
        </tr></tbody>
      </table></div>
    </template>
    <template v-if="directory && page === 'teams'">
      <div class="table-wrap bleed"><table v-cards class="inbox" aria-label="Teams">
        <thead><tr><th scope="col">Team</th><th scope="col">Signed agents</th><th scope="col" class="numeric">Size</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="team in directory.teams" :key="team.id">
          <td><strong>{{ team.name }}</strong></td>
          <td>{{ team.memberIds.map(nameOf).join(', ') || 'Nobody yet' }}</td>
          <td class="numeric">{{ team.members }}</td>
          <td class="view-col"><button v-if="directory.canManage" class="view-button" type="button" :aria-label="'Sign agents to ' + team.name" data-tip="Sign agents" @click="openTeam(team)"><Icon name="edit" /></button></td>
        </tr></tbody>
      </table></div>
    </template>
  </template>

  <!-- Weekly schedule -->
  <template v-else-if="page === 'schedule'">
    <div class="page-head">
      <div><h1>Schedule</h1><p class="subtitle">{{ weekLabel || 'Weekly shifts' }}{{ schedule?.canManage ? ' · select a day to add a shift' : '' }}</p></div>
      <div class="actions">
        <UiSelect v-model="teamFilter" label="Filter by team" :options="teamOptions" />
        <button v-if="schedule?.canManage && schedule.templates.length" class="ghost" type="button" @click="openRoster">Assign roster</button>
        <button class="ghost" type="button" aria-label="Previous week" @click="shiftWeek(-7)"><Icon name="back" /></button>
        <button class="ghost" type="button" @click="shiftWeek(0)">This week</button>
        <button class="ghost" type="button" aria-label="Next week" @click="shiftWeek(7)"><Icon name="arrow" /></button>
      </div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!schedule && !problem" class="skeleton" role="status"><span class="sr-only">Loading schedule…</span><i></i><i></i><i></i></div>
    <div v-if="schedule" class="table-wrap bleed"><table v-cards class="inbox schedule-table" aria-label="Weekly schedule">
      <thead><tr><th scope="col">Person</th><th v-for="day in schedule.days" :key="day" scope="col" :class="{ today: day === today() }">{{ dayLabel(day) }}</th><th scope="col" class="numeric">Hours</th></tr></thead>
      <tbody><tr v-for="person in rows" :key="person.id">
        <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ person.name.slice(0, 1) }}</span><span><strong>{{ person.name }}</strong><span class="meta"><span>{{ person.teams.map((team) => team.name).join(', ') || roleLabel(person.role) }}</span></span></span></span></td>
        <td v-for="day in schedule.days" :key="day" class="shift-cell" :data-label="dayLabel(day)">
          <span v-for="shift in person.shifts.filter((item) => item.day === day)" :key="shift.id" class="shift-kind" :class="['kind-' + shift.kind, { 'from-template': shift.source && shift.source !== 'schedule' }]"
            :data-tip="shift.source === 'template' ? 'From template ' + shift.templateCode : shift.source === 'override' ? 'Day override' : undefined">
            <span class="mono">{{ shift.kind === 'leave' ? 'Leave' : shift.starts + '–' + shift.ends }}</span><template v-if="shift.ends <= shift.starts && shift.kind !== 'leave'"><sup class="next-day" aria-hidden="true">+1</sup><span class="sr-only"> (ends the next day)</span></template><span v-if="shift.kind === 'training'" class="sr-only"> training</span>
            <button v-if="schedule.canManage && (!shift.source || shift.source === 'schedule')" type="button" class="chip-remove" :aria-label="'Remove ' + kindLabels[shift.kind] + ' for ' + person.name + ' on ' + dayLabel(day)" :disabled="busy" @click="removeShift(shift)"><Icon name="close" /></button>
          </span>
          <button v-if="schedule.canManage" type="button" class="add-shift" :aria-label="'Add a shift for ' + person.name + ' on ' + dayLabel(day)" @click="openShift(person, day)"><Icon name="plus" /></button>
        </td>
        <td class="numeric mono">{{ hours(person.shifts) }}</td>
      </tr></tbody>
    </table></div>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="editing" class="panel-layer">
        <QuickView :title="editing.employee.name" @close="editing = undefined">
          <template #eyebrow>{{ statusLabels[editing.employee.status] }} · {{ roleLabel(editing.employee.role) }}</template>
          <form id="hr-employee" class="side-form" @submit.prevent="saveEmployee(false)">
            <fieldset :disabled="!directory?.canManage && !profile?.canManage" class="side-form">
              <label>Full name<input v-model="editing.name" required maxlength="80"></label>
              <div class="pair"><label>Job title<input v-model="editing.title" maxlength="80"></label><label>Department<input v-model="editing.department" maxlength="60"></label></div>
              <div class="pair">
                <label>Employment<UiSelect v-model="editing.employment" label="Employment" :options="option(employmentLabels)" /></label>
                <label>Status<UiSelect v-model="editing.status" label="Status" :options="option(statusLabels, ['not_on_file'])" /></label>
              </div>
              <div class="pair"><label>Start date<input v-model="editing.startDate" type="date"></label><label>Location<input v-model="editing.location" maxlength="80"></label></div>
              <fieldset class="check-list">
                <legend>Onboarding</legend>
                <label v-for="step in (directory ?? profile)?.steps" :key="step.key" class="check"><input v-model="editing.onboarding" type="checkbox" :value="step.key"> {{ step.label }}</label>
              </fieldset>
            </fieldset>
          </form>
          <p class="hint side-form">{{ editing.employee.signedAt ? 'Agreement signed ' + new Date(editing.employee.signedAt).toLocaleString() + '.' : 'The agreement is not signed yet. Signing is simulated in this demo.' }}</p>
          <template #footer>
            <a v-if="editing.employee.slug && page !== 'directory' || (editing.employee.slug && !slug)" class="text-action" :href="pageUrl('directory', editing.employee.slug!)" @click.prevent="emit('navigate', pageUrl('directory', editing.employee.slug!)); editing = undefined">Open profile</a>
            <span class="foot-spacer"></span>
            <template v-if="directory?.canManage || profile?.canManage">
              <button v-if="!editing.employee.signedAt" class="ghost" type="button" :disabled="busy" @click="saveEmployee(true)">Record signature</button>
              <button class="primary" type="submit" form="hr-employee" :disabled="busy">Save</button>
            </template>
          </template>
        </QuickView>
      </div>
      <div v-else-if="teamForm" class="panel-layer">
        <QuickView :title="teamForm.id ? teamForm.name : 'New team'" @close="teamForm = undefined">
          <template #eyebrow>Team signing · {{ teamForm.memberIds.length }} selected</template>
          <form id="hr-team" class="side-form" @submit.prevent="saveTeam">
            <label v-if="!teamForm.id">Team name<input v-model="teamForm.name" required maxlength="60"></label>
            <fieldset class="check-list">
              <legend>Signed agents</legend>
              <label v-for="item in signable" :key="item.id" class="check"><input v-model="teamForm.memberIds" type="checkbox" :value="item.id">
                <span>{{ item.name }}</span><span class="muted">{{ roleLabel(item.role) }}{{ item.status === 'onboarding' ? ' · onboarding' : '' }}</span></label>
            </fieldset>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="hr-team" :disabled="busy">Save team</button></template>
        </QuickView>
      </div>
      <div v-else-if="shiftForm" class="panel-layer">
        <QuickView :title="'Add to ' + shiftForm.name + '’s schedule'" @close="shiftForm = undefined">
          <template #eyebrow>Schedule · {{ weekLabel }}</template>
          <form id="hr-shift" class="side-form" @submit.prevent="saveShift">
            <label>Day<UiSelect v-model="shiftForm.day" label="Day" :options="dayOptions" /></label>
            <label>Type<UiSelect v-model="shiftForm.kind" label="Type" :options="option(kindLabels)" /></label>
            <label v-if="shiftForm.kind === 'shift' && templateOptions.length">Template<UiSelect v-model="shiftForm.templateId" label="Template" :options="[{ value: '', label: 'Custom times' }, ...templateOptions]" /></label>
            <div class="pair pair-even"><label>Starts<input v-model="shiftForm.starts" type="time" required></label><label>Ends<input v-model="shiftForm.ends" type="time" required></label></div>
            <label v-if="shiftForm.kind === 'shift'">Unpaid break (minutes)<input v-model.number="shiftForm.breakMinutes" type="number" min="0" max="180" step="5" :disabled="!!shiftForm.templateId"></label>
            <p class="hint">An end at or before the start runs past midnight, as night shifts do.</p>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="hr-shift" :disabled="busy">Add</button></template>
        </QuickView>
      </div>
      <div v-else-if="rosterForm" class="panel-layer">
        <QuickView title="Assign roster" @close="rosterForm = undefined">
          <form id="hr-roster" class="side-form" @submit.prevent="saveRoster">
            <label>Template<UiSelect v-model="rosterForm.templateId" label="Template" :options="templateOptions" /></label>
            <div class="pair pair-even"><label>From<input v-model="rosterForm.from" type="date" required></label><label>To<input v-model="rosterForm.to" type="date" :min="rosterForm.from" required></label></div>
            <fieldset class="weekday-picks">
              <legend>Days</legend>
              <label v-for="(name, index) in weekdayNames" :key="name" class="check"><input v-model="rosterForm.weekdays" type="checkbox" :value="index"> {{ name }}</label>
            </fieldset>
            <fieldset class="check-list">
              <legend>People · {{ rosterForm.userIds.length }} selected</legend>
              <label v-for="person in schedule?.people ?? []" :key="person.id" class="check"><input v-model="rosterForm.userIds" type="checkbox" :value="person.id">
                <span>{{ person.name }}</span><span class="muted">{{ person.teams.map((team) => team.name).join(', ') || roleLabel(person.role) }}</span></label>
            </fieldset>
            <p class="hint">Up to 63 days at a time. Days where someone already has an overlapping block are skipped.</p>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="hr-roster" :disabled="busy || !rosterForm.userIds.length || !rosterForm.weekdays.length || !rosterForm.templateId">Assign</button></template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
