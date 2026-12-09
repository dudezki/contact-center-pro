<script setup lang="ts">
// HR basics (docs/19-hr.md): the employee directory with onboarding and signing, team signing and the weekly
// shift schedule. One component serves /directory, /directory/:slug, /teams and /schedule. The server checks
// the 'hr' and 'hr_manage' permissions on every call; canManage only decides which controls show. The schedule is
// read-only here: schedules change on Schedule templates (assignments and day overrides), and a day cell opens
// that person's logins for the day.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import HrProfile from './HrProfile.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { roleLabel } from './labels';
import { toast } from './toasts';
import { clockTime, dayLabel as longDay, duration, statusClass as dayStatusClass, statusLabels as dayStatusLabels } from './attendance-format';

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
type Person = { id: string; slug: string | null; name: string; role: string; teams: TeamRef[]; logins: boolean; shifts: Shift[] };
type Schedule = { canManage: boolean; week: string; days: string[]; teams: TeamRef[]; people: Person[] };
// One day of GET dtr/:user/:day~:day (server/attendance.ts), as the day drawer shows it.
type LoginEntry = { id: string; kind: 'work' | 'break'; startedAt: string; endedAt: string | null; source: string };
type LoginDay = { date: string; status: string; firstIn: string | null; lastOut: string | null; workedMinutes: number; breakMinutes: number;
  lateMinutes: number; undertimeMinutes: number; otMinutes: number; otPendingMinutes: number; ndMinutes: number; ndOtMinutes: number;
  shifts: { id: string; kind: string; label: string; breakMinutes: number; source?: string }[]; entries: LoginEntry[] };
type DayView = { person: Person; day: string; timezone: string; record: LoginDay | null };
type Profile = { canManage: boolean; steps: Step[]; employee: Employee; shifts: Shift[] };

const props = defineProps<{ tenant: string; page: 'directory' | 'teams' | 'schedule'; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string]; drawer: [open: boolean] }>();

const statusLabels: Record<string, string> = { onboarding: 'Onboarding', active: 'Active', on_leave: 'On leave', offboarded: 'Offboarded', not_on_file: 'Not on file' };
const statusClass: Record<string, string> = { onboarding: 'is-pending', active: 'is-closed', on_leave: 'is-open', offboarded: 'muted-status', not_on_file: 'muted-status' };
const employmentLabels: Record<string, string> = { full_time: 'Full time', part_time: 'Part time', contractor: 'Contractor' };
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
watch(() => [props.page, props.slug], () => { closeDay(); void load(); });
onBeforeUnmount(() => { controller.abort(); closeDay(); });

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
// A day cell opens that person's logins for the day: the schedule it was measured against, the clock-ins and breaks,
// and the day's figures. Times show in the workspace's HR time zone (web/attendance-format.ts).
const dayView = ref<DayView>();
const dayLoading = ref(false);
let dayController = new AbortController();
async function openDay(person: Person, day: string) {
  dayController.abort(); dayController = new AbortController();
  const signal = dayController.signal;
  dayView.value = { person, day, timezone: '', record: null };
  dayLoading.value = true;
  try {
    const result = await api<{ timezone: string; days: LoginDay[] }>(`${base.value}/dtr/${person.id}/${day}~${day}`, 'GET', {}, signal);
    if (dayView.value?.person.id === person.id && dayView.value.day === day) dayView.value = { person, day, timezone: result.timezone, record: result.days[0] ?? null };
  } catch (reason) {
    if (signal.aborted) return;
    toast.error(describe(reason));
    dayView.value = undefined;
  } finally { if (!signal.aborted) dayLoading.value = false; }
}
function closeDay() { dayController.abort(); dayView.value = undefined; dayLoading.value = false; }
const entryKind = (entry: LoginEntry) => entry.kind === 'break' ? 'Break' : 'Work';
const entrySource: Record<string, string> = { clock: 'Time clock', hr: 'Entered by HR', correction: 'Corrected' };
const entryLength = (entry: LoginEntry) => entry.endedAt ? duration(Math.round((Date.parse(entry.endedAt) - Date.parse(entry.startedAt)) / 60_000)) : 'Open';
const shiftSource = (source?: string) => source === 'template' ? 'From template' : source === 'override' ? 'Day override' : source === 'leave' ? 'Approved leave' : source === 'schedule' ? 'Placed on the schedule' : '';
watch(() => !!(editing.value || teamForm.value || dayView.value), (open) => emit('drawer', open));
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
      <div><h1>Schedule</h1><p class="subtitle">{{ weekLabel || 'Weekly shifts' }}{{ schedule?.people.some((person) => person.logins) ? ' · select a day to see that person’s logins' : '' }}</p></div>
      <div class="actions">
        <UiSelect v-model="teamFilter" label="Filter by team" :options="teamOptions" />
        <a v-if="schedule?.canManage" class="ghost button-link" :href="pageUrl('schedule-templates')" @click.prevent="emit('navigate', pageUrl('schedule-templates'))"><Icon name="schedule-templates" />Change schedules</a>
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
        <td v-for="day in schedule.days" :key="day" class="shift-cell" :class="{ 'is-viewing': dayView?.person.id === person.id && dayView.day === day }" :data-label="dayLabel(day)">
          <component :is="person.logins ? 'button' : 'div'" :type="person.logins ? 'button' : undefined" class="shift-day"
            :aria-label="person.logins ? 'Logins for ' + person.name + ' on ' + dayLabel(day) : undefined" @click="person.logins && openDay(person, day)">
            <span v-for="shift in person.shifts.filter((item) => item.day === day)" :key="shift.id" class="shift-kind" :class="['kind-' + shift.kind, { 'from-template': shift.source && shift.source !== 'schedule' }]"
              :data-tip="shift.source === 'template' ? 'From template ' + shift.templateCode : shift.source === 'override' ? 'Day override' : undefined">
              <span class="mono">{{ shift.kind === 'leave' ? 'Leave' : shift.starts + '–' + shift.ends }}</span><template v-if="shift.ends <= shift.starts && shift.kind !== 'leave'"><sup class="next-day" aria-hidden="true">+1</sup><span class="sr-only"> (ends the next day)</span></template><span v-if="shift.kind === 'training'" class="sr-only"> training</span>
            </span>
            <span v-if="!person.shifts.some((item) => item.day === day)" class="shift-off">Off</span>
          </component>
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
      <div v-else-if="dayView" class="panel-layer">
        <QuickView :title="dayView.person.name" @close="closeDay">
          <template #eyebrow>Logins · {{ longDay(dayView.day, true) }}</template>
          <div v-if="dayLoading" class="skeleton side-pad" role="status"><span class="sr-only">Loading logins…</span><i></i><i></i><i></i></div>
          <template v-else-if="dayView.record">
            <dl class="side-facts">
              <div class="wide"><dt>Status</dt><dd><span class="status" :class="dayStatusClass[dayView.record.status]">{{ dayStatusLabels[dayView.record.status] ?? dayView.record.status }}</span></dd></div>
              <div><dt>First in</dt><dd class="mono">{{ clockTime(dayView.record.firstIn, dayView.timezone) }}</dd></div>
              <div><dt>Last out</dt><dd class="mono">{{ dayView.record.entries.some((entry) => entry.kind === 'work' && !entry.endedAt) ? 'Still in' : clockTime(dayView.record.lastOut, dayView.timezone) }}</dd></div>
              <div><dt>Worked</dt><dd class="mono">{{ duration(dayView.record.workedMinutes) }}</dd></div>
              <div><dt>Break</dt><dd class="mono">{{ duration(dayView.record.breakMinutes) }}</dd></div>
              <div><dt>Late</dt><dd class="mono">{{ duration(dayView.record.lateMinutes) }}</dd></div>
              <div><dt>Undertime</dt><dd class="mono">{{ duration(dayView.record.undertimeMinutes) }}</dd></div>
              <div><dt>Overtime</dt><dd class="mono">{{ duration(dayView.record.otMinutes) }}<span v-if="dayView.record.otPendingMinutes" class="meta">{{ duration(dayView.record.otPendingMinutes) }} waiting</span></dd></div>
              <div><dt>Night differential</dt><dd class="mono">{{ duration(dayView.record.ndMinutes + dayView.record.ndOtMinutes) }}</dd></div>
            </dl>
            <section class="side-section" aria-labelledby="day-schedule">
              <h3 id="day-schedule">Schedule</h3>
              <ul v-if="dayView.record.shifts.length" class="side-list">
                <li v-for="shift in dayView.record.shifts" :key="shift.id"><span class="mono">{{ shift.label }}</span><span class="muted">{{ shiftSource(shift.source) }}{{ shift.kind === 'shift' && shift.breakMinutes ? ' · ' + shift.breakMinutes + ' min break' : '' }}</span></li>
              </ul>
              <p v-else class="empty">Rest day: nothing scheduled.</p>
            </section>
            <section class="side-section" aria-labelledby="day-logins">
              <h3 id="day-logins">Logins <span class="muted">{{ dayView.record.entries.length }}</span></h3>
              <table v-if="dayView.record.entries.length" class="side-table">
                <thead><tr><th scope="col">Type</th><th scope="col">In</th><th scope="col">Out</th><th scope="col" class="numeric">Length</th></tr></thead>
                <tbody><tr v-for="entry in dayView.record.entries" :key="entry.id">
                  <td>{{ entryKind(entry) }}<span class="meta">{{ entrySource[entry.source] ?? entry.source }}</span></td>
                  <td class="mono">{{ clockTime(entry.startedAt, dayView.timezone) }}</td>
                  <td class="mono">{{ entry.endedAt ? clockTime(entry.endedAt, dayView.timezone) : '–' }}</td>
                  <td class="numeric mono">{{ entryLength(entry) }}</td>
                </tr></tbody>
              </table>
              <p v-else class="empty">{{ dayView.record.status === 'upcoming' ? 'This day has not started yet.' : 'No logins this day.' }}</p>
              <p v-if="dayView.timezone" class="hint">Times in {{ dayView.timezone }}.</p>
            </section>
          </template>
          <template #footer>
            <a v-if="dayView.person.slug" class="text-action" :href="pageUrl('directory', dayView.person.slug)" @click.prevent="emit('navigate', pageUrl('directory', dayView.person.slug!)); closeDay()">Open profile</a>
            <span class="foot-spacer"></span>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
