<script setup lang="ts">
// A campaign's Team tab: its manager, the teams and the individual agents whose human calls it routes to. Teams and
// agents are checkbox cards (a multi-pick of a handful of named things, so the names, members and coverage stay
// visible); an agent already in a selected team says so. The save bar sums up who will take human calls before
// saving, with Discard to go back to what is saved. New team opens the shared drawer. App.vue owns the form (it keeps
// unsaved picks across live reloads) and the requests; the server checks who may change staffing and the manager.
// People who cannot change staffing see the same sections without the checkboxes.
import { computed, watch } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect from './UiSelect.vue';
import type { CampaignDetail } from './api';

type TeamForm = { managerId: string; agentIds: string[]; teamIds: string[] };
type NewTeam = { open: boolean; name: string; memberIds: string[] };
const props = defineProps<{ detail: CampaignDetail; busy: boolean; problem: string; aiName?: string | null }>();
const form = defineModel<TeamForm>('form', { required: true });
const newTeam = defineModel<NewTeam>('newTeam', { required: true });
const emit = defineEmits<{ save: []; discard: []; createTeam: []; dirty: [value: boolean]; drawer: [open: boolean] }>();

const roles = { admin: 'Admin', manager: 'Manager' } as const;
const managerOptions = computed(() => props.detail.options.managers.map((item) => ({ value: item.id, label: item.name, avatar: item.name, detail: roles[item.role] })));
const manager = computed(() => props.detail.options.managers.find((item) => item.id === props.detail.campaign.managerId));

const teams = computed(() => props.detail.options.teams.map((team) => ({ ...team, people: team.memberIds.map((id, index) => ({ id, name: team.members[index] ?? 'Former member' })) })));
const chosenTeams = computed(() => teams.value.filter((team) => form.value.teamIds.includes(team.id)));
// Which selected team already covers an agent, for the note on its card.
const coveredBy = computed(() => {
  const map = new Map<string, string>();
  for (const team of chosenTeams.value) for (const id of team.memberIds) if (!map.has(id)) map.set(id, team.name);
  return map;
});
const agentName = (id: string) => props.detail.options.agents.find((item) => item.id === id)?.name ?? props.detail.agents.find((item) => item.id === id)?.name ?? 'Former member';
// Everyone who would take this campaign's human calls with the picks as they stand.
const crew = computed(() => {
  const map = new Map<string, string>();
  for (const team of chosenTeams.value) for (const person of team.people) map.set(person.id, person.name);
  for (const id of form.value.agentIds) map.set(id, agentName(id));
  return [...map].map(([id, name]) => ({ id, name }));
});
const crewLine = computed(() => [...chosenTeams.value.map((team) => team.name),
  ...form.value.agentIds.filter((id) => !coveredBy.value.has(id)).map(agentName)].join(' + '));

const same = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item));
const changed = computed(() => form.value.managerId !== props.detail.campaign.managerId
  || !same(form.value.teamIds, props.detail.teams) || !same(form.value.agentIds, props.detail.agents.map((item) => item.id)));
watch(changed, (value) => emit('dirty', value));
watch(() => newTeam.value.open, (open) => emit('drawer', open));

const people = (count: number) => count === 1 ? '1 person' : count + ' people';
const aiNote = computed(() => props.aiName ? ` AI agents like ${props.aiName} aren’t affected.` : ' AI agents aren’t affected.');
</script>

<template>
  <form v-if="detail.canEdit" class="crew" @submit.prevent="emit('save')">
    <section class="crew-section">
      <div class="crew-head"><h2>Campaign manager</h2><p>Owns this campaign and gets its alerts.</p></div>
      <div class="crew-manager">
        <UiSelect v-model="form.managerId" label="Campaign manager" show-detail :aria-describedby="detail.canChangeManager ? undefined : 'crew-manager-note'" :disabled="!detail.canChangeManager" :options="managerOptions" />
        <p v-if="!detail.canChangeManager" id="crew-manager-note" class="hint">Only an admin can hand a campaign to another manager.</p>
      </div>
    </section>

    <fieldset class="crew-section">
      <legend class="crew-head"><span class="crew-title"><span class="crew-h2">Teams</span><span class="crew-count">{{ form.teamIds.length }} selected</span></span>
        <span class="crew-sub">Everyone in a selected team can take this campaign’s human calls.</span></legend>
      <div class="crew-grid teams">
        <label v-for="team in teams" :key="team.id" class="pick-card" :class="{ on: form.teamIds.includes(team.id) }">
          <input v-model="form.teamIds" class="pick-input" type="checkbox" :value="team.id">
          <span class="pick-box" aria-hidden="true"><Icon name="check" /></span>
          <span class="pick-body">
            <span class="pick-name"><strong>{{ team.name }}</strong><span>{{ team.people.length ? people(team.people.length) : 'Empty' }}</span></span>
            <span v-if="team.people.length" class="pick-members">
              <span class="avatar-row" aria-hidden="true"><AgentAvatar v-for="person in team.people.slice(0, 3)" :key="person.id" :name="person.name" size="xs" /></span>
              <span class="pick-names">{{ team.people.map((person) => person.name).join(', ') }}</span>
            </span>
            <span v-else class="pick-names muted">No members yet</span>
          </span>
        </label>
        <button type="button" class="pick-card pick-new" @click="newTeam.open = true"><Icon name="plus" />New team</button>
      </div>
    </fieldset>

    <fieldset class="crew-section">
      <legend class="crew-head"><span class="crew-title"><span class="crew-h2">Individual agents</span><span class="crew-count">{{ form.agentIds.length }} selected</span></span>
        <span class="crew-sub">Add people who aren’t covered by a selected team.</span></legend>
      <div v-if="detail.options.agents.length" class="crew-grid">
        <label v-for="agent in detail.options.agents" :key="agent.id" class="pick-card agent" :class="{ on: form.agentIds.includes(agent.id) }">
          <AgentAvatar :name="agent.name" size="sm" />
          <span class="pick-person"><strong>{{ agent.name }}</strong>
            <span :class="{ covered: coveredBy.has(agent.id) }">{{ coveredBy.has(agent.id) ? 'Already in ' + coveredBy.get(agent.id) : 'Agent' }}</span></span>
          <input v-model="form.agentIds" class="pick-input" type="checkbox" :value="agent.id">
          <span class="pick-box" aria-hidden="true"><Icon name="check" /></span>
        </label>
      </div>
      <p v-else class="hint">No active agents in this workspace yet.</p>
    </fieldset>

    <p class="crew-note"><Icon name="info" />Human calls go only to the teams and agents chosen here. With nobody chosen, any available agent can take them.{{ aiNote }}</p>

    <div class="crew-bar">
      <div class="crew-sum" aria-live="polite">
        <span v-if="crew.length" class="avatar-row" aria-hidden="true"><AgentAvatar v-for="person in crew.slice(0, 4)" :key="person.id" :name="person.name" size="xs" /><span v-if="crew.length > 4" class="avatar-more">+{{ crew.length - 4 }}</span></span>
        <strong>{{ crew.length ? people(crew.length) + ' will take human calls' : 'Any available agent can take human calls' }}</strong>
        <span v-if="crewLine" class="crew-line">· {{ crewLine }}</span>
      </div>
      <button class="ghost" type="button" :disabled="busy || !changed" @click="emit('discard')">Discard</button>
      <button class="primary" :disabled="busy">Save staffing</button>
    </div>
  </form>

  <div v-else class="crew">
    <section class="crew-section">
      <div class="crew-head"><h2>Campaign manager</h2></div>
      <div class="pick-card agent static crew-manager"><AgentAvatar :name="detail.campaign.manager.name" size="sm" />
        <span class="pick-person"><strong>{{ detail.campaign.manager.name }}</strong><span>{{ manager ? roles[manager.role] : 'Manager' }}</span></span></div>
    </section>
    <section class="crew-section">
      <div class="crew-head"><h2>Teams</h2></div>
      <div v-if="chosenTeams.length" class="crew-grid teams">
        <div v-for="team in chosenTeams" :key="team.id" class="pick-card static">
          <span class="pick-body">
            <span class="pick-name"><strong>{{ team.name }}</strong><span>{{ team.people.length ? people(team.people.length) : 'Empty' }}</span></span>
            <span v-if="team.people.length" class="pick-members"><span class="avatar-row" aria-hidden="true"><AgentAvatar v-for="person in team.people.slice(0, 3)" :key="person.id" :name="person.name" size="xs" /></span>
              <span class="pick-names">{{ team.people.map((person) => person.name).join(', ') }}</span></span>
          </span>
        </div>
      </div>
      <p v-else class="hint">None</p>
    </section>
    <section class="crew-section">
      <div class="crew-head"><h2>Individual agents</h2></div>
      <div v-if="detail.agents.length" class="crew-grid">
        <div v-for="agent in detail.agents" :key="agent.id" class="pick-card agent static"><AgentAvatar :name="agent.name" size="sm" />
          <span class="pick-person"><strong>{{ agent.name }}</strong><span>Agent</span></span></div>
      </div>
      <p v-else class="hint">None</p>
    </section>
    <p class="crew-note"><Icon name="info" />Human calls go only to the teams and agents chosen here. With nobody chosen, any available agent can take them.{{ aiNote }}</p>
  </div>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="newTeam.open" class="panel-layer">
        <QuickView title="New team" :problem="problem" @close="newTeam.open = false">
          <form id="campaign-team-create-form" class="side-form create-form" @submit.prevent="emit('createTeam')">
            <label>Team name<input v-model="newTeam.name" required maxlength="60" placeholder="Billing desk"></label>
            <fieldset class="crew-drawer-pick">
              <legend>Members</legend>
              <label v-for="agent in detail.options.agents" :key="agent.id" class="pick-card agent" :class="{ on: newTeam.memberIds.includes(agent.id) }">
                <AgentAvatar :name="agent.name" size="sm" />
                <span class="pick-person"><strong>{{ agent.name }}</strong><span>Agent</span></span>
                <input v-model="newTeam.memberIds" class="pick-input" type="checkbox" :value="agent.id">
                <span class="pick-box" aria-hidden="true"><Icon name="check" /></span>
              </label>
              <p v-if="!detail.options.agents.length" class="hint">No active agents to add yet. You can create the team empty.</p>
            </fieldset>
            <p class="hint">The new team is selected for this campaign; save staffing to assign it.</p>
          </form>
          <template #footer>
            <button class="ghost" type="button" @click="newTeam.open = false">Cancel</button>
            <button class="primary" type="submit" form="campaign-team-create-form" :disabled="busy || !newTeam.name.trim()">Create team</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
