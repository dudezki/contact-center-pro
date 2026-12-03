<script setup lang="ts">
// A campaign's voice agent, inside its Setup tab's AI agent section. The campaign picks an AI Layer agent with a
// voice profile for its direction, or leaves it on the default: the workspace's Gatekeeper for inbound calls.
// Campaigns have no persona of their own, so without an agent its AI calls are refused. Outbound calling happens
// only inside campaigns, so this is the only place an outbound agent is chosen. Saving the choice is immediate; the
// server checks it (server/voice.ts). The agent is simulated from the campaign's header (CampaignHead.vue).
import { computed, ref } from 'vue';
import AvatarPicker, { type AvatarOption } from './AvatarPicker.vue';
import { api, ApiError, type CampaignVoice } from './api';
import { toast } from './toasts';

const props = defineProps<{ tenant: string; campaign: string; campaignName: string; direction: 'inbound' | 'outbound'; voice: CampaignVoice;
  unsaved: boolean }>();
const emit = defineEmits<{ changed: [voice: CampaignVoice]; navigate: [url: string]; drawer: [open: boolean] }>();

const problem = ref('');
const busy = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

const chosen = computed(() => props.voice.options.find((item) => item.id === props.voice.agentId) ?? null);
// The AI Layer agent that actually speaks, when one does.
const speaking = computed(() => chosen.value?.active ? chosen.value : props.voice.gatekeeper);
// The picker's cards: the default (the Gatekeeper, or none) and each AI Layer agent, with its persona name, the voice
// adapter that runs its calls and the model it speaks with.
const adapterName = (adapter: 'livekit' | 'vapi') => adapter === 'vapi' ? 'Vapi' : 'LiveKit';
const options = computed<AvatarOption[]>(() => {
  const gatekeeper = props.voice.gatekeeper && props.voice.options.find((item) => item.id === props.voice.gatekeeper!.id);
  return [
    gatekeeper
      ? { value: '', label: 'Workspace default', detail: `${gatekeeper.nickname || gatekeeper.name} answers`, initials: 'GK', image: gatekeeper.avatar, tags: [adapterName(gatekeeper.adapter), gatekeeper.model ?? 'No assistant'] }
      : { value: '', label: 'No agent yet', detail: 'AI calls are refused until one is picked', icon: 'minus' },
    ...props.voice.options.filter((item) => item.active || item.id === props.voice.agentId).map((item) => ({
      value: item.id, label: item.nickname || item.name, image: item.avatar, detail: item.active ? (item.nickname ? item.name : `Speaks as ${item.persona}`) : 'Off in the AI Layer',
      tags: [adapterName(item.adapter), item.model ?? (item.adapter === 'vapi' ? 'No assistant linked' : 'Default model')], disabled: !item.active,
    })),
  ];
});
const agentPage = (slug: string) => `/workspaces/${props.tenant}/agents/${slug}`;

async function choose(value: string) {
  busy.value = true;
  try {
    emit('changed', await api<CampaignVoice>(`/api/tenants/${props.tenant}/campaigns/${props.campaign}/voice-agent`, 'PUT', { agentId: value || null }));
    toast.success(value ? 'Voice agent saved for this campaign.' : 'This campaign no longer has a voice agent.');
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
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
    <div class="campaign-voice-pick">
      <span class="campaign-voice-label" aria-hidden="true">Voice agent</span>
      <AvatarPicker :model-value="voice.agentId ?? ''" label="Voice agent" :options="options" :disabled="busy" @change="choose" />
    </div>
    <p class="hint">
      <template v-if="speaking">
        <a class="row-link" :href="agentPage(speaking.slug)" @click.prevent="emit('navigate', agentPage(speaking.slug))">{{ speaking.name }}</a>
        speaks from its own voice profile, with this campaign’s script, knowledge and customer profile as context. Simulate it from the campaign’s header.
      </template>
      <template v-else-if="direction === 'outbound'">Pick the AI Layer agent that places this campaign’s calls: one with an outbound voice profile.</template>
      <template v-else>Pick the AI Layer agent that answers, or make one the Gatekeeper on its page.</template>
    </p>
    <p v-if="problem" class="hint warn" role="alert">{{ problem }}</p>
    <div v-if="voice.phoneTest && speaking" class="phone-test">
      <label>Call my phone
        <input v-model="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="24" placeholder="+1 555 010 2030" :disabled="!voice.trunk || dialing" @keydown.enter.prevent="callPhone">
      </label>
      <button class="ghost small" type="button" :disabled="!voice.trunk || dialing || !phone.trim()" @click="callPhone">{{ dialing ? 'Ringing…' : 'Call me' }}</button>
      <p class="hint">{{ voice.backend === 'vapi' ? 'Vapi rings your phone from this campaign’s Vapi number (or the workspace default) with the agent’s linked assistant. Admins only, ten a day. Do-not-call numbers are refused.'
        : voice.trunk ? 'Rings your phone through the workspace’s SIP outbound trunk. Admins only, ten a day. Do-not-call numbers are refused.'
        : 'Add a SIP outbound trunk in Settings → Integrations → Telephony to ring a real phone.' }}</p>
      <p v-if="dialed" class="hint" role="status">{{ dialed }}</p>
    </div>
  </div>
</template>
