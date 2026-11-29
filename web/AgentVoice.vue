<script setup lang="ts">
// An AI Layer agent's Voice section (admins): its standard voice profile (cc.voice-agent/v1), which directions it
// takes calls in, and a simulator to talk to it by typing or by voice in the browser before any campaign uses it.
// The server validates the profile and checks the version on save (server/voice.ts, server/voice-profile.ts).
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import TestCall from './TestCall.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type AgentVoiceView, type VoiceDirection, type VoiceProfile } from './api';

const props = defineProps<{ tenant: string; agentId: string; agentName: string }>();

const base = `/api/tenants/${props.tenant}/ai-agents/${props.agentId}/voice`;
const view = ref<AgentVoiceView>();
const direction = ref<VoiceDirection | ''>('');
const profile = ref<VoiceProfile>();
const problem = ref('');
const notice = ref('');
const busy = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

function show(next: AgentVoiceView) {
  view.value = next;
  direction.value = next.direction ?? '';
  profile.value = clone(next.profile);
}
async function load() {
  try { show(await api<AgentVoiceView>(base)); problem.value = ''; } catch (reason) { problem.value = describe(reason); }
}
const dirty = computed(() => !!view.value && (direction.value !== (view.value.direction ?? '') || JSON.stringify(profile.value) !== JSON.stringify(view.value.profile)));
const takes = (call: 'inbound' | 'outbound') => direction.value === 'both' || direction.value === call;

const directionOptions: SelectOption[] = [
  { value: '', label: 'Off', detail: 'Does not take calls' },
  { value: 'inbound', label: 'Inbound', detail: 'Answers calls' },
  { value: 'outbound', label: 'Outbound', detail: 'Places calls, in campaigns only' },
  { value: 'both', label: 'Both', detail: 'Answers and places calls' },
];
const toneOptions: SelectOption[] = [
  { value: 'professional', label: 'Professional' }, { value: 'friendly', label: 'Friendly' }, { value: 'consultative', label: 'Consultative' },
  { value: 'direct', label: 'Direct' }, { value: 'empathetic', label: 'Empathetic' },
];
const voicemailOptions: SelectOption[] = [
  { value: 'hang_up', label: 'Hang up', detail: 'Leave no message' },
  { value: 'leave_message', label: 'Leave a message', detail: 'The message below, once' },
];

async function save() {
  if (!view.value || !profile.value) return;
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    show(await api<AgentVoiceView>(base, 'PUT', { direction: direction.value || null, profile: profile.value, version: view.value.version }));
    notice.value = 'Voice profile saved. New calls and simulations use it.';
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
function discard() { if (view.value) show(view.value); }

// ---- Simulator ----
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

onMounted(load);
</script>

<template>
  <div class="block-head section-gap"><h2 id="agent-voice">Voice</h2><span>{{ view?.gatekeeper ? 'Inbound Agent (Gatekeeper) for this workspace' : 'phone calls, with a standard profile' }}</span></div>
  <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
  <p v-if="notice" class="notice" role="status">{{ notice }}</p>
  <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading voice profile…</span><i></i></div>

  <form v-if="view && profile" class="setup agent-voice" aria-labelledby="agent-voice" @submit.prevent="save">
    <div class="setup-trio">
      <label>Takes calls<UiSelect v-model="direction" label="Takes calls" :options="directionOptions" :disabled="busy" /></label>
      <label>Introduces itself as<input v-model="profile.identity.name" maxlength="60" required placeholder="Ava"></label>
      <label>Role<input v-model="profile.identity.role" maxlength="200" placeholder="the front desk for Northstar"></label>
    </div>
    <template v-if="direction">
      <div class="setup-trio">
        <label>Language<input v-model="profile.language" maxlength="40" placeholder="English"></label>
        <label>Tone<UiSelect v-model="profile.tone" label="Tone" :options="toneOptions" /></label>
        <label>Longest call (minutes)<input v-model.number="profile.limits.maxCallMinutes" type="number" min="1" max="30" required></label>
      </div>
      <label>Disclosure <span class="muted">said first on every call</span><input v-model="profile.disclosure" maxlength="300" placeholder="You're speaking with an AI assistant. This call may be recorded."></label>
      <div class="setup-pair">
        <label v-if="takes('inbound')">Inbound greeting<textarea v-model="profile.inbound.greeting" rows="2" maxlength="600" :placeholder="view.preview.inbound.greeting"></textarea></label>
        <label v-if="takes('outbound')">Outbound opening<textarea v-model="profile.outbound.opening" rows="2" maxlength="600" :placeholder="view.preview.outbound.greeting"></textarea></label>
      </div>
      <div v-if="takes('outbound')" class="setup-pair">
        <label>On voicemail<UiSelect v-model="profile.outbound.voicemail" label="On voicemail" :options="voicemailOptions" /></label>
        <label v-if="profile.outbound.voicemail === 'leave_message'">Voicemail message<textarea v-model="profile.outbound.voicemailMessage" rows="2" maxlength="600"></textarea></label>
      </div>
      <label>Goal of the call<textarea v-model="profile.goal" rows="2" maxlength="600"></textarea></label>
      <label>How to behave<textarea v-model="profile.instructions" class="tall" rows="4" maxlength="6000" placeholder="How the agent keeps the call moving, what it asks first, how it routes."></textarea></label>
      <label>What it knows <span class="muted">the only facts it may state</span><textarea v-model="profile.knowledge" class="tall" rows="4" maxlength="8000" placeholder="Opening hours, services, policies, the departments it can route to."></textarea></label>
      <div class="setup-pair">
        <label>Guardrails<textarea v-model="profile.guardrails" rows="3" maxlength="3000" placeholder="Never take card numbers. Never promise refunds."></textarea></label>
        <label>Hand off to a person when<textarea v-model="profile.handoff" rows="3" maxlength="1000" placeholder="The caller asks for a person, is upset, or wants to cancel."></textarea></label>
      </div>
      <label>Closing<input v-model="profile.closing" maxlength="600" placeholder="Confirm the next step and thank them."></label>
      <details class="agent-voice-models">
        <summary>Speech and model</summary>
        <p class="hint">LiveKit Inference names, such as deepgram/nova-3. Blank uses the deployment's default shown.</p>
        <div class="setup-pair">
          <label>Speech to text<input v-model="profile.models.stt" maxlength="120" :placeholder="view.defaults.stt" spellcheck="false" @change="profile.models.stt ||= null"></label>
          <label>Language model<input v-model="profile.models.llm" maxlength="120" :placeholder="view.defaults.llm" spellcheck="false" @change="profile.models.llm ||= null"></label>
          <label>Text to speech<input v-model="profile.models.tts" maxlength="120" :placeholder="view.defaults.tts" spellcheck="false" @change="profile.models.tts ||= null"></label>
          <label>Voice ID<input v-model="profile.models.voice" maxlength="80" :placeholder="view.defaults.voice" spellcheck="false" @change="profile.models.voice ||= null"></label>
        </div>
      </details>
    </template>
    <p v-if="view.campaigns.length" class="hint">Used by {{ view.campaigns.map((item) => item.name).join(', ') }}. Campaign scripts and customer profiles are added as context on their calls.</p>
    <p v-if="takes('outbound')" class="hint">Outbound calls happen only inside campaigns: pick this agent on an outbound campaign's Setup tab.</p>
    <div class="setup-actions">
      <button class="primary" type="submit" :disabled="busy || !dirty">Save voice profile</button>
      <button v-if="dirty" class="ghost" type="button" :disabled="busy" @click="discard">Discard</button>
    </div>
  </form>

  <section v-if="view && savedDirections.length" class="agent-simulator section-gap" aria-labelledby="agent-simulator">
    <div class="block-head"><h2 id="agent-simulator">Simulator</h2><span>talk to {{ view.profile.identity.name }} before a campaign uses it</span></div>
    <div class="simulator-controls">
      <div class="filters quality-tabs" role="tablist" aria-label="Simulator mode">
        <button type="button" class="filter" role="tab" :aria-selected="mode === 'type'" @click="mode = 'type'">Type</button>
        <button type="button" class="filter" role="tab" :aria-selected="mode === 'talk'" @click="mode = 'talk'">Talk</button>
      </div>
      <div v-if="savedDirections.length > 1" class="filters quality-tabs" role="tablist" aria-label="Call direction">
        <button v-for="item in savedDirections" :key="item" type="button" class="filter" role="tab" :aria-selected="simDirection === item" @click="simDirection = item">{{ item === 'inbound' ? 'They call' : 'Agent calls' }}</button>
      </div>
    </div>
    <p v-if="dirty" class="hint warn">Save the voice profile first: the simulator uses the saved version.</p>

    <div v-if="mode === 'type'" class="test-call simulator-text">
      <div class="test-call-head">
        <div><h3>Typed call</h3><p class="hint">{{ simDirection === 'inbound' ? 'You are the caller.' : 'You are the person the agent rings.' }} Uses the agent's AI Layer model and counts toward the daily AI budget.</p></div>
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
  </section>
</template>
