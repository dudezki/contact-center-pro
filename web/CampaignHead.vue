<script setup lang="ts">
// A campaign profile's header: what the campaign is at a glance (direction, status, queue, who answers or dials,
// manager) and, when an AI Layer agent speaks on its calls, that agent with the Simulate button, so a manager can
// try the campaign by chat or voice without scrolling to the persona section. The simulator uses the saved setup
// (AgentSimulator.vue warns about unsaved edits); the server checks who may simulate.
import { computed, ref } from 'vue';
import AgentSimulator from './AgentSimulator.vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';
import { speakingAgent, type CampaignDetail } from './api';

const props = defineProps<{ tenant: string; detail: CampaignDetail; statusLabel: string; modeLabel: string; dirty: boolean; backUrl: string }>();
const emit = defineEmits<{ navigate: [url: string]; drawer: [open: boolean] }>();

const campaign = computed(() => props.detail.campaign);
const agent = computed(() => campaign.value.agentMode !== 'human' ? speakingAgent(props.detail.voice) : null);
// Managers and admins of the campaign can simulate (as on the Setup tab).
const canSimulate = computed(() => props.detail.canEdit && !!agent.value);
const provider = computed(() => props.detail.voice.simulationProvider === 'vapi' ? 'Vapi' : 'LiveKit');
const avatarOf = (id: string) => props.detail.voice.options.find((item) => item.id === id)?.avatar ?? null;
// The agent is shown by its nickname, with its role under it.
const nicknameOf = (id: string) => props.detail.voice.options.find((item) => item.id === id)?.nickname ?? null;
const title = (agent: { id: string; name: string }) => nicknameOf(agent.id) || agent.name;
const simOpen = ref(false);
const simButton = ref<HTMLButtonElement>();
function closeSim() {
  simOpen.value = false;
  requestAnimationFrame(() => simButton.value?.focus({ preventScroll: true }));
}
</script>

<template>
  <header class="campaign-head">
    <p class="back"><a :href="backUrl" @click.prevent="emit('navigate', backUrl)">← Campaigns</a></p>
    <div class="campaign-head-main">
      <span class="campaign-head-icon" :class="'is-' + campaign.direction" aria-hidden="true"><Icon :name="campaign.direction === 'inbound' ? 'inbound' : 'outbound'" /></span>
      <div class="campaign-head-title">
        <div class="campaign-head-name"><h1>{{ campaign.name }}</h1><span class="status" :class="'camp-' + campaign.status">{{ statusLabel }}</span></div>
        <ul class="campaign-head-facts" aria-label="Campaign">
          <li>{{ campaign.direction === 'inbound' ? 'Inbound' : 'Outbound' }}</li>
          <li>{{ campaign.queue }}</li>
          <li>{{ modeLabel }}</li>
          <li>Managed by {{ campaign.manager.name }}</li>
        </ul>
      </div>
      <div v-if="canSimulate && agent" class="campaign-head-sim">
        <span class="sim-avatar-wrap"><AgentAvatar :name="title(agent)" :src="avatarOf(agent.id)" size="md" /><i class="sim-presence"></i></span>
        <div class="campaign-head-agent">
          <strong>{{ title(agent) }}</strong>
          <span>{{ nicknameOf(agent.id) ? agent.name + ' · ' : '' }}{{ campaign.direction === 'inbound' ? 'Inbound' : 'Outbound' }} calls · {{ provider }}</span>
        </div>
        <button ref="simButton" class="primary" type="button" :aria-pressed="simOpen" @click="simOpen = true"><Icon name="ai" />Simulate</button>
      </div>
    </div>
  </header>
  <AgentSimulator v-if="canSimulate && agent" :key="agent.id" :tenant="tenant" :campaign-id="campaign.id" :agent-id="agent.id" :name="title(agent)"
    :campaign-name="campaign.name" :campaign-direction="campaign.direction" :avatar="avatarOf(agent.id)" :provider="detail.voice.simulationProvider" :revision="0" :dirty="dirty"
    :open="simOpen" @close="closeSim" @drawer="(open) => emit('drawer', open)" />
</template>
