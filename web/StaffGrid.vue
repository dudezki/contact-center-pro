<script setup lang="ts">
// "Staffed by" on a campaign's Overview: the people, teams and AI agent that work it, as a small grid of cards with
// an avatar (picture or initials) each. Teams show up to three members' initials and how many people they have.
import { computed } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import { speakingAgent, type CampaignDetail } from './api';

const props = defineProps<{ detail: CampaignDetail }>();

const names = computed(() => new Map([...props.detail.options.agents, ...props.detail.agents].map((person) => [person.id, person.name])));
const teams = computed(() => props.detail.options.teams.filter((team) => props.detail.teams.includes(team.id))
  .map((team) => ({ ...team, faces: team.members.map((id) => names.value.get(id)).filter((name): name is string => !!name).slice(0, 3) })));
const ai = computed(() => {
  if (props.detail.campaign.agentMode === 'human') return null;
  const agent = speakingAgent(props.detail.voice);
  if (!agent) return null;
  const card = props.detail.voice.options.find((item) => item.id === agent.id);
  return { name: card?.nickname || agent.name, role: card?.nickname ? agent.name : 'AI agent', avatar: card?.avatar ?? null };
});
const empty = computed(() => !teams.value.length && !props.detail.agents.length && !ai.value);
</script>

<template>
  <p v-if="empty" class="staff-empty">Any available agent</p>
  <ul v-else class="staff-grid" aria-label="Staffed by">
    <li v-if="ai" class="staff-card">
      <AgentAvatar :name="ai.name" :src="ai.avatar" size="sm" />
      <span class="staff-text"><strong>{{ ai.name }}</strong><span>{{ ai.role }} · AI</span></span>
    </li>
    <li v-for="team in teams" :key="team.id" class="staff-card">
      <span v-if="team.faces.length" class="staff-faces" aria-hidden="true"><AgentAvatar v-for="(face, index) in team.faces" :key="index" :name="face" size="sm" /></span>
      <AgentAvatar v-else :name="team.name" size="sm" />
      <span class="staff-text"><strong>{{ team.name }}</strong><span>Team · {{ team.members.length }} {{ team.members.length === 1 ? 'person' : 'people' }}</span></span>
    </li>
    <li v-for="person in detail.agents" :key="person.id" class="staff-card">
      <AgentAvatar :name="person.name" size="sm" />
      <span class="staff-text"><strong>{{ person.name }}</strong><span>Agent</span></span>
    </li>
  </ul>
</template>
