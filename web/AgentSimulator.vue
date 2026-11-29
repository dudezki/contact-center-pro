<script setup lang="ts">
// The agent simulator: a floating window like the docked chat windows, opened from an AI Layer agent's profile (admins). Talk to the agent by typing (its AI
// Layer model) or by voice in the browser (LiveKit), as a caller or as the person it rings, using the saved voice
// profile. The server checks ai_manage and the daily AI budget on every turn (server/voice.ts, simulateAgent).
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import TestCall from './TestCall.vue';
import { api, ApiError, type AgentVoiceView } from './api';
import { usePhoneSheet } from './chat';

const props = defineProps<{ tenant: string; agentId: string; name: string; revision: number; dirty: boolean }>();
const emit = defineEmits<{ setup: []; close: [] }>();
const base = `/api/tenants/${props.tenant}/ai-agents/${props.agentId}/voice`;
const view = ref<AgentVoiceView>();
const loadProblem = ref('');
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const dirty = computed(() => props.dirty);
async function load() {
  try { view.value = await api<AgentVoiceView>(base); loadProblem.value = ''; } catch (reason) { loadProblem.value = describe(reason); }
}
const minimized = ref(false);
const bar = ref<HTMLButtonElement>();
usePhoneSheet(() => !minimized.value);
function setup() { minimized.value = true; emit('setup'); }

type Turn = { role: 'user' | 'assistant'; content: string };
const savedDirections = computed(() => {
  const saved = view.value?.direction;
  return saved === 'both' ? ['inbound', 'outbound'] as const : saved ? [saved] as const : [] as const;
});
const simDirection = ref<'inbound' | 'outbound'>('inbound');
watch(savedDirections, (list) => { if (list.length && !list.includes(simDirection.value as never)) simDirection.value = list[0]!; }, { immediate: true });
const mode = ref<'type' | 'talk'>('type');
const turns = ref<Turn[]>([]);
const draft = ref('');
const thinking = ref(false);
const simProblem = ref('');
const log = ref<HTMLElement>();
const simulating = computed(() => turns.value.length > 0);

async function exchange(next: Turn[]) {
  thinking.value = true; simProblem.value = '';
  try {
    const { reply } = await api<{ reply: string }>(`${base}/simulate`, 'POST', { direction: simDirection.value, turns: next });
    turns.value = [...next, { role: 'assistant', content: reply }];
    await nextTick();
    log.value?.scrollTo({ top: log.value.scrollHeight });
  } catch (reason) { simProblem.value = describe(reason); } finally { thinking.value = false; }
}
function startTyped() { turns.value = []; void exchange([]); }
function send() {
  const text = draft.value.trim();
  if (!text || thinking.value || turns.value.length >= 39) return;
  draft.value = '';
  void exchange([...turns.value, { role: 'user', content: text }]);
}
watch(simDirection, () => { turns.value = []; simProblem.value = ''; });

watch(() => props.revision, load);
onMounted(() => { void load(); bar.value?.focus({ preventScroll: true }); });
</script>

<template>
  <Teleport to="body">
    <div class="chat-windows sim-dock" role="region" aria-label="Agent simulator">
      <section class="chat-window sim-window" :class="{ minimized }" aria-labelledby="agent-simulator" @keydown.esc.prevent.stop="minimized ? emit('close') : minimized = true">
        <header class="chat-window-head">
          <button ref="bar" type="button" class="chat-window-bar" :aria-expanded="!minimized" :aria-label="(minimized ? 'Expand' : 'Minimize') + ' the simulator'" @click="minimized = !minimized">
            <span class="avatar chat-avatar agent-avatar-ai" aria-hidden="true"><Icon name="ai" /></span>
            <span class="chat-window-who">
              <span id="agent-simulator" class="chat-window-name">Simulate {{ name }}</span>
              <span v-if="!minimized" class="chat-window-status">{{ view?.profile.identity.name ? `Introduces itself as ${view.profile.identity.name}` : 'Uses the saved voice profile' }}</span>
            </span>
          </button>
          <button v-if="!minimized" type="button" class="icon-button chat-icon-action" aria-label="Minimize" data-tip="Minimize" @click="minimized = true"><Icon name="minus" /></button>
          <button type="button" class="icon-button chat-icon-action" aria-label="Close the simulator" data-tip="Close" @click="emit('close')"><Icon name="close" /></button>
        </header>
        <template v-if="!minimized">
          <div v-if="view && savedDirections.length" class="sim-modes">
            <div class="filters quality-tabs" role="tablist" aria-label="Simulator mode">
              <button type="button" class="filter" role="tab" :aria-selected="mode === 'type'" @click="mode = 'type'">Type</button>
              <button type="button" class="filter" role="tab" :aria-selected="mode === 'talk'" @click="mode = 'talk'">Talk</button>
            </div>
            <div v-if="savedDirections.length > 1" class="filters quality-tabs" role="tablist" aria-label="Call direction">
              <button v-for="item in savedDirections" :key="item" type="button" class="filter" role="tab" :aria-selected="simDirection === item" @click="simDirection = item">{{ item === 'inbound' ? 'They call' : 'Agent calls' }}</button>
            </div>
          </div>
          <div ref="log" class="chat-window-body sim-body">
            <p v-if="loadProblem" class="hint warn" role="alert">{{ loadProblem }}</p>
            <div v-else-if="view && !savedDirections.length" class="chat-hello">
              <p>Voice is off for this agent, so there is nothing to simulate yet.</p>
              <button class="ghost small" type="button" @click="setup">Set up voice</button>
            </div>
            <template v-else-if="view">
              <p v-if="dirty" class="hint warn">Save the voice profile first: the simulator uses the saved version.</p>
              <template v-if="mode === 'type'">
                <ol v-if="turns.length" class="chat-log" aria-live="polite" aria-label="Simulated transcript">
                  <li v-for="(turn, index) in turns" :key="index" class="end" :class="turn.role === 'assistant' ? 'theirs' : 'mine'">
                    <p class="chat-bubble">{{ turn.content }}</p>
                    <time>{{ turn.role === 'assistant' ? view.profile.identity.name : 'You' }}</time>
                  </li>
                </ol>
                <div v-else class="chat-hello">
                  <p>{{ simDirection === 'inbound' ? 'You are the caller.' : 'You are the person the agent rings.' }} Uses the agent's AI Layer model and counts toward the daily AI budget.</p>
                  <button class="primary small" type="button" :disabled="thinking || dirty" @click="startTyped">Start</button>
                </div>
                <p v-if="thinking" class="hint" role="status">{{ view.profile.identity.name }} is replying…</p>
              </template>
              <TestCall v-else :endpoint="`${base}/test`" :body="{ direction: simDirection }" :unsaved="dirty" :agent="view.profile.identity.name"
                title="Voice call" :intro="simDirection === 'inbound' ? `Call ${view.profile.identity.name} from your browser, as a caller would.` : `${view.profile.identity.name} calls you in the browser and opens the call.`" />
            </template>
            <div v-else class="skeleton" role="status"><span class="sr-only">Loading the simulator…</span><i></i><i></i></div>
          </div>
          <p v-if="simProblem && mode === 'type'" class="alert chat-window-alert" role="alert">{{ simProblem }}</p>
          <form v-if="view && mode === 'type' && simulating" class="chat-compose" @submit.prevent="send">
            <label class="sr-only" for="sim-input">Your reply</label>
            <textarea id="sim-input" v-model="draft" rows="1" maxlength="2000" :placeholder="thinking ? `${view.profile.identity.name} is replying…` : 'Say something…'" :disabled="thinking"
              @keydown.enter.exact.prevent="send"></textarea>
            <button class="ghost small" type="button" :disabled="thinking || dirty" @click="startTyped">Start over</button>
            <button class="icon-button chat-send" type="submit" :disabled="thinking || !draft.trim()" aria-label="Send"><Icon name="up" /></button>
          </form>
        </template>
      </section>
    </div>
  </Teleport>
</template>
