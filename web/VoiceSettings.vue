<script setup lang="ts">
// Settings → Integrations → Telephony, Voice agents: which voice backend connects calls, and which AI Layer agent
// answers inbound calls by default (the Gatekeeper). Outbound agents are chosen per campaign, never here. The SIP
// outbound trunk is only for an outbound campaign's "Call my phone" test. Admins only (server/voice.ts).
import { computed, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type VoiceSettingsView } from './api';

const props = defineProps<{ tenant: string }>();
const base = `/api/tenants/${props.tenant}/voice`;
const view = ref<VoiceSettingsView>();
const form = ref({ backend: 'livekit', inboundAgentId: '', outboundTrunk: '' });
const problem = ref('');
const notice = ref('');
const busy = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

function show(next: VoiceSettingsView) {
  view.value = next;
  form.value = { backend: next.backend, inboundAgentId: next.inboundAgentId ?? '', outboundTrunk: next.outboundTrunk ?? '' };
}
async function load() {
  try { show(await api<VoiceSettingsView>(`${base}/settings`)); problem.value = ''; } catch (reason) { problem.value = describe(reason); }
}

const backendOptions = computed<SelectOption[]>(() => (view.value?.backends ?? []).map((item) => ({ value: item.key, label: item.label, detail: item.supported ? item.detail : 'Coming soon', disabled: !item.supported })));
const inboundAgents = computed(() => (view.value?.agents ?? []).filter((agent) => agent.direction === 'inbound' || agent.direction === 'both'));
const gatekeeperOptions = computed<SelectOption[]>(() => [{ value: '', label: 'None', detail: 'Campaign personas answer' },
  ...inboundAgents.value.map((agent) => ({ value: agent.id, label: agent.name, detail: agent.active ? 'AI Layer agent' : 'Off' }))]);
const gatekeeper = computed(() => view.value?.agents.find((agent) => agent.id === view.value?.inboundAgentId));
const dirty = computed(() => !!view.value && JSON.stringify(form.value) !== JSON.stringify({ backend: view.value.backend, inboundAgentId: view.value.inboundAgentId ?? '', outboundTrunk: view.value.outboundTrunk ?? '' }));
const agentPage = (slug: string) => `/workspaces/${props.tenant}/ai/${slug}`;

async function save() {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    show(await api<VoiceSettingsView>(`${base}/settings`, 'PUT', { backend: form.value.backend, inboundAgentId: form.value.inboundAgentId || null, outboundTrunk: form.value.outboundTrunk.trim() || null }));
    notice.value = 'Voice settings saved.';
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
async function createGatekeeper() {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    show(await api<VoiceSettingsView>(`${base}/gatekeeper`, 'POST'));
    notice.value = 'Inbound Agent (Gatekeeper) created. Shape its voice profile and test it on its AI Layer page.';
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
onMounted(load);
</script>

<template>
  <section class="voice-settings section-gap" aria-labelledby="voice-settings-title">
    <div class="block-head"><h2 id="voice-settings-title"><Icon name="ai" class="head-icon" />Voice agents</h2><span>who answers, and how calls connect</span></div>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <form v-if="view" class="voice-settings-form" @submit.prevent="save">
      <label>Voice backend<UiSelect v-model="form.backend" label="Voice backend" :options="backendOptions" :disabled="busy" /></label>
      <label>Inbound Agent (Gatekeeper)<UiSelect v-model="form.inboundAgentId" label="Gatekeeper" :options="gatekeeperOptions" :disabled="busy" /></label>
      <label>SIP outbound trunk <span class="muted">(optional)</span><input v-model="form.outboundTrunk" maxlength="80" placeholder="ST_abc123" :disabled="busy" spellcheck="false"></label>
      <div class="voice-settings-actions">
        <button class="primary small" type="submit" :disabled="busy || !dirty">Save</button>
        <button v-if="!view.inboundAgentId" class="ghost small" type="button" :disabled="busy" @click="createGatekeeper"><Icon name="plus" />Create Gatekeeper</button>
        <a v-else-if="gatekeeper" class="row-link" :href="agentPage(gatekeeper.slug)">Edit {{ gatekeeper.name }}</a>
      </div>
    </form>
    <ul v-if="view" class="hint voice-settings-notes">
      <li>The Gatekeeper answers inbound calls for any campaign that has not picked its own voice agent, and numbers routed to a queue.</li>
      <li>Outbound agents are picked inside each outbound campaign (Setup tab). There is no workspace-wide outbound agent.</li>
      <li v-if="!view.liveKit">LiveKit is not connected: connect it above, or set the platform's LiveKit project on the deployment.</li>
      <li v-if="!view.ready">Voice calls are not enabled on this deployment yet (VOICE_AGENT_SECRET is missing).</li>
      <li>The worker answers as <span class="mono">{{ view.agentName }}</span>. Point LiveKit phone numbers' dispatch rule at that agent.</li>
    </ul>
  </section>
</template>
