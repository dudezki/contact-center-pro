<script setup lang="ts">
// A chat window expanded into two panes (Expand in web/ChatWindow.vue): the conversations on the left (300px: a
// search, then one row per person with presence, latest message or "typing…", time and unread count; the open one
// highlighted) and the thread on the right with collapse and close. Collapse (or Escape) returns to the popup.
// A modal dialog: focus moves to the composer when it opens, stays inside while it is open, and goes back to where
// it was when it closes. On a phone it is not offered (the popup already fills the screen).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import ChatComposer from './ChatComposer.vue';
import ChatThread from './ChatThread.vue';
import Icon from './Icon.vue';
import { closeChat, collapseChat, dms, isOnline, isTyping } from './dms';
import { initials, roleNames, tone, useChat, when } from './chat';
import { typingLabel } from './typing';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();
const dialog = ref<HTMLElement>();
const log = ref<HTMLElement>();
const input = ref<InstanceType<typeof ChatComposer>>();
const search = ref<HTMLInputElement>();
const query = ref('');
const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

const slug = computed(() => dms.expanded);
const { chat, problem, draft, sending, send: post } = useChat(() => props.tenant, () => slug.value, () => true, log);

const matches = (...texts: string[]) => { const want = query.value.trim().toLowerCase(); return !want || texts.some((text) => text.toLowerCase().includes(want)); };
// Recent chats first; with a search, people you have not talked with yet follow.
const rows = computed(() => {
  const recent = dms.threads.filter((row) => row.person.slug && matches(row.person.name, row.last.body)).map((row) => ({
    slug: row.person.slug!, id: row.person.id, name: row.person.name, preview: (row.last.mine ? 'You: ' : '') + row.last.body,
    at: row.last.createdAt as string | null, unread: row.unread }));
  const talked = new Set(recent.map((row) => row.slug));
  const others = query.value.trim() ? dms.people.filter((item) => !talked.has(item.slug) && matches(item.name, roleNames[item.role] ?? item.role))
    .map((item) => ({ slug: item.slug, id: item.id, name: item.name, preview: roleNames[item.role] ?? item.role, at: null, unread: 0 })) : [];
  // The open chat stays listed even before its first message.
  if (slug.value && !talked.has(slug.value) && !others.some((row) => row.slug === slug.value)) {
    const person = dms.people.find((item) => item.slug === slug.value);
    if (person) others.unshift({ slug: person.slug, id: person.id, name: person.name, preview: 'New chat', at: null, unread: 0 });
  }
  return [...recent, ...others];
});

const name = computed(() => chat.value?.person.name ?? dms.people.find((item) => item.slug === slug.value)?.name ?? '');
const online = computed(() => isOnline(chat.value?.person.id));
const typing = computed(() => isTyping(slug.value));
// Said to screen readers by a polite live region; the header shows "typing…" under the name.
const typingText = computed(() => typing.value ? typingLabel([name.value]) : '');
const status = computed(() => {
  if (typing.value) return 'typing…';
  if (!chat.value) return '';
  if (!chat.value.person.active) return 'No longer in this workspace';
  const role = roleNames[chat.value.person.role] ?? chat.value.person.role;
  return online.value ? `${role} · Online` : role;
});
const queueUrl = () => `/workspaces/${props.tenant}/calls`;

async function pick(next: string) {
  dms.expanded = next;
  await nextTick();
  input.value?.focus({ preventScroll: true });
}
async function send(share?: string) {
  const sent = await post(share ? { queueId: share } : undefined);
  if (sent || problem.value) input.value?.focus();
}
function newMessage() {
  query.value = '';
  search.value?.focus();
}
function close() { closeChat(slug.value); }

// Keep Tab inside the dialog.
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); collapseChat(); return; }
  if (event.key !== 'Tab' || !dialog.value) return;
  const items = [...dialog.value.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href]')];
  const first = items[0], last = items.at(-1);
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}
watch(() => !!chat.value, async (ready) => { if (ready) { await nextTick(); input.value?.focus({ preventScroll: true }); } });
// The app behind is inert while the dialog is open, so a screen reader's virtual cursor cannot leave it either
// (aria-modal alone is not honoured everywhere). Only the app root: the live regions and toasts beside it in <body>
// must keep announcing. It is restored only if this dialog was the one that set it.
const app = document.getElementById('app');
let inerted = false;
onMounted(() => {
  if (app && !app.inert) { app.inert = true; inerted = true; }
  if (input.value) input.value.focus({ preventScroll: true }); else dialog.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
  if (inerted && app) app.inert = false;
  void nextTick(() => { if (opener?.isConnected) opener.focus(); });
});
</script>

<template>
  <Teleport to="body">
    <div class="chat-x-backdrop" aria-hidden="true" @click="collapseChat()"></div>
    <section ref="dialog" class="chat-x" role="dialog" aria-modal="true" aria-labelledby="chat-x-name" tabindex="-1" @keydown="keydown">
      <aside class="chat-x-list" aria-label="Conversations">
        <header class="chat-x-list-head">
          <h2>Messages</h2>
          <button type="button" class="icon-button chat-icon-action" aria-label="New message" data-tip="New message" @click="newMessage"><Icon name="edit" /></button>
        </header>
        <div class="chat-search-field">
          <label class="sr-only" for="chat-x-search">Search people or messages</label>
          <svg class="chat-search-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="m13.2 13.2 3.6 3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>
          <input id="chat-x-search" ref="search" v-model="query" class="chat-search" type="search" placeholder="Search people" autocomplete="off">
        </div>
        <ul class="chat-x-rows">
          <li v-for="row in rows" :key="row.slug">
            <button type="button" class="chat-x-row" :class="{ active: row.slug === slug, unread: row.unread }" :aria-current="row.slug === slug ? 'true' : undefined" @click="pick(row.slug)">
              <span class="avatar chat-avatar" :class="'tone-' + tone(row.name)" aria-hidden="true">{{ initials(row.name) }}<i v-if="isOnline(row.id)" class="presence"></i></span>
              <span class="chat-x-row-text">
                <span class="chat-x-row-top"><strong>{{ row.name }}</strong><time v-if="row.at" :datetime="row.at">{{ when(row.at) }}</time></span>
                <span class="chat-x-row-bottom">
                  <span class="chat-x-preview" :class="{ typing: isTyping(row.slug) }">{{ isTyping(row.slug) ? 'typing…' : row.preview }}</span>
                  <span v-if="row.unread" class="chat-x-unread" aria-hidden="true">{{ row.unread > 99 ? '99+' : row.unread }}</span>
                </span>
              </span>
              <span class="sr-only">{{ isOnline(row.id) ? ', online' : '' }}{{ row.unread ? `, ${row.unread} unread` : '' }}</span>
            </button>
          </li>
        </ul>
        <p v-if="!rows.length" class="chat-empty">{{ query ? 'Nobody matches that search.' : 'No chats yet.' }}</p>
      </aside>

      <div class="chat-x-main">
        <p class="sr-only" aria-live="polite">{{ typingText }}</p>
        <header class="chat-x-head">
          <span class="avatar chat-avatar" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}<i v-if="online" class="presence"></i></span>
          <span class="chat-window-who">
            <span id="chat-x-name" class="chat-window-name">{{ name }}</span>
            <span v-if="status" class="chat-window-status" :class="{ typing }">{{ status }}</span>
          </span>
          <div class="chat-window-actions">
            <button type="button" class="icon-button chat-icon-action" aria-label="Collapse to chat window" data-tip="Collapse" @click="collapseChat()"><Icon name="collapse" /></button>
            <button type="button" class="icon-button chat-icon-action" :aria-label="'Close chat with ' + name" data-tip="Close" @click="close"><Icon name="close" /></button>
          </div>
        </header>
        <div ref="log" class="chat-x-body">
          <ChatThread v-if="chat?.messages.length || typing" :messages="chat?.messages ?? []" :me="dms.me" :other-name="name" :typing="typing"
            :label="'Chat with ' + name" :queue-url="queueUrl" @navigate="(url) => { collapseChat(); emit('navigate', url); }" />
          <div v-else-if="chat" class="chat-hello">
            <span class="avatar chat-avatar large" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}</span>
            <p>Say hello to {{ name }}. Only the two of you can read this chat.</p>
          </div>
          <div v-else-if="!problem" class="skeleton" role="status"><span class="sr-only">Loading the chat…</span><i></i><i></i></div>
        </div>
        <p v-if="problem" class="alert chat-window-alert" role="alert">{{ problem }}</p>
        <div v-if="chat?.person.active" class="chat-x-compose">
          <ChatComposer ref="input" v-model="draft" id="chat-x-input" :slug="slug" :name="name" :sending="sending" @send="send()" @share="send" />
        </div>
      </div>
    </section>
  </Teleport>
</template>
