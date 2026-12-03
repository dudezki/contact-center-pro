<script setup lang="ts">
// One "⋯" row-actions menu for a table row (docs/UI-STANDARDS.md, "Row look"). It opens on the shared popover
// surface, teleported to the body and placed from the button so a table's scroll container never clips it.
// Keyboard: Enter/Space/ArrowDown open it with focus on the first item; arrows, Home and End move; Escape closes it
// and returns focus to the button; Tab closes it.
import { nextTick, onBeforeUnmount, ref } from 'vue';
import Icon from './Icon.vue';

export type RowAction = { key: string; label: string; icon?: string; danger?: boolean; disabled?: boolean; hint?: string };
const props = defineProps<{ label: string; actions: RowAction[] }>();
const emit = defineEmits<{ select: [key: string] }>();

const open = ref(false);
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const items = () => [...(list.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];

function place() {
  const anchor = button.value?.getBoundingClientRect();
  const menu = list.value;
  if (!anchor || !menu) return;
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const below = anchor.bottom + 4 + height <= window.innerHeight - 8;
  menu.style.top = `${below ? anchor.bottom + 4 : Math.max(8, anchor.top - 4 - height)}px`;
  menu.style.left = `${Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))}px`;
}
function show() {
  open.value = true;
  void nextTick(() => { place(); items()[0]?.focus(); });
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
}
function hide(focus: unknown = false) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('scroll', hide, true);
  window.removeEventListener('resize', hide);
  if (focus === true) button.value?.focus();
}
function outside(event: PointerEvent) {
  const target = event.target as Node;
  if (!list.value?.contains(target) && !button.value?.contains(target)) hide();
}
function choose(action: RowAction) {
  if (action.disabled) return;
  hide(true);
  emit('select', action.key);
}
function onButtonKey(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' && !open.value) { event.preventDefault(); show(); }
}
function onKey(event: KeyboardEvent) {
  const all = items();
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === 'Escape') { event.preventDefault(); hide(true); }
  else if (event.key === 'ArrowDown') { event.preventDefault(); all[(at + 1) % all.length]?.focus(); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); all[(at - 1 + all.length) % all.length]?.focus(); }
  else if (event.key === 'Home') { event.preventDefault(); all[0]?.focus(); }
  else if (event.key === 'End') { event.preventDefault(); all.at(-1)?.focus(); }
  else if (event.key === 'Tab') hide();
}
onBeforeUnmount(() => hide());
</script>

<template>
  <button ref="button" class="view-button row-menu-button" type="button" aria-haspopup="menu" :aria-expanded="open" :aria-label="props.label"
    @click="open ? hide(true) : show()" @keydown="onButtonKey"><Icon name="more" /></button>
  <Teleport to="body">
    <div v-if="open" ref="list" class="row-menu" role="menu" :aria-label="props.label" @keydown="onKey">
      <button v-for="action in actions" :key="action.key" type="button" role="menuitem" :class="{ danger: action.danger }"
        :disabled="action.disabled" :title="action.hint" @click="choose(action)">
        <Icon v-if="action.icon" :name="action.icon" />{{ action.label }}</button>
    </div>
  </Teleport>
</template>
