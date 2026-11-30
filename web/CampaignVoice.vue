<script setup lang="ts">
// A campaign's voice agent, inside its Setup tab's AI persona section. The campaign either picks an AI Layer agent
// with a voice profile for its direction, or leaves it on the default: the workspace's Gatekeeper for inbound
// calls, else the persona fields of this Setup tab. Outbound calling happens only inside campaigns, so this is the
// only place an outbound agent is chosen. Saving the choice is immediate; the server checks it (server/voice.ts).
import { computed, ref } from 'vue';
import AgentSimulator from './AgentSimulator.vue';
import TestCall from './TestCall.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type CampaignVoice } from './api';

const props = defineProps<{ tenant: string; campaign: string; campaignName: string; direction: 'inbound' | 'outbound'; voice: CampaignVoice;
  unsaved: boolean; persona: string; canSimulate: boolean }>();
const emit = defineEmits<{ changed: [voice: CampaignVoice]; navigate: [url: string]; drawer: [open: boolean] }>();

const problem = ref('');
const busy = ref(false);
const simOpen = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

const chosen = computed(() => props.voice.options.find((item) => item.id === props.voice.agentId) ?? null);
// The AI Layer agent that actually speaks, when one does.
const speaking = computed(() => chosen.value?.active ? chosen.value : props.voice.gatekeeper);
const options = computed<SelectOption[]>(() => [
  props.voice.gatekeeper
    ? { value: '', label: `Workspace default: ${props.voice.gatekeeper.name}`, detail: 'The Gatekeeper answers' }
    : { value: '', label: 'This campaign’s persona', detail: 'The fields below' },
  ...props.voice.options.filter((item) => item.active || item.id === props.voice.agentId)
    .map((item) => ({ value: item.id, label: item.name, detail: item.active ? 'AI Layer agent' : 'Off' })),
]);
const agentPage = (slug: string) => `/workspaces/${props.tenant}/agents/${slug}`;

async function choose(value: string) {
  busy.value = true; problem.value = '';
  try {
    emit('changed', await api<CampaignVoice>(`/api/tenants/${props.tenant}/campaigns/${props.campaign}/voice-agent`, 'PUT', { agentId: value || null }));
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

// "Call my phone": the outbound agent rings the admin's own phone through the workspace's SIP trunk.
const phone = ref('');
const dialing = ref(false);
const dialed = ref('');
async function callPhone() {
  if (dialing.value || !phone.value.trim() || !props.voice.trunk) return;
  dialing.value = true; problem.value = ''; dialed.value = '';
  try {
    const result = await api<{ status: string }>(`/api/tenants/${props.tenant}/campaigns/${props.campaign}/phone-test`, 'POST', { phone: phone.value });
    dialed.value = result.status === 'ringing'
      ? 'Vapi is calling your phone now with the linked assistant. The call and its transcript show on the Call dashboard and in Call records.'
      : 'Answered. The agent is joining the call. The transcript shows on the Call dashboard while it runs.';
  } catch (reason) { problem.value = describe(reason); } finally { dialing.value = false; }
}
</script>

<template>
  <div class="campaign-voice">
    <label>Voice agent
      <UiSelect :model-value="voice.agentId ?? ''" label="Voice agent" :options="options" :disabled="busy" @update:model-value="choose" />
    </label>
    <p class="hint">
      <template v-if="speaking">
        <a class="row-link" :href="agentPage(speaking.slug)" @click.prevent="emit('navigate', agentPage(speaking.slug))">{{ speaking.name }}</a>
        speaks from its own voice profile, with this campaign’s script and customer profile as context. The persona fields below are not used.
      </template>
      <template v-else-if="direction === 'outbound'">Outbound calls use this campaign’s persona below, or an AI Layer agent with an outbound voice profile.</template>
      <template v-else>The persona below answers. Make an AI Layer agent the Gatekeeper on its page, or pick one here.</template>
    </p>
    <p v-if="problem" class="hint warn" role="alert">{{ problem }}</p>
    <div v-if="canSimulate && speaking" class="campaign-simulation">
      <button class="ghost small" type="button" @click="simOpen = true">Simulate in campaign</button>
    </div>
    <TestCall v-if="!speaking" :endpoint="`/api/tenants/${tenant}/campaigns/${campaign}/test-call`" :unsaved="unsaved" :agent="persona"
      :title="direction === 'outbound' ? 'Test outbound call' : 'Test call'"
      :intro="direction === 'outbound' ? `${persona} calls you in the browser and opens the call, as it would with a contact.` : ''" />
    <div v-if="voice.phoneTest" class="phone-test">
      <label>Call my phone
        <input v-model="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="24" placeholder="+1 555 010 2030" :disabled="!voice.trunk || dialing" @keydown.enter.prevent="callPhone">
      </label>
      <button class="ghost small" type="button" :disabled="!voice.trunk || dialing || !phone.trim()" @click="callPhone">{{ dialing ? 'Ringing…' : 'Call me' }}</button>
      <p class="hint">{{ voice.backend === 'vapi' ? 'Vapi rings your phone from this campaign’s Vapi number (or the workspace default) with the agent’s linked assistant. Admins only, ten a day. Do-not-call numbers are refused.'
        : voice.trunk ? 'Rings your phone through the workspace’s SIP outbound trunk. Admins only, ten a day. Do-not-call numbers are refused.'
        : 'Add a SIP outbound trunk in Settings → Integrations → Telephony to ring a real phone.' }}</p>
      <p v-if="dialed" class="hint" role="status">{{ dialed }}</p>
    </div>
    <AgentSimulator v-if="canSimulate && speaking" :tenant="tenant" :campaign-id="campaign" :agent-id="speaking.id" :name="speaking.name"
      :campaign-name="campaignName" :campaign-direction="direction" :provider="voice.simulationProvider" :revision="0" :dirty="unsaved" :open="simOpen"
      @close="simOpen = false" @drawer="(open) => emit('drawer', open)" />
  </div>
</template>
