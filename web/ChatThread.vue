<script setup lang="ts">
// One conversation's messages, shared by the chat popup (web/ChatWindow.vue), the expanded chat
// (web/ChatExpanded.vue), the full Messages page and the simulator (web/AgentSimulator.vue).
//
// - Day dividers: centered pills ("Today", "Mon, Dec 1").
// - Groups: messages from one sender within five minutes (web/chat-groups.ts). Corners on the sender's side tighten
//   between bubbles of a group; the time shows once under the last bubble.
// - Mine: dark bubbles on the right, no avatar. Theirs: warm-grey bubbles on the left, with their avatar beside the
//   last bubble of a group when `avatars` is on.
// - Receipts under my last group: "Delivered" (grey double check) until read, then "Seen" (blue).
// - A message whose payload is a queue snapshot renders the queue card below its text.
// - `typing` adds a bubble with three dots (still under reduced motion).
// The list is a polite live region; the typing bubble is hidden from it (the header says "typing…").
import { computed } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';
import { clock, groupMessages, receipt } from './chat-groups';
import { when } from './chat';
import type { QueueSnapshot } from './dms';

export type ThreadMessage = { id: string; senderId: string; body: string; createdAt: string; readAt?: string | null; payload?: QueueSnapshot | null;
  // Simulator only: a reply still streaming or a voice line still being spoken.
  partial?: boolean; writing?: boolean };

const props = withDefaults(defineProps<{
  messages: ThreadMessage[]; me: string; otherName: string; otherAvatar?: string | null;
  avatars?: boolean; receipts?: boolean; dividers?: boolean; typing?: boolean; selfLabel?: string; label?: string;
  // Where "Open queue" goes; without it the card has no link.
  queueUrl?: (snapshot: QueueSnapshot) => string;
}>(), { otherAvatar: null, avatars: true, receipts: true, dividers: true, typing: false, selfLabel: '', label: 'Conversation', queueUrl: undefined });
const emit = defineEmits<{ navigate: [url: string] }>();

const items = computed(() => {
  const all = groupMessages(props.messages);
  return props.dividers ? all : all.filter((item) => item.kind === 'group');
});
const lastMine = computed(() => [...props.messages].reverse().find((item) => item.senderId === props.me));
const status = computed(() => props.receipts ? receipt(lastMine.value) : null);
const isLastMineGroup = (messages: ThreadMessage[]) => !!lastMine.value && messages.includes(lastMine.value);
const meta = (mine: boolean, last: ThreadMessage) => {
  const time = when(last.createdAt);
  if (mine) return props.selfLabel ? `${props.selfLabel} · ${time}` : time;
  return `${props.otherName} · ${time}`;
};
</script>

<template>
  <ol class="chat-thread" aria-live="polite" :aria-label="label">
    <template v-for="item in items" :key="item.key">
      <li v-if="item.kind === 'day'" class="chat-day"><span>{{ item.label }}</span></li>
      <li v-else class="chat-group" :class="item.senderId === me ? 'mine' : 'theirs'">
        <span v-if="avatars && item.senderId !== me" class="chat-group-avatar"><AgentAvatar :name="otherName" :src="otherAvatar" size="sm" /></span>
        <div class="chat-group-body">
          <div v-for="message in item.messages" :key="message.id" class="chat-msg" :class="{ 'sim-partial': message.partial, 'sim-writing': message.writing }">
            <p class="chat-bubble">{{ message.body || (message.writing ? '…' : '') }}</p>
            <div v-if="message.payload?.type === 'queue'" class="chat-queue" :aria-label="`${message.payload.queue} queue, live`">
              <p class="chat-queue-label"><Icon name="list-bullet" />{{ message.payload.queue }} · Live</p>
              <dl class="chat-queue-stats">
                <div><dt>waiting</dt><dd>{{ message.payload.waiting }}</dd></div>
                <div><dt>longest</dt><dd>{{ clock(message.payload.longestWait) }}</dd></div>
                <div><dt>avg wait</dt><dd>{{ clock(message.payload.averageWait) }}</dd></div>
              </dl>
              <a v-if="queueUrl" class="chat-queue-link" :href="queueUrl(message.payload)" @click.prevent="emit('navigate', queueUrl(message.payload))">Open queue <Icon name="arrow" /></a>
            </div>
          </div>
          <p class="chat-meta">
            <time :datetime="item.messages.at(-1)!.createdAt">{{ meta(item.senderId === me, item.messages.at(-1)!) }}</time>
            <span v-if="status && item.senderId === me && isLastMineGroup(item.messages)" class="chat-receipt" :class="{ seen: status === 'Seen' }">
              <svg viewBox="0 0 18 12" aria-hidden="true"><path d="M1 6.5 4.5 10 11 2.5M7.5 9 8.5 10 15 2.5" /></svg>{{ status }}</span>
          </p>
        </div>
      </li>
    </template>
    <li v-if="typing" class="chat-group theirs chat-typing" aria-hidden="true">
      <span v-if="avatars" class="chat-group-avatar"><AgentAvatar :name="otherName" :src="otherAvatar" size="sm" /></span>
      <div class="chat-group-body"><div class="chat-msg"><p class="chat-bubble"><i></i><i></i><i></i></p></div></div>
    </li>
  </ol>
</template>
