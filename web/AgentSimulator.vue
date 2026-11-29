<script setup lang="ts">
// The agent simulator, pinned at the top of an AI Layer agent's profile (admins). Talk to the agent by typing (its AI
// Layer model) or by voice in the browser (LiveKit), as a caller or as the person it rings, using the saved voice
// profile. The server checks ai_manage and the daily AI budget on every turn (server/voice.ts, simulateAgent).
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import TestCall from './TestCall.vue';
import { api, ApiError, type AgentVoiceView } from './api';

const props = defineProps<{ tenant: string; agentId: string; revision: number; dirty: boolean }>();
const emit = defineEmits<{ setup: [] }>();
const base = `/api/tenants/${props.tenant}/ai-agents/${props.agentId}/voice`;
const view = ref<AgentVoiceView>();
const loadProblem = ref('');
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const dirty = computed(() => props.dirty);
async function load() {
  try { view.value = await api<AgentVoiceView>(base); loadProblem.value = ''; } catch (reason) { loadProblem.value = describe(reason); }
}
const open = ref(false);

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
    log.value?.lastElementChild?.scrollIntoView({ block: 'end' });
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
onMounted(load);
</script>

<template>
  <section class="agent-simulator pinned-sim" aria-labelledby="agent-simulator">
    <div class="sim-bar">
      <h2 id="agent-simulator" class="record-label">Simulator</h2>
      <template v-if="view && savedDirections.length">
        <div class="filters quality-tabs" role="tablist" aria-label="Simulator mode">
          <button type="button" class="filter" role="tab" :aria-selected="mode === 'type'" @click="mode = 'type'; open = true">Type</button>
          <button type="button" class="filter" role="tab" :aria-selected="mode === 'talk'" @click="mode = 'talk'; open = true">Talk</button>
        </div>
        <div v-if="savedDirections.length > 1" class="filters quality-tabs" role="tablist" aria-label="Call direction">
          <button v-for="item in savedDirections" :key="item" type="button" class="filter" role="tab" :aria-selected="simDirection === item" @click="simDirection = item">{{ item === 'inbound' ? 'They call' : 'Agent calls' }}</button>
        </div>
        <button v-if="open" class="ghost small sim-hide" type="button" @click="open = false">Hide</button>
      </template>
    </div>
    <p v-if="loadProblem" class="hint warn" role="alert">{{ loadProblem }}</p>
    <p v-else-if="view && !savedDirections.length" class="hint sim-off">Voice is off for this agent, so there is nothing to simulate yet.
      <button class="ghost small" type="button" @click="emit('setup')">Set up voice</button></p>
    <template v-else-if="view && open">
      <p v-if="dirty" class="hint warn">Save the voice profile first: the simulator uses the saved version.</p>
      <div v-if="mode === 'type'" class="test-call simulator-text">
        <div class="test-call-head">
          <p class="hint">{{ simDirection === 'inbound' ? 'You are the caller.' : 'You are the person the agent rings.' }} Uses the agent's AI Layer model and counts toward the daily AI budget.</p>
          <div class="test-call-actions"><button class="primary small" type="button" :disabled="thinking || dirty" @click="startTyped">{{ simulating ? 'Start over' : 'Start' }}</button></div>
        </div>
        <p v-if="simProblem" class="hint warn" role="alert">{{ simProblem }}</p>
        <ol v-if="turns.length" ref="log" class="test-call-log barge-transcript" aria-live="polite" aria-label="Simulated transcript">
          <li v-for="(turn, index) in turns" :key="index" :class="turn.role === 'assistant' ? 'line-agent' : 'line-caller'">
            <p class="line-who">{{ turn.role === 'assistant' ? view.profile.identity.name : 'You' }}</p>
            <p class="line-text">{{ turn.content }}</p>
          </li>
        </ol>
        <form v-if="simulating" class="simulator-input" @submit.prevent="send">
          <input v-model="draft" maxlength="2000" :placeholder="thinking ? `${view.profile.identity.name} is replying…` : 'Say something…'" :disabled="thinking" aria-label="Your reply">
          <button class="primary small" type="submit" :disabled="thinking || !draft.trim()"><Icon name="arrow" />Send</button>
        </form>
      </div>
      <TestCall v-else :endpoint="`${base}/test`" :body="{ direction: simDirection }" :unsaved="dirty" :agent="view.profile.identity.name"
        title="Voice call" :intro="simDirection === 'inbound' ? `Call ${view.profile.identity.name} from your browser, as a caller would.` : `${view.profile.identity.name} calls you in the browser and opens the call.`" />
    </template>
    <p v-else-if="view" class="hint">Try {{ view.profile.identity.name }} by typing or talking, using the saved voice profile.</p>
  </section>
</template>
