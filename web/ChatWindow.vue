<script setup lang="ts">
// One chat window: title bar (click it to minimize or expand), the conversation, and a composer.
// Minimized, only the title bar shows, with the unread count. On a phone an expanded window fills the screen.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { closeChat, dms, isOnline, type ChatWindow } from './dms';
import { initials, roleNames, tone, useChat, usePhoneSheet, when } from './chat';

const props = defineProps<{ tenant: string; item: ChatWindow }>();
const emit = defineEmits<{ navigate: [url: string] }>();
const log = ref<HTMLElement>();
const input = ref<HTMLTextAreaElement>();
const bar = ref<HTMLButtonElement>();

const visible = () => !props.item.minimized;
const { chat, problem, draft, sending, lastMine, send: post, scrollDown } = useChat(() => props.tenant, () => props.item.slug, visible, log);

usePhoneSheet(() => !props.item.minimized);
const name = computed(() => chat.value?.person.name ?? props.item.name ?? '');
const personId = computed(() => chat.value?.person.id ?? dms.threads.find((row) => row.person.slug === props.item.slug)?.person.id
  ?? dms.people.find((item) => item.slug === props.item.slug)?.id);
const online = computed(() => isOnline(personId.value));
const unread = computed(() => dms.threads.find((row) => row.person.slug === props.item.slug)?.unread ?? 0);
const status = computed(() => {
  if (!chat.value) return online.value ? 'Online' : '';
  if (!chat.value.person.active) return 'No longer in this workspace';
  return online.value ? 'Online' : roleNames[chat.value.person.role] ?? chat.value.person.role;
});
const titleId = computed(() => 'chat-title-' + props.item.slug);
// Messages from the same sender within five minutes sit together, with one time under the group.
const groupEnd = (index: number) => {
  const list = chat.value!.messages;
  const next = list[index + 1];
  return !next || next.senderId !== list[index]!.senderId || Date.parse(next.createdAt) - Date.parse(list[index]!.createdAt) > 300_000;
};

function grow() {
  const field = input.value;
  if (!field) return;
  field.style.height = 'auto';
  field.style.height = Math.min(field.scrollHeight, 120) + 'px';
}
async function send() {
  const sent = await post();
  await nextTick(); grow();
  if (sent || problem.value) input.value?.focus();
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(); }
}
async function toggle() {
  props.item.minimized = !props.item.minimized;
  await nextTick();
  if (!props.item.minimized) { await scrollDown(); input.value?.focus({ preventScroll: true }); }
  else bar.value?.focus();
}
function close() { closeChat(props.item.slug); }
function full() { emit('navigate', `/workspaces/${props.tenant}/messages/${props.item.slug}`); close(); }

watch(() => chat.value && !props.item.minimized, async (ready) => { if (ready) { await nextTick(); input.value?.focus({ preventScroll: true }); } });
onMounted(() => { if (!props.item.minimized) input.value?.focus({ preventScroll: true }); });
</script>

<template>
  <section class="chat-window" :class="{ minimized: item.minimized }" :aria-labelledby="titleId" @keydown.esc.prevent.stop="item.minimized ? close() : toggle()">
    <header class="chat-window-head">
      <button ref="bar" type="button" class="chat-window-bar" :aria-expanded="!item.minimized" :aria-label="(item.minimized ? 'Expand chat with ' : 'Minimize chat with ') + name + (unread ? `, ${unread} unread` : '')" @click="toggle">
        <span class="avatar chat-avatar" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}<i v-if="online" class="presence"></i></span>
        <span class="chat-window-who">
          <span :id="titleId" class="chat-window-name">{{ name }}</span>
          <span v-if="status && !item.minimized" class="chat-window-status">{{ status }}</span>
        </span>
        <span v-if="item.minimized && unread" class="dm-unread" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
      </button>
      <button v-if="!item.minimized" type="button" class="icon-button chat-icon-action hide-phone" aria-label="Open in full view" data-tip="Full view" @click="full"><Icon name="expand" /></button>
      <button v-if="!item.minimized" type="button" class="icon-button chat-icon-action" aria-label="Minimize" data-tip="Minimize" @click="toggle"><Icon name="minus" /></button>
      <button type="button" class="icon-button chat-icon-action" :aria-label="'Close chat with ' + name" data-tip="Close" @click="close"><Icon name="close" /></button>
    </header>
    <template v-if="!item.minimized">
      <div ref="log" class="chat-window-body">
        <ol v-if="chat?.messages.length" class="chat-log" aria-live="polite">
          <li v-for="(message, index) in chat.messages" :key="message.id" :class="[message.senderId === chat.person.id ? 'theirs' : 'mine', { end: groupEnd(index) }]">
            <p class="chat-bubble">{{ message.body }}</p>
            <time v-if="groupEnd(index)" :datetime="message.createdAt">{{ when(message.createdAt) }}<template v-if="message === lastMine && message.readAt"> · Seen</template></time>
          </li>
        </ol>
        <div v-else-if="chat" class="chat-hello">
          <span class="avatar chat-avatar large" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}</span>
          <p>Say hello to {{ name }}. Only the two of you can read this chat.</p>
        </div>
        <div v-else-if="!problem" class="skeleton" role="status"><span class="sr-only">Loading the chat…</span><i></i><i></i></div>
      </div>
      <p v-if="problem" class="alert chat-window-alert" role="alert">{{ problem }}</p>
      <form v-if="chat?.person.active" class="chat-compose" @submit.prevent="send">
        <label class="sr-only" :for="'chat-input-' + item.slug">Message {{ name }}</label>
        <textarea :id="'chat-input-' + item.slug" ref="input" v-model="draft" rows="1" maxlength="2000" :placeholder="'Message ' + name" @keydown="keydown" @input="grow"></textarea>
        <button class="icon-button chat-send" type="submit" :disabled="sending || !draft.trim()" aria-label="Send"><Icon name="up" /></button>
      </form>
    </template>
  </section>
</template>
