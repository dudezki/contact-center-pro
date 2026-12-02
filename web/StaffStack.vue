<script setup lang="ts">
// Who works a campaign, in its header (web/CampaignHead.vue): its teams and agents as a pill of overlapping circles,
// three at most, then a "+N" circle for the rest. When the header already shows the AI agent's card, the stack
// tucks under it (withAgent) and leaves that agent out of the circles; otherwise the agent leads the stack. The pill is
// one button; it opens everyone (the AI agent first) on the shared popover surface with a link to the Team tab, where
// staffing is changed (the server checks who may change it). Escape or a click outside closes the popover and focus
// returns to the stack.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';
import { speakingAgent, type CampaignDetail } from './api';

const props = defineProps<{ detail: CampaignDetail; withAgent?: boolean }>();
const emit = defineEmits<{ team: [] }>();
const most = 3;

type Entry = { key: string; kind: 'ai' | 'team' | 'person'; name: string; note: string; avatar: string | null };
const entries = computed<Entry[]>(() => {
  const list: Entry[] = [];
  const { campaign, voice } = props.detail;
  if (campaign.agentMode !== 'human') {
    const agent = speakingAgent(voice);
    const card = agent && voice.options.find((item) => item.id === agent.id);
    const gatekeeper = !!agent && campaign.direction === 'inbound' && agent.id === voice.gatekeeper?.id;
    if (agent) list.push({ key: 'ai-' + agent.id, kind: 'ai', name: card?.nickname || agent.name, avatar: card?.avatar ?? null,
      note: card?.nickname ? agent.name : gatekeeper ? 'Gatekeeper' : 'AI agent' });
  }
  for (const team of props.detail.options.teams.filter((item) => props.detail.teams.includes(item.id))) {
    list.push({ key: 'team-' + team.id, kind: 'team', name: team.name, note: `Team · ${team.members.length ? team.members.length + (team.members.length === 1 ? ' person' : ' people') : 'no members yet'}`, avatar: null });
  }
  for (const person of props.detail.agents) list.push({ key: 'person-' + person.id, kind: 'person', name: person.name, note: 'Agent', avatar: null });
  return list;
});
const circles = computed(() => props.withAgent ? entries.value.filter((item) => item.kind !== 'ai') : entries.value);
const visible = computed(() => circles.value.slice(0, most));
const more = computed(() => circles.value.length - visible.value.length);
const summary = computed(() => {
  const names = entries.value.map((item) => item.name);
  return 'Staffed by ' + (names.length > 3 ? names.slice(0, 3).join(', ') + ` and ${names.length - 3} more` : names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]);
});

const open = ref(false);
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const pop = ref<HTMLElement>();
async function show() {
  open.value = true;
  await nextTick();
  pop.value?.focus({ preventScroll: true });
}
function close(refocus = false) {
  open.value = false;
  if (refocus) trigger.value?.focus({ preventScroll: true });
}
function toTeam() {
  close();
  emit('team');
}
const outside = (event: PointerEvent) => { if (!root.value?.contains(event.target as Node)) close(); };
watch(open, (now) => {
  if (now) document.addEventListener('pointerdown', outside, true);
  else document.removeEventListener('pointerdown', outside, true);
});
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside, true));
</script>

<template>
  <div ref="root" class="staff-stack" :class="{ 'with-agent': withAgent }">
    <button v-if="circles.length" ref="trigger" type="button" class="staff-stack-trigger" :aria-label="summary + '. Show everyone'" aria-haspopup="dialog"
      :aria-expanded="open" aria-controls="staff-stack-pop" @click="open ? close() : show()">
      <span v-for="item in visible" :key="item.key" class="staff-dot" :data-tip="item.name"><AgentAvatar :name="item.name" :src="item.avatar" size="sm" /></span>
      <span v-if="more" class="staff-dot staff-more" :data-tip="`${more} more`" aria-hidden="true">+{{ more }}</span>
    </button>
    <button v-else-if="detail.canEdit" type="button" class="staff-stack-trigger staff-stack-empty" @click="emit('team')"><span class="staff-dot staff-more" aria-hidden="true"><Icon name="plus" /></span>Any available agent · Assign people</button>
    <span v-else class="staff-stack-trigger staff-stack-empty">Any available agent</span>

    <div v-if="open" id="staff-stack-pop" ref="pop" class="staff-pop" role="dialog" :aria-label="'Staffed by, ' + entries.length" tabindex="-1" @keydown.esc.stop.prevent="close(true)">
      <p class="staff-pop-title">Staffed by · {{ entries.length }}</p>
      <ul class="staff-pop-list">
        <li v-for="item in entries" :key="item.key">
          <AgentAvatar :name="item.name" :src="item.avatar" size="sm" />
          <span class="staff-pop-text"><strong>{{ item.name }}</strong><span>{{ item.note }}</span></span>
        </li>
      </ul>
      <button type="button" class="staff-pop-action" @click="toTeam">{{ detail.canEdit ? 'Manage team' : 'Open the Team tab' }}<Icon name="arrow" /></button>
    </div>
  </div>
</template>
