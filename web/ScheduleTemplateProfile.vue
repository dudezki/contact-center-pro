<script setup lang="ts">
// A schedule template's profile (docs/28-attendance-payroll.md), laid out like every record page: the shift, its
// policy and code on the left; who works it, what is coming and today's attendance in the middle; how it has gone and
// its history on the right. Opened at /schedule-templates/<code in lower case>.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import OverflowTabs, { type TabItem } from './OverflowTabs.vue';
import ProfileState from './ProfileState.vue';
import ScheduleForms, { type FormRequest, type Options, type TemplateRef } from './ScheduleForms.vue';
import { api, ApiError } from './api';
import { ago, stamp } from './labels';
import { dayLabel } from './attendance-format';
import { channel, listen } from './realtime';

type Person = { id: string; name: string; slug: string | null };
type State = 'in' | 'break' | 'late' | 'absent' | 'leave' | 'rest' | 'off';
type Profile = {
  canManage: boolean; today: string;
  template: TemplateRef & { seq: number; slug: string; hours: string; days: string; overnight: boolean; createdAt: string; createdBy: string | null; updatedAt: string; updatedBy: string | null };
  assigned: (Person & { since: string; team: string | null; state: State })[];
  upcoming: { id: string; startsOn: string; subject: { kind: 'person' | 'team'; id: string; name: string } }[];
  overrides: { id: string; day: string; kind: 'template' | 'custom' | 'rest'; reason: string; person: Person; hours: string | null; templateCode: string | null; past: boolean }[];
  variants: { code: string; name: string; active: boolean }[];
  stats: { days: number; onTime: number; late: number; absent: number };
  updates: { summary: string; at: string; actor: string }[];
};

const props = defineProps<{ tenant: string; slug: string; url: (part: string, slug?: string) => string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string]; drawer: [open: boolean] }>();
const data = ref<Profile | null>(null);
const options = ref<Options | null>(null);
const problem = ref('');
const missing = ref(false);
const tab = ref<'assigned' | 'upcoming' | 'overrides' | 'attendance'>('assigned');
const form = ref<FormRequest>();
let token = 0;

async function load() {
  const mine = ++token;
  problem.value = '';
  missing.value = false;
  try {
    const base = `/api/tenants/${props.tenant}/schedule-templates`;
    const [next, list] = await Promise.all([api<Profile>(`${base}/${encodeURIComponent(props.slug)}`), api<Options>(base)]);
    if (mine !== token) return;
    data.value = next; options.value = list;
    emit('title', next.template.code);
    // An old link (the code changed with the hours) lands on the current address.
    if (next.template.slug !== props.slug.toLowerCase()) history.replaceState(history.state, '', props.url('schedule-templates', next.template.slug));
  } catch (error) {
    if (mine !== token) return;
    missing.value = error instanceof ApiError && (error.status === 404 || error.status === 403);
    problem.value = error instanceof ApiError ? error.message : 'Connection interrupted. Try again.';
  }
}
watch(() => props.slug, () => { data.value = null; void load(); }, { immediate: true });
const stop = listen(channel.all(), 'attendance', () => { if (!form.value) void load(); });
onBeforeUnmount(stop);
watch(() => !!form.value, (open) => emit('drawer', open));

const back = computed(() => props.url('schedule-templates'));
const pickTab = (key: string) => { tab.value = key as typeof tab.value; };
const tabs = computed<TabItem[]>(() => [
  { key: 'assigned', label: 'Assigned', count: data.value?.assigned.length ?? 0 },
  { key: 'upcoming', label: 'Upcoming', count: data.value?.upcoming.length ?? 0 },
  { key: 'overrides', label: 'Day overrides', count: data.value?.overrides.filter((item) => !item.past).length ?? 0 },
  { key: 'attendance', label: 'Attendance' }
]);
const policy = (minutes: number) => minutes < 60 ? `${minutes} min` : minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
const stateLabels: Record<State, string> = { in: 'Clocked in', break: 'On break', late: 'Late', absent: 'Absent', leave: 'On leave', rest: 'Rest day', off: 'Not on now' };
const live = computed(() => {
  const counts: Partial<Record<State, number>> = {};
  for (const person of data.value?.assigned ?? []) counts[person.state] = (counts[person.state] ?? 0) + 1;
  return counts;
});
const share = (part: number) => data.value?.stats.days ? `${Math.round(100 * part / data.value.stats.days)}%` : '–';
const codeParts = computed(() => {
  const t = data.value?.template;
  return t ? [['Sequence', String(t.seq).padStart(3, '0')], ['Department', t.deptCode], ['Starts', t.starts], ['Ends', t.ends], ['Next day', t.overnight ? '1 · yes' : '0 · no'], ['Variant', String(t.variant).padStart(2, '0')]] : [];
});
const personUrl = (person: Person) => person.slug ? props.url('directory', person.slug) : '';
function go(person: Person) { if (person.slug) emit('navigate', personUrl(person)); }
function saved(result: { slug?: string }) {
  const wasVariant = form.value?.kind === 'template' && !!form.value.variantOf;
  form.value = undefined;
  if (result.slug && (wasVariant || result.slug !== props.slug)) emit('navigate', props.url('schedule-templates', result.slug));
  else void load();
}
const overrideLine = (item: Profile['overrides'][number]) => item.kind === 'rest' ? 'Rest day' : item.kind === 'custom' ? item.hours! : item.templateCode ?? 'Another template';
</script>

<template>
  <div class="contact-profile schedule-profile">
    <header class="record-head">
      <div class="record-title">
        <p class="back"><a :href="back" @click.prevent="emit('navigate', back)">← Schedule templates</a></p>
        <div class="record-name">
          <div>
            <h1 class="record-heading"><span class="mono">{{ data?.template.code ?? 'Schedule template' }}</span></h1>
            <p v-if="data" class="subtitle">
              <span class="status" :class="data.template.active ? 'is-closed' : 'is-canceled'">{{ data.template.active ? 'Active' : 'Inactive' }}</span>
              {{ data.template.name }} · {{ data.template.hours }} · {{ data.template.days }}
            </p>
          </div>
        </div>
      </div>
      <div class="record-compose"></div>
      <div v-if="data?.canManage" class="record-tools">
        <button class="ghost small" type="button" @click="form = { kind: 'template', variantOf: data.template }"><Icon name="copy" />Duplicate as variant</button>
        <button class="ghost small" type="button" @click="form = { kind: 'template', template: data.template }"><Icon name="edit" />Edit template</button>
        <button class="primary small" type="button" :disabled="!data.template.active" @click="form = { kind: 'assign', templateId: data.template.id }"><Icon name="plus" />Assign</button>
      </div>
    </header>

    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="back" back-label="Back to schedule templates" @retry="load" @navigate="(url) => emit('navigate', url)" />

    <div v-if="data" class="record" role="region" aria-label="Schedule template" tabindex="0">
      <section class="record-about" aria-labelledby="template-shift" tabindex="0">
        <h2 id="template-shift" class="record-label">Shift</h2>
        <dl class="record-props">
          <div class="prop"><dt>Name</dt><dd>{{ data.template.name }}</dd></div>
          <div class="prop"><dt>Hours</dt><dd class="mono">{{ data.template.hours }}</dd></div>
          <div class="prop"><dt>Work days</dt><dd>{{ data.template.days }}</dd></div>
          <div class="prop"><dt>Break</dt><dd>{{ data.template.breakMinutes }} min, unpaid</dd></div>
        </dl>
        <h2 class="record-label approval-gap">Attendance policy</h2>
        <dl class="record-props">
          <div class="prop"><dt>Late after</dt><dd>{{ policy(data.template.graceMinutes) }} past the start</dd></div>
          <div class="prop"><dt>Absent after</dt><dd>{{ policy(data.template.absentAfterMinutes) }} with no clock-in</dd></div>
        </dl>
        <h2 class="record-label approval-gap">Code</h2>
        <dl class="record-props">
          <div v-for="[label, value] in codeParts" :key="label" class="prop"><dt>{{ label }}</dt><dd class="mono">{{ value }}</dd></div>
          <div class="prop"><dt>Variants</dt><dd>
            <template v-if="data.variants.length"><a v-for="variant in data.variants" :key="variant.code" class="mono variant-link" :href="url('schedule-templates', variant.code.toLowerCase())"
              @click.prevent="emit('navigate', url('schedule-templates', variant.code.toLowerCase()))">{{ variant.code }}</a></template>
            <span v-else class="muted">None</span>
          </dd></div>
        </dl>
        <h2 class="record-label approval-gap">Ownership</h2>
        <dl class="record-props">
          <div class="prop"><dt>Created</dt><dd>{{ stamp(data.template.createdAt) }}<template v-if="data.template.createdBy"> · {{ data.template.createdBy }}</template></dd></div>
          <div class="prop"><dt>Last changed</dt><dd>{{ stamp(data.template.updatedAt) }}<template v-if="data.template.updatedBy"> · {{ data.template.updatedBy }}</template></dd></div>
        </dl>
      </section>

      <section class="record-feed" aria-label="Who works it">
        <OverflowTabs :items="tabs" :model-value="tab" :max="4" label="Template details" @update:model-value="pickTab" />

        <template v-if="tab === 'assigned'">
          <ul v-if="data.assigned.length" class="schedule-people">
            <li v-for="person in data.assigned" :key="person.id">
              <a v-if="person.slug" :href="personUrl(person)" @click.prevent="go(person)">{{ person.name }}</a><span v-else>{{ person.name }}</span>
              <span class="meta">Since {{ dayLabel(person.since, true) }}<template v-if="person.team"> · via {{ person.team }}</template></span>
              <span class="time-state" :class="'state-' + person.state"><span class="time-dot" aria-hidden="true"></span>{{ stateLabels[person.state] }}</span>
            </li>
          </ul>
          <p v-else class="hint">Nobody works this template today. Assign it to people or a team.</p>
        </template>
        <template v-else-if="tab === 'upcoming'">
          <ul v-if="data.upcoming.length" class="schedule-people">
            <li v-for="item in data.upcoming" :key="item.id"><span>{{ item.subject.name }}</span>
              <span class="meta">{{ item.subject.kind === 'team' ? 'Team' : 'Person' }} · from {{ dayLabel(item.startsOn, true) }}</span></li>
          </ul>
          <p v-else class="hint">No assignments starting later.</p>
        </template>
        <template v-else-if="tab === 'overrides'">
          <div class="schedule-tab-actions"><button v-if="data.canManage" class="ghost small" type="button" @click="form = { kind: 'override', templateId: data.template.id }"><Icon name="plus" />Override one day</button></div>
          <ul v-if="data.overrides.length" class="schedule-people">
            <li v-for="item in data.overrides" :key="item.id" :class="{ inactive: item.past }"><span>{{ item.person.name }} · {{ dayLabel(item.day) }}</span>
              <span class="meta">{{ overrideLine(item) }}<template v-if="item.reason"> · {{ item.reason }}</template></span></li>
          </ul>
          <p v-else class="hint">No day overrides for the people on this template.</p>
        </template>
        <template v-else>
          <dl class="record-props schedule-live">
            <div v-for="(label, state) in stateLabels" :key="state" class="prop"><dt><span class="time-state" :class="'state-' + state"><span class="time-dot" aria-hidden="true"></span>{{ label }}</span></dt><dd>{{ live[state] ?? 0 }}</dd></div>
          </dl>
          <p class="hint">Right now, for the {{ data.assigned.length }} {{ data.assigned.length === 1 ? 'person' : 'people' }} on this template. Late and absent follow this template's policy.</p>
        </template>
      </section>

      <aside class="record-related" aria-label="Summary and history">
        <section aria-labelledby="template-stats">
          <h2 id="template-stats" class="record-label">Last 30 days</h2>
          <dl class="record-props">
            <div class="prop"><dt>Scheduled days</dt><dd>{{ data.stats.days }}</dd></div>
            <div class="prop"><dt>On time</dt><dd>{{ share(data.stats.onTime) }}</dd></div>
            <div class="prop"><dt>Late</dt><dd>{{ data.stats.late }}</dd></div>
            <div class="prop"><dt>Absent</dt><dd>{{ data.stats.absent }}</dd></div>
          </dl>
        </section>
        <section aria-labelledby="template-updates">
          <h2 id="template-updates" class="record-label">Updates</h2>
          <ul v-if="data.updates.length" class="approval-feed">
            <li v-for="(update, index) in data.updates" :key="index"><span>{{ update.summary }}</span>
              <span class="meta">{{ update.actor }} · <time :datetime="update.at" :title="stamp(update.at)">{{ ago(update.at) }}</time></span></li>
          </ul>
          <p v-else class="hint">No changes recorded yet.</p>
        </section>
      </aside>
    </div>

    <ScheduleForms v-if="form && options" :tenant="tenant" :request="form" :options="options" @close="form = undefined" @saved="saved" />
  </div>
</template>
