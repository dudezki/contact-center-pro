<script setup lang="ts">
// One chat window (the popup): a header with the person (presence dot, role and status, or "typing…" in green) and
// its window actions (expand into the two-pane view, minimize, close), the thread (web/ChatThread.vue) and the
// composer (web/ChatComposer.vue). It uses the same shell as the Assistant's floating chat (web/AssistantDock.vue).
// Click the name to minimize; minimized, the window becomes a round chat head (avatar, presence, unread badge) in the
// row beside the Assistant button, and a click opens it again. On a phone an expanded window fills the screen.
// While the other person types, the open window says "typing…" under their name and the minimized head shows three
// dots; a polite live region outside both says "<Name> is typing…" to screen readers, once, minimized or not.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import ChatComposer from './ChatComposer.vue';
import ChatThread from './ChatThread.vue';
import Icon from './Icon.vue';
import { closeChat, dms, expandChat, isOnline, isTyping, type ChatWindow } from './dms';
import { initials, roleNames, tone, useChat, usePhoneSheet } from './chat';
import { typingLabel } from './typing';

const props = defineProps<{ tenant: string; item: ChatWindow }>();
const emit = defineEmits<{ navigate: [url: string] }>();
const log = ref<HTMLElement>();
const input = ref<InstanceType<typeof ChatComposer>>();
const bar = ref<HTMLButtonElement>();

const visible = () => !props.item.minimized;
const { chat, problem, draft, sending, send: post, scrollDown } = useChat(() => props.tenant, () => props.item.slug, visible, log);

usePhoneSheet(() => !props.item.minimized);
const name = computed(() => chat.value?.person.name ?? props.item.name ?? '');
const personId = computed(() => chat.value?.person.id ?? dms.threads.find((row) => row.person.slug === props.item.slug)?.person.id
  ?? dms.people.find((item) => item.slug === props.item.slug)?.id);
const online = computed(() => isOnline(personId.value));
const typing = computed(() => isTyping(props.item.slug));
const typingText = computed(() => typing.value ? typingLabel([name.value]) : '');
const unread = computed(() => dms.threads.find((row) => row.person.slug === props.item.slug)?.unread ?? 0);
const status = computed(() => {
  if (typing.value) return 'typing…';
  if (!chat.value) return online.value ? 'Online' : '';
  if (!chat.value.person.active) return 'No longer in this workspace';
  const role = roleNames[chat.value.person.role] ?? chat.value.person.role;
  return online.value ? `${role} · Online` : role;
});
const titleId = computed(() => 'chat-title-' + props.item.slug);
const queueUrl = () => `/workspaces/${props.tenant}/calls`;

async function send(share?: string) {
  const sent = await post(share ? { queueId: share } : undefined);
  if (sent || problem.value) input.value?.focus();
}
// Focus moves once the swap animation has put the new element in place (mode out-in mounts it after the old one leaves).
let focusNext = false;
function toggle() { props.item.minimized = !props.item.minimized; focusNext = true; }
async function settled() {
  if (!focusNext) return;
  focusNext = false;
  await nextTick();
  if (!props.item.minimized) { await scrollDown(); input.value?.focus({ preventScroll: true }); }
  else bar.value?.focus();
}
function close() { closeChat(props.item.slug); }

watch(() => chat.value && !props.item.minimized, async (ready) => { if (ready) { await nextTick(); input.value?.focus({ preventScroll: true }); } });
onMounted(() => { if (!props.item.minimized) input.value?.focus({ preventScroll: true }); });
</script>

<template>
  <section class="chat-window" :class="{ minimized: item.minimized }" :aria-labelledby="titleId" @keydown.esc.prevent.stop="item.minimized ? close() : toggle()">
    <!-- Same behaviour and motion as the Assistant's floating chat: the window and its round head swap with the "dock"
         transition (scale and fade from the bottom right), focus follows to the head or the composer. -->
    <p class="sr-only" aria-live="polite">{{ typingText }}</p>
    <Transition name="dock" mode="out-in" @after-enter="settled">
    <div v-if="item.minimized" key="head" class="chat-head-wrap">
      <span :id="titleId" class="sr-only">{{ name }}</span>
      <button ref="bar" type="button" class="chat-head" aria-expanded="false" :aria-label="'Expand chat with ' + name + (unread ? `, ${unread} unread` : '')" :data-tip="typingText || name" @click="toggle">
        <span class="avatar chat-avatar" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}</span>
        <i v-if="online" class="presence" aria-hidden="true"></i>
        <span v-if="typing" class="chat-head-typing" aria-hidden="true"><i></i><i></i><i></i></span>
        <span v-if="unread" class="chat-badge" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
      </button>
      <button type="button" class="chat-head-close" :aria-label="'Close chat with ' + name" @click="close"><Icon name="close" /></button>
    </div>
    <div v-else key="open" class="chat-panel">
    <header class="chat-window-head">
      <button ref="bar" type="button" class="chat-window-bar" aria-expanded="true" :aria-label="'Minimize chat with ' + name" @click="toggle">
        <span class="avatar chat-avatar" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}<i v-if="online" class="presence"></i></span>
        <span :id="titleId" class="chat-window-name">{{ name }}</span>
        <span v-if="status" class="chat-window-status" :class="{ typing }">{{ status }}</span>
      </button>
      <div class="chat-window-actions">
        <button type="button" class="icon-button chat-icon-action hide-phone" :aria-label="'Expand chat with ' + name" data-tip="Expand" @click="expandChat(item.slug)"><Icon name="expand" /></button>
        <button type="button" class="icon-button chat-icon-action" aria-label="Minimize" data-tip="Minimize" @click="toggle"><Icon name="minus" /></button>
        <button type="button" class="icon-button chat-icon-action" :aria-label="'Close chat with ' + name" data-tip="Close" @click="close"><Icon name="close" /></button>
      </div>
    </header>
      <div ref="log" class="chat-window-body">
        <ChatThread v-if="chat?.messages.length || typing" :messages="chat?.messages ?? []" :me="dms.me" :other-name="name" :typing="typing"
          :label="'Chat with ' + name" :queue-url="queueUrl" @navigate="(url) => emit('navigate', url)" />
        <div v-else-if="chat" class="chat-hello">
          <span class="avatar chat-avatar large" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}</span>
          <p>Say hello to {{ name }}. Only the two of you can read this chat.</p>
        </div>
        <div v-else-if="!problem" class="skeleton" role="status"><span class="sr-only">Loading the chat…</span><i></i><i></i></div>
      </div>
      <p v-if="problem" class="alert chat-window-alert" role="alert">{{ problem }}</p>
      <div v-if="chat?.person.active" class="chat-compose">
        <ChatComposer ref="input" v-model="draft" :id="'chat-input-' + item.slug" :slug="item.slug" :name="name" :sending="sending" @send="send()" @share="send" />
      </div>
    </div>
    </Transition>
  </section>
</template>
