<script setup lang="ts">
// One basic detail on a contact page (a dt/dd pair). People who may change the contact (the server's crm_manage
// permission, sent as canManage) get three actions on it: edit, clear (after a confirm) and the field's change
// history, each in the same anchored popover. The actions appear on hover or keyboard focus, and stay visible on touch screens. The server
// checks the permission and validates every value again; this component only offers what it would accept.
// Other profile pages reuse it (the HR employee profile, web/HrProfile.vue) by passing their own patchUrl and
// historyUrl; the history endpoint answers { changes } in the same shape.
import { nextTick, onBeforeUnmount, ref, useId } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type ContactField, type ContactFieldChange } from './api';
import { ago, stamp } from './labels';

export type FieldDef = {
  field: ContactField | (string & {});
  // The key PATCH /contacts/:id takes for this field.
  key: string;
  label: string;
  // The stored value, as the edit box starts with it; null when empty.
  raw: string | null;
  display: string;
  input?: 'text' | 'email' | 'tel' | 'url' | 'date' | 'select';
  options?: SelectOption[];
  clearable?: boolean;
  max?: number;
  placeholder?: string;
  href?: string;
  mono?: boolean;
  // How a stored value reads in the history (labels for segments, the calling preference and so on).
  format?: (value: string) => string;
  // A select whose list people may add to (a contact's industry): "Add <noun>" swaps the list for a name box, and
  // Save adds the name through add(), which answers the list's spelling, then sets the field to it.
  create?: { noun: string; max: number; add: (name: string) => Promise<string> };
};

const props = defineProps<{ def: FieldDef; canEdit: boolean; tenant: string; personId: string; patchUrl?: string; historyUrl?: string }>();
const emit = defineEmits<{ saved: [field: FieldDef['field'], value: unknown] }>();
const patchTo = () => props.patchUrl ?? `/api/tenants/${props.tenant}/contacts/${props.personId}`;
const historyFrom = () => props.historyUrl ?? `/api/tenants/${props.tenant}/contacts/${props.personId}/history`;

// Edit, clear and history open in a popover anchored to the field (a bottom sheet on phones), so nothing underneath
// moves. It is a small modal dialog: focus stays inside, Enter saves, Escape or a click outside closes it, and focus
// goes back to the button that opened it.
const uid = useId();
type Mode = 'edit' | 'clear' | 'history';
const mode = ref<Mode | null>(null);
const value = ref('');
const busy = ref(false);
const problem = ref('');
const history = ref<ContactFieldChange[]>();
// Naming a new entry for a select's list instead of choosing one (def.create).
const adding = ref(false);
const historyProblem = ref('');
const root = ref<HTMLElement>();
const pop = ref<HTMLElement>();
const input = ref<HTMLInputElement>();
const editButton = ref<HTMLButtonElement>();
const clearButton = ref<HTMLButtonElement>();
const historyButton = ref<HTMLButtonElement>();
const place = ref<Record<string, string>>({});
const shown = (raw: string | null) => raw === null ? 'empty' : props.def.format ? props.def.format(raw) : raw;
const width = 320;

function reposition() {
  const box = root.value?.querySelector('dd')?.getBoundingClientRect() ?? root.value?.getBoundingClientRect();
  if (!box) return;
  // Phones get a bottom sheet, placed by CSS.
  if (matchMedia('(max-width: 560px)').matches) { place.value = {}; return; }
  const left = Math.min(Math.max(8, box.left - 12), innerWidth - width - 8);
  const height = pop.value?.offsetHeight ?? 190;
  // Below the field when it fits, otherwise above it.
  place.value = box.bottom + 8 + height <= innerHeight - 8
    ? { left: `${left}px`, top: `${box.bottom + 8}px` }
    : { left: `${left}px`, top: `${Math.max(8, box.top - height - 8)}px` };
}
function listen(on: boolean) {
  const method = on ? addEventListener : removeEventListener;
  method('scroll', reposition, true); method('resize', reposition);
  (on ? document.addEventListener : document.removeEventListener).call(document, 'pointerdown', outside, true);
}
function openPop(next: Mode) {
  problem.value = '';
  if (next === 'history') { history.value = undefined; void loadHistory(); }
  value.value = props.def.raw ?? '';
  adding.value = false;
  mode.value = next;
  reposition(); listen(true);
  void nextTick(() => {
    reposition();
    if (next === 'edit') {
      if (input.value) { input.value.focus(); input.value.select(); }
      else pop.value?.querySelector<HTMLElement>('.ui-select')?.focus();
    } else if (next === 'clear') pop.value?.querySelector<HTMLElement>('.danger-fill')?.focus();
    else pop.value?.querySelector<HTMLElement>('.field-pop-close')?.focus();
  });
}
function closePop() {
  if (!mode.value) return;
  const back = mode.value === 'history' ? historyButton.value : mode.value === 'clear' ? clearButton.value ?? editButton.value : editButton.value;
  mode.value = null; problem.value = ''; listen(false);
  void nextTick(() => back?.focus());
}
onBeforeUnmount(() => listen(false));
// A select's option list opens in its own layer on <body>; choosing from it is not a click outside.
function outside(event: Event) {
  const target = event.target as Element;
  if (pop.value?.contains(target) || target.closest?.('.ui-select-list')) return;
  if (busy.value) return;
  closePop();
}
function trap(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePop(); return; }
  if (event.key !== 'Tab' || !pop.value) return;
  const focusable = [...pop.value.querySelectorAll<HTMLElement>('input, button:not(:disabled), [tabindex="0"]')];
  const first = focusable[0], last = focusable.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}

async function send(next: unknown) {
  if (busy.value) return;
  busy.value = true; problem.value = '';
  try {
    const payload = props.def.field === 'do_not_call' ? next === 'true' : next;
    await api(patchTo(), 'PATCH', { [props.def.key]: payload });
    busy.value = false;
    closePop();
    emit('saved', props.def.field, payload);
  } catch (reason) {
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Nothing was changed.';
  } finally { busy.value = false; }
}
function startAdding(on: boolean) {
  adding.value = on; problem.value = '';
  value.value = on ? '' : props.def.raw ?? '';
  void nextTick(() => {
    reposition();
    if (on) input.value?.focus(); else pop.value?.querySelector<HTMLElement>('.ui-select')?.focus();
  });
}
// A name already on the list (in any case or spacing) is simply chosen; a new one is added first.
async function addAndSave() {
  const name = value.value.trim().replace(/\s+/g, ' ');
  if (!name) { problem.value = `Enter the ${props.def.create!.noun} to add.`; return; }
  const listed = props.def.options?.find((option) => option.value.toLowerCase() === name.toLowerCase());
  if (listed) { if (listed.value === props.def.raw) closePop(); else void send(listed.value); return; }
  if (busy.value) return;
  busy.value = true; problem.value = '';
  let saved: string;
  try { saved = await props.def.create!.add(name); }
  catch (reason) {
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Nothing was changed.';
    busy.value = false;
    return;
  }
  busy.value = false;
  if (saved === props.def.raw) closePop(); else void send(saved);
}
function save() {
  if (adding.value) { void addAndSave(); return; }
  const next = value.value.trim();
  if (next === (props.def.raw ?? '')) { closePop(); return; }
  // The browser's own check for email, URL and date boxes, so obvious typos never reach the server.
  if (input.value && !input.value.checkValidity()) { problem.value = input.value.validationMessage; return; }
  if (!next && !props.def.clearable) { problem.value = `${props.def.label} can’t be empty.`; return; }
  void send(next || null);
}

async function loadHistory() {
  historyProblem.value = '';
  try {
    const { changes } = await api<{ changes: ContactFieldChange[] }>(historyFrom());
    // A late answer for a popover already closed (or reopened in another mode) is dropped.
    if (mode.value !== 'history') return;
    history.value = changes.filter((change) => change.field === props.def.field);
    void nextTick(reposition);
  } catch (reason) {
    historyProblem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}
</script>

<template>
  <div ref="root" class="prop" :class="{ 'prop-open': mode }">
    <dt>{{ def.label }}</dt>
    <dd>
      <div class="prop-line">
        <span class="prop-value" :class="{ mono: def.mono && def.raw !== null, muted: def.raw === null && canEdit }">
          <a v-if="def.href" :href="def.href" target="_blank" rel="noopener noreferrer">{{ def.display }}</a><template v-else>{{ def.display }}</template></span>
        <span v-if="canEdit" class="prop-actions">
          <button ref="editButton" type="button" class="prop-action" :aria-label="'Edit ' + def.label.toLowerCase()" data-tip="Edit"
            aria-haspopup="dialog" :aria-expanded="mode === 'edit'" @click="mode === 'edit' ? closePop() : openPop('edit')"><Icon name="edit" /></button>
          <button v-if="def.clearable && def.raw !== null" ref="clearButton" type="button" class="prop-action" :aria-label="'Clear ' + def.label.toLowerCase()" data-tip="Clear"
            aria-haspopup="dialog" :aria-expanded="mode === 'clear'" @click="mode === 'clear' ? closePop() : openPop('clear')"><Icon name="close" /></button>
          <button ref="historyButton" type="button" class="prop-action" :aria-label="'Change history of ' + def.label.toLowerCase()" data-tip="History"
            aria-haspopup="dialog" :aria-expanded="mode === 'history'" @click="mode === 'history' ? closePop() : openPop('history')"><Icon name="history" /></button>
        </span>
      </div>
    </dd>
  </div>
  <Teleport to="body">
    <Transition name="field-pop">
      <div v-if="mode" class="field-pop-layer">
        <div ref="pop" class="field-pop" :style="place" role="dialog" aria-modal="true" :aria-labelledby="uid + '-title'" @keydown="trap">
          <form v-if="mode === 'edit'" novalidate @submit.prevent="save">
            <p :id="uid + '-title'" class="field-pop-title">{{ def.label }}</p>
            <UiSelect v-if="def.input === 'select' && !adding" v-model="value" :options="def.options ?? []" :label="def.label" />
            <input v-else-if="adding" ref="input" v-model="value" class="field-pop-input" :class="{ invalid: problem }" type="text" :maxlength="def.create!.max"
              :placeholder="'New ' + def.create!.noun" :aria-label="'New ' + def.create!.noun" :aria-invalid="!!problem" :aria-describedby="uid + '-msg'"
              autocomplete="off" @input="problem = ''" />
            <input v-else ref="input" v-model="value" class="field-pop-input" :class="{ invalid: problem }" :type="def.input ?? 'text'" :maxlength="def.max"
              :placeholder="def.placeholder ?? (def.clearable ? 'Empty' : '')" :aria-label="def.label" :aria-invalid="!!problem" :aria-describedby="uid + '-msg'"
              :inputmode="def.input === 'tel' ? 'tel' : undefined" autocomplete="off" @input="problem = ''" />
            <button v-if="def.create" class="link-button field-pop-switch" type="button" :disabled="busy" @click="startAdding(!adding)">
              <template v-if="adding">Choose from the list</template><template v-else><Icon name="plus" />Add {{ def.create.noun }}</template></button>
            <p :id="uid + '-msg'" class="field-pop-msg" :class="{ error: problem }" aria-live="polite">{{ problem
              || (adding ? `Adds it to this workspace’s ${def.create!.noun} list` : def.input === 'select' ? '' : 'Enter to save · Esc to cancel') }}</p>
            <div class="field-pop-actions">
              <button class="ghost small" type="button" :disabled="busy" @click="closePop">Cancel</button>
              <button class="primary small" :disabled="busy">{{ busy ? 'Saving…' : 'Save' }}</button>
            </div>
          </form>
          <div v-else-if="mode === 'history'" class="field-pop-history">
            <div class="field-pop-head">
              <p :id="uid + '-title'" class="field-pop-title">{{ def.label }} history</p>
              <button class="prop-action field-pop-close" type="button" aria-label="Close history" data-tip="Close" @click="closePop"><Icon name="close" /></button>
            </div>
            <p v-if="historyProblem" class="alert prop-problem" role="alert">{{ historyProblem }} <button class="ghost small" type="button" @click="loadHistory">Retry</button></p>
            <p v-else-if="!history" class="hint" role="status">Loading history…</p>
            <p v-else-if="!history.length" class="hint">No changes recorded yet.</p>
            <ol v-else>
              <li v-for="(change, index) in history" :key="index">
                <span class="history-change"><span class="muted">{{ shown(change.from) }} → </span>{{ shown(change.to) }}</span>
                <span class="meta"><span>{{ change.by ?? '–' }}</span><span>{{ change.source === 'enrichment' ? 'Enrichment · ' + change.provider : change.to === null ? 'Cleared' : 'Edited' }}</span>
                  <time :datetime="change.at" :title="stamp(change.at)">{{ ago(change.at) }}</time></span>
              </li>
            </ol>
          </div>
          <div v-else>
            <p :id="uid + '-title'" class="field-pop-title">Clear {{ def.label.toLowerCase() }}?</p>
            <p class="field-pop-text">“{{ def.display }}” is removed. The old value stays in this field’s history.</p>
            <p :id="uid + '-msg'" class="field-pop-msg error" aria-live="polite">{{ problem }}</p>
            <div class="field-pop-actions">
              <button class="ghost small" type="button" :disabled="busy" @click="closePop">Cancel</button>
              <button class="danger-fill small" type="button" :disabled="busy" @click="send(null)">{{ busy ? 'Clearing…' : 'Clear' }}</button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
