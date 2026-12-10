<script setup lang="ts">
// Settings › Organisation (docs/29-org-hierarchy.md, approved Figma H01–H04): pick a layout, build the tree of
// units, set heads, place people, then confirm. Until it is confirmed nothing else in the workspace changes; once
// confirmed, reporting lines (approvals, leave, attendance) follow the chart. Each unit opens its own page at
// /organisation/<slug>.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import OrgChartNode from './OrgChartNode.vue';
import OrgForms, { type OrgFormRequest } from './OrgForms.vue';
import { api, ApiError } from './api';
import { confirmAction } from './confirm';
import { toast } from './toasts';
import { roleLabel, stamp } from './labels';
import { channel, listen } from './realtime';
import { initials, type OrgChart, type OrgUnit } from './org';

const props = defineProps<{ tenant: string; url: (part: string, slug?: string) => string }>();
const emit = defineEmits<{ navigate: [url: string]; drawer: [open: boolean] }>();
const data = ref<OrgChart | null>(null);
const problem = ref('');
const busy = ref(false);
const form = ref<OrgFormRequest>();
type Step = 'layout' | 'tree' | 'heads' | 'people' | 'confirm';
const steps: { key: Step; label: string }[] = [
  { key: 'layout', label: 'Layout' }, { key: 'tree', label: 'Tree' }, { key: 'heads', label: 'Heads' }, { key: 'people', label: 'People' }, { key: 'confirm', label: 'Confirm' }
];
const step = ref<Step>('layout');
let token = 0;
let first = true;

async function load() {
  const mine = ++token;
  problem.value = '';
  try {
    const next = await api<OrgChart>(`/api/tenants/${props.tenant}/org`);
    if (mine !== token) return;
    data.value = next;
    // A confirmed chart opens on its tree; a new one starts at the layout.
    if (first) { step.value = next.confirmed ? 'tree' : 'layout'; first = false; }
  } catch (error) {
    if (mine !== token) return;
    problem.value = error instanceof ApiError ? error.message : 'Connection interrupted. Try again.';
  }
}
void load();
const stop = listen(channel.all(), 'org', () => { if (!form.value && !busy.value) void load(); });
onBeforeUnmount(stop);
watch(() => !!form.value, (open) => emit('drawer', open));

const options = computed(() => data.value ? { levels: data.value.levels, people: data.value.people, today: data.value.today, units: data.value.units } : null);
const root = computed(() => data.value?.units.find((unit) => !unit.parentId));
const unitName = (id: string | null) => data.value?.units.find((unit) => unit.id === id)?.name ?? '';
const href = (unit: OrgUnit) => props.url('organisation', unit.slug);
const open = (unit: OrgUnit) => emit('navigate', href(unit));
const selected = computed(() => form.value?.kind === 'unit' ? form.value.unit?.id ?? '' : '');
// A unit may take children unless it sits on the bottom level and that level doesn't nest. General takes none.
function canAddUnder(unit: OrgUnit) {
  const levels = data.value?.levels ?? [];
  const level = levels.find((item) => item.id === unit.levelId);
  if (unit.defaultHome || !level) return false;
  return level.position < levels.length - 1 || level.nests;
}
const sites = computed(() => data.value?.levels.find((level) => level.position === 1));
const removableLevel = (position: number) => position > 0 && !data.value?.levels.find((level) => level.position === position)?.units;

async function pickLayout(key: OrgChart['layout']) {
  if (!data.value || data.value.layout === key) return;
  busy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/org/layout`, 'PUT', { layout: key });
    toast.success(`Layout set to ${data.value.presets.find((preset) => preset.key === key)?.label}.`);
    await load();
  } catch (error) { toast.error(error instanceof ApiError ? error.message : 'Connection interrupted. Try again.'); } finally { busy.value = false; }
}
async function confirmChart() {
  const chart = data.value;
  if (!chart || !(await confirmAction({ title: 'Confirm your organisation?',
    body: `Reporting lines follow this chart from now on: each person reports to the nearest head above them. ${chart.counts.headsSet} of ${chart.counts.units} units have a head; ${chart.people.filter((person) => !person.unitId || chart.units.find((unit) => unit.id === person.unitId)?.defaultHome).length} people still sit in General.`,
    confirmLabel: 'Confirm organisation', cancelLabel: 'Not yet' }))) return;
  busy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/org/confirm`, 'POST', {});
    toast.success('Your organisation is confirmed. Reporting lines now follow it.');
    await load();
    step.value = 'tree';
  } catch (error) { toast.error(error instanceof ApiError ? error.message : 'Connection interrupted. Try again.'); } finally { busy.value = false; }
}
function saved() { form.value = undefined; void load(); }

// ---------- Canvas: drag to pan, wheel to zoom ----------
const canvas = ref<HTMLElement>();
const plane = ref<HTMLElement>();
const view = { x: 0, y: 0, scale: 1 };
const zoom = ref(100);
function paint() {
  // Setting element.style from script is allowed by the CSP; markup style attributes are not.
  if (plane.value) plane.value.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  zoom.value = Math.round(view.scale * 100);
}
let drag: { x: number; y: number; startX: number; startY: number; id: number } | null = null;
function down(event: PointerEvent) {
  if (event.button !== 0 || (event.target as HTMLElement).closest('button, a')) return;
  drag = { x: view.x, y: view.y, startX: event.clientX, startY: event.clientY, id: event.pointerId };
  canvas.value?.setPointerCapture(event.pointerId);
}
function move(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return;
  view.x = drag.x + event.clientX - drag.startX; view.y = drag.y + event.clientY - drag.startY; paint();
}
function up(event: PointerEvent) { if (drag?.id === event.pointerId) { canvas.value?.releasePointerCapture(event.pointerId); drag = null; } }
function scaleBy(factor: number, cx?: number, cy?: number) {
  const box = canvas.value?.getBoundingClientRect();
  const x = cx ?? (box ? box.width / 2 : 0); const y = cy ?? (box ? box.height / 2 : 0);
  const next = Math.min(2, Math.max(0.3, view.scale * factor));
  view.x = x - (x - view.x) * (next / view.scale); view.y = y - (y - view.y) * (next / view.scale); view.scale = next; paint();
}
function wheel(event: WheelEvent) {
  event.preventDefault();
  const box = canvas.value!.getBoundingClientRect();
  scaleBy(Math.exp(-event.deltaY / 400), event.clientX - box.left, event.clientY - box.top);
}
// Fit the whole tree in view (never above 100%), centred along the top. Runs when the tree opens and on "Fit".
function reset() {
  const box = canvas.value?.getBoundingClientRect(); const tree = plane.value?.firstElementChild as HTMLElement | null;
  if (!box || !tree || !plane.value) return;
  const width = tree.offsetWidth + 64; const height = tree.offsetHeight + 76;
  view.scale = Math.max(0.3, Math.min(1, box.width / width, box.height / height));
  view.x = Math.max(0, (box.width - width * view.scale) / 2); view.y = 0; paint();
}
watch([step, () => data.value?.units.length], async ([now], [before]) => { if (now === 'tree' && (before !== 'tree' || !drag)) { await nextTick(); reset(); } });
function key(event: KeyboardEvent) {
  const moves: Record<string, [number, number]> = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] };
  if (event.target !== canvas.value) return;
  if (moves[event.key]) { event.preventDefault(); view.x += moves[event.key]![0]; view.y += moves[event.key]![1]; paint(); }
  else if (event.key === '+' || event.key === '=') scaleBy(1.15);
  else if (event.key === '-') scaleBy(1 / 1.15);
  else if (event.key === '0') reset();
}

// ---------- Heads and people ----------
const unplaced = computed(() => data.value?.people.filter((person) => !person.unitId || data.value!.units.find((unit) => unit.id === person.unitId)?.defaultHome) ?? []);
const placedPeople = computed(() => data.value?.people.filter((person) => !unplaced.value.includes(person)) ?? []);
const stepIndex = computed(() => steps.findIndex((item) => item.key === step.value));
const go = (offset: number) => { step.value = steps[Math.min(steps.length - 1, Math.max(0, stepIndex.value + offset))]!.key; };
</script>

<template>
  <div class="page org-setup">
    <div class="page-head">
      <div>
        <h1>Organisation</h1>
        <p class="subtitle">Who reports to whom. Heads approve their branch's requests and see its attendance.
          <template v-if="data?.confirmed"> Confirmed {{ stamp(data.confirmedAt) }}<template v-if="data.confirmedBy"> by {{ data.confirmedBy }}</template>.</template></p>
      </div>
      <span v-if="data" class="status" :class="data.confirmed ? 'is-closed' : 'is-pending'">{{ data.confirmed ? 'Confirmed' : 'Not confirmed yet' }}</span>
    </div>

    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
    <div v-else-if="!data" class="skeleton" role="status"><span class="sr-only">Loading…</span><i></i><i></i><i></i></div>

    <template v-else>
      <nav class="org-steps" aria-label="Org setup">
        <ol>
          <li v-for="(item, index) in steps" :key="item.key">
            <button type="button" class="org-step" :aria-current="step === item.key ? 'step' : undefined" :class="{ done: index < stepIndex }" @click="step = item.key">
              <span class="org-step-num mono" aria-hidden="true">{{ index + 1 }}</span>{{ item.label }}
            </button>
          </li>
        </ol>
      </nav>

      <!-- 1 · Layout (H01) -->
      <section v-if="step === 'layout'" class="org-step-body" aria-labelledby="org-layout-title">
        <h2 id="org-layout-title" class="org-step-title">Pick your layout</h2>
        <p class="hint">The levels your units sit on. You can rename, add and remove levels on the tree. <template v-if="data.confirmed">The layout is fixed once the organisation is confirmed.</template></p>
        <div class="org-layouts" role="radiogroup" aria-label="Layout">
          <button v-for="preset in data.presets" :key="preset.key" type="button" role="radio" class="org-layout" :aria-checked="data.layout === preset.key"
            :disabled="busy || (data.confirmed && data.layout !== preset.key)" @click="pickLayout(preset.key)">
            <span class="org-layout-top"><strong>{{ preset.label }}</strong><span class="hint">{{ data.layout === preset.key ? 'Selected' : 'Pick this instead' }}</span></span>
            <span class="org-layout-desc">{{ preset.description }}</span>
            <span class="org-layout-levels"><span v-for="(level, index) in preset.levels" :key="level" class="org-chip">{{ level }}<span v-if="index < preset.levels.length - 1" aria-hidden="true" class="org-chip-sep">›</span></span></span>
          </button>
        </div>
        <div class="org-step-foot"><span class="foot-spacer"></span><button class="primary" type="button" @click="go(1)">Continue to the tree<Icon name="arrow" /></button></div>
      </section>

      <!-- 2 · Tree (H02) -->
      <section v-else-if="step === 'tree'" class="org-step-body" aria-labelledby="org-tree-title">
        <h2 id="org-tree-title" class="sr-only">Build the tree</h2>
        <div class="org-levels">
          <span class="record-label">Levels</span>
          <template v-for="level in data.levels" :key="level.id">
            <button v-if="data.canManage" type="button" class="org-chip as-button" :aria-label="`Level ${level.name}${level.nests ? ', nests' : ''}. Edit`"
              @click="form = { kind: 'level', level, removable: removableLevel(level.position) }">{{ level.name }}<span v-if="level.nests" class="hint">nests</span></button>
            <span v-else class="org-chip">{{ level.name }}</span>
          </template>
          <button v-if="data.canManage && data.levels.length < 10" class="ghost small" type="button" @click="form = { kind: 'add-level' }"><Icon name="plus" />Level</button>
        </div>
        <div ref="canvas" class="org-canvas" tabindex="0" role="region" aria-label="Org chart. Arrow keys pan, plus and minus zoom, 0 resets."
          @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @wheel="wheel" @keydown="key">
          <div ref="plane" class="org-plane">
            <ul v-if="root" class="org-tree">
              <OrgChartNode :unit="root" :units="data.units" :can-manage="data.canManage" :selected="selected" :can-add-under="canAddUnder" :href="href"
                @edit="(unit) => form = { kind: 'unit', unit }" @open="open" @add="(parent) => form = { kind: 'unit', parentId: parent.id }" />
            </ul>
          </div>
          <div class="org-canvas-tools">
            <button class="ghost small icon-button" type="button" aria-label="Zoom out" data-tip="Zoom out" @click="scaleBy(1 / 1.15)"><Icon name="minus" /></button>
            <button class="ghost small mono" type="button" aria-label="Fit the chart in view" data-tip="Fit" @click="reset">{{ zoom }}%</button>
            <button class="ghost small icon-button" type="button" aria-label="Zoom in" data-tip="Zoom in" @click="scaleBy(1.15)"><Icon name="plus" /></button>
          </div>
        </div>
        <p class="hint">Drag to pan · Scroll to zoom · {{ data.canManage ? 'Click a unit to edit it, double-click to open its page' : 'Click a unit to open it' }}.
          People without a unit sit in General until you place them.<template v-if="sites && data.canManage && root"> Add a {{ sites.name.toLowerCase() }} with “Unit” under {{ root.name }}.</template></p>
        <div class="org-step-foot">
          <button class="ghost" type="button" @click="go(-1)">Back to layout</button><span class="foot-spacer"></span>
          <button class="primary" type="button" @click="go(1)">Set the heads<Icon name="arrow" /></button>
        </div>
      </section>

      <!-- 3 · Heads -->
      <section v-else-if="step === 'heads'" class="org-step-body" aria-labelledby="org-heads-title">
        <h2 id="org-heads-title" class="org-step-title">Heads <span class="hint mono">{{ data.counts.headsSet }} of {{ data.counts.units }} set</span></h2>
        <p class="hint">A head approves their branch's requests. A vacant post is covered by the nearest head above.</p>
        <div class="table-wrap bleed"><table v-cards class="inbox">
          <thead><tr><th scope="col">Unit</th><th scope="col">Level</th><th scope="col">Head</th><th scope="col" class="hide-sm">Reports to</th><th scope="col" class="view-col"><span class="sr-only">Edit</span></th></tr></thead>
          <tbody><tr v-for="unit in data.units" :key="unit.id">
            <td><a class="subject" :href="href(unit)" @click.prevent="open(unit)">{{ unit.name }}</a><span v-if="unit.code" class="meta mono">{{ unit.code }}</span></td>
            <td>{{ unit.level }}</td>
            <td><span v-if="unit.head" class="org-person"><span class="org-avatar small" aria-hidden="true">{{ initials(unit.head.name) }}</span>{{ unit.head.name }}</span>
              <span v-else class="muted">Vacant<template v-if="unit.standIn"> · {{ unit.standIn.unit }} stands in</template></span></td>
            <td class="hide-sm">{{ unitName(unit.parentId) || '—' }}</td>
            <td class="view-col"><button v-if="data.canManage" class="view-button" type="button" :aria-label="'Edit ' + unit.name" data-tip="Edit" @click="form = { kind: 'unit', unit }"><Icon name="edit" /></button></td>
          </tr></tbody>
        </table></div>
        <div class="org-step-foot">
          <button class="ghost" type="button" @click="go(-1)">Back to the tree</button><span class="foot-spacer"></span>
          <button class="primary" type="button" @click="go(1)">Place people<Icon name="arrow" /></button>
        </div>
      </section>

      <!-- 4 · People -->
      <section v-else-if="step === 'people'" class="org-step-body" aria-labelledby="org-people-title">
        <h2 id="org-people-title" class="org-step-title">People <span class="hint mono">{{ data.counts.placed }} of {{ data.counts.people }} placed</span></h2>
        <p class="hint">Each person's home unit, from a date. Their head follows it. Campaign teams don't change.</p>
        <div v-if="data.canManage" class="schedule-tab-actions"><button class="ghost small" type="button" @click="form = { kind: 'place' }"><Icon name="plus" />Place a person</button></div>
        <div class="table-wrap bleed"><table v-cards class="inbox">
          <thead><tr><th scope="col">Person</th><th scope="col" class="hide-sm">Role</th><th scope="col">Unit</th><th scope="col" class="hide-sm">Since</th><th scope="col" class="view-col"><span class="sr-only">Move</span></th></tr></thead>
          <tbody><tr v-for="person in [...unplaced, ...placedPeople]" :key="person.id">
            <td><a v-if="person.slug" class="subject" :href="url('directory', person.slug)" @click.prevent="emit('navigate', url('directory', person.slug!))">{{ person.name }}</a><span v-else class="subject">{{ person.name }}</span></td>
            <td class="hide-sm">{{ roleLabel(person.role) }}</td>
            <td :class="{ muted: unplaced.includes(person) }">{{ unplaced.includes(person) ? 'General · not placed' : unitName(person.unitId) }}</td>
            <td class="hide-sm mono">{{ person.since ?? '—' }}</td>
            <td class="view-col"><button v-if="data.canManage" class="view-button" type="button" :aria-label="'Move ' + person.name" data-tip="Move" @click="form = { kind: 'place', userId: person.id, unitId: person.unitId ?? '' }"><Icon name="arrow" /></button></td>
          </tr></tbody>
        </table></div>
        <div class="org-step-foot">
          <button class="ghost" type="button" @click="go(-1)">Back to heads</button><span class="foot-spacer"></span>
          <button class="primary" type="button" @click="go(1)">Review &amp; confirm<Icon name="arrow" /></button>
        </div>
      </section>

      <!-- 5 · Confirm (H04) -->
      <section v-else class="org-step-body" aria-labelledby="org-confirm-title">
        <h2 id="org-confirm-title" class="org-step-title">{{ data.confirmed ? 'Your organisation is confirmed' : 'Confirm your organisation' }}</h2>
        <p class="org-notice">{{ data.confirmed
          ? 'Reporting lines follow this chart. Changes you make from here take effect from their start dates.'
          : 'Nothing changes until you confirm. Then each person reports to the nearest head above them, and approvals, leave and attendance follow that line.' }}</p>
        <dl class="org-stats">
          <div><dt>Levels</dt><dd class="mono">{{ data.counts.levels }}</dd></div>
          <div><dt>Units</dt><dd class="mono">{{ data.counts.units }}</dd></div>
          <div><dt>Heads set</dt><dd class="mono">{{ data.counts.headsSet }} of {{ data.counts.units }}</dd></div>
          <div><dt>People placed</dt><dd class="mono">{{ data.counts.placed }} of {{ data.counts.people }}</dd></div>
        </dl>
        <p class="hint">Pay periods and approvals from now on follow this structure. Past requests keep the line they were filed under.</p>
        <div class="org-step-foot">
          <button class="ghost" type="button" @click="go(-1)">Back to people</button><span class="foot-spacer"></span>
          <button v-if="data.canManage && !data.confirmed" class="primary" type="button" :disabled="busy" @click="confirmChart"><Icon name="check" />Confirm organisation</button>
        </div>
      </section>
    </template>

    <OrgForms v-if="form && options && data" :tenant="tenant" :request="form" :options="options" :confirmed="data.confirmed" @close="form = undefined" @saved="saved" />
  </div>
</template>
