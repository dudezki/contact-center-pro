<script setup lang="ts">
// A campaign profile's header: what the campaign is at a glance (direction, status, queue, who answers or dials,
// manager) on the left; on the right, when an AI Layer agent speaks on its calls, that agent's card (with Simulate for
// people who may simulate) tucked over the stack of who else works it (web/StaffStack.vue), whose "Manage team" opens
// the Team tab. The simulator uses the saved setup (AgentSimulator.vue warns about unsaved edits); the server checks
// who may simulate.
// The status controls (Start, Pause or Resume, and Mark completed) sit on the right, before the agent card, for people
// who may edit the campaign. They match the list's "⋯" menu: App.vue makes the change, asks to type the slug before Mark completed,
// and confirms with a toast. `statusBusy` keeps them disabled while a change is on its way.
import { computed, ref } from 'vue';
import AgentSimulator from './AgentSimulator.vue';
import AgentAvatar from './AgentAvatar.vue';
import StaffStack from './StaffStack.vue';
import Icon from './Icon.vue';
import { speakingAgent, type Campaign, type CampaignDetail } from './api';
import { toggleAction } from './campaign-live';

const props = defineProps<{ tenant: string; detail: CampaignDetail; statusLabel: string; modeLabel: string; dirty: boolean; backUrl: string; statusBusy?: boolean }>();
const emit = defineEmits<{ navigate: [url: string]; drawer: [open: boolean]; team: []; status: [to: Campaign['status']] }>();

const campaign = computed(() => props.detail.campaign);
const agent = computed(() => campaign.value.agentMode !== 'human' ? speakingAgent(props.detail.voice) : null);
// Managers and admins of the campaign can simulate (as on the Setup tab).
const canSimulate = computed(() => props.detail.canEdit && !!agent.value);
const provider = computed(() => props.detail.voice.simulationProvider === 'vapi' ? 'Vapi' : 'LiveKit');
// Under the agent's name: Gatekeeper for the workspace's inbound gatekeeper, else its role name when it has a nickname.
const role = computed(() => !agent.value ? '' : campaign.value.direction === 'inbound' && agent.value.id === props.detail.voice.gatekeeper?.id ? 'Gatekeeper'
  : nicknameOf(agent.value.id) ? agent.value.name : 'AI agent');
const avatarOf = (id: string) => props.detail.voice.options.find((item) => item.id === id)?.avatar ?? null;
// The agent is shown by its nickname, with its role under it.
const nicknameOf = (id: string) => props.detail.voice.options.find((item) => item.id === id)?.nickname ?? null;
const title = (agent: { id: string; name: string }) => nicknameOf(agent.id) || agent.name;
const toggle = computed(() => props.detail.canEdit ? toggleAction(campaign.value.status) : null);
const canComplete = computed(() => props.detail.canEdit && (campaign.value.status === 'active' || campaign.value.status === 'paused'));
const simOpen = ref(false);
const simButton = ref<HTMLButtonElement>();
function closeSim() {
  simOpen.value = false;
  requestAnimationFrame(() => simButton.value?.focus({ preventScroll: true }));
}
</script>

<template>
  <header class="campaign-head">
    <p class="back"><a :href="backUrl" @click.prevent="emit('navigate', backUrl)">← {{ detail.campaign.direction === 'inbound' ? 'Inbound' : 'Outbound' }} campaigns</a></p>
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
      <div class="campaign-head-side">
        <div v-if="toggle || canComplete" class="campaign-head-controls" role="group" aria-label="Campaign status">
          <button v-if="toggle" :class="toggle.to === 'active' ? 'primary' : 'ghost'" class="small" type="button" :disabled="statusBusy"
            @click="emit('status', toggle.to)"><Icon :name="toggle.to === 'active' ? 'play' : 'pause'" />{{ toggle.label }}</button>
          <button v-if="canComplete" class="ghost small" type="button" :disabled="statusBusy" @click="emit('status', 'completed')"><Icon name="stop" />Mark completed</button>
        </div>
      <div class="campaign-head-crew">
        <div v-if="agent" class="campaign-head-sim">
          <span class="sim-avatar-wrap"><AgentAvatar :name="title(agent)" :src="avatarOf(agent.id)" size="md" /><i class="sim-presence"></i></span>
          <div class="campaign-head-agent">
            <strong>{{ title(agent) }}</strong>
            <span>{{ role }} · {{ provider }}</span>
          </div>
          <button v-if="canSimulate" ref="simButton" class="primary" type="button" :aria-pressed="simOpen" @click="simOpen = true"><Icon name="ai" />Simulate</button>
        </div>
        <StaffStack :detail="detail" :with-agent="!!agent" @team="emit('team')" />
      </div>
      </div>
    </div>
  </header>
  <AgentSimulator v-if="canSimulate && agent" :key="agent.id" :tenant="tenant" :campaign-id="campaign.id" :agent-id="agent.id" :name="title(agent)"
    :campaign-name="campaign.name" :campaign-direction="campaign.direction" :avatar="avatarOf(agent.id)" :provider="detail.voice.simulationProvider" :revision="0" :dirty="dirty"
    :open="simOpen" @close="closeSim" @drawer="(open) => emit('drawer', open)" />
</template>
