<script setup lang="ts">
// An AI Layer agent's Voice section (admins): its standard voice profile (cc.voice-agent/v1) and which directions it
// takes calls in. The simulator that tries the saved profile is pinned in the profile's header (AgentSimulator.vue).
// The server validates the profile and checks the version on save (server/voice.ts, server/voice-profile.ts).
import { computed, onMounted, ref, watch } from 'vue';
import AgentVapi from './AgentVapi.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type AgentVoiceView, type VoiceDirection, type VoiceProfile } from './api';

const props = defineProps<{ tenant: string; agentId: string; agentName: string }>();
// saved: the simulator reloads the profile it uses. dirty: it warns that unsaved edits are not simulated yet.
const emit = defineEmits<{ saved: []; dirty: [value: boolean]; navigate: [url: string] }>();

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
watch(dirty, (value) => emit('dirty', value));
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
    emit('saved');
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
function discard() { if (view.value) show(view.value); }

onMounted(load);
</script>

<template>
  <div class="block-head section-gap"><h2 id="agent-voice">Voice</h2><span>{{ view?.gatekeeper ? 'Inbound Agent (Gatekeeper) for this workspace' : 'phone calls, with a standard profile' }}</span></div>
  <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
  <p v-if="notice" class="notice" role="status">{{ notice }}</p>
  <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading voice profile…</span><i></i></div>
  <!-- On the Vapi backend the agent speaks through a Vapi assistant the workspace built; the profile below can still apply. -->
  <AgentVapi v-if="view?.backend === 'vapi'" :tenant="tenant" :agent-id="agentId" :telephony-page="`/workspaces/${tenant}/integrations/telephony`"
    @navigate="(url) => emit('navigate', url)" />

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

</template>
