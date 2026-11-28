<script setup lang="ts">
// Command Center: the workspace landing page. A few live figures, then a chat with the assistant.
// The chat history lives only in this component, so it clears when the person leaves the page or the workspace.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { api, ApiError, type CallFloor, type CampaignBoard, type Context, type Count } from './api';

const props = defineProps<{ workspace: Context; subject: string; sections: string[] }>();
const emit = defineEmits<{ navigate: [href: string] }>();

type Turn = { role: 'user' | 'assistant'; content: string; sources?: string[] };
type Figure = { label: string; value: string; note: string; section: string; alert?: boolean };

type Status = { available: boolean; sources: string[]; provider: { label: string; model: string; source: 'workspace' | 'platform' } | null };
const status = ref<Status>();
const figures = ref<Figure[]>([]);
const turns = ref<Turn[]>([]);
const draft = ref('');
const thinking = ref(false);
const problem = ref('');
const log = ref<HTMLElement>();
const field = ref<HTMLTextAreaElement>();
const controller = new AbortController();
const base = `/api/tenants/${props.workspace.id}`;
const can = (permission: string) => props.workspace.permissions.includes(permission);
const agent = computed(() => props.workspace.role === 'agent');

const suggestions = computed(() => [
  can('calls') && (agent.value ? 'How is my day going on calls?' : 'Which queue needs attention right now?'),
  !agent.value && can('performance') && 'Who are the top performers this week, and who needs coaching?',
  can('campaigns') && 'Summarize how the active campaigns are doing.',
  can('crm') && 'Which open leads should we follow up first?',
  can('quality') && (agent.value ? 'What do my quality scores say I should work on?' : 'Where are quality scores lowest?'),
  'Give me a quick briefing on the workspace.',
].filter((item): item is string => Boolean(item)).slice(0, 4));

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
    { label: 'Open', value: String(count('open')), note: agent.value ? 'assigned to you' : 'waiting on the team', section: 'conversations', alert: count('open') > 0 },
    { label: 'Pending', value: String(count('pending')), note: 'waiting on the customer', section: 'conversations' },
  ];
  if (floor) {
    const waiting = floor.calls.filter((call) => call.status === 'queued').length;
    const longest = Math.max(0, ...floor.queues.map((queue) => queue.longestWait));
    list.push({ label: 'Live calls', value: String(floor.calls.length - waiting), note: `${waiting} waiting · longest ${clock(longest)}`, section: 'calls', alert: waiting > 0 });
  }
  if (board) {
    const active = board.campaigns.filter((item) => item.status === 'active');
    list.push({ label: 'Active campaigns', value: String(active.length), note: `${active.reduce((sum, item) => sum + item.live, 0)} calls live`, section: 'campaigns' });
  }
  figures.value = list.slice(0, 4);
}

onMounted(async () => {
  const signal = controller.signal;
  const [state] = await Promise.allSettled([api<Status>(`${base}/assistant`, 'GET', {}, signal), loadFigures()]);
  if (signal.aborted) return;
  if (state.status === 'fulfilled') status.value = state.value;
  else problem.value = state.reason instanceof ApiError ? state.reason.message : 'Connection interrupted. Try again.';
});
onBeforeUnmount(() => controller.abort());

async function scrollDown() {
  await nextTick();
  log.value?.lastElementChild?.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

async function send(text = draft.value) {
  const question = text.trim();
  if (!question || thinking.value || !status.value?.available) return;
  problem.value = '';
  turns.value.push({ role: 'user', content: question });
  draft.value = '';
  thinking.value = true;
  void scrollDown();
  // Send at most the last 19 turns, starting on a question, so the history stays within the server's limit.
  let history = turns.value.slice(-19);
  if (history[0]?.role === 'assistant') history = history.slice(1);
  try {
    const answer = await api<{ reply: string; sources: string[] }>(`${base}/assistant`, 'POST',
      { messages: history.map(({ role, content }) => ({ role, content: content.slice(0, 4000) })) }, controller.signal);
    turns.value.push({ role: 'assistant', content: answer.reply, sources: answer.sources });
  } catch (reason) {
    if (controller.signal.aborted) return;
    turns.value.pop();
    draft.value = question;
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  } finally {
    thinking.value = false;
    void scrollDown();
    await nextTick();
    field.value?.focus();
  }
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(); }
}

function clear() { turns.value = []; problem.value = ''; field.value?.focus(); }

// A small Markdown subset for answers: paragraphs, lists, tables, bold and inline code.
// Everything is escaped first, so the answer can never inject markup.
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const inline = (value: string) => escape(value)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
function render(markdown: string) {
  const out: string[] = [];
  const lines = markdown.replace(/\r/g, '').split('\n');
  for (let index = 0; index < lines.length;) {
    const line = lines[index]!;
    if (!line.trim()) { index++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index]!)) {
        const cells = lines[index]!.trim().slice(1, -1).split('|').map((cell) => cell.trim());
        if (!cells.every((cell) => /^:?-{2,}:?$/.test(cell))) rows.push(cells);
        index++;
      }
      const [head, ...body] = rows;
      out.push(`<div class="cc-table"><table><thead><tr>${(head ?? []).map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${
        body.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (index < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[index]!)) {
        items.push(`<li>${inline(lines[index]!.replace(/^\s*([-*]|\d+[.)])\s+/, ''))}</li>`);
        index++;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
    } else if (/^#{1,6}\s/.test(line)) {
      out.push(`<p class="cc-heading">${inline(line.replace(/^#+\s*/, ''))}</p>`);
      index++;
    } else {
      const block: string[] = [];
      while (index < lines.length && lines[index]!.trim() && !/^\s*([-*]|\d+[.)])\s+|^\s*\||^#{1,6}\s/.test(lines[index]!)) block.push(lines[index++]!);
      out.push(`<p>${block.map(inline).join('<br>')}</p>`);
    }
  }
  return out.join('');
}
</script>

<template>
  <dl v-if="figures.length" class="kpis cc-figures" :class="'n' + figures.length">
    <div v-for="item in figures" :key="item.label" class="kpi" :class="{ 'kpi-open': item.alert }">
      <dt><a :href="'/workspaces/' + workspace.id + '/' + item.section" @click.prevent="emit('navigate', '/workspaces/' + workspace.id + '/' + item.section)">{{ item.label }}</a></dt>
      <dd>{{ item.value }}</dd><span class="kpi-note">{{ item.note }}</span>
    </div>
  </dl>

  <section class="block cc" aria-labelledby="assistant-title">
    <div class="block-head">
      <h2 id="assistant-title"><Icon name="ai" /> Assistant</h2>
      <span v-if="status?.available" class="cc-scope">Can read {{ status.sources.join(', ') }}<template v-if="status.provider?.source === 'workspace'"> · {{ status.provider.label }}</template></span>
      <button v-if="turns.length" class="ghost small" type="button" @click="clear">New chat</button>
    </div>

    <p v-if="status && !status.available" class="notice cc-off" role="status">
      <template v-if="workspace.permissions.includes('settings')">The assistant isn’t set up yet. Choose a language model provider in <a :href="`/workspaces/${workspace.id}/integrations`" @click.prevent="emit('navigate', `/workspaces/${workspace.id}/integrations`)">Settings, Integrations</a>.</template>
      <template v-else>The assistant isn’t set up for this workspace yet. A workspace admin can turn it on in Settings.</template>
    </p>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>

    <div v-if="!turns.length && status?.available" class="cc-welcome">
      <p class="cc-hello">What do you want to know about {{ workspace.displayName }}?</p>
      <p class="muted">Answers come from the data your role can see. The assistant can read, but it can’t change anything.</p>
      <div class="cc-suggestions">
        <button v-for="item in suggestions" :key="item" class="ghost" type="button" :disabled="thinking" @click="send(item)">{{ item }}</button>
      </div>
    </div>

    <ol v-if="turns.length" ref="log" class="cc-log" aria-live="polite" aria-label="Conversation with the assistant">
      <li v-for="(turn, index) in turns" :key="index" :class="'cc-' + turn.role">
        <p v-if="turn.role === 'user'" class="cc-bubble">{{ turn.content }}</p>
        <div v-else class="cc-answer">
          <!-- render() escapes all text before adding its own tags. -->
          <div class="cc-text" v-html="render(turn.content)"></div>
          <p v-if="turn.sources?.length" class="cc-sources">From {{ turn.sources.join(', ') }}</p>
        </div>
      </li>
      <li v-if="thinking" class="cc-assistant cc-wait" role="status"><span class="cc-dots" aria-hidden="true"><i></i><i></i><i></i></span> Looking at your workspace…</li>
    </ol>

    <form v-if="status?.available" class="cc-compose" @submit.prevent="send()">
      <label class="sr-only" for="assistant-input">Ask the assistant</label>
      <textarea id="assistant-input" ref="field" v-model="draft" rows="1" maxlength="4000" placeholder="Ask about queues, calls, campaigns, leads or your team…"
        :disabled="thinking" @keydown="keydown"></textarea>
      <button class="primary" type="submit" :disabled="thinking || !draft.trim()" aria-label="Send"><Icon name="arrow" /></button>
    </form>
  </section>
</template>
