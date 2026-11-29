<script setup lang="ts">
// AI Layer → Voice agents (admins): which agent answers inbound calls by default, the Inbound Agent (Gatekeeper).
// The agents themselves, their voice profiles and simulators live on their own pages. How calls connect (LiveKit,
// trunks, your own worker) is Settings → Integrations → Telephony. Outbound agents are picked per campaign.
import { computed, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type VoiceSettingsView } from './api';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ navigate: [url: string]; changed: [] }>();
const base = `/api/tenants/${props.tenant}/voice`;
const view = ref<VoiceSettingsView>();
const choice = ref('');
const problem = ref('');
const notice = ref('');
const busy = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

function show(next: VoiceSettingsView) { view.value = next; choice.value = next.inboundAgentId ?? ''; }
async function load() {
  try { show(await api<VoiceSettingsView>(`${base}/settings`)); problem.value = ''; } catch (reason) { problem.value = describe(reason); }
}
const options = computed<SelectOption[]>(() => [{ value: '', label: 'None', detail: 'Campaign personas answer' },
  ...(view.value?.agents ?? []).filter((agent) => agent.direction === 'inbound' || agent.direction === 'both')
    .map((agent) => ({ value: agent.id, label: agent.name, detail: agent.active ? 'Answers inbound calls' : 'Off' }))]);
const gatekeeper = computed(() => view.value?.agents.find((agent) => agent.id === view.value?.inboundAgentId));
const voiceAgents = computed(() => (view.value?.agents ?? []).filter((agent) => agent.direction));
const page = (slug: string) => `/workspaces/${props.tenant}/agents/${slug}`;
const telephonyPage = computed(() => `/workspaces/${props.tenant}/integrations/telephony`);
const directionLabel = (value: string | null) => ({ inbound: 'Inbound', outbound: 'Outbound, in campaigns', both: 'Inbound and outbound' } as Record<string, string>)[value ?? ''] ?? '';

async function run(action: () => Promise<VoiceSettingsView>, done: string) {
  busy.value = true; problem.value = ''; notice.value = '';
  try { show(await action()); notice.value = done; emit('changed'); } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
const save = () => run(() => api<VoiceSettingsView>(`${base}/settings`, 'PUT', { inboundAgentId: choice.value || null }), 'Gatekeeper saved.');
const create = () => run(() => api<VoiceSettingsView>(`${base}/gatekeeper`, 'POST'), 'Inbound Agent (Gatekeeper) created. Open it to shape its voice profile and talk to it in the simulator.');
onMounted(load);
</script>

<template>
  <section class="voice-settings section-gap" aria-labelledby="voice-agents-title">
    <div class="block-head"><h2 id="voice-agents-title"><Icon name="calls" class="head-icon" />Voice agents</h2><span>agents that take phone calls</span></div>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <form v-if="view" class="voice-settings-form" @submit.prevent="save">
      <label>Inbound Agent (Gatekeeper)<UiSelect v-model="choice" label="Gatekeeper" :options="options" :disabled="busy" /></label>
      <div class="voice-settings-actions">
        <button class="primary small" type="submit" :disabled="busy || choice === (view.inboundAgentId ?? '')">Save</button>
        <button v-if="!view.inboundAgentId" class="ghost small" type="button" :disabled="busy" @click="create"><Icon name="plus" />Create Gatekeeper</button>
        <a v-else-if="gatekeeper" class="row-link" :href="page(gatekeeper.slug)" @click.prevent="emit('navigate', page(gatekeeper.slug))">Open {{ gatekeeper.name }}</a>
      </div>
    </form>
    <p v-if="view && voiceAgents.length" class="hint">Taking calls:
      <template v-for="(agent, index) in voiceAgents" :key="agent.id"><a class="row-link" :href="page(agent.slug)" @click.prevent="emit('navigate', page(agent.slug))">{{ agent.name }}</a>
        <span class="muted"> ({{ directionLabel(agent.direction) }})</span>{{ index < voiceAgents.length - 1 ? ', ' : '.' }}</template></p>
    <ul v-if="view" class="hint voice-settings-notes">
      <li>The Gatekeeper answers inbound calls for any campaign that has not picked its own voice agent, and numbers routed to a queue.</li>
      <li>Outbound agents are picked inside each outbound campaign (Setup tab). There is no workspace-wide outbound agent.</li>
      <li>Give any agent a voice on its page, under Voice, and talk to it in the simulator there.</li>
      <li>How calls connect (LiveKit, SIP trunk, your own LiveKit worker) is set up in <a class="row-link" :href="telephonyPage" @click.prevent="emit('navigate', telephonyPage)">Settings → Integrations → Telephony</a>.</li>
    </ul>
  </section>
</template>
