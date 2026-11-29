<script setup lang="ts">
// An AI Layer agent's profile at /workspaces/:workspace/agents/:slug. Everyone who may use the agent sees what it is
// for and what it reads for them; admins also see its instructions and 30 days of usage, and edit it here.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AgentEditor from './AgentEditor.vue';
import AgentVoice from './AgentVoice.vue';
import Icon from './Icon.vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError, type AiAgent, type AiLayerView } from './api';
import { ago } from './labels';

// `access` comes from the server: what this person may do with the agent. Each action's endpoint checks again.
type Profile = AiLayerView & { agent: AiAgent; daily: { day: string; runs: number; tokens: number }[]; handsTo: { slug: string; name: string }[];
  access: { use: boolean; edit: boolean; delete: boolean } };
const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string]; drawer: [open: boolean] }>();

const data = ref<Profile>();
const problem = ref('');
const missing = ref(false);
const notice = ref('');
const editing = ref(false);
let controller = new AbortController();
const page = (slug = '') => `/workspaces/${props.tenant}/agents${slug ? '/' + slug : ''}`;

async function load() {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<Profile>(`/api/tenants/${props.tenant}/ai-agents/${props.slug}`, 'GET', {}, controller.signal);
    emit('title', data.value.agent.name);
    problem.value = ''; missing.value = false;
  } catch (reason) {
    if (controller.signal.aborted) return;
    missing.value = reason instanceof ApiError && [403, 404].includes(reason.status);
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

const toolLabel = (name: string) => data.value?.catalog.find((tool) => tool.name === name)?.label ?? name;
const roleLabel = (role: string) => role[0]!.toUpperCase() + role.slice(1);
const number = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : String(value);
// The agent's models in the order they are tried; an entry whose provider is no longer set up is skipped.
function modelLabels(agent: AiAgent) {
  if (!agent.models.length) return ['Command Center default'];
  return agent.models.map((item) => {
    const saved = data.value?.providers.find((entry) => entry.provider === item.provider);
    return saved ? `${saved.label} · ${item.model ?? saved.model}` : `${item.provider} (not set up, skipped)`;
  });
}

async function saved(agent: AiAgent) {
  editing.value = false;
  notice.value = `${agent.name} saved.`;
  await load();
}
function deleted() { editing.value = false; emit('navigate', page()); }
async function remove() {
  const agent = data.value?.agent;
  if (!agent || !window.confirm(`Delete ${agent.name}? The Command Center stops handing it tasks right away.`)) return;
  try {
    await api(`/api/tenants/${props.tenant}/ai-agents/${agent.id}`, 'DELETE', {});
    emit('navigate', page());
  } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
// One line on what this person can do here, from the server's access answer.
function accessLabel(access: Profile['access']) {
  const can = [access.use && 'use it in the Command Center', access.edit && 'edit it', access.delete && 'delete it'].filter(Boolean);
  return can.length ? `You can ${can.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : 'You can view it.';
}

onMounted(load);
watch(() => props.slug, load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="page-head">
    <div>
      <p class="back"><a :href="page()" @click.prevent="emit('navigate', page())">← AI Layer</a></p>
      <h1>{{ data?.agent.name ?? 'Agent' }}</h1>
      <p v-if="data" class="subtitle">{{ data.agent.purpose }}</p>
    </div>
    <div v-if="data" class="actions">
      <button v-if="data.access.edit" class="ghost" type="button" @click="editing = true"><Icon name="edit" />Edit agent</button>
      <button v-if="data.access.delete" class="ghost danger-text" type="button" @click="remove">Delete</button>
      <span class="status" :class="data.agent.active ? 'is-closed' : 'muted-status'">{{ data.agent.active ? 'Active' : 'Off' }}</span>
    </div>
  </div>

  <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page()" back-label="Back to the AI Layer" @retry="load" @navigate="(url) => emit('navigate', url)" />
  <p v-if="notice" class="notice" role="status">{{ notice }}</p>

  <template v-if="data">
    <dl class="facts">
      <div><dt>{{ data.canManage ? 'Data tools' : 'Reads for you' }}</dt><dd>{{ (data.canManage ? data.agent.tools : data.agent.yourTools).map(toolLabel).join(', ') || 'None' }}</dd></div>
      <div v-if="data.canManage"><dt>Reads for you</dt><dd>{{ data.agent.yourTools.map(toolLabel).join(', ') || 'None' }}</dd></div>
      <div><dt>Your access</dt><dd>{{ accessLabel(data.access) }}<span v-if="data.access.edit && !data.access.use" class="muted"> Your role is not in its audience, so the Command Center won't hand it your questions.</span></dd></div>
      <div><dt>Who can use it</dt><dd>{{ data.agent.allowedRoles.length ? data.agent.allowedRoles.map(roleLabel).join(', ') : 'Everyone' }}</dd></div>
      <div v-if="data.canManage"><dt>Models</dt><dd><ol class="model-order"><li v-for="label in modelLabels(data.agent)" :key="label">{{ label }}</li></ol>
        <span v-if="data.agent.models.length > 1" class="muted">Tried in this order. The next one answers if one fails.</span></dd></div>
      <div><dt>Hands tasks to</dt><dd>
        <template v-if="data.handsTo.length"><template v-for="(item, index) in data.handsTo" :key="item.slug"><a class="row-link" :href="page(item.slug)" @click.prevent="emit('navigate', page(item.slug))">{{ item.name }}</a>{{ index < data.handsTo.length - 1 ? ', ' : '' }}</template></template>
        <template v-else>{{ data.agent.canDelegate ? 'No other agents yet' : 'No one; it works alone' }}</template></dd></div>
      <div v-if="data.canManage"><dt>Last change</dt><dd>{{ ago(data.agent.updatedAt) }} <span class="muted">· version {{ data.agent.version }}</span></dd></div>
      <div v-if="data.canManage && data.agent.usage"><dt>Last 30 days</dt><dd>{{ data.agent.usage.runs }} runs <span class="muted">· {{ number(data.agent.usage.tokens) }} tokens</span></dd></div>
    </dl>

    <template v-if="data.canManage">
      <div class="block-head section-gap"><h2>Instructions</h2><span>what the agent is told, after the platform's own rules</span></div>
      <p v-if="data.agent.instructions" class="agent-instructions">{{ data.agent.instructions }}</p>
      <p v-else class="empty">No instructions. The agent works from its purpose alone.</p>

      <AgentVoice :key="data.agent.id" :tenant="tenant" :agent-id="data.agent.id" :agent-name="data.agent.name" />

      <div class="block-head section-gap"><h2 id="agent-usage">Usage by day</h2><span>last 30 days</span></div>
      <p v-if="!data.daily.length" class="empty">The Command Center hasn't handed this agent a task in the last 30 days.</p>
      <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="agent-usage">
        <thead><tr><th scope="col">Day</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Tokens</th></tr></thead>
        <tbody><tr v-for="row in data.daily" :key="row.day"><td>{{ row.day }}</td><td class="num">{{ row.runs }}</td><td class="num">{{ number(row.tokens) }}</td></tr></tbody>
      </table></div>
    </template>
    <p class="hint section-note">An agent never has access of its own. It reads only what the person asking could open in the dashboard.</p>
  </template>

  <AgentEditor v-if="editing && data" :tenant="tenant" :view="data" :agent="data.agent"
    @close="editing = false" @saved="saved" @deleted="deleted" @drawer="(open) => emit('drawer', open)" />
</template>
