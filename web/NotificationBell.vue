<script setup lang="ts">
// The bell in the workspace header: unread count, and a short list of the member's latest notifications.
// Opening one marks it read and goes to its page. The list itself lives in notifications.ts.
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import Icon from './Icon.vue';
import { inbox, markRead, type Note } from './notifications';

const emit = defineEmits<{ navigate: [url: string] }>();
const open = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const panel = ref<HTMLElement>();

const label = computed(() => inbox.unread ? `Notifications, ${inbox.unread} unread` : 'Notifications');
const badge = computed(() => inbox.unread > 9 ? '9+' : String(inbox.unread));
const when = (value: string) => {
  const seconds = Math.max(0, (Date.now() - Date.parse(value)) / 1000);
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(value).toLocaleDateString([], { month: 'short', day: 'numeric' });
};

function outside(event: PointerEvent) { if (!root.value?.contains(event.target as Node)) close(false); }
function keydown(event: KeyboardEvent) { if (event.key === 'Escape') { event.preventDefault(); close(); } }

async function toggle() {
  if (open.value) { close(); return; }
  open.value = true;
  document.addEventListener('pointerdown', outside);
  document.addEventListener('keydown', keydown);
  await nextTick();
  panel.value?.querySelector<HTMLElement>('button, a')?.focus();
}
function close(returnFocus = true) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('pointerdown', outside);
  document.removeEventListener('keydown', keydown);
  if (returnFocus) button.value?.focus();
}
function choose(note: Note) {
  if (!note.readAt) void markRead([note.id]);
  close(false);
  if (note.link) emit('navigate', note.link);
}
onBeforeUnmount(() => close(false));
</script>

<template>
  <div ref="root" class="bell">
    <button ref="button" type="button" class="ghost icon-button bell-button" :aria-label="label" :title="label"
      aria-haspopup="true" :aria-expanded="open" aria-controls="notification-panel" @click="toggle">
      <Icon name="bell" /><span v-if="inbox.unread" class="bell-badge" aria-hidden="true">{{ badge }}</span>
    </button>
    <Transition name="pop">
      <div v-if="open" id="notification-panel" ref="panel" class="bell-panel" role="region" aria-label="Notifications">
        <div class="bell-head">
          <h2>Notifications</h2>
          <button v-if="inbox.unread" type="button" class="text-action" @click="markRead('all')">Mark all read</button>
        </div>
        <ul v-if="inbox.items.length" class="bell-list">
          <li v-for="note in inbox.items" :key="note.id">
            <button type="button" class="bell-item" :class="{ unread: !note.readAt }" @click="choose(note)">
              <span class="bell-dot" aria-hidden="true"></span>
              <span class="bell-text">
                <span class="bell-title">{{ note.title }}<span v-if="!note.readAt" class="sr-only"> (unread)</span></span>
                <span v-if="note.body" class="bell-body">{{ note.body }}</span>
                <time class="bell-time" :datetime="note.createdAt">{{ when(note.createdAt) }}</time>
              </span>
            </button>
          </li>
        </ul>
        <p v-else class="bell-empty">Nothing yet. New messages, approvals, reports, assignments and scorecards show up here.</p>
      </div>
    </Transition>
  </div>
</template>
