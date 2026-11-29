<script setup lang="ts">
// AI Layer: the agents the Command Center can hand tasks to (server/agents.ts, docs/13-ai-layer.md).
// Everyone sees the agents they may invoke and what each one can read for them. Admins create and edit agents,
// see their instructions and usage, and set the workspace's daily token cap. The server checks all of that.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type AiAgent, type AiLayerView } from './api';
import { ago } from './labels';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ drawer: [open: boolean] }>();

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
const providerLabel = (agent: AiAgent) => agent.provider ? view.value?.providers.find((item) => item.provider === agent.provider)?.label ?? 'Not set up' : 'Command Center default';
const number = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : String(value);
const usedShare = computed(() => view.value?.limits.usedToday == null ? 0 : Math.min(100, Math.round(view.value.limits.usedToday / view.value.limits.dailyTokenCap * 100)));

// ---- Editor ----
type Form = { id: string | null; version: number; name: string; purpose: string; instructions: string; tools: string[];
  allowedRoles: string[]; canDelegate: boolean; provider: string; active: boolean };
const form = ref<Form>();
const formProblem = ref('');
const dirty = ref(false);
watch(form, (value, previous) => { if (!!value !== !!previous) emit('drawer', !!value); });

function edit(agent?: AiAgent) {
  formProblem.value = ''; dirty.value = false;
  form.value = agent
    ? { id: agent.id, version: agent.version, name: agent.name, purpose: agent.purpose, instructions: agent.instructions ?? '', tools: [...agent.tools],
        allowedRoles: [...agent.allowedRoles], canDelegate: agent.canDelegate, provider: agent.provider ?? '', active: agent.active }
    : { id: null, version: 0, name: '', purpose: '', instructions: '', tools: [], allowedRoles: [], canDelegate: false, provider: '', active: true };
}
function close() {
  if (dirty.value && !window.confirm('Discard unsaved changes?')) return;
  form.value = undefined;
}
const providerOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Command Center default', detail: 'whatever answers in the Command Center' },
  ...(view.value?.providers ?? []).map((item) => ({ value: item.provider, label: item.label, detail: item.model })),
]);

async function save() {
  const value = form.value;
  if (!value) return;
  if (!value.tools.length && !window.confirm('This agent has no data tools, so it can only reason over the task it is given. Save anyway?')) return;
  busy.value = true; formProblem.value = '';
  const body = { name: value.name, purpose: value.purpose, instructions: value.instructions, tools: value.tools, allowedRoles: value.allowedRoles,
    canDelegate: value.canDelegate, provider: value.provider || null, active: value.active, version: value.version };
  try {
    const saved = await api<AiAgent>(value.id ? `${base}/${value.id}` : base, value.id ? 'PATCH' : 'POST', body);
    notice.value = `${saved.name} ${value.id ? 'saved' : 'created'}.`;
    dirty.value = false; form.value = undefined;
    await load();
  } catch (reason) { formProblem.value = describe(reason); } finally { busy.value = false; }
}

async function remove() {
  const value = form.value;
  if (!value?.id || !window.confirm(`Delete ${value.name}? The Command Center stops handing it tasks right away.`)) return;
  busy.value = true; formProblem.value = '';
  try {
    await api(`${base}/${value.id}`, 'DELETE', {});
    notice.value = `${value.name} deleted.`;
    dirty.value = false; form.value = undefined;
    await load();
  } catch (reason) { formProblem.value = describe(reason); } finally { busy.value = false; }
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
onBeforeUnmount(() => { controller.abort(); if (form.value) emit('drawer', false); });
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
  <p v-if="notice" class="notice" role="status">{{ notice }}</p>
  <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading agents…</span><i></i><i></i><i></i></div>

  <template v-if="view">
    <div class="block-head"><h2 id="agents-title"><Icon name="ai" class="head-icon" />Agents</h2>
      <span>{{ view.agents.filter((agent) => agent.active).length }} active</span>
      <button v-if="view.canManage" class="primary small head-action" type="button" @click="edit()"><Icon name="plus" />New agent</button></div>
    <p v-if="!view.agents.length" class="empty">{{ view.canManage ? 'No agents yet. Create one, and the Command Center can hand it tasks that fit its purpose.' : 'There are no agents you can use yet. A workspace admin can set them up.' }}</p>
    <div v-else class="table-wrap bleed"><table v-cards class="inbox ai-agents" aria-labelledby="agents-title">
      <thead><tr>
        <th scope="col">Agent</th>
        <th scope="col">{{ view.canManage ? 'Data tools' : 'Reads for you' }}</th>
        <th scope="col" class="hide-sm">Who can use it</th>
        <th v-if="view.canManage" scope="col" class="hide-sm">Model</th>
        <th v-if="view.canManage" scope="col" class="hide-sm num">Runs, 30 days</th>
        <th scope="col" class="status-col">Status</th>
        <th v-if="view.canManage" scope="col" class="view-col"><span class="sr-only">Actions</span></th>
      </tr></thead>
      <tbody><tr v-for="agent in view.agents" :key="agent.id">
        <td><span class="subject">{{ agent.name }}</span><span class="meta"><span>{{ agent.purpose }}</span></span></td>
        <td><span class="tool-list">{{ (view.canManage ? agent.tools : agent.yourTools).map(toolLabel).join(', ') || 'None' }}</span>
          <span v-if="agent.canDelegate" class="meta"><span>Can hand tasks to other agents</span></span></td>
        <td class="hide-sm">{{ agent.allowedRoles.length ? agent.allowedRoles.map(roleLabel).join(', ') : 'Everyone' }}</td>
        <td v-if="view.canManage" class="hide-sm">{{ providerLabel(agent) }}</td>
        <td v-if="view.canManage" class="hide-sm num">{{ agent.usage?.runs ?? 0 }}<span class="meta"><span>{{ number(agent.usage?.tokens ?? 0) }} tokens</span></span></td>
        <td><span v-if="agent.active" class="status is-closed">Active</span><span v-else class="status muted-status">Off</span></td>
        <td v-if="view.canManage" class="view-col"><button class="view-button" type="button" :aria-label="'Edit ' + agent.name" data-tip="Edit" @click="edit(agent)"><Icon name="edit" /></button></td>
      </tr></tbody>
    </table></div>
    <p class="hint section-note">An agent never has access of its own. It reads only what the person asking could open in the dashboard, and only through the tools it is given here.</p>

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
    </template>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="form && view" class="panel-layer">
        <QuickView :title="form.id ? form.name || 'Agent' : 'New agent'" :problem="formProblem" @close="close">
          <template #eyebrow>AI Layer agent</template>
          <form id="agent-form" class="side-form" @input="dirty = true" @change="dirty = true" @submit.prevent="save">
            <label>Name<input v-model="form.name" required maxlength="60" autocomplete="off" placeholder="Campaign analyst"></label>
            <label>Purpose<input v-model="form.purpose" required maxlength="300" autocomplete="off" placeholder="What it is for, in one sentence">
              <span class="hint">The Command Center reads this to decide when to hand the agent a task.</span></label>
            <label>Instructions<textarea v-model="form.instructions" rows="6" maxlength="8000" placeholder="How it should work and what its answers should look like"></textarea></label>
            <fieldset class="ai-fieldset">
              <legend>Data tools</legend>
              <label v-for="tool in view.catalog" :key="tool.name" class="check" :title="tool.description"><input v-model="form.tools" type="checkbox" :value="tool.name"> {{ tool.label }}</label>
              <span class="hint">Read-only. When someone asks, the agent gets only the tools that person's role and plan also allow.</span>
            </fieldset>
            <fieldset class="ai-fieldset">
              <legend>Who can use it</legend>
              <label v-for="role in view.roles" :key="role" class="check"><input v-model="form.allowedRoles" type="checkbox" :value="role"> {{ roleLabel(role) }}</label>
              <span class="hint">{{ form.allowedRoles.length ? 'Only these roles.' : 'None ticked means every role.' }}</span>
            </fieldset>
            <label>Model<UiSelect v-model="form.provider" label="Model" :options="providerOptions" @change="dirty = true" />
              <span class="hint">Providers come from Settings, Integrations, with your workspace's own keys.</span></label>
            <label class="check"><input v-model="form.canDelegate" type="checkbox"> Can hand tasks to other agents</label>
            <label class="check"><input v-model="form.active" type="checkbox"> Active</label>
            <p v-if="form.id && view.agents.find((agent) => agent.id === form!.id)" class="hint">Updated {{ ago(view.agents.find((agent) => agent.id === form!.id)!.updatedAt) }}</p>
          </form>
          <template #footer>
            <button v-if="form.id" class="ghost danger-text" type="button" :disabled="busy" @click="remove">Delete</button>
            <span class="foot-spacer"></span>
            <button class="primary" type="submit" form="agent-form" :disabled="busy">{{ form.id ? 'Save' : 'Create agent' }}</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
