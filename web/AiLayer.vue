<script setup lang="ts">
// AI Layer: the agents the Command Center can hand tasks to (server/agents.ts, docs/13-ai-layer.md).
// Everyone sees the agents they may invoke and what each one can read for them. Admins create and edit agents,
// see their instructions and usage, and set the workspace's daily token cap. The server checks all of that.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';
import AgentEditor from './AgentEditor.vue';
import { api, ApiError, type AiAgent, type AiLayerView, type VoiceSettingsView } from './api';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ drawer: [open: boolean]; navigate: [url: string] }>();

const base = `/api/tenants/${props.tenant}/ai-agents`;
const view = ref<AiLayerView>();
const problem = ref('');
const notice = ref('');
const busy = ref(false);
const controller = new AbortController();
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function load() {
  problem.value = '';
  try { view.value = await api<AiLayerView>(base, 'GET', {}, controller.signal); }
  catch (reason) { if (!controller.signal.aborted) problem.value = describe(reason); }
}

const toolLabel = (name: string) => view.value?.catalog.find((tool) => tool.name === name)?.label ?? name;
const roleLabel = (role: string) => role === 'quality' ? 'Quality' : role[0]!.toUpperCase() + role.slice(1);
const providerName = (key: string) => view.value?.providers.find((item) => item.provider === key)?.label ?? key;
// The first model in the agent's list, and how many more stand by behind it.
function modelLabel(agent: AiAgent) {
  const [first, ...rest] = agent.models;
  if (!first) return 'Command Center default';
  return providerName(first.provider) + (first.model ? ` · ${first.model}` : '') + (rest.length ? ` (+${rest.length} fallback)` : '');
}
const usageLabel = (provider: string, model: string) => provider ? `${providerName(provider)} · ${model}` : 'Before per-model tracking';
const number = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : String(value);
const usedShare = computed(() => view.value?.limits.usedToday == null ? 0 : Math.min(100, Math.round(view.value.limits.usedToday / view.value.limits.dailyTokenCap * 100)));

// ---- Controls: the magnifier opens the agent's profile page, the pencil (admins) the editor drawer ----
const editing = ref<{ agent: AiAgent | null }>();
const edit = (agent?: AiAgent) => { editing.value = { agent: agent ?? null }; };
const profileUrl = (agent: AiAgent) => `/workspaces/${props.tenant}/agents/${agent.slug}`;
async function saved(agent: AiAgent) {
  notice.value = `${agent.name} ${editing.value?.agent ? 'saved' : 'created'}.`;
  editing.value = undefined;
  await load();
}
async function deleted(name: string) {
  notice.value = `${name} deleted.`;
  editing.value = undefined;
  await load();
}

// ---- Voice: agents that take phone calls are ordinary rows; the Gatekeeper is one of them ----
const voiceLabel = (agent: AiAgent) => agent.voice.gatekeeper ? 'Gatekeeper'
  : ({ inbound: 'Takes calls', outbound: 'Makes calls', both: 'Takes and makes calls' } as Record<string, string>)[agent.voice.direction ?? ''] ?? '';
const voiceTip = (agent: AiAgent) => agent.voice.gatekeeper ? 'Answers inbound calls by default' : 'Voice agent';
// One click: an agent with the standard inbound voice profile, set as the workspace's default inbound agent.
async function newGatekeeper() {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    const result = await api<VoiceSettingsView & { created: { slug: string } }>(`/api/tenants/${props.tenant}/voice/gatekeeper`, 'POST');
    emit('navigate', `/workspaces/${props.tenant}/agents/${result.created.slug}`);
  } catch (reason) { problem.value = describe(reason); busy.value = false; }
}

// ---- Daily token cap ----
const cap = ref(0);
watch(view, (value) => { if (value) cap.value = value.limits.dailyTokenCap; });
async function saveCap() {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    await api(`${base}/settings`, 'PUT', { dailyTokenCap: cap.value });
    notice.value = 'Daily token cap saved.';
    await load();
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
  <p v-if="notice" class="notice" role="status">{{ notice }}</p>
  <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading agents…</span><i></i><i></i><i></i></div>

  <template v-if="view">
    <div class="block-head"><h2 id="agents-title"><Icon name="ai" class="head-icon" />Agents</h2>
      <span>{{ view.agents.filter((agent) => agent.active).length }} active</span>
      <span v-if="view.canManage" class="head-action">
        <button v-if="!view.hasGatekeeper" class="ghost small" type="button" :disabled="busy" data-tip="An agent that answers inbound calls by default" @click="newGatekeeper"><Icon name="calls" />New Gatekeeper</button>
        <button class="primary small" type="button" @click="edit()"><Icon name="plus" />New agent</button></span></div>
    <p v-if="!view.agents.length" class="empty">{{ view.canManage ? 'No agents yet. Create one, and the Command Center can hand it tasks that fit its purpose.' : 'There are no agents you can use yet. A workspace admin can set them up.' }}</p>
    <div v-else class="table-wrap bleed"><table v-cards class="inbox ai-agents" aria-labelledby="agents-title">
      <thead><tr>
        <th scope="col">Agent</th>
        <th scope="col">{{ view.canManage ? 'Data tools' : 'Reads for you' }}</th>
        <th scope="col" class="hide-sm">Who can use it</th>
        <th v-if="view.canManage" scope="col" class="hide-sm">Model</th>
        <th v-if="view.canManage" scope="col" class="hide-sm num">Runs, 30 days</th>
        <th scope="col" class="status-col">Status</th>
        <th scope="col" class="view-col"><span class="sr-only">Actions</span></th>
      </tr></thead>
      <tbody><tr v-for="agent in view.agents" :key="agent.id">
        <td><div class="agent-cell"><AgentAvatar :name="agent.nickname || agent.name" :src="agent.avatar" size="md" />
          <div class="agent-cell-text"><a class="subject row-link" :href="profileUrl(agent)" @click.prevent="emit('navigate', profileUrl(agent))">{{ agent.nickname || agent.name }}</a>
          <span v-if="agent.nickname" class="agent-role">{{ agent.name }}</span>
          <span v-if="voiceLabel(agent)" class="voice-chip" :class="{ gatekeeper: agent.voice.gatekeeper }" :data-tip="voiceTip(agent)"><Icon name="calls" />{{ voiceLabel(agent) }}</span>
          <span v-if="agent.voice.vapiAssistantName" class="meta"><span>Linked Vapi assistant · {{ agent.voice.vapiAssistantName }}</span></span>
          <span class="meta"><span>{{ agent.purpose }}</span></span></div></div></td>
        <td><span class="tool-list">{{ (view.canManage ? agent.tools : agent.yourTools).map(toolLabel).join(', ') || 'None' }}</span>
          <span v-if="agent.canDelegate" class="meta"><span>Can hand tasks to other agents</span></span></td>
        <td class="hide-sm">{{ agent.allowedRoles.length ? agent.allowedRoles.map(roleLabel).join(', ') : 'Everyone' }}</td>
        <td v-if="view.canManage" class="hide-sm">{{ modelLabel(agent) }}</td>
        <td v-if="view.canManage" class="hide-sm num">{{ agent.usage?.runs ?? 0 }}<span class="meta"><span>{{ number(agent.usage?.tokens ?? 0) }} tokens</span></span></td>
        <td><span v-if="agent.active" class="status is-closed">Active</span><span v-else class="status muted-status">Off</span></td>
        <td class="view-col"><span class="view-actions">
          <a class="view-button" :href="profileUrl(agent)" :aria-label="'Open ' + agent.name" data-tip="Open profile" @click.prevent="emit('navigate', profileUrl(agent))"><Icon name="view" /></a>
          <button v-if="view.canManage" class="view-button" type="button" :aria-label="'Edit ' + agent.name" data-tip="Edit" @click="edit(agent)"><Icon name="edit" /></button>
        </span></td>
      </tr></tbody>
    </table></div>
    <p class="hint section-note">An agent never has access of its own. It reads only what the person asking could open in the dashboard, and only through the tools it is given here.
      <template v-if="view.canManage">Give an agent a voice on its page; the Gatekeeper answers inbound calls by default.</template></p>

    <template v-if="view.canManage && view.limits.usedToday !== null">
      <div class="block-head section-gap"><h2 id="usage-title"><Icon name="analytics" class="head-icon" />Usage today</h2><span>Command Center and agents, all providers</span></div>
      <form class="ai-cap" aria-labelledby="usage-title" @submit.prevent="saveCap">
        <div class="ai-meter" role="meter" :aria-valuenow="usedShare" aria-valuemin="0" aria-valuemax="100" :aria-label="`${usedShare}% of today's token cap used`">
          <span :style="{ width: usedShare + '%' }" :class="{ warn: usedShare >= 90 }"></span></div>
        <p><strong>{{ number(view.limits.usedToday) }}</strong> of {{ number(view.limits.dailyTokenCap) }} tokens
          <span class="muted">· Command Center: {{ view.command?.runs ?? 0 }} {{ view.command?.runs === 1 ? 'question' : 'questions' }} in 30 days</span></p>
        <div class="ai-cap-edit"><label>Daily token cap<input v-model.number="cap" type="number" min="10000" max="100000000" step="10000" required></label>
          <button class="ghost small" type="submit" :disabled="busy || cap === view.limits.dailyTokenCap">Save</button></div>
        <p class="hint">At 90% the Command Center stops handing tasks to agents. At the cap it answers in basic mode until tomorrow.</p>
      </form>

      <template v-if="view.usage">
        <div class="block-head section-gap"><h2 id="usage-models">By model</h2><span>last 30 days, Command Center and agents</span></div>
        <p v-if="!view.usage.byModel.length" class="empty">No usage in the last 30 days.</p>
        <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="usage-models">
          <thead><tr><th scope="col">Provider and model</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Input tokens</th><th scope="col" class="num">Output tokens</th></tr></thead>
          <tbody><tr v-for="row in view.usage.byModel" :key="row.provider + row.model">
            <td>{{ usageLabel(row.provider, row.model) }}</td><td class="num">{{ row.runs }}</td><td class="num">{{ number(row.input) }}</td><td class="num">{{ number(row.output) }}</td></tr></tbody>
        </table></div>

        <div class="block-head section-gap"><h2 id="usage-people">By person</h2><span>last 30 days</span></div>
        <p v-if="!view.usage.byPerson.length" class="empty">No one has asked the Command Center anything in the last 30 days.</p>
        <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="usage-people">
          <thead><tr><th scope="col">Person</th><th scope="col" class="num">Questions</th><th scope="col" class="num">Tokens</th></tr></thead>
          <tbody><tr v-for="row in view.usage.byPerson" :key="row.id">
            <td>{{ row.name ?? (row.id.startsWith('00000000') ? 'Before per-person tracking' : 'Former member') }}</td><td class="num">{{ row.questions }}</td><td class="num">{{ number(row.tokens) }}</td></tr></tbody>
        </table></div>
      </template>
    </template>
  </template>

  <AgentEditor v-if="editing && view" :tenant="tenant" :view="view" :agent="editing.agent"
    @close="editing = undefined" @saved="saved" @deleted="deleted" @drawer="(open) => emit('drawer', open)" />
</template>
