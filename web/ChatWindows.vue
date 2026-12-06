<script setup lang="ts">
// The row of chat windows along the bottom right, 20px off both edges. It sits to the left of the Assistant's
// floating chat or round button (web/AssistantDock.vue) so they never cover each other: `dock` says how much room
// that takes. Minimized chats are 52px round heads, kept next to the dock; open windows sit to their left.
import { computed, onBeforeUnmount, ref } from 'vue';
import ChatExpanded from './ChatExpanded.vue';
import ChatWindow from './ChatWindow.vue';
import { dms } from './dms';

const props = defineProps<{ tenant: string; dock: 'none' | 'icon' | 'open' }>();
const emit = defineEmits<{ navigate: [url: string] }>();
// Newest on the right, next to the dock. Windows that do not fit beside it wait off screen, newest kept.
const width = ref(window.innerWidth);
const resize = () => { width.value = window.innerWidth; };
window.addEventListener('resize', resize);
onBeforeUnmount(() => window.removeEventListener('resize', resize));
const shown = computed(() => {
  // A chat open in the expanded view is not also shown as a window.
  const all = dms.windows.filter((item) => item.slug !== dms.expanded);
  // Heads stay closest to the dock (last in the row), each group keeping its own order.
  const windows = [...all.filter((item) => !item.minimized), ...all.filter((item) => item.minimized)];
  if (width.value <= 640) return windows.slice(-1);
  let room = width.value - { none: 20, icon: 84, open: 412 }[props.dock] - 20;
  const fit: typeof dms.windows = [];
  for (const item of [...windows].reverse()) {
    const need = (item.minimized ? 52 : 380) + (fit.length ? 12 : 0);
    if (fit.length && need > room) break;
    fit.unshift(item); room -= need;
  }
  return fit;
});
</script>

<template>
  <ChatExpanded v-if="dms.expanded" :tenant="tenant" @navigate="(url) => emit('navigate', url)" />
  <div v-if="shown.length" class="chat-windows" :class="'dock-' + props.dock" aria-label="Open chats" role="region">
    <TransitionGroup name="chat-pop">
      <ChatWindow v-for="item in shown" :key="item.slug" :tenant="tenant" :item="item" @navigate="(url) => emit('navigate', url)" />
    </TransitionGroup>
  </div>
</template>
