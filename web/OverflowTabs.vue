<script setup lang="ts">
// A full-width row of filter tabs (toggle buttons) that keeps to one line: tabs that do not fit move into a "…"
// More menu at the end of the row, measured with a ResizeObserver so it works in any column width, not only at a
// phone breakpoint. The menu opens in a layer on <body>, so a parent with overflow hidden cannot clip it.
// Keyboard: the menu opens with Enter/Space, moves with the arrow keys, and closes on Escape or a click outside.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';

export type TabItem = { key: string; label: string; count?: number };

const props = defineProps<{ items: TabItem[]; modelValue: string; label: string }>();
const emit = defineEmits<{ 'update:modelValue': [key: string] }>();

const uid = useId();
const row = ref<HTMLElement>();
const measure = ref<HTMLElement>();
const moreButton = ref<HTMLButtonElement>();
const menu = ref<HTMLElement>();
const fit = ref(props.items.length);
const open = ref(false);
const place = ref<Record<string, string>>({});

const shown = computed(() => props.items.slice(0, fit.value));
const extra = computed(() => props.items.slice(fit.value));
const activeExtra = computed(() => extra.value.find((item) => item.key === props.modelValue));

// Widths come from a hidden copy of every tab plus the More button, so measuring never depends on what is shown.
function layout() {
  if (!row.value || !measure.value) return;
  const width = row.value.clientWidth;
  const tabs = [...measure.value.querySelectorAll<HTMLElement>('[data-tab]')].map((node) => node.offsetWidth);
  const more = measure.value.querySelector<HTMLElement>('[data-more]')?.offsetWidth ?? 40;
  const gap = 2, padding = 6;
  const total = tabs.reduce((sum, tab) => sum + tab + gap, padding - gap);
  if (total <= width) { fit.value = tabs.length; return; }
  let used = padding + more;
  let count = 0;
  while (count < tabs.length && used + tabs[count]! + gap <= width) { used += tabs[count]! + gap; count += 1; }
  fit.value = Math.max(1, count);
}
let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(() => layout());
  if (row.value) observer.observe(row.value);
  void document.fonts?.ready.then(layout);
  layout();
  document.addEventListener('pointerdown', outside);
});
onBeforeUnmount(() => { observer?.disconnect(); document.removeEventListener('pointerdown', outside); unlisten(); });
// Counts change the tab widths.
watch(() => props.items.map((item) => item.label + item.count).join('|'), () => void nextTick(layout));

function reposition() {
  const box = moreButton.value?.getBoundingClientRect();
  if (!box) return;
  place.value = { top: `${box.bottom + 6}px`, right: `${Math.max(8, innerWidth - box.right)}px` };
}
function listen() { addEventListener('scroll', close, true); addEventListener('resize', close); }
function unlisten() { removeEventListener('scroll', close, true); removeEventListener('resize', close); }
function close(event?: Event) {
  if (event?.type === 'scroll' && menu.value?.contains(event.target as Node)) return;
  open.value = false; unlisten();
}
function outside(event: Event) {
  const target = event.target as Node;
  if (open.value && !menu.value?.contains(target) && !moreButton.value?.contains(target)) close();
}
function toggle() {
  if (open.value) { close(); return; }
  reposition(); open.value = true; listen();
  void nextTick(() => (menu.value?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? menu.value?.querySelector<HTMLElement>('button'))?.focus());
}
function pick(key: string) {
  emit('update:modelValue', key);
  if (open.value) { close(); moreButton.value?.focus(); }
}
function onMenu(event: KeyboardEvent) {
  const buttons = [...(menu.value?.querySelectorAll<HTMLElement>('button') ?? [])];
  const index = buttons.indexOf(document.activeElement as HTMLElement);
  if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); close(); moreButton.value?.focus(); }
  else if (event.key === 'ArrowDown') { event.preventDefault(); buttons[(index + 1) % buttons.length]?.focus(); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); buttons[(index - 1 + buttons.length) % buttons.length]?.focus(); }
  else if (event.key === 'Home') { event.preventDefault(); buttons[0]?.focus(); }
  else if (event.key === 'End') { event.preventDefault(); buttons.at(-1)?.focus(); }
}
</script>

<template>
  <div ref="row" class="overflow-tabs">
    <div class="filters" role="group" :aria-label="label">
      <button v-for="item in shown" :key="item.key" type="button" class="filter" :aria-pressed="modelValue === item.key" @click="pick(item.key)">
        {{ item.label }}<span v-if="item.count !== undefined"> {{ item.count }}</span></button>
      <button v-if="extra.length" ref="moreButton" type="button" class="filter tab-more-button" :aria-pressed="!!activeExtra" aria-haspopup="true"
        :aria-expanded="open" :aria-controls="uid + '-more'" :aria-label="activeExtra ? `More filters, showing ${activeExtra.label}` : 'More filters'"
        :title="activeExtra ? activeExtra.label : 'More'" @click="toggle">…</button>
    </div>
    <!-- Hidden copy used only for measuring. -->
    <div ref="measure" class="filters overflow-tabs-measure" aria-hidden="true">
      <span v-for="item in items" :key="item.key" class="filter" data-tab>{{ item.label }}<span v-if="item.count !== undefined"> {{ item.count }}</span></span>
      <span class="filter tab-more-button" data-more>…</span>
    </div>
  </div>
  <Teleport to="body">
    <Transition name="pop">
      <div v-if="open" :id="uid + '-more'" ref="menu" class="tab-more-list overflow-tabs-menu" :style="place" role="group" :aria-label="label" @keydown="onMenu">
        <button v-for="item in extra" :key="item.key" type="button" :aria-pressed="modelValue === item.key" @click="pick(item.key)">
          <span>{{ item.label }}</span><span v-if="item.count !== undefined" class="count">{{ item.count }}</span></button>
      </div>
    </Transition>
  </Teleport>
</template>
