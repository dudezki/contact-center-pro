<script setup lang="ts">
// HR › Schedule templates (docs/28-attendance-payroll.md): the workspace's shift patterns, each with a code, work days
// and its own late and absent policy; who works which from when; and single-day overrides. A template opens its own
// profile page (web/ScheduleTemplateProfile.vue). Reading needs 'hr'; changes need 'hr_manage' (server-checked).
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ScheduleForms, { type FormRequest, type Options, type TemplateRef } from './ScheduleForms.vue';
import { api, ApiError } from './api';
import { confirmAction } from './confirm';
import { toast } from './toasts';
import { dayLabel } from './attendance-format';
import { channel, listen } from './realtime';

type Row = TemplateRef & { seq: number; slug: string; hours: string; days: string; people: number; teams: number };
type Ref = { id: string; code: string; slug: string; name: string } | null;
type List = Options & {
  canManage: boolean; templates: Row[];
  assignments: { id: string; startsOn: string; upcoming: boolean; template: Ref; subject: { kind: 'person' | 'team'; id: string; name: string } }[];
  overrides: { id: string; day: string; kind: 'template' | 'custom' | 'rest'; reason: string; person: { id: string; name: string }; template: Ref; hours: string | null }[];
};

const props = defineProps<{ tenant: string; url: (part: string, slug?: string) => string }>();
const emit = defineEmits<{ navigate: [url: string]; drawer: [open: boolean] }>();
const data = ref<List | null>(null);
const problem = ref('');
const tab = ref<'templates' | 'assignments' | 'overrides'>('templates');
const form = ref<FormRequest>();
const busy = ref(false);
let token = 0;
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function load() {
  const mine = ++token;
  problem.value = '';
  try {
    const next = await api<List>(`/api/tenants/${props.tenant}/schedule-templates`);
    if (mine === token) data.value = next;
  } catch (reason) { if (mine === token) problem.value = describe(reason); }
}
watch(() => props.tenant, () => { data.value = null; void load(); }, { immediate: true });
const stop = listen(channel.all(), 'attendance', () => { if (!form.value) void load(); });
onBeforeUnmount(stop);
watch(() => !!form.value, (open) => emit('drawer', open));

const open = (row: { slug: string }) => emit('navigate', props.url('schedule-templates', row.slug));
const policy = (minutes: number) => minutes < 60 ? `${minutes} min` : minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
const assigned = (row: Row) => !row.people ? '–' : `${row.people} ${row.people === 1 ? 'person' : 'people'}${row.teams ? ` · ${row.teams} ${row.teams === 1 ? 'team' : 'teams'}` : ''}`;
const counts = computed(() => ({ templates: data.value?.templates.length ?? 0, assignments: data.value?.assignments.length ?? 0,
  overrides: data.value?.overrides.filter((item) => item.day >= (data.value?.today ?? '')).length ?? 0 }));

async function withdraw(item: List['assignments'][number]) {
  const ok = await confirmAction({ title: 'Withdraw this assignment?', body: `${item.subject.name} will not start ${item.template?.code ?? 'no template'} on ${dayLabel(item.startsOn, true)}.`, confirmLabel: 'Withdraw', danger: true });
  if (!ok) return;
  busy.value = true;
  try { await api(`/api/tenants/${props.tenant}/schedule-assignments/${item.id}`, 'DELETE'); toast.success('Assignment withdrawn.'); await load(); }
  catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
async function removeOverride(item: List['overrides'][number]) {
  const ok = await confirmAction({ title: 'Remove this day override?', body: `${item.person.name} goes back to their usual schedule on ${dayLabel(item.day, true)}.`, confirmLabel: 'Remove', danger: true });
  if (!ok) return;
  busy.value = true;
  try { await api(`/api/tenants/${props.tenant}/schedule-overrides/${item.id}`, 'DELETE'); toast.success('Day override removed.'); await load(); }
  catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
function saved(result: { slug?: string }) {
  const wasNew = form.value?.kind === 'template' && !form.value.template;
  form.value = undefined;
  if (wasNew && result.slug) emit('navigate', props.url('schedule-templates', result.slug));
  else void load();
}
const overrideLine = (item: List['overrides'][number]) => item.kind === 'rest' ? 'Rest day' : item.kind === 'custom' ? item.hours! : item.template?.code ?? 'Removed template';
</script>

<template>
  <div class="page schedule-templates">
    <div class="page-head">
      <div>
        <h1>Schedule templates</h1>
        <p class="subtitle">Shift patterns with their own late and absent policy. Assign one to people or a team from a date; change single days with an override.</p>
      </div>
    </div>
    <div class="list-head bleed">
      <div class="list-tabs" role="group" aria-label="Schedule templates">
        <button type="button" class="list-tab" :aria-pressed="tab === 'templates'" @click="tab = 'templates'">Templates<span v-if="data" class="list-tab-count">{{ counts.templates }}</span></button>
        <button type="button" class="list-tab" :aria-pressed="tab === 'assignments'" @click="tab = 'assignments'">Assignments<span v-if="data" class="list-tab-count">{{ counts.assignments }}</span></button>
        <button type="button" class="list-tab" :aria-pressed="tab === 'overrides'" @click="tab = 'overrides'">Day overrides<span v-if="data" class="list-tab-count">{{ counts.overrides }}</span></button>
      </div>
      <template v-if="data?.canManage">
        <button v-if="tab === 'templates'" class="primary small" type="button" @click="form = { kind: 'template' }"><Icon name="plus" />New template</button>
        <button v-else-if="tab === 'assignments'" class="primary small" type="button" :disabled="!data.templates.some((row) => row.active)" @click="form = { kind: 'assign' }"><Icon name="plus" />Assign</button>
        <button v-else class="primary small" type="button" @click="form = { kind: 'override' }"><Icon name="plus" />Override one day</button>
      </template>
    </div>

    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
    <div v-else-if="!data" class="skeleton" role="status"><span class="sr-only">Loading…</span><i></i><i></i><i></i></div>

    <template v-else-if="tab === 'templates'">
      <div v-if="data.templates.length" class="table-wrap bleed"><table v-cards class="inbox schedule-table">
        <thead><tr><th scope="col">Code</th><th scope="col">Name</th><th scope="col">Hours</th><th scope="col" class="hide-sm">Days</th><th scope="col" class="numeric col-break">Break</th>
          <th scope="col" class="numeric">Late after</th><th scope="col" class="numeric">Absent after</th><th scope="col">Assigned</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Open</span></th></tr></thead>
        <tbody><tr v-for="row in data.templates" :key="row.id" :class="{ inactive: !row.active }">
          <td><a class="subject mono" :href="url('schedule-templates', row.slug)" @click.prevent="open(row)">{{ row.code }}</a></td>
          <td><span class="cell-clip">{{ row.name }}</span></td>
          <td class="mono">{{ row.hours }}</td>
          <td class="hide-sm">{{ row.days }}</td>
          <td class="numeric mono col-break">{{ row.breakMinutes }} min</td>
          <td class="numeric mono">{{ policy(row.graceMinutes) }}</td>
          <td class="numeric mono">{{ policy(row.absentAfterMinutes) }}</td>
          <td :class="{ muted: !row.people }">{{ assigned(row) }}</td>
          <td><span class="status" :class="row.active ? 'is-closed' : 'is-canceled'">{{ row.active ? 'Active' : 'Inactive' }}</span></td>
          <td class="view-col"><a class="view-button" :href="url('schedule-templates', row.slug)" :aria-label="'Open ' + row.code" data-tip="Open" @click.prevent="open(row)"><Icon name="arrow" /></a></td>
        </tr></tbody>
      </table></div>
      <p v-else class="empty">No schedule templates yet. A template is a shift pattern, such as 08:00–17:00 Mon–Fri, that you assign to people instead of placing every day by hand.</p>
    </template>

    <template v-else-if="tab === 'assignments'">
      <div v-if="data.assignments.length" class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Who</th><th scope="col">Template</th><th scope="col">From</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in data.assignments" :key="item.id">
          <td><span class="subject">{{ item.subject.name }}</span><span class="meta">{{ item.subject.kind === 'team' ? 'Team' : 'Person' }}</span></td>
          <td><a v-if="item.template" class="mono" :href="url('schedule-templates', item.template.slug)" @click.prevent="open(item.template!)">{{ item.template.code }}</a><span v-else class="muted">No template (ends the schedule)</span></td>
          <td>{{ dayLabel(item.startsOn, true) }}</td>
          <td><span class="status" :class="item.upcoming ? 'is-pending' : 'is-canceled'">{{ item.upcoming ? 'Upcoming' : 'Started' }}</span></td>
          <td class="view-col"><button v-if="data.canManage && item.upcoming" class="view-button" type="button" :aria-label="'Withdraw ' + item.subject.name + '’s assignment'" data-tip="Withdraw" :disabled="busy" @click="withdraw(item)"><Icon name="close" /></button></td>
        </tr></tbody>
      </table></div>
      <p v-else class="empty">Nobody is assigned a template yet. Assign one to people or a team from a date; it runs until their next assignment.</p>
    </template>

    <template v-else>
      <div v-if="data.overrides.length" class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Day</th><th scope="col">Person</th><th scope="col">Instead</th><th scope="col" class="hide-sm">Reason</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="item in data.overrides" :key="item.id" :class="{ inactive: item.day < data.today }">
          <td>{{ dayLabel(item.day, true) }}</td>
          <td>{{ item.person.name }}</td>
          <td class="mono">{{ overrideLine(item) }}</td>
          <td class="hide-sm"><span class="cell-clip" :class="{ muted: !item.reason }">{{ item.reason || '–' }}</span></td>
          <td class="view-col"><button v-if="data.canManage && item.day >= data.today" class="view-button" type="button" :aria-label="'Remove ' + item.person.name + '’s override'" data-tip="Remove" :disabled="busy" @click="removeOverride(item)"><Icon name="close" /></button></td>
        </tr></tbody>
      </table></div>
      <p v-else class="empty">No day overrides. Use one to give a person another template, custom hours or a rest day for a single day.</p>
    </template>

    <ScheduleForms v-if="form && data" :tenant="tenant" :request="form" :options="data" @close="form = undefined" @saved="saved" />
  </div>
</template>
