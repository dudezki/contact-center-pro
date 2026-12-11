<script setup lang="ts">
// The workspace row at the top of the sidebar: the workspace this tab is in, and a menu to switch to another one or
// to the full list. It is the one place to switch, so the user menu at the bottom is only about the person.
// Switching only navigates; the server checks membership on every request.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';

type Workspace = { id: string; name: string; role: string; tone: number };
const props = defineProps<{ workspaces: Workspace[]; currentId: string }>();
const emit = defineEmits<{ workspace: [id: string]; all: [] }>();
const current = computed(() => props.workspaces.find((item) => item.id === props.currentId));
const monogram = (name: string) => name.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase();

const open = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const items = () => [...(list.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]') ?? [])];

function toggle() {
  open.value = !open.value;
  if (open.value) void nextTick(() => (list.value?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? items()[0])?.focus());
}
function close(focus = false) {
  open.value = false;
  if (focus) button.value?.focus();
}
function choose(action: () => void) { close(true); action(); }
function onKey(event: KeyboardEvent) {
  const all = items();
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === 'Escape') { event.preventDefault(); close(true); }
  else if (event.key === 'ArrowDown') { event.preventDefault(); all[(at + 1) % all.length]?.focus(); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); all[(at - 1 + all.length) % all.length]?.focus(); }
  else if (event.key === 'Home') { event.preventDefault(); all[0]?.focus(); }
  else if (event.key === 'End') { event.preventDefault(); all.at(-1)?.focus(); }
  else if (event.key === 'Tab') close();
}
function outside(event: PointerEvent) { if (open.value && !root.value?.contains(event.target as Node)) close(); }
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside));
</script>

<template>
  <div v-if="current" ref="root" class="rail-workspace">
    <button ref="button" type="button" class="workspace-trigger" aria-haspopup="menu" :aria-expanded="open" aria-controls="workspace-switch-menu"
      :title="current.name" @click="toggle">
      <span class="ui-select-avatar" :class="'tone-' + current.tone" aria-hidden="true">{{ monogram(current.name) }}</span>
      <span class="user-trigger-text"><span class="rail-name">{{ current.name }}</span><span class="user-trigger-detail">{{ current.role }}</span></span>
      <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 4.75 6 2.25l2.5 2.5M3.5 7.25 6 9.75l2.5-2.5" /></svg>
    </button>
    <div v-if="open" id="workspace-switch-menu" ref="list" class="user-menu workspace-menu" role="menu" aria-label="Switch workspace" @keydown="onKey">
      <p class="user-menu-label" aria-hidden="true">Workspaces</p>
      <div class="user-menu-workspaces" role="group" aria-label="Workspaces">
        <button v-for="item in workspaces" :key="item.id" type="button" role="menuitemradio" :aria-checked="item.id === currentId"
          @click="choose(() => item.id !== currentId && emit('workspace', item.id))">
          <span class="ui-select-avatar" :class="'tone-' + item.tone" aria-hidden="true">{{ monogram(item.name) }}</span>
          <span class="user-menu-text"><span>{{ item.name }}</span><span class="user-menu-detail">{{ item.role }}</span></span>
          <Icon v-if="item.id === currentId" name="check" class="user-menu-check" />
        </button>
      </div>
      <hr class="user-menu-rule">
      <button type="button" role="menuitem" @click="choose(() => emit('all'))"><Icon name="view" />All workspaces</button>
    </div>
  </div>
</template>
