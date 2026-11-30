<script setup lang="ts">
// HR basics (docs/19-hr.md): the employee directory with onboarding and signing, team signing and the weekly
// shift schedule. One component serves /directory, /directory/:slug, /teams and /schedule. The server checks
// the 'hr' and 'hr_manage' permissions on every call; canManage only decides which controls show.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { roleLabel } from './labels';

type Step = { key: string; label: string };
type TeamRef = { id: string; name: string };
type Employee = {
  id: string; slug: string | null; subject: string; role: string; active: boolean; name: string; title: string; department: string;
  employment: string | null; status: string; location: string; startDate: string | null; onboarding: string[]; signedAt: string | null; teams: TeamRef[];
};
type Team = { id: string; name: string; memberIds: string[]; members: number };
type Directory = { canManage: boolean; steps: Step[]; employees: Employee[]; teams: Team[]; week: { shifts: number; hours: number } };
type Shift = { id: string; userId?: string; day: string; starts: string; ends: string; kind: string };
type Schedule = { canManage: boolean; week: string; days: string[]; teams: TeamRef[];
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
const notice = ref('');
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
      profile.value = await api<Profile>(`${base.value}/hr-employees/${props.slug}`, 'GET', {}, signal);
      emit('title', profile.value.employee.name);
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
watch(() => [props.page, props.slug], () => { notice.value = ''; void load(); });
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
const drawerProblem = ref('');
function openEmployee(item: Employee) {
  drawerProblem.value = '';
  editing.value = { employee: item, name: item.name, title: item.title, department: item.department, employment: item.employment ?? 'full_time',
    status: item.status === 'not_on_file' ? 'onboarding' : item.status, location: item.location, startDate: item.startDate ?? '', onboarding: [...item.onboarding] };
}
async function saveEmployee(sign = false) {
  const form = editing.value;
  if (!form) return;
  busy.value = true; drawerProblem.value = '';
  try {
    await api(`${base.value}/hr-employees/${form.employee.id}`, 'PATCH', {
      name: form.name, title: form.title, department: form.department, employment: form.employment, status: form.status,
      location: form.location, startDate: form.startDate || null, onboarding: form.onboarding, sign });
    notice.value = sign ? `${form.name} signed their agreement.` : `Saved ${form.name}.`;
    editing.value = undefined;
    await load();
  } catch (reason) { drawerProblem.value = describe(reason); } finally { busy.value = false; }
}

// Teams: sign agents on and off, or start a new team.
type TeamForm = { id: string | null; name: string; memberIds: string[] };
const teamForm = ref<TeamForm>();
const signable = computed(() => (directory.value?.employees ?? []).filter((item) => item.active && item.status !== 'offboarded'));
const nameOf = (id: string) => directory.value?.employees.find((item) => item.id === id)?.name ?? 'Former member';
function openTeam(team?: Team) { drawerProblem.value = ''; teamForm.value = { id: team?.id ?? null, name: team?.name ?? '', memberIds: [...(team?.memberIds ?? [])] }; }
async function saveTeam() {
  const form = teamForm.value;
  if (!form) return;
  busy.value = true; drawerProblem.value = '';
  try {
    if (form.id) await api(`${base.value}/hr-teams/${form.id}`, 'PUT', { memberIds: form.memberIds });
    else await api(`${base.value}/hr-teams`, 'POST', { name: form.name, memberIds: form.memberIds });
    notice.value = `${form.name || 'Team'}: ${form.memberIds.length} signed.`;
    teamForm.value = undefined;
    await load();
  } catch (reason) { drawerProblem.value = describe(reason); } finally { busy.value = false; }
}

// Schedule
const dayLabel = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString([], { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
const weekLabel = computed(() => schedule.value ? `${new Date(schedule.value.days[0] + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' })} – ${new Date(schedule.value.days[6] + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}` : '');
const teamFilter = ref('');
const teamOptions = computed(() => [{ value: '', label: 'All teams' }, ...(schedule.value?.teams ?? []).map((team) => ({ value: team.id, label: team.name }))]);
const rows = computed(() => (schedule.value?.people ?? []).filter((item) => !teamFilter.value || item.teams.some((team) => team.id === teamFilter.value)));
const hours = (shifts: Shift[]) => shifts.filter((shift) => shift.kind === 'shift').reduce((sum, shift) => {
  const [a, b] = [shift.starts, shift.ends].map((value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3)));
  return sum + (b - a) / 60;
}, 0);
function shiftWeek(days: number) {
  const date = new Date((schedule.value?.week ?? week.value) + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  week.value = days ? date.toISOString().slice(0, 10) : today();
  void load();
}
type ShiftForm = { userId: string; name: string; day: string; starts: string; ends: string; kind: string };
const shiftForm = ref<ShiftForm>();
const dayOptions = computed(() => (schedule.value?.days ?? []).map((day) => ({ value: day, label: dayLabel(day) })));
function openShift(person: { id: string; name: string }, day: string) { drawerProblem.value = ''; shiftForm.value = { userId: person.id, name: person.name, day, starts: '09:00', ends: '17:00', kind: 'shift' }; }
async function saveShift() {
  const form = shiftForm.value;
  if (!form) return;
  busy.value = true; drawerProblem.value = '';
  try {
    await api(`${base.value}/hr-shifts`, 'POST', { userId: form.userId, day: form.day, starts: form.starts, ends: form.ends, kind: form.kind });
    notice.value = `Added a ${kindLabels[form.kind]!.toLowerCase()} for ${form.name}.`;
    shiftForm.value = undefined;
    await load();
  } catch (reason) { drawerProblem.value = describe(reason); } finally { busy.value = false; }
}
async function removeShift(shift: Shift) {
  busy.value = true;
  try { await api(`${base.value}/hr-shifts/${shift.id}`, 'DELETE'); await load(); }
  catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
watch(() => !!(editing.value || teamForm.value || shiftForm.value), (open) => emit('drawer', open));
</script>

<template>
  <!-- Employee profile -->
  <template v-if="page === 'directory' && slug">
    <div class="page-head">
      <div>
        <p class="back"><a :href="pageUrl('directory')" @click.prevent="emit('navigate', pageUrl('directory'))">← Directory</a></p>
        <h1>{{ profile?.employee.name ?? 'Employee' }}</h1>
        <p v-if="profile" class="subtitle">{{ profile.employee.title || roleLabel(profile.employee.role) }}{{ profile.employee.department ? ' · ' + profile.employee.department : '' }}</p>
      </div>
      <div v-if="profile" class="actions">
        <button v-if="profile.canManage" class="ghost" type="button" @click="openEmployee(profile.employee)"><Icon name="edit" />Edit</button>
        <span class="status" :class="statusClass[profile.employee.status]">{{ statusLabels[profile.employee.status] }}</span>
      </div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-else-if="!profile" class="skeleton" role="status"><span class="sr-only">Loading employee…</span><i></i><i></i></div>
    <template v-if="profile">
      <dl class="facts">
        <div><dt>Workspace role</dt><dd>{{ roleLabel(profile.employee.role) }}</dd></div>
        <div><dt>Employment</dt><dd>{{ profile.employee.employment ? employmentLabels[profile.employee.employment] : '–' }}</dd></div>
        <div><dt>Start date</dt><dd>{{ profile.employee.startDate ?? '–' }}</dd></div>
        <div><dt>Location</dt><dd>{{ profile.employee.location || '–' }}</dd></div>
        <div><dt>Agreement</dt><dd><span v-if="profile.employee.signedAt" class="status is-closed">Signed {{ new Date(profile.employee.signedAt).toLocaleDateString() }}</span><span v-else class="status is-pending">Not signed</span></dd></div>
        <div><dt>Teams</dt><dd>{{ profile.employee.teams.map((team) => team.name).join(', ') || 'None' }}</dd></div>
      </dl>
      <div class="block-head section-gap"><h2>Onboarding</h2><span>{{ progress(profile.employee, profile.steps) }} done</span></div>
      <ul class="rows bleed">
        <li v-for="step in profile.steps" :key="step.key"><span class="row-main">
          <span class="status" :class="profile.employee.onboarding.includes(step.key) ? 'is-closed' : 'muted-status'">{{ profile.employee.onboarding.includes(step.key) ? 'Done' : 'To do' }}</span><strong>{{ step.label }}</strong></span></li>
      </ul>
      <div class="block-head section-gap"><h2>Upcoming shifts</h2><span>{{ profile.shifts.length }}</span></div>
      <div v-if="profile.shifts.length" class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Day</th><th scope="col">Time</th><th scope="col">Type</th></tr></thead>
        <tbody><tr v-for="shift in profile.shifts" :key="shift.id">
          <td>{{ dayLabel(shift.day) }}</td><td class="mono">{{ shift.starts }}–{{ shift.ends }}</td>
          <td><span class="shift-kind" :class="'kind-' + shift.kind">{{ kindLabels[shift.kind] }}</span></td>
        </tr></tbody>
      </table></div>
      <p v-else class="hint section-note">No shifts scheduled.</p>
    </template>
  </template>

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
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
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
          <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ item.name.slice(0, 1) }}</span><span><strong>{{ item.name }}</strong><span class="meta"><span>{{ item.title || item.subject }}</span></span></span></span></td>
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
        <button class="ghost" type="button" aria-label="Previous week" @click="shiftWeek(-7)"><Icon name="back" /></button>
        <button class="ghost" type="button" @click="shiftWeek(0)">This week</button>
        <button class="ghost" type="button" aria-label="Next week" @click="shiftWeek(7)"><Icon name="arrow" /></button>
      </div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <div v-if="!schedule && !problem" class="skeleton" role="status"><span class="sr-only">Loading schedule…</span><i></i><i></i><i></i></div>
    <div v-if="schedule" class="table-wrap bleed"><table v-cards class="inbox schedule-table" aria-label="Weekly schedule">
      <thead><tr><th scope="col">Person</th><th v-for="day in schedule.days" :key="day" scope="col" :class="{ today: day === today() }">{{ dayLabel(day) }}</th><th scope="col" class="numeric">Hours</th></tr></thead>
      <tbody><tr v-for="person in rows" :key="person.id">
        <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ person.name.slice(0, 1) }}</span><span><strong>{{ person.name }}</strong><span class="meta"><span>{{ person.teams.map((team) => team.name).join(', ') || roleLabel(person.role) }}</span></span></span></span></td>
        <td v-for="day in schedule.days" :key="day" class="shift-cell" :data-label="dayLabel(day)">
          <span v-for="shift in person.shifts.filter((item) => item.day === day)" :key="shift.id" class="shift-kind" :class="'kind-' + shift.kind">
            <span class="mono">{{ shift.kind === 'leave' ? 'Leave' : shift.starts + '–' + shift.ends }}</span><span v-if="shift.kind === 'training'" class="sr-only"> training</span>
            <button v-if="schedule.canManage" type="button" class="chip-remove" :aria-label="'Remove ' + kindLabels[shift.kind] + ' for ' + person.name + ' on ' + dayLabel(day)" :disabled="busy" @click="removeShift(shift)"><Icon name="close" /></button>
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
        <QuickView :title="editing.employee.name" :problem="drawerProblem" @close="editing = undefined">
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
        <QuickView :title="teamForm.id ? teamForm.name : 'New team'" :problem="drawerProblem" @close="teamForm = undefined">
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
        <QuickView :title="'Add to ' + shiftForm.name + '’s schedule'" :problem="drawerProblem" @close="shiftForm = undefined">
          <template #eyebrow>Schedule · {{ weekLabel }}</template>
          <form id="hr-shift" class="side-form" @submit.prevent="saveShift">
            <label>Day<UiSelect v-model="shiftForm.day" label="Day" :options="dayOptions" /></label>
            <label>Type<UiSelect v-model="shiftForm.kind" label="Type" :options="option(kindLabels)" /></label>
            <div class="pair"><label>Starts<input v-model="shiftForm.starts" type="time" required></label><label>Ends<input v-model="shiftForm.ends" type="time" required></label></div>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="hr-shift" :disabled="busy">Add</button></template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
