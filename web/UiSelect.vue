<script setup lang="ts">
// A select-only combobox (WAI-ARIA listbox pattern) that replaces the native <select> across the app.
// Options can carry an icon, avatar initials, a status dot and secondary text. The list opens in a layer on
// <body>, so it is never clipped by scrolling tables, and a hidden input keeps <form>/FormData submissions working.
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import Icon from './Icon.vue';

export type SelectOption = {
  value: string; label: string; detail?: string;
  icon?: string; avatar?: string; tone?: number; dot?: string; disabled?: boolean;
};

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  options: SelectOption[];
  modelValue?: string;
  defaultValue?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  name?: string;
  form?: string;
  label?: string;
  // chip: a borderless, auto-width pill, for pickers inside another control such as the chat input's model picker.
  variant?: 'field' | 'cell' | 'switcher' | 'chip';
  // Show the chosen option's detail under its label in the closed field too, such as a person's role.
  showDetail?: boolean;
}>(), { variant: 'field', placeholder: 'Choose…' });
const emit = defineEmits<{ 'update:modelValue': [value: string]; change: [value: string] }>();

const uid = useId();
const local = ref(props.modelValue ?? props.defaultValue ?? '');
watch(() => props.modelValue, (value) => { if (value !== undefined) local.value = value; });
const value = computed(() => props.modelValue ?? local.value);
const selected = computed(() => props.options.find((option) => option.value === value.value));

const open = ref(false);
const active = ref(-1);
const trigger = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const listHost = ref<HTMLElement>();
const place = ref<Record<string, string>>({});

const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('');
const tone = (name: string) => [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
const optionId = (index: number) => `${uid}-option-${index}`;

function position() {
  const box = trigger.value?.getBoundingClientRect();
  if (!box) return;
  const below = innerHeight - box.bottom - 8;
  const above = box.top - 8;
  const upward = below < 220 && above > below;
  const width = Math.max(box.width, 240);
  const left = Math.min(Math.max(8, box.left), innerWidth - width - 8);
  place.value = {
    left: `${left}px`, width: `${width}px`, maxHeight: `${Math.min(320, upward ? above : below)}px`,
    ...(upward ? { bottom: `${innerHeight - box.top + 4}px` } : { top: `${box.bottom + 4}px` }),
  };
}

async function show(at?: number) {
  listHost.value = trigger.value?.closest('dialog') ?? undefined;
  if (props.disabled || open.value) return;
  position();
  open.value = true;
  const current = props.options.findIndex((option) => option.value === value.value);
  active.value = at ?? (current >= 0 ? current : next(-1, 1));
  await nextTick();
  list.value?.focus({ preventScroll: true });
  reveal();
  addEventListener('scroll', reposition, true);
  addEventListener('resize', reposition);
  document.addEventListener('pointerdown', outside, true);
}

function hide(returnFocus = true) {
  if (!open.value) return;
  open.value = false;
  removeEventListener('scroll', reposition, true);
  removeEventListener('resize', reposition);
  document.removeEventListener('pointerdown', outside, true);
  if (returnFocus) trigger.value?.focus();
}

function reposition(event: Event) {
  if (event.type === 'scroll' && list.value?.contains(event.target as Node)) return;
  position();
}
function outside(event: Event) {
  const target = event.target as Node;
  if (!list.value?.contains(target) && !trigger.value?.contains(target)) hide(false);
}

function choose(index: number) {
  const option = props.options[index];
  if (!option || option.disabled) return;
  hide();
  if (option.value === value.value) return;
  local.value = option.value;
  emit('update:modelValue', option.value);
  emit('change', option.value);
}

function next(from: number, step: number) {
  const count = props.options.length;
  for (let index = from + step, tries = 0; tries < count; index += step, tries++) {
    const wrapped = (index + count) % count;
    if (!props.options[wrapped]?.disabled) return wrapped;
  }
  return from;
}

function reveal() {
  nextTick(() => document.getElementById(optionId(active.value))?.scrollIntoView({ block: 'nearest' }));
}

let typed = '';
let typedAt = 0;
function typeahead(key: string) {
  const now = Date.now();
  typed = now - typedAt > 700 ? key : typed + key;
  typedAt = now;
  const start = open.value ? active.value : props.options.findIndex((option) => option.value === value.value);
  const count = props.options.length;
  for (let offset = typed.length === 1 ? 1 : 0; offset <= count; offset++) {
    const index = (start + offset + count) % count;
    const option = props.options[index];
    if (option && !option.disabled && option.label.toLowerCase().startsWith(typed.toLowerCase())) return index;
  }
  return -1;
}

function onTrigger(event: KeyboardEvent) {
  if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
    event.preventDefault();
    void show();
  } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const index = typeahead(event.key);
    if (index >= 0) void show(index);
  }
}

function onList(event: KeyboardEvent) {
  const keys: Record<string, () => void> = {
    ArrowDown: () => { active.value = next(active.value, 1); },
    ArrowUp: () => { active.value = next(active.value, -1); },
    Home: () => { active.value = next(-1, 1); },
    End: () => { active.value = next(props.options.length, -1); },
    Enter: () => choose(active.value),
    ' ': () => choose(active.value),
    Escape: () => hide(),
    Tab: () => hide(false),
  };
  const action = keys[event.key];
  if (action) {
    if (event.key !== 'Tab') event.preventDefault();
    // Escape closes only the list, not the drawer or dialog the select sits in.
    if (event.key === 'Escape') event.stopPropagation();
    action();
    reveal();
  } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const index = typeahead(event.key);
    if (index >= 0) { active.value = index; reveal(); }
  }
}

onBeforeUnmount(() => hide(false));
defineExpose({ focus: () => trigger.value?.focus() });
</script>

<template>
  <button v-bind="$attrs" :id="id" ref="trigger" type="button" class="ui-select" :class="['is-' + variant, { open, empty: !selected }]"
    role="combobox" aria-haspopup="listbox" :aria-expanded="open" :aria-controls="uid + '-list'" :aria-label="label"
    :aria-required="required || undefined" :disabled="disabled" @click="open ? hide() : show()" @keydown="onTrigger">
    <span v-if="selected?.icon" class="ui-select-icon"><Icon :name="selected.icon" /></span>
    <span v-else-if="selected?.avatar && variant !== 'cell'" class="ui-select-avatar" :class="'tone-' + (selected.tone ?? tone(selected.avatar))" aria-hidden="true">{{ initials(selected.avatar) }}</span>
    <span v-if="showDetail && selected?.detail" class="ui-select-text"><span class="ui-select-value">{{ selected.label }}</span><span class="ui-select-detail">{{ selected.detail }}</span></span>
    <span v-else class="ui-select-value">{{ selected?.label ?? placeholder }}</span>
    <slot name="after" />
  </button>
  <input v-if="name" type="hidden" :name="name" :form="form" :value="value">
  <Teleport :to="listHost ?? 'body'">
    <Transition name="pop">
      <ul v-if="open" :id="uid + '-list'" ref="list" class="ui-select-list" role="listbox" tabindex="-1" :style="place"
        :aria-label="label" :aria-activedescendant="active >= 0 ? optionId(active) : undefined" @keydown="onList">
        <li v-for="(option, index) in options" :id="optionId(index)" :key="option.value" role="option"
          :aria-selected="option.value === value" :aria-disabled="option.disabled || undefined"
          class="ui-option" :class="{ active: index === active, chosen: option.value === value }"
          @pointermove="active = option.disabled ? active : index" @click="choose(index)">
          <span v-if="option.icon" class="ui-option-icon"><Icon :name="option.icon" /></span>
          <span v-else-if="option.avatar" class="ui-option-avatar" :class="'tone-' + (option.tone ?? tone(option.avatar))" aria-hidden="true">{{ initials(option.avatar) }}</span>
          <span v-else-if="option.dot" class="ui-option-dot" :class="option.dot" aria-hidden="true"></span>
          <span class="ui-option-text"><span class="ui-option-label">{{ option.label }}</span><span v-if="option.detail" class="ui-option-detail">{{ option.detail }}</span></span>
          <svg v-if="option.value === value" class="ui-option-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </li>
      </ul>
    </Transition>
  </Teleport>
</template>
