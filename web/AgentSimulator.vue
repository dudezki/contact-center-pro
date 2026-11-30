<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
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
const callStartRequest = ref(0);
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
  callStartRequest.value++;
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
  callStartRequest.value = 0;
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
  callStartRequest.value = 0;
  callPhase.value = 'idle';
});
</script>

<template>
  <Teleport to="body">
    <Transition name="slide">
      <div v-if="open" class="panel-layer">
        <QuickView :title="title" :problem="actionProblem" :wide="true" :scroll="false" @close="emit('close')">
          <template #eyebrow>
            <span>{{ agentName }}</span><span v-if="campaignName">· {{ campaignName }}</span>
          </template>
          <template #actions>
            <button v-if="showAgentActions" class="ghost small" type="button" @click="emit('edit')">Edit agent</button>
            <button v-if="showAgentActions" class="ghost small danger-text" type="button" @click="emit('delete')">Delete</button>
          </template>

          <div class="simulator-content">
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
                <div v-if="callRequested" class="sim-test-call">
                  <TestCall :endpoint="endpoint" :body="talkBody" :unsaved="dirty" :agent="agentName" :title="talkTitle" :intro="talkIntro"
                    :start-request="callStartRequest" hide-start-control hide-transcript controls-at-bottom
                    @line="addVoiceLine" @phase="callPhase = $event" />
                </div>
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
                <button class="ghost cc-attach sim-mic" type="button" :aria-label="!voiceAvailable ? 'Set up voice to talk' : voiceActive ? 'Voice call in progress' : callPhase === 'ended' ? 'Call again' : 'Talk to agent'"
                  :data-tip="voiceAvailable ? (callPhase === 'ended' ? 'Call again' : 'Talk to agent') : 'Set up voice to talk'"
                  :disabled="thinking || dirty || voiceActive || !voiceAvailable" @click="startVoice"><Icon name="mic" /></button>
              </template>
            </ChatInput>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
