<script setup lang="ts">
// A picker that opens a popover grid of cards, each with an avatar (initials or an icon), a name, a detail line and
// small tags such as the voice adapter and model (docs/UI-STANDARDS.md, "Shared components"). For choices that are
// people or agents; plain value lists use UiSelect. Keyboard: arrows move across the grid, Enter or Space picks,
// Escape closes and returns focus to the button. The server still checks whatever is picked.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import Icon from './Icon.vue';

export type AvatarOption = { value: string; label: string; detail?: string; tags?: string[]; initials?: string; icon?: string; image?: string | null; tone?: number; disabled?: boolean };
const props = defineProps<{ modelValue: string; options: AvatarOption[]; label: string; disabled?: boolean; columns?: number }>();
const emit = defineEmits<{ 'update:modelValue': [value: string]; change: [value: string] }>();

const uid = useId();
const open = ref(false);
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const grid = ref<HTMLElement>();
const selected = computed(() => props.options.find((item) => item.value === props.modelValue));
const cols = computed(() => props.columns ?? 2);
const initials = (item: AvatarOption) => item.initials ?? item.label.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase();
const tone = (item: AvatarOption) => item.tone ?? [...item.label].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
const cards = () => [...(grid.value?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])];

async function show() {
  if (props.disabled) return;
  open.value = true;
  await nextTick();
  (cards().find((item) => item.getAttribute('aria-selected') === 'true') ?? cards()[0])?.focus();
}
function hide(focus = true) {
  open.value = false;
  if (focus) trigger.value?.focus();
}
function pick(item: AvatarOption) {
  if (item.disabled) return;
  hide();
  if (item.value === props.modelValue) return;
  emit('update:modelValue', item.value);
  emit('change', item.value);
}
function onKey(event: KeyboardEvent) {
  const all = cards();
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols.value, ArrowUp: -cols.value }[event.key];
  if (move !== undefined) { event.preventDefault(); all[Math.min(all.length - 1, Math.max(0, at + move))]?.focus(); }
  else if (event.key === 'Home') { event.preventDefault(); all[0]?.focus(); }
  else if (event.key === 'End') { event.preventDefault(); all.at(-1)?.focus(); }
  else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hide(); }
  else if (event.key === 'Tab') hide(false);
}
function outside(event: PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) hide(false);
}
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside));
</script>

<template>
  <div ref="root" class="avatar-picker">
    <button ref="trigger" type="button" class="avatar-picker-trigger" role="combobox" aria-haspopup="listbox" :aria-expanded="open" :aria-controls="uid"
      :aria-label="label" :disabled="disabled" @click="open ? hide() : show()" @keydown.down.prevent="show">
      <template v-if="selected">
        <span class="avatar-picker-avatar" :class="'tone-' + tone(selected)" aria-hidden="true"><img v-if="selected.image" :src="selected.image" alt=""><Icon v-else-if="selected.icon" :name="selected.icon" /><template v-else>{{ initials(selected) }}</template></span>
        <span class="avatar-picker-text"><strong>{{ selected.label }}</strong><span v-if="selected.detail">{{ selected.detail }}</span></span>
      </template>
      <span v-else class="avatar-picker-text"><strong>Choose…</strong></span>
      <svg class="avatar-picker-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" /></svg>
    </button>
    <div v-if="open" :id="uid" ref="grid" class="avatar-picker-pop" role="listbox" :aria-label="label" :style="{ '--cols': cols }" @keydown="onKey">
      <button v-for="item in options" :key="item.value" type="button" role="option" class="avatar-picker-card" :aria-selected="item.value === modelValue"
        :disabled="item.disabled" @click="pick(item)">
        <span class="avatar-picker-avatar" :class="'tone-' + tone(item)" aria-hidden="true"><img v-if="item.image" :src="item.image" alt=""><Icon v-else-if="item.icon" :name="item.icon" /><template v-else>{{ initials(item) }}</template></span>
        <span class="avatar-picker-text"><strong>{{ item.label }}</strong><span v-if="item.detail">{{ item.detail }}</span></span>
        <span v-if="item.tags?.length" class="avatar-picker-tags"><span v-for="tag in item.tags" :key="tag">{{ tag }}</span></span>
        <Icon v-if="item.value === modelValue" name="check" class="avatar-picker-check" />
      </button>
    </div>
  </div>
</template>
