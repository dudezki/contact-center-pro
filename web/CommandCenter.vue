<script setup lang="ts">
// Command Center: the workspace landing page. It opens like a chat app: a greeting, one centered input,
// three suggested questions and the workspace's live figures at the bottom, each of which starts a question.
// Once a question is sent the page becomes a chat window with the input pinned to the bottom. The chat state
// lives in ./assistant.ts, so the conversation continues in the floating chat on other pages. Saved chats open
// from the history drawer on the right.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ChatLog from './ChatLog.vue';
import QuickView from './QuickView.vue';
import { api, type CallFloor, type CampaignBoard, type Context, type Count } from './api';
import { assistant, loadChats, loadStatus, newChat, openChat, removeChat, send } from './assistant';

const props = defineProps<{ workspace: Context; subject: string; sections: string[] }>();
const emit = defineEmits<{ navigate: [href: string] }>();

type Figure = { label: string; value: string; note: string; section: string; alert?: boolean; question: string };

const figures = ref<Figure[]>([]);
const field = ref<HTMLTextAreaElement>();
const controller = new AbortController();
const base = `/api/tenants/${props.workspace.id}`;
const can = (permission: string) => props.workspace.permissions.includes(permission);
const agent = computed(() => props.workspace.role === 'agent');
const chatting = computed(() => assistant.turns.length > 0 || assistant.thinking);
const ready = computed(() => !!assistant.status?.available);
const basic = computed(() => assistant.status?.mode === 'basic');
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const suggestions = computed(() => [
  can('calls') && (agent.value ? 'How is my day going on calls?' : 'Which queue needs attention right now?'),
  !agent.value && can('performance') && 'Who are the top performers this week, and who needs coaching?',
  can('campaigns') && 'Summarize how the active campaigns are doing.',
  can('crm') && 'Which open leads should we follow up first?',
  can('quality') && (agent.value ? 'What do my quality scores say I should work on?' : 'Where are quality scores lowest?'),
  'Give me a quick briefing on the workspace.',
].filter((item): item is string => Boolean(item)).slice(0, 3));

const clock = (seconds: number) => {
  const value = Math.max(0, Math.round(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};


async function loadFigures() {
  const signal = controller.signal;
  const [summary, floor, board] = await Promise.all([
    api<{ counts: Count[] }>(`${base}/overview`, 'GET', {}, signal),
    can('calls') ? api<CallFloor>(`${base}/calls`, 'GET', {}, signal) : undefined,
    can('campaigns') ? api<CampaignBoard>(`${base}/campaigns`, 'GET', {}, signal) : undefined,
  ]);
  const count = (key: string) => summary.counts.find((item) => item.status === key)?.count ?? 0;
  const list: Figure[] = [
    { label: 'Open', value: String(count('open')), note: agent.value ? 'assigned to you' : 'waiting on the team', section: 'conversations', alert: count('open') > 0, question: agent.value ? 'Which of my open conversations should I handle first?' : 'Which open conversations need attention first?' },
    { label: 'Pending', value: String(count('pending')), note: 'waiting on the customer', section: 'conversations', question: 'What are the pending conversations waiting on?' },
  ];
  if (floor) {
    const waiting = floor.calls.filter((call) => call.status === 'queued').length;
    const longest = Math.max(0, ...floor.queues.map((queue) => queue.longestWait));
    list.push({ label: 'Live calls', value: String(floor.calls.length - waiting), note: `${waiting} waiting · longest ${clock(longest)}`, section: 'calls', alert: waiting > 0, question: 'How is the call floor right now?' });
  }
  if (board) {
    const active = board.campaigns.filter((item) => item.status === 'active');
    list.push({ label: 'Active campaigns', value: String(active.length), note: `${active.reduce((sum, item) => sum + item.live, 0)} calls live`, section: 'campaigns', question: 'How are the active campaigns performing?' });
  }
  figures.value = list.slice(0, 4);
}

// Scroll the newest turn into view. The page scrolls (the stage on desktop, the window on phones), so the
// pinned input stays put and the conversation moves under its fade.
async function scrollDown(smooth = false) {
  await nextTick();
  const behavior = smooth && !reduced() ? 'smooth' : 'auto';
  const stage = document.querySelector<HTMLElement>('.stage');
  if (stage && stage.scrollHeight > stage.clientHeight + 1 && getComputedStyle(stage).overflowY !== 'visible') stage.scrollTo({ top: stage.scrollHeight, behavior });
  else window.scrollTo({ top: document.documentElement.scrollHeight, behavior });
}

async function ask(text?: string) {
  const sending = send(text);
  void scrollDown(true);
  await sending;
  void scrollDown();
  await nextTick();
  field.value?.focus();
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void ask(); }
}

function startNew() { newChat(); void nextTick(() => field.value?.focus()); }
function openHistory() { assistant.historyOpen = true; void loadChats(); }
async function pick(id: string) { await openChat(id); void scrollDown(); }
// Each saved chat is one session. The drawer groups sessions by when they were last used.
const groups = computed(() => {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const bucket = (value: string) => {
    const time = Date.parse(value);
    if (time >= start.getTime()) return 'Today';
    if (time >= start.getTime() - day) return 'Yesterday';
    if (time >= start.getTime() - 6 * day) return 'Previous 7 days';
    return 'Older';
  };
  const out: { label: string; items: typeof assistant.chats }[] = [];
  for (const item of assistant.chats) {
    const label = bucket(item.updatedAt);
    const group = out.find((entry) => entry.label === label);
    if (group) group.items.push(item); else out.push({ label, items: [item] });
  }
  return out;
});
const when = (value: string) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
};

onMounted(async () => {
  // The floating chat stays hidden here; the page is the full chat.
  assistant.dock = 'icon';
  if (!assistant.status) void loadStatus();
  try { await loadFigures(); } catch { /* the figures are optional; the chat still works */ }
  if (chatting.value) void scrollDown();
  else if (matchMedia('(pointer: fine)').matches) field.value?.focus({ preventScroll: true });
});
// Leaving with a conversation going opens the floating chat on the next page (as a button on phones).
onBeforeUnmount(() => { controller.abort(); assistant.historyOpen = false; if (chatting.value) assistant.dock = matchMedia('(min-width: 641px)').matches ? 'open' : 'icon'; });
watch(() => assistant.chatId, () => void scrollDown());
</script>

<template>
  <div class="cc-page" :class="{ 'cc-chatting': chatting }">
    <h1 class="sr-only">Command Center</h1>
    <div class="cc-tools">
      <span v-if="basic && chatting" class="cc-badge" title="Answers common questions with fixed rules. No language model is connected.">Basic mode</span>
      <span v-if="ready" class="cc-scope hide-sm" :title="'Can read ' + assistant.status!.sources.join(', ')">
        <Icon name="ai" />Reads {{ assistant.status!.sources.length }} sources<template v-if="assistant.status!.provider?.source === 'workspace'"> · {{ assistant.status!.provider.label }}</template>
      </span>
      <button v-if="chatting" class="ghost small" type="button" :disabled="assistant.thinking" @click="startNew"><Icon name="plus" />New chat</button>
      <button class="ghost icon-button" type="button" aria-label="Chat history" data-tip="Chat history" :aria-expanded="assistant.historyOpen" @click="openHistory"><Icon name="history" /></button>
    </div>

    <p v-if="assistant.problem" class="alert" role="alert">{{ assistant.problem }}</p>

    <template v-if="!chatting">
      <div class="cc-start">
        <p class="cc-greet"><span class="cc-hi">Hi {{ subject }},</span> what is your command?</p>
        <p v-if="basic" class="cc-basic-note" role="status">
          <span class="cc-badge">Basic mode</span>
          No language model is connected, so the assistant answers common questions from your data with fixed rules.
          <template v-if="can('settings')"> For full answers, connect a model in <a :href="`/workspaces/${workspace.id}/integrations`" @click.prevent="emit('navigate', `/workspaces/${workspace.id}/integrations`)">Settings, Integrations</a>.</template>
          <template v-else> A workspace admin can connect a model in Settings for full answers.</template>
        </p>
        <form class="cc-compose cc-compose-hero" @submit.prevent="ask()">
          <label class="sr-only" for="assistant-input">Ask the assistant</label>
          <textarea id="assistant-input" ref="field" v-model="assistant.draft" rows="2" maxlength="4000" placeholder="Ask about queues, calls, campaigns, leads or your team…"
            :disabled="!ready" @keydown="keydown"></textarea>
          <button class="primary" type="submit" :disabled="!ready || !assistant.draft.trim()" aria-label="Send"><Icon name="arrow" /></button>
        </form>
        <p class="cc-note">Answers come from the data your role can see. The assistant can read, but it can’t change anything.</p>
        <div v-if="ready" class="cc-suggestions">
          <button v-for="item in suggestions" :key="item" type="button" @click="ask(item)">{{ item }}</button>
        </div>
      </div>

      <dl v-if="figures.length" class="kpis cc-figures" :class="'n' + figures.length">
        <div v-for="item in figures" :key="item.label" class="kpi" :class="{ 'kpi-open': item.alert }">
          <dt>{{ item.label }}</dt>
          <dd>{{ item.value }}</dd><span class="kpi-note">{{ item.note }}</span>
          <span class="cc-figure-actions">
            <button v-if="ready" class="text-action" type="button" @click="ask(item.question)">Ask about this</button>
            <a :href="'/workspaces/' + workspace.id + '/' + item.section" :aria-label="'Open ' + item.label" data-tip="Open page" @click.prevent="emit('navigate', '/workspaces/' + workspace.id + '/' + item.section)"><Icon name="arrow" /></a>
          </span>
        </div>
      </dl>
    </template>

    <template v-else>
      <ChatLog :turns="assistant.turns" :thinking="assistant.thinking" />
      <div class="cc-dock">
        <form class="cc-compose" @submit.prevent="ask()">
          <label class="sr-only" for="assistant-input">Ask the assistant</label>
          <textarea id="assistant-input" ref="field" v-model="assistant.draft" rows="1" maxlength="4000" placeholder="Ask a follow-up…"
            :disabled="!ready || assistant.thinking" @keydown="keydown"></textarea>
          <button class="primary" type="submit" :disabled="!ready || assistant.thinking || !assistant.draft.trim()" aria-label="Send"><Icon name="arrow" /></button>
        </form>
      </div>
    </template>
  </div>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="assistant.historyOpen" class="panel-layer">
        <QuickView title="Chats" @close="assistant.historyOpen = false">
          <template #eyebrow>Command Center</template>
          <div class="cc-history-wrap">
          <button class="ghost cc-history-new" type="button" :disabled="assistant.thinking" @click="startNew(); assistant.historyOpen = false"><Icon name="plus" />New chat</button>
          <p v-if="assistant.chatsLoaded && !assistant.chats.length" class="empty">No saved chats yet. Chats are saved here when you ask a question.</p>
          <p v-else-if="!assistant.chatsLoaded" class="muted">Loading chats…</p>
          <section v-for="group in groups" v-else :key="group.label" class="cc-history-group" :aria-label="group.label">
          <h3 class="cc-history-label">{{ group.label }}</h3>
          <ul class="cc-history">
            <li v-for="item in group.items" :key="item.id" :class="{ current: item.id === assistant.chatId }">
              <button type="button" class="cc-history-open" :aria-current="item.id === assistant.chatId ? 'true' : undefined" :disabled="assistant.thinking" @click="pick(item.id)">
                <span class="cc-history-title">{{ item.title }}</span>
                <span class="cc-history-meta">{{ when(item.updatedAt) }} · {{ Math.ceil(item.turns / 2) }} {{ item.turns > 2 ? 'questions' : 'question' }}</span>
              </button>
              <button type="button" class="icon-button cc-history-delete" :aria-label="'Delete chat: ' + item.title" data-tip="Delete" @click="removeChat(item.id)"><Icon name="close" /></button>
            </li>
          </ul>
          </section>
          </div>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
