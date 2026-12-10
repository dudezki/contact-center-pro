<script setup lang="ts">
// The organisation chart's drawers (docs/29): a unit (new or edit, H03 in the approved Figma), a level (rename, let
// it nest, remove) and placing a person in a unit from a date. Shared by Settings › Organisation and a unit's
// profile. The server decides what is allowed (server/org.ts); these only shape the request.
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import UiSwitch from './UiSwitch.vue';
import { api, ApiError } from './api';
import { toast } from './toasts';
import { confirmAction } from './confirm';
import { roleLabel } from './labels';
import { branchOf, type OrgLevel, type OrgOptions, type OrgUnit } from './org';

export type OrgFormRequest =
  | { kind: 'unit'; unit?: OrgUnit; parentId?: string }
  | { kind: 'level'; level: OrgLevel; removable: boolean }
  | { kind: 'add-level' }
  | { kind: 'place'; unitId?: string; userId?: string };

const props = defineProps<{ tenant: string; request: OrgFormRequest; options: OrgOptions; confirmed: boolean }>();
const emit = defineEmits<{ close: []; saved: [result: { slug?: string }] }>();
const base = computed(() => `/api/tenants/${props.tenant}/org`);
const busy = ref(false);
const problem = ref('');
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

type UnitForm = { id: string | null; name: string; code: string; parentId: string; levelId: string; head: string; headSince: string; expected: string; about: string; executive: boolean };
const unit = ref<UnitForm>();
const level = ref<{ id: string | null; name: string; nests: boolean }>();
const place = ref<{ userId: string; unitId: string; startsOn: string }>();
// The head as it was when the drawer opened, so an unchanged head sends no new dated row.
let headBefore = '';

watch(() => props.request, (request) => {
  problem.value = '';
  unit.value = level.value = place.value = undefined;
  if (request.kind === 'unit') {
    const from = request.unit;
    headBefore = from?.head?.id ?? '';
    unit.value = {
      id: from?.id ?? null, name: from?.name ?? '', code: from?.code ?? '', parentId: from?.parentId ?? request.parentId ?? '',
      levelId: from?.levelId ?? '', head: headBefore, headSince: props.options.today,
      expected: from?.expected === null || from?.expected === undefined ? '' : String(from.expected), about: from?.about ?? '', executive: from?.executive ?? false
    };
  } else if (request.kind === 'level') {
    level.value = { id: request.level.id, name: request.level.name, nests: request.level.nests };
  } else if (request.kind === 'add-level') {
    level.value = { id: null, name: '', nests: false };
  } else {
    place.value = { userId: request.userId ?? '', unitId: request.unitId ?? '', startsOn: props.options.today };
  }
}, { immediate: true });

const editing = computed(() => props.request.kind === 'unit' ? props.request.unit : undefined);
const isRoot = computed(() => !!editing.value && !editing.value.parentId);
// The level as a unit's detail line, unless the name already says it (the CEO unit on the CEO level).
const levelDetail = (item: { name: string; levelId: string }) => { const name = props.options.levels.find((l) => l.id === item.levelId)?.name; return name === item.name ? undefined : name; };
// A unit may report to any unit outside its own branch.
const parentOptions = computed<SelectOption[]>(() => {
  const own = editing.value ? branchOf(props.options.units, editing.value.id) : new Set<string>();
  return props.options.units.filter((item) => !own.has(item.id))
    .map((item) => ({ value: item.id, label: item.name, detail: levelDetail(item) }));
});
// Levels deeper than the chosen parent's, or the parent's own when that level nests. Empty = the server picks the next.
const levelOptions = computed<SelectOption[]>(() => {
  const parent = props.options.units.find((item) => item.id === unit.value?.parentId);
  const parentLevel = props.options.levels.find((item) => item.id === parent?.levelId);
  const allowed = props.options.levels.filter((item) => item.position > 0 && (!parentLevel || item.position > parentLevel.position || (item.id === parentLevel.id && item.nests)));
  return [{ value: '', label: 'The next level down' }, ...allowed.map((item) => ({ value: item.id, label: item.name }))];
});
const personOptions = computed<SelectOption[]>(() => props.options.people.map((person) => ({ value: person.id, label: person.name, detail: roleLabel(person.role) })));
const headOptions = computed<SelectOption[]>(() => [{ value: '', label: 'Vacant', detail: 'The head above stands in' }, ...personOptions.value]);
const unitOptions = computed<SelectOption[]>(() => props.options.units.map((item) => ({ value: item.id, label: item.name, detail: levelDetail(item) })));

async function saveUnit() {
  const form = unit.value!;
  busy.value = true; problem.value = '';
  try {
    const body: Record<string, unknown> = { name: form.name, code: form.code || null, about: form.about, executive: form.executive,
      expected: form.expected === '' ? null : Number(form.expected) };
    if (!isRoot.value) { body.parentId = form.parentId; if (form.levelId) body.levelId = form.levelId; }
    if (form.head !== headBefore || !form.id) { body.head = form.head || null; body.headSince = form.headSince; }
    if (!form.id && !form.head) delete body.head;
    const result = form.id
      ? await api<{ id: string; slug: string }>(`${base.value}/units/${form.id}`, 'PATCH', body)
      : await api<{ id: string; slug: string }>(`${base.value}/units`, 'POST', body);
    toast.success(form.id ? `${form.name} is saved.` : `${form.name} is added to the chart.`);
    emit('saved', { slug: result.slug });
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
async function removeUnit() {
  const target = editing.value;
  if (!target || !(await confirmAction({ title: `Remove ${target.name}?`, body: 'Only a unit with no units under it and nobody placed in it can go. Its history goes with it.',
    confirmLabel: 'Remove unit', danger: true }))) return;
  busy.value = true; problem.value = '';
  try {
    await api(`${base.value}/units/${target.id}`, 'DELETE');
    toast.success(`${target.name} is removed.`);
    emit('saved', {});
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
async function saveLevel() {
  const form = level.value!;
  busy.value = true; problem.value = '';
  try {
    if (form.id) await api(`${base.value}/levels/${form.id}`, 'PATCH', { name: form.name, nests: form.nests });
    else await api(`${base.value}/levels`, 'POST', { name: form.name, nests: form.nests });
    toast.success(form.id ? `The level is now ${form.name}.` : `${form.name} is added at the bottom.`);
    emit('saved', {});
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
async function removeLevel() {
  const form = level.value!;
  if (!form.id || !(await confirmAction({ title: `Remove the ${form.name} level?`, body: 'No unit sits on it. The levels below move up one.', confirmLabel: 'Remove level', danger: true }))) return;
  busy.value = true; problem.value = '';
  try {
    await api(`${base.value}/levels/${form.id}`, 'DELETE');
    toast.success(`${form.name} is removed.`);
    emit('saved', {});
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
async function savePlace() {
  const form = place.value!;
  busy.value = true; problem.value = '';
  try {
    await api(`${base.value}/placements`, 'PUT', form);
    const who = props.options.people.find((person) => person.id === form.userId)?.name ?? 'They';
    const where = props.options.units.find((item) => item.id === form.unitId)?.name ?? 'the unit';
    toast.success(`${who} sits in ${where} from ${form.startsOn}.`);
    emit('saved', {});
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

const title = computed(() => {
  const request = props.request;
  if (request.kind === 'unit') return request.unit ? `Unit — ${request.unit.name}` : 'New unit';
  if (request.kind === 'level') return `Level — ${request.level.name}`;
  if (request.kind === 'add-level') return 'New level';
  return 'Place a person';
});
const removable = computed(() => props.request.kind === 'unit' && !!editing.value && !!editing.value.parentId && !editing.value.defaultHome
  || props.request.kind === 'level' && props.request.removable);
</script>

<template>
  <Teleport to="body">
    <Transition name="slide" appear>
      <div class="panel-layer">
        <QuickView :title="title" :problem="problem" @close="emit('close')">
          <form v-if="unit" id="org-unit-form" class="side-form" @submit.prevent="saveUnit">
            <label>Name<input v-model="unit.name" required maxlength="60" placeholder="For example: Manila site"></label>
            <label class="org-code-field">Code <span class="hint">optional</span><input v-model="unit.code" maxlength="5" placeholder="OPS" autocapitalize="characters"></label>
            <p class="hint">A short code shown on the chart, such as OPS. Letters and digits, unique in the workspace.</p>
            <template v-if="!isRoot">
              <label>Reports to<UiSelect v-model="unit.parentId" :options="parentOptions" label="Reports to" placeholder="Choose a unit…" show-detail /></label>
              <p class="hint">The unit this one sits under, on the tree.</p>
              <label>Level<UiSelect v-model="unit.levelId" :options="levelOptions" label="Level" /></label>
            </template>
            <label>Head<UiSelect v-model="unit.head" :options="headOptions" label="Head" show-detail /></label>
            <p class="hint">Approves this branch's requests and sees its attendance. From any level; one person can head several units.</p>
            <label v-if="unit.head !== headBefore">Since<input v-model="unit.headSince" type="date" required></label>
            <label>Expected people <span class="hint">optional</span><input v-model="unit.expected" type="number" min="0" max="100000" step="1" placeholder="As placed"></label>
            <p class="hint">Seats planned or placed here. It feeds the subscription estimate.</p>
            <label>About <span class="hint">optional</span><textarea v-model="unit.about" maxlength="600" rows="3" placeholder="What this unit does"></textarea></label>
            <UiSwitch v-if="!isRoot" v-model="unit.executive" label="Executive unit" detail="The Main office, where the VPs sit. Shown first on the chart; only one unit can be it." />
            <p class="hint">A head or member change takes a start date; past requests keep the chart as it was.</p>
          </form>

          <form v-else-if="level" id="org-level-form" class="side-form" @submit.prevent="saveLevel">
            <label>Name<input v-model="level.name" required maxlength="40" placeholder="For example: Pod"></label>
            <UiSwitch v-model="level.nests" label="Units nest on this level" detail="A Team under a Team, as deep as you need." />
            <p v-if="!level.id" class="hint">New levels go at the bottom. Existing units keep their levels.</p>
          </form>

          <form v-else-if="place" id="org-place-form" class="side-form" @submit.prevent="savePlace">
            <label>Person<UiSelect v-model="place.userId" :options="personOptions" label="Person" placeholder="Choose a person…" show-detail /></label>
            <label>Unit<UiSelect v-model="place.unitId" :options="unitOptions" label="Unit" placeholder="Choose a unit…" show-detail /></label>
            <label>From<input v-model="place.startsOn" type="date" required></label>
            <p class="hint">Their home unit from this date. Their head follows it; campaign teams don't change.</p>
          </form>

          <template #footer>
            <button class="ghost" type="button" @click="emit('close')">Cancel</button>
            <button v-if="removable" class="ghost danger" type="button" :disabled="busy" @click="unit ? removeUnit() : removeLevel()"><Icon name="archive" />Remove</button>
            <span class="foot-spacer"></span>
            <button v-if="unit" class="primary" type="submit" form="org-unit-form" :disabled="busy || (!isRoot && !unit.parentId)"><Icon name="check" />Save unit</button>
            <button v-else-if="level" class="primary" type="submit" form="org-level-form" :disabled="busy"><Icon name="check" />{{ level.id ? 'Save level' : 'Add level' }}</button>
            <button v-else class="primary" type="submit" form="org-place-form" :disabled="busy || !place?.userId || !place?.unitId">Place</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
