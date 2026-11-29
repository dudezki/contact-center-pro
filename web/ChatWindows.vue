<script setup lang="ts">
// The row of chat windows along the bottom right. It sits to the left of the Command Center's floating chat
// (web/AssistantDock.vue) so the two never cover each other: `dock` says how much room that chat takes.
import { computed, onBeforeUnmount, ref } from 'vue';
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
  if (width.value <= 640) return dms.windows.slice(-1);
  let room = width.value - { none: 20, icon: 84, open: 412 }[props.dock] - 20;
  const fit: typeof dms.windows = [];
  for (const item of [...dms.windows].reverse()) {
    const need = (item.minimized ? 240 : 328) + (fit.length ? 12 : 0);
    if (fit.length && need > room) break;
    fit.unshift(item); room -= need;
  }
  return fit;
});
</script>

<template>
  <div v-if="shown.length" class="chat-windows" :class="'dock-' + props.dock" aria-label="Open chats" role="region">
    <TransitionGroup name="chat-pop">
      <ChatWindow v-for="item in shown" :key="item.slug" :tenant="tenant" :item="item" @navigate="(url) => emit('navigate', url)" />
    </TransitionGroup>
  </div>
</template>
