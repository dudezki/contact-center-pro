<script setup lang="ts">
// The header's chat button and its contact list: a stack of cards, one per person, with their latest message,
// unread count and a green dot while they have the app open. People you have not talked with yet follow below.
// Picking someone opens their chat window (web/ChatWindows.vue). On a phone the list fills the screen.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { dms, isOnline, openChat } from './dms';
import { initials, roleNames, tone, usePhoneSheet, when } from './chat';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const search = ref<HTMLInputElement>();
const query = ref('');

usePhoneSheet(() => dms.listOpen);
const label = computed(() => dms.unread ? `Chats, ${dms.unread} unread` : 'Chats');
const badge = computed(() => dms.unread > 9 ? '9+' : String(dms.unread));
const matches = (name: string) => name.toLowerCase().includes(query.value.trim().toLowerCase());
const threads = computed(() => dms.threads.filter((row) => row.person.slug && matches(row.person.name)));
const others = computed(() => {
  const talked = new Set(dms.threads.map((row) => row.person.slug));
  return dms.people.filter((item) => !talked.has(item.slug) && matches(item.name))
    // People online first, then by name.
    .sort((a, b) => Number(isOnline(b.id)) - Number(isOnline(a.id)) || a.name.localeCompare(b.name));
});

function outside(event: PointerEvent) { if (!root.value?.contains(event.target as Node)) close(false); }
function keydown(event: KeyboardEvent) { if (event.key === 'Escape') { event.preventDefault(); close(); } }

watch(() => dms.listOpen, async (open) => {
  if (open) {
    query.value = '';
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keydown);
    await nextTick();
    // On a phone the keyboard would cover the list, so focus the first card instead of the search field.
    (matchMedia('(max-width: 640px)').matches ? root.value?.querySelector<HTMLElement>('.chat-card') : search.value)?.focus();
  } else {
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('keydown', keydown);
  }
});
function toggle() { dms.listOpen = !dms.listOpen; }
function close(returnFocus = true) {
  if (!dms.listOpen) return;
  dms.listOpen = false;
  if (returnFocus) button.value?.focus();
}
function pick(slug: string, name: string) { openChat(slug, name); }
function fullView() { close(false); emit('navigate', `/workspaces/${props.tenant}/messages`); }
onBeforeUnmount(() => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', keydown); });
</script>

<template>
  <div ref="root" class="bell chat-menu">
    <button ref="button" type="button" class="ghost icon-button bell-button chat-button" :aria-label="label" :title="label"
      aria-haspopup="true" :aria-expanded="dms.listOpen" aria-controls="chat-list" @click="toggle">
      <Icon name="messages" /><span v-if="dms.unread" class="bell-badge" aria-hidden="true">{{ badge }}</span>
    </button>
    <Transition name="chat-sheet">
      <section v-if="dms.listOpen" id="chat-list" class="chat-list" aria-labelledby="chat-list-title">
        <header class="chat-list-head">
          <h2 id="chat-list-title">Chats</h2>
          <button type="button" class="icon-button chat-icon-action" aria-label="Close chats" data-tip="Close" @click="close()"><Icon name="close" /></button>
        </header>
        <label class="sr-only" for="chat-search">Search people</label>
        <input id="chat-search" ref="search" v-model="query" class="chat-search" type="search" placeholder="Search people" autocomplete="off">
        <div class="chat-cards">
          <ul v-if="threads.length" class="chat-stack" aria-label="Recent chats">
            <li v-for="row in threads" :key="row.person.slug!">
              <button type="button" class="chat-card" :class="{ unread: row.unread }" @click="pick(row.person.slug!, row.person.name)">
                <span class="avatar chat-avatar" :class="'tone-' + tone(row.person.name)" aria-hidden="true">{{ initials(row.person.name) }}<i v-if="isOnline(row.person.id)" class="presence"></i></span>
                <span class="chat-card-text">
                  <span class="chat-card-top"><span class="chat-card-name">{{ row.person.name }}</span><time :datetime="row.last.createdAt">{{ when(row.last.createdAt) }}</time></span>
                  <span class="chat-card-preview">{{ row.last.mine ? 'You: ' : '' }}{{ row.last.body }}</span>
                </span>
                <span v-if="row.unread" class="dm-unread" aria-hidden="true">{{ row.unread > 99 ? '99+' : row.unread }}</span>
                <span class="sr-only">{{ isOnline(row.person.id) ? ', online' : '' }}{{ row.unread ? `, ${row.unread} unread` : '' }}</span>
              </button>
            </li>
          </ul>
          <template v-if="others.length">
            <h3 class="chat-section">{{ threads.length ? 'Start a chat' : 'People in this workspace' }}</h3>
            <ul class="chat-stack" aria-label="Start a chat">
              <li v-for="item in others" :key="item.slug">
                <button type="button" class="chat-card" @click="pick(item.slug, item.name)">
                  <span class="avatar chat-avatar" :class="'tone-' + tone(item.name)" aria-hidden="true">{{ initials(item.name) }}<i v-if="isOnline(item.id)" class="presence"></i></span>
                  <span class="chat-card-text">
                    <span class="chat-card-name">{{ item.name }}</span>
                    <span class="chat-card-preview">{{ roleNames[item.role] ?? item.role }}{{ isOnline(item.id) ? ' · Online' : '' }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </template>
          <p v-if="!threads.length && !others.length" class="chat-empty">{{ query ? 'Nobody matches that name.' : 'Nobody else is in this workspace yet.' }}</p>
        </div>
        <footer class="chat-list-foot">
          <a class="text-action" :href="'/workspaces/' + tenant + '/messages'" @click.prevent="fullView">Open full view <Icon name="arrow" /></a>
        </footer>
      </section>
    </Transition>
  </div>
</template>
