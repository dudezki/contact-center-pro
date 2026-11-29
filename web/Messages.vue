<script setup lang="ts">
// Direct messages: the people you talk with on the left, the open chat on the right. On a phone only one side
// shows at a time. The chat lives at /workspaces/:workspace/messages/:member-slug; slugs are names, not access.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { dms, loadInbox, markOpenRead, onDm, onDmRead, type Dm } from './dms';
import { isLive } from './realtime';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();

type Chat = { person: { id: string; name: string; slug: string; role: string; active: boolean }; messages: Dm[] };
const chat = ref<Chat>();
const problem = ref('');
const draft = ref('');
const sending = ref(false);
const log = ref<HTMLElement>();
const input = ref<HTMLTextAreaElement>();
let controller = new AbortController();
let poll: number | undefined;

const url = (slug: string) => `/workspaces/${props.tenant}/messages/${slug}`;
const roleNames: Record<string, string> = { admin: 'Admin', manager: 'Manager', supervisor: 'Supervisor', quality: 'Quality analyst', agent: 'Agent', viewer: 'Viewer' };
const startOptions = computed<SelectOption[]>(() => dms.people.map((item) => ({ value: item.slug, label: item.name, detail: roleNames[item.role] ?? item.role, avatar: item.name })));
const when = (value: string) => {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};
const initial = (name: string) => name.slice(0, 1).toUpperCase();
const lastMine = computed(() => [...(chat.value?.messages ?? [])].reverse().find((item) => item.senderId !== chat.value?.person.id));

async function scrollDown() {
  await nextTick();
  log.value?.lastElementChild?.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

async function load(quiet = false) {
  if (!props.slug) return;
  const slug = props.slug;
  try {
    const data = await api<Chat>(`/api/tenants/${props.tenant}/messages/${slug}`, 'GET', {}, controller.signal);
    if (slug !== props.slug) return;
    const grew = data.messages.length !== chat.value?.messages.length;
    chat.value = data; problem.value = '';
    markOpenRead(slug);
    if (grew) await scrollDown();
  } catch (reason) {
    if (controller.signal.aborted || quiet) return;
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

function open() {
  controller.abort(); controller = new AbortController();
  chat.value = undefined; problem.value = ''; draft.value = '';
  dms.open = props.slug;
  if (props.slug) void load();
}

async function send() {
  const text = draft.value.trim();
  if (!text || sending.value || !chat.value) return;
  sending.value = true; problem.value = '';
  try {
    const message = await api<Dm>(`/api/tenants/${props.tenant}/messages/${props.slug}`, 'POST', { body: text });
    draft.value = '';
    if (!chat.value.messages.some((item) => item.id === message.id)) chat.value.messages.push(message);
    await scrollDown();
    if (!isLive()) void loadInbox();
  } catch (reason) {
    problem.value = reason instanceof ApiError ? reason.message : 'The message was not sent. Try again.';
  } finally {
    sending.value = false;
    input.value?.focus();
  }
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(); }
}

// A message in the open chat: the other person's re-reads the chat (which marks it read); ours is appended.
const stopDm = onDm((message) => {
  if (!chat.value || message.with?.slug !== props.slug) return;
  if (message.senderId === chat.value.person.id) void load(true);
  else if (!chat.value.messages.some((item) => item.id === message.id)) { chat.value.messages.push(message); void scrollDown(); }
});
const stopRead = onDmRead(() => { if (chat.value) void load(true); });

onMounted(() => {
  open();
  poll = window.setInterval(() => { if (!isLive() && !document.hidden && props.slug) void load(true); }, 5000);
});
watch(() => props.slug, open);
onBeforeUnmount(() => { controller.abort(); stopDm(); stopRead(); window.clearInterval(poll); dms.open = ''; });
</script>

<template>
  <div class="dm bleed" :class="{ 'dm-chatting': !!slug }">
    <section class="dm-list" aria-label="Chats">
      <div class="dm-start">
        <UiSelect label="Message someone" model-value="" placeholder="Message someone…" :options="startOptions" @change="(value) => emit('navigate', url(value))" />
      </div>
      <ul v-if="dms.threads.length">
        <li v-for="row in dms.threads" :key="row.person.slug ?? row.person.name">
          <a v-if="row.person.slug" class="dm-row" :href="url(row.person.slug)" :aria-current="row.person.slug === slug ? 'page' : undefined"
            @click.prevent="emit('navigate', url(row.person.slug))">
            <span class="avatar" aria-hidden="true">{{ initial(row.person.name) }}</span>
            <span class="dm-row-text">
              <span class="dm-row-top"><span class="dm-name">{{ row.person.name }}</span><time :datetime="row.last.createdAt">{{ when(row.last.createdAt) }}</time></span>
              <span class="dm-preview">{{ row.last.mine ? 'You: ' : '' }}{{ row.last.body }}</span>
            </span>
            <span v-if="row.unread" class="dm-unread" :aria-label="row.unread + ' unread'">{{ row.unread }}</span>
          </a>
        </li>
      </ul>
      <p v-else class="dm-empty">No chats yet. Pick someone above to start one.</p>
    </section>

    <section class="dm-chat" :aria-label="chat ? 'Chat with ' + chat.person.name : 'Chat'">
      <template v-if="slug">
        <header class="dm-head">
          <a class="dm-back" :href="'/workspaces/' + tenant + '/messages'" aria-label="All chats" @click.prevent="emit('navigate', '/workspaces/' + tenant + '/messages')"><Icon name="back" /></a>
          <template v-if="chat">
            <span class="avatar" aria-hidden="true">{{ initial(chat.person.name) }}</span>
            <div><h2>{{ chat.person.name }}</h2><p>{{ roleNames[chat.person.role] ?? chat.person.role }}{{ chat.person.active ? '' : ' · no longer in this workspace' }}</p></div>
          </template>
        </header>
        <ol v-if="chat?.messages.length" ref="log" class="dm-log" aria-live="polite">
          <li v-for="message in chat.messages" :key="message.id" :class="message.senderId === chat.person.id ? 'theirs' : 'mine'">
            <p class="dm-bubble">{{ message.body }}</p>
            <time :datetime="message.createdAt">{{ when(message.createdAt) }}<template v-if="message === lastMine && message.readAt"> · Seen</template></time>
          </li>
        </ol>
        <p v-else-if="chat" class="dm-empty">Say hello to {{ chat.person.name }}.</p>
        <div v-else-if="!problem" class="skeleton" role="status"><span class="sr-only">Loading the chat…</span><i></i><i></i></div>
        <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
        <form v-if="chat?.person.active" class="dm-compose" @submit.prevent="send">
          <label class="sr-only" for="dm-input">Message {{ chat.person.name }}</label>
          <textarea id="dm-input" ref="input" v-model="draft" rows="1" maxlength="2000" :placeholder="'Message ' + chat.person.name" @keydown="keydown"></textarea>
          <button class="primary" type="submit" :disabled="sending || !draft.trim()">Send</button>
        </form>
      </template>
      <p v-else class="dm-empty dm-pick">Choose a chat, or message someone new.</p>
    </section>
  </div>
</template>
