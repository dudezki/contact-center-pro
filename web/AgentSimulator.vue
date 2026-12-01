<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import ChatInput from './ChatInput.vue';
import QuickView from './QuickView.vue';
import TestCall from './TestCall.vue';
import Icon from './Icon.vue';
import { api, ApiError, streamApi, type AgentVoiceView } from './api';
import { usePhoneSheet } from './chat';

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

type Turn = { id?: string; role: 'user' | 'assistant'; content: string; partial?: boolean };
const savedDirections = computed(() => {
  if (props.campaignDirection) return [props.campaignDirection] as const;
  const saved = view.value?.direction;
  return saved === 'both' ? ['inbound', 'outbound'] as const : saved ? [saved] as const : [] as const;
});
const simDirection = ref<'inbound' | 'outbound'>('inbound');
watch(savedDirections, (list) => { if (list.length && !list.includes(simDirection.value as never)) simDirection.value = list[0]!; }, { immediate: true });
const turns = ref<Turn[]>([]);
const pendingTurns = ref<Turn[]>([]);
const visibleTurns = computed(() => [...turns.value, ...pendingTurns.value]);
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
    const compiled = await api<{ instructions: string; greeting: string }>(`${base}/simulate`, 'POST',
      { preview: true, direction: simDirection.value, turns: [], ...(props.campaignId ? { campaignId: props.campaignId } : {}) });
    prompt.value = { ...prompt.value, ...compiled };
  } catch (reason) { prompt.value.problem = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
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
const title = computed(() => `${providerName.value} simulation`);
const endpoint = computed(() => campaignSimulation.value ? `${campaignBase}/test-call` : `${base}/test`);
const talkBody = computed(() => campaignSimulation.value ? {} : { direction: simDirection.value });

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
    const body = { direction: simDirection.value, turns: next.map(({ role, content }) => ({ role, content })), ...(props.campaignId ? { campaignId: props.campaignId } : {}) };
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
    turns.value = [...next, { role: 'assistant', content: reply }];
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
  const turn = { id: line.id, role: line.speaker === 'agent' ? 'assistant' as const : 'user' as const, content: line.text, partial: !!line.partial };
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
  if (!text || thinking.value || dirty.value || voiceActive.value || turns.value.length >= 39) return;
  if (await exchange([...turns.value, { role: 'user', content: text }]) && draft.value.trim() === text) draft.value = '';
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
          <template #eyebrow>
            <span class="sim-eyebrow">{{ agentName }}<template v-if="campaignName"> · {{ campaignName }}</template>
              · <span class="sim-status" role="status">{{ callStatus }}</span></span>
          </template>
          <template #actions>
            <button v-if="ready" class="ghost small" type="button" :aria-pressed="promptView" :disabled="voiceActive" @click="togglePrompt">{{ promptView ? 'Conversation' : 'View prompt' }}</button>
            <button v-if="showAgentActions" class="ghost small" type="button" @click="emit('edit')">Edit agent</button>
            <button v-if="showAgentActions" class="ghost small danger-text" type="button" @click="emit('delete')">Delete</button>
          </template>

          <!-- The compiled prompt: exactly what a call or simulation of this agent gets (server/voice-profile.ts). -->
          <div v-if="promptView" class="sim-prompt" aria-label="Compiled prompt">
            <p v-if="prompt.problem" class="alert" role="alert">{{ prompt.problem }}</p>
            <div v-else-if="!prompt.instructions" class="skeleton" role="status"><span class="sr-only">Compiling the prompt…</span><i></i><i></i></div>
            <template v-else>
              <div class="sim-prompt-head">
                <p class="hint">{{ campaignName ? `${agentName} on ${campaignName}` : agentName }}, {{ simDirection }} · {{ prompt.instructions.length.toLocaleString() }} characters. Agent prompt, campaign script, knowledge and documents, compiled into one.</p>
                <button class="ghost small" type="button" @click="copyPrompt">{{ prompt.copied ? 'Copied' : 'Copy' }}</button>
              </div>
              <h3 class="sim-prompt-label">Opening line</h3>
              <p class="sim-prompt-greeting">{{ prompt.greeting }}</p>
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

            <div ref="log" class="sim-stage">
              <p v-if="loadProblem" class="hint warn" role="alert">{{ loadProblem }}</p>
              <template v-else-if="ready">
                <p v-if="dirty" class="hint warn sim-unsaved" role="alert">
                  Save {{ campaignSimulation ? 'the campaign setup' : 'the agent setup' }} first. Simulation uses saved values only.
                </p>
                <div v-if="!visibleTurns.length && !callRequested" class="chat-hello">
                  <p>{{ simDirection === 'inbound' ? 'You are the caller.' : 'You are the person the agent rings.' }}
                    <template v-if="campaignSimulation"> Uses the saved campaign script and customer profile.</template>
                    <template v-else> Uses the agent’s AI Layer instructions, tools and model.</template>
                    Type a message or use the microphone for a live call.
                  </p>
                </div>
                <p v-if="!voiceAvailable && !campaignSimulation" class="hint sim-voice-off">
                  Voice is off for this agent. <button class="text-button" type="button" @click="emit('setup')">Set up voice</button> to use the microphone.
                </p>
                <ol v-if="visibleTurns.length" class="chat-log sim-log" aria-live="polite" aria-label="Conversation transcript">
                  <li v-for="(turn, index) in visibleTurns" :key="turn.id ?? index" class="end"
                    :class="[turn.role === 'assistant' ? 'theirs' : 'mine', { 'sim-writing': thinking && index === visibleTurns.length - 1 && turn.role === 'assistant', 'sim-partial': turn.partial }]">
                    <p class="chat-bubble">{{ turn.content || (thinking && turn.role === 'assistant' ? '…' : '') }}</p>
                    <time>{{ turn.role === 'assistant' ? agentName : 'You' }}</time>
                  </li>
                </ol>
                <!-- The live call runs here without a section of its own: its status is in the header, its words in the
                     transcript above, and its buttons in the message box. -->
                <TestCall v-if="callRequested" :endpoint="endpoint" :body="talkBody" :unsaved="dirty" :agent="agentName" :title="talkTitle" :intro="talkIntro"
                  ref="call" hide-start-control hide-transcript hide-controls headless
                  @line="addVoiceLine" @phase="callPhase = $event" />
                <p v-if="thinking" class="hint sim-status" role="status">{{ agentName }} is replying…</p>
                <p v-if="simProblem" class="alert" role="alert">{{ simProblem }}</p>
              </template>
              <div v-else-if="!campaignSimulation" class="skeleton" role="status">
                <span class="sr-only">Loading the simulator…</span><i></i><i></i>
              </div>
            </div>
          </div>

          <template v-if="ready" #footer>
            <ChatInput v-model="draft" id="sim-input" class="sim-compose" label="Your reply" :aria-busy="thinking || voiceActive"
              :placeholder="thinking ? `${agentName} is replying…` : voiceActive ? 'Finish the live call to type…' : 'Message the agent…'"
              :disabled="thinking || dirty || voiceActive" :can-send="!!draft.trim()" :send-label="thinking ? 'Sending…' : 'Send'" @submit="send">
              <template v-if="visibleTurns.length && !voiceActive" #before>
                <button class="ghost cc-attach" type="button" :disabled="thinking" aria-label="New conversation" data-tip="New conversation" @click="newConversation"><Icon name="plus" /></button>
              </template>
              <template #actions>
                <!-- The live call is driven from here: a green phone starts it; once connected, mute and a red hang-up. -->
                <template v-if="voiceActive">
                  <button class="ghost cc-attach sim-mute" type="button" :aria-pressed="!!call?.muted" :aria-label="call?.muted ? 'Unmute microphone' : 'Mute microphone'"
                    :data-tip="call?.muted ? 'Unmute' : 'Mute'" :disabled="callPhase === 'connecting'" @click="call?.toggleMute()"><Icon :name="call?.muted ? 'mic-off' : 'mic'" /></button>
                  <button class="sim-call sim-hangup" type="button" aria-label="Hang up" data-tip="Hang up" @click="call?.hangUp()"><Icon name="calls" /></button>
                </template>
                <button v-else class="sim-call sim-dial" type="button" :aria-label="!voiceAvailable ? 'Set up voice to talk' : callPhase === 'ended' ? 'Call again' : 'Talk to agent'"
                  :data-tip="voiceAvailable ? (callPhase === 'ended' ? 'Call again' : 'Talk to agent') : 'Set up voice to talk'"
                  :disabled="thinking || dirty || !voiceAvailable" @click="startVoice"><Icon name="calls" /></button>
              </template>
            </ChatInput>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
