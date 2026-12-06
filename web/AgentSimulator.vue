<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import ChatInput from './ChatInput.vue';
import ChatThread, { type ThreadMessage } from './ChatThread.vue';
import QuickView from './QuickView.vue';
import TestCall from './TestCall.vue';
import Icon from './Icon.vue';
import { api, ApiError, streamApi, type AgentVoiceView } from './api';
import { usePhoneSheet } from './chat';

// The simulator of one assistant, in the shared right-side drawer. An assistant is channel-agnostic: one with a voice
// profile is tried as a typed rehearsal of a call and can be called live; one without (chat only) is tried as a
// text chat, with no direction and no call. Typed turns and call lines are one conversation: a call starts with what
// was typed so far, and typing after a call continues with what was said (server/voice.ts, simulateAgent and
// parseHistory).

const props = withDefaults(defineProps<{
  tenant: string;
  agentId: string;
  name: string;
  // The agent's picture for the header (AgentAvatar shows initials without one).
  avatar?: string | null;
  revision: number;
  dirty: boolean;
  open: boolean;
  showAgentActions?: boolean;
  campaignId?: string;
  campaignName?: string;
  campaignDirection?: 'inbound' | 'outbound';
  provider?: 'livekit' | 'vapi';
  actionProblem?: string;
}>(), { showAgentActions: false, campaignName: '', provider: undefined, actionProblem: '' });
const emit = defineEmits<{ setup: []; edit: []; delete: []; close: []; drawer: [open: boolean] }>();
const base = `/api/tenants/${props.tenant}/ai-agents/${props.agentId}/voice`;
const campaignBase = `/api/tenants/${props.tenant}/campaigns/${props.campaignId}`;
const view = ref<AgentVoiceView>();
const loadProblem = ref('');
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const campaignSimulation = computed(() => Boolean(props.campaignId));
const dirty = computed(() => props.dirty);
const ready = computed(() => campaignSimulation.value ? Boolean(props.campaignDirection) : Boolean(view.value));
let loadController: AbortController | undefined;
let simulationController: AbortController | undefined;

async function load() {
  if (campaignSimulation.value) return;
  loadController?.abort();
  const controller = new AbortController();
  loadController = controller;
  try {
    view.value = await api<AgentVoiceView>(base, 'GET', {}, controller.signal);
    if (!controller.signal.aborted) loadProblem.value = '';
  } catch (reason) {
    if (!controller.signal.aborted) loadProblem.value = describe(reason);
  }
}

usePhoneSheet(() => props.open);
watch(() => props.open, (open) => {
  emit('drawer', open);
  if (open) void load();
}, { immediate: true });
watch(() => props.revision, () => { if (!campaignSimulation.value && props.open) void load(); });
onBeforeUnmount(() => { loadController?.abort(); simulationController?.abort(); emit('drawer', false); });

type Turn = { id?: string; role: 'user' | 'assistant'; content: string; partial?: boolean; at?: string };
const savedDirections = computed(() => {
  if (props.campaignDirection) return [props.campaignDirection] as const;
  const saved = view.value?.direction;
  return saved === 'both' ? ['inbound', 'outbound'] as const : saved ? [saved] as const : [] as const;
});
const simDirection = ref<'inbound' | 'outbound'>('inbound');
watch(savedDirections, (list) => { if (list.length && !list.includes(simDirection.value as never)) simDirection.value = list[0]!; }, { immediate: true });
const turns = ref<Turn[]>([]);
// No voice profile: a chat-only assistant (campaigns are always calls).
const chatOnly = computed(() => !campaignSimulation.value && Boolean(view.value) && savedDirections.value.length === 0);
// The conversation as the server takes it: final lines only, a side's neighbouring lines joined, the latest 40.
function history(list: Turn[]) {
  const merged: { role: Turn['role']; content: string }[] = [];
  for (const turn of list) {
    const content = turn.content.trim();
    if (turn.partial || !content) continue;
    const last = merged.at(-1);
    if (last?.role === turn.role) last.content = `${last.content} ${content}`.slice(0, 2000);
    else merged.push({ role: turn.role, content: content.slice(0, 2000) });
  }
  return merged.slice(-40);
}
const pendingTurns = ref<Turn[]>([]);
const visibleTurns = computed(() => [...turns.value, ...pendingTurns.value]);
// The turns as chat messages for the shared bubble system (web/ChatThread.vue). A turn keeps the time it first appeared.
const stamps = new WeakMap<object, string>();
const stamp = (turn: Turn) => turn.at ?? stamps.get(turn) ?? (stamps.set(turn, new Date().toISOString()), stamps.get(turn)!);
const threadMessages = computed<ThreadMessage[]>(() => visibleTurns.value.map((turn, index) => ({
  id: turn.id ?? 'turn-' + index, senderId: turn.role === 'assistant' ? 'agent' : 'me', body: turn.content, createdAt: stamp(turn),
  partial: turn.partial, writing: thinking.value && index === visibleTurns.value.length - 1 && turn.role === 'assistant',
})));
// First messages to try, sent as typed: as a caller, or as the person an outbound agent rings.
const suggestions = computed(() => chatOnly.value
  ? ['Hi, what can you help me with?', 'What do you need from me to get started?', 'Can I talk to a person instead?']
  : simDirection.value === 'inbound'
  ? ['I was charged twice this month.', 'Can I change the date my bill is due?', 'I want to speak to a person.']
  : ['Who is this, and why are you calling?', 'I’m busy, can you call back later?', 'Sure, I have a minute.']);
function suggest(text: string) {
  draft.value = text;
  void send();
}
const draft = ref('');
const thinking = ref(false);
const simProblem = ref('');
const log = ref<HTMLElement>();
const callRequested = ref(false);
const call = ref<InstanceType<typeof TestCall>>();
// "View prompt": the compiled instructions for this agent (and campaign, and direction), fetched without a model call.
const promptView = ref(false);
const prompt = ref<{ instructions: string; greeting: string; problem: string; copied: boolean }>({ instructions: '', greeting: '', problem: '', copied: false });
async function togglePrompt() {
  promptView.value = !promptView.value;
  if (!promptView.value) return;
  prompt.value = { instructions: '', greeting: '', problem: '', copied: false };
  try {
    const compiled = await api<{ instructions: string; greeting: string }>(`${base}/simulate`, 'POST', { preview: true, turns: [], ...channelBody() });
    prompt.value = { ...prompt.value, ...compiled };
  } catch (reason) { prompt.value.problem = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
// What the server needs to know about the channel: chat for a chat-only assistant, else the call direction.
const channelBody = () => chatOnly.value ? { channel: 'chat' }
  : { direction: simDirection.value, ...(props.campaignId ? { campaignId: props.campaignId } : {}) };
async function copyPrompt() {
  try { await navigator.clipboard.writeText(prompt.value.instructions); prompt.value.copied = true; setTimeout(() => { prompt.value.copied = false; }, 1500); } catch { /* blocked: the text stays selectable */ }
}
// The header's avatar and status line: the agent's initials, a presence dot for the call, and what is happening.
const presence = computed(() => callPhase.value === 'live' ? 'live' : ['connecting', 'waiting'].includes(callPhase.value) ? 'ringing' : 'idle');
const callStatus = computed(() => {
  if (callPhase.value === 'connecting') return 'Connecting…';
  if (callPhase.value === 'waiting') return 'Waiting for the agent…';
  if (callPhase.value === 'live') return `On call · ${call.value?.stateLabel ?? 'Live'}`;
  if (callPhase.value === 'ended') return 'Call ended';
  if (thinking.value) return 'Replying…';
  return voiceAvailable.value ? 'Ready to chat or call' : 'Chat only';
});
const callPhase = ref<'idle' | 'connecting' | 'waiting' | 'live' | 'ended'>('idle');
// The live bar's timer: seconds since the call went live, ticking once a second while it is.
const liveSince = ref(0);
const liveSeconds = ref(0);
let ticker: number | undefined;
watch(callPhase, (phase) => {
  window.clearInterval(ticker);
  if (phase !== 'live') return;
  liveSince.value = Date.now();
  liveSeconds.value = 0;
  ticker = window.setInterval(() => { liveSeconds.value = Math.floor((Date.now() - liveSince.value) / 1000); }, 1000);
});
onBeforeUnmount(() => window.clearInterval(ticker));
const liveClock = computed(() => `${String(Math.floor(liveSeconds.value / 60)).padStart(2, '0')}:${String(liveSeconds.value % 60).padStart(2, '0')}`);
// The chip beside the subtitle.
const chip = computed(() => callPhase.value === 'live' ? 'On call' : ['connecting', 'waiting'].includes(callPhase.value) ? 'Connecting' : thinking.value ? 'Replying' : 'Ready');
const agentName = computed(() => view.value?.profile.identity.name || props.name);
const voiceAvailable = computed(() => campaignSimulation.value || savedDirections.value.length > 0);
const voiceActive = computed(() => ['connecting', 'waiting', 'live'].includes(callPhase.value));
const effectiveProvider = computed<'livekit' | 'vapi'>(() => {
  if (props.provider) return props.provider;
  const profileProvider = view.value?.profile.talkProvider;
  return (profileProvider === 'workspace' ? view.value?.backend : profileProvider) === 'vapi' ? 'vapi' : 'livekit';
});
const providerName = computed(() => effectiveProvider.value === 'vapi' ? 'Vapi' : 'LiveKit');
const talkTitle = computed(() => `${providerName.value} voice call`);
const talkIntro = computed(() => {
  const context = campaignSimulation.value ? 'The saved campaign setup applies.' : 'The saved voice profile applies.';
  return effectiveProvider.value === 'vapi'
    ? `Browser audio joins ${agentName.value} through its linked Vapi assistant. Saved assistant overrides apply. ${context}`
    : `Browser audio connects to ${agentName.value} through LiveKit. ${context}`;
});
const title = computed(() => chatOnly.value ? 'Chat simulation' : `${providerName.value} simulation`);
const endpoint = computed(() => campaignSimulation.value ? `${campaignBase}/test-call` : `${base}/test`);
// A call continues the conversation so far (read when the call starts).
const talkBody = computed(() => ({ ...(campaignSimulation.value ? {} : { direction: simDirection.value }), history: history(turns.value) }));

function replyParts(text: string) {
  const parts: string[] = [];
  let part = '';
  for (const character of text) {
    part += character;
    if (part.length >= 36 && (/\s/.test(character) || part.length >= 48)) {
      parts.push(part);
      part = '';
    }
  }
  if (part) parts.push(part);
  return parts;
}

async function exchange(next: Turn[]) {
  if (thinking.value || dirty.value || voiceActive.value) return false;
  thinking.value = true;
  simProblem.value = '';
  const controller = new AbortController();
  simulationController = controller;
  const pendingConversation = next.slice(turns.value.length);
  let streamedReply = '';
  pendingTurns.value = [...pendingConversation, { role: 'assistant', content: '' }];
  try {
    const body = { turns: history(next), ...channelBody() };
    const { reply } = await streamApi<{ reply: string; tokens: number }>(`${base}/simulate`, body, controller.signal, async (event) => {
      if (event.type === 'discard') {
        streamedReply = '';
        pendingTurns.value = [...pendingConversation, { role: 'assistant', content: streamedReply }];
        await nextTick();
        return;
      }
      const parts = replyParts(event.text);
      for (const part of parts) {
        if (controller.signal.aborted) return;
        streamedReply += part;
        pendingTurns.value = [...pendingConversation, { role: 'assistant', content: streamedReply }];
        await nextTick();
        log.value?.scrollTo({ top: log.value.scrollHeight });
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    turns.value = [...next.map((turn) => ({ ...turn, at: stamp(turn) })), { role: 'assistant', content: reply, at: new Date().toISOString() }];
    pendingTurns.value = [];
    await nextTick();
    log.value?.scrollTo({ top: log.value.scrollHeight });
    return true;
  } catch (reason) {
    if (controller.signal.aborted) return false;
    simProblem.value = describe(reason);
    pendingTurns.value = [];
    return false;
  } finally {
    if (simulationController === controller) simulationController = undefined;
    thinking.value = false;
  }
}

function startVoice() {
  if (!voiceAvailable.value || thinking.value || dirty.value || voiceActive.value) return;
  callRequested.value = true;
  // Only this press starts a call; opening the drawer again never does.
  void nextTick(() => call.value?.start());
}

// Live call lines: a partial line (still being spoken) is replaced in place until its final transcript arrives.
function addVoiceLine(line: { id: string; speaker: 'caller' | 'agent'; text: string; partial?: boolean }) {
  const index = turns.value.findIndex((turn) => turn.id === line.id);
  const at = index >= 0 ? turns.value[index]!.at : new Date().toISOString();
  const turn = { id: line.id, role: line.speaker === 'agent' ? 'assistant' as const : 'user' as const, content: line.text, partial: !!line.partial, at };
  if (index < 0) turns.value = [...turns.value, turn];
  else turns.value = turns.value.map((current, position) => position === index ? turn : current);
  void nextTick(() => log.value?.scrollTo({ top: log.value.scrollHeight }));
}

function newConversation() {
  if (thinking.value || voiceActive.value) return;
  turns.value = [];
  pendingTurns.value = [];
  draft.value = '';
  simProblem.value = '';
  callRequested.value = false;
  callPhase.value = 'idle';
}

async function send() {
  const text = draft.value.trim();
  if (!text || thinking.value || dirty.value || voiceActive.value) return;
  if (await exchange([...turns.value, { role: 'user', content: text, at: new Date().toISOString() }]) && draft.value.trim() === text) draft.value = '';
}
watch(simDirection, () => {
  turns.value = [];
  draft.value = '';
  simProblem.value = '';
  callRequested.value = false;
  callPhase.value = 'idle';
});
</script>

<template>
  <Teleport to="body">
    <Transition name="slide">
      <div v-if="open" class="panel-layer">
        <QuickView :title="title" :problem="actionProblem" :scroll="false" @close="emit('close')">
          <template #lead>
            <span class="sim-avatar-wrap" :class="'sim-' + presence"><AgentAvatar :name="agentName" :src="avatar ?? null" size="md" /><i class="sim-presence"></i></span>
          </template>
          <template #subtitle>
            <span class="sim-subtitle">{{ agentName }}<template v-if="campaignName"> · {{ campaignName }}</template></span>
            <span class="sim-chip" :class="'is-' + presence" role="status" :aria-label="callStatus">{{ chip }}</span>
          </template>
          <template #actions>
            <button v-if="ready" class="sim-soft" type="button" :aria-pressed="promptView" :disabled="voiceActive" :data-tip="promptView ? 'Conversation' : 'Prompt'" @click="togglePrompt"><Icon name="note" /><span class="sim-soft-label">{{ promptView ? 'Conversation' : 'Prompt' }}</span></button>
            <button v-if="showAgentActions" class="ghost small" type="button" @click="emit('edit')">Edit agent</button>
            <button v-if="showAgentActions" class="ghost small danger-text" type="button" @click="emit('delete')">Delete</button>
            <span class="sim-head-divider" aria-hidden="true"></span>
          </template>

          <!-- The compiled prompt: exactly what a call or simulation of this agent gets (server/voice-profile.ts). -->
          <div v-if="promptView" class="sim-prompt" aria-label="Compiled prompt">
            <p v-if="prompt.problem" class="alert" role="alert">{{ prompt.problem }}</p>
            <div v-else-if="!prompt.instructions" class="skeleton" role="status"><span class="sr-only">Compiling the prompt…</span><i></i><i></i></div>
            <template v-else>
              <div class="sim-prompt-head">
                <p class="hint">{{ campaignName ? `${agentName} on ${campaignName}` : agentName }}, {{ chatOnly ? 'chat' : simDirection }} · {{ prompt.instructions.length.toLocaleString() }} characters. {{ campaignName ? 'Assistant instructions, campaign script, knowledge and documents, compiled into one.' : 'Assistant instructions, compiled for this channel.' }}</p>
                <button class="ghost small" type="button" @click="copyPrompt">{{ prompt.copied ? 'Copied' : 'Copy' }}</button>
              </div>
              <template v-if="prompt.greeting">
                <h3 class="sim-prompt-label">Opening line</h3>
                <p class="sim-prompt-greeting">{{ prompt.greeting }}</p>
              </template>
              <h3 class="sim-prompt-label">Instructions</h3>
              <pre class="sim-prompt-text">{{ prompt.instructions }}</pre>
            </template>
          </div>
          <div v-show="!promptView" class="simulator-content">
            <div v-if="ready && savedDirections.length > 1" class="sim-controls" role="group" aria-label="Call direction">
              <div class="filters quality-tabs">
                <button v-for="item in savedDirections" :key="item" type="button" class="filter" :aria-pressed="simDirection === item"
                  :disabled="thinking || voiceActive"
                  @click="simDirection = item">{{ item === 'inbound' ? 'They call' : 'Agent calls' }}</button>
              </div>
            </div>

            <!-- The live call's bar: its time, mute and hang-up. Its words go into the transcript below. -->
            <div v-if="voiceActive" class="sim-live-bar" :class="{ connecting: callPhase !== 'live' }">
              <span class="sim-live-dot" aria-hidden="true"></span>
              <strong>{{ callPhase === 'live' ? 'Live call' : callPhase === 'waiting' ? 'Waiting for the agent…' : 'Connecting…' }}</strong>
              <span v-if="callPhase === 'live'" class="sim-live-clock" role="timer" aria-label="Call time">{{ liveClock }}</span>
              <button class="sim-live-mute" type="button" :aria-pressed="!!call?.muted" :aria-label="call?.muted ? 'Unmute microphone' : 'Mute microphone'"
                :data-tip="call?.muted ? 'Unmute' : 'Mute'" :disabled="callPhase === 'connecting'" @click="call?.toggleMute()"><Icon :name="call?.muted ? 'mic-off' : 'mic'" /></button>
              <button class="sim-live-end" type="button" aria-label="End call" @click="call?.hangUp()"><Icon name="calls" />End</button>
            </div>

            <div ref="log" class="sim-stage">
              <p v-if="loadProblem" class="hint warn" role="alert">{{ loadProblem }}</p>
              <template v-else-if="ready">
                <p v-if="dirty" class="hint warn sim-unsaved" role="alert">
                  Save {{ campaignSimulation ? 'the campaign setup' : 'the agent setup' }} first. Simulation uses saved values only.
                </p>
                <div v-if="!visibleTurns.length && !callRequested" class="sim-empty">
                  <span class="sim-empty-tile" aria-hidden="true"><Icon name="ai" /></span>
                  <h3>{{ chatOnly ? `Chat with ${agentName}` : simDirection === 'inbound' ? `Test ${agentName} as a caller` : `Test ${agentName} as the person it calls` }}</h3>
                  <p>{{ campaignSimulation ? 'Uses the saved campaign script and customer profile.' : 'Uses the assistant’s instructions, tools and model.' }}
                    {{ voiceAvailable ? 'Type a message or start a live call: both are one conversation.' : 'Type a message.' }}</p>
                  <div class="sim-suggest" role="group" aria-label="Try a first message">
                    <button v-for="text in suggestions" :key="text" type="button" class="sim-suggest-chip" :disabled="thinking || dirty" @click="suggest(text)">{{ text }}</button>
                  </div>
                </div>
                <p v-if="!voiceAvailable && !campaignSimulation" class="hint sim-voice-off">
                  Chat only. <button class="text-button" type="button" @click="emit('setup')">Set up voice</button> to also take calls.
                </p>
                <ChatThread v-if="threadMessages.length" class="sim-thread" :messages="threadMessages" me="me" :other-name="agentName" :other-avatar="avatar ?? null"
                  :avatars="false" :receipts="false" :dividers="false" self-label="You" label="Conversation transcript" />
                <TestCall v-if="callRequested" :endpoint="endpoint" :body="talkBody" :unsaved="dirty" :agent="agentName" :title="talkTitle" :intro="talkIntro"
                  ref="call" hide-start-control hide-transcript hide-controls headless
                  @line="addVoiceLine" @phase="callPhase = $event" />
                <p v-if="thinking" class="sr-only" role="status">{{ agentName }} is replying…</p>
                <p v-if="simProblem" class="alert" role="alert">{{ simProblem }}</p>
              </template>
              <div v-else-if="!campaignSimulation" class="skeleton" role="status">
                <span class="sr-only">Loading the simulator…</span><i></i><i></i>
              </div>
            </div>
          </div>

          <template v-if="ready" #footer>
            <div class="sim-foot">
              <ChatInput v-model="draft" id="sim-input" class="sim-compose" label="Your reply" :aria-busy="thinking || voiceActive"
                :placeholder="thinking ? `${agentName} is replying…` : voiceActive ? 'Keep talking. Typing returns when the call ends.' : `Message ${agentName}…`"
                :disabled="thinking || dirty || voiceActive" :send-label="thinking ? 'Sending…' : 'Send'"
                :show-call="!voiceActive && !chatOnly" :call-label="!voiceAvailable ? 'Set up voice to call' : callPhase === 'ended' ? 'Call again' : `Call ${agentName}`"
                :call-disabled="thinking || dirty || !voiceAvailable" @call="startVoice" @submit="send">
                <template v-if="visibleTurns.length && !voiceActive" #before>
                  <button class="ghost cc-attach" type="button" :disabled="thinking" aria-label="New conversation" data-tip="New conversation" @click="newConversation"><Icon name="plus" /></button>
                </template>
              </ChatInput>
              <p class="sim-keys" aria-hidden="true">Enter to send · Shift + Enter for a new line</p>
            </div>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
