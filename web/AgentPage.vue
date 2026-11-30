<script setup lang="ts">
// An AI Layer agent's profile at /workspaces/:workspace/agents/:slug. Editors change canonical settings directly
// in this view; other members see the same profile read-only. The server decides access and validates every save.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AgentSimulator from './AgentSimulator.vue';
import AgentVoice from './AgentVoice.vue';
import Icon from './Icon.vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError, type AiAgent, type AiLayerView } from './api';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { ago } from './labels';
import { render } from './markdown';

// `access` comes from the server: what this person may do with the agent. Each action's endpoint checks again.
type Activity = { id: string; kind: 'created' | 'edited' | 'voice' | 'campaign' | 'handoff' | 'call'; at: string; summary: string;
  detail: Record<string, any>; by: string | null; bySlug: string | null };
type Profile = AiLayerView & { agent: AiAgent; daily: { day: string; runs: number; tokens: number }[]; handsTo: { slug: string; name: string }[];
  access: { use: boolean; edit: boolean; delete: boolean }; activity: Activity[];
  connections: { voice: { direction: string | null; backend: string | null; gatekeeper: boolean };
    campaigns: { name: string; slug: string; direction: string; status: string }[]; handsFrom: { slug: string; name: string }[] } };
const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string]; drawer: [open: boolean]; dirty: [value: boolean] }>();

const data = ref<Profile>();
const problem = ref('');
const missing = ref(false);
const notice = ref('');
const agentDirty = ref(false);
const savingAgent = ref(false);
const saveProblem = ref('');
const voiceRevision = ref(0);
const voiceDirty = ref(false);
type AgentDraft = {
  name: string; purpose: string; instructions: string; tools: string[]; allowedRoles: string[];
  canDelegate: boolean; models: { provider: AiAgent['models'][number]['provider']; model: string }[]; active: boolean;
};
const draft = ref<AgentDraft>();
const promptInput = ref<HTMLTextAreaElement>();
const promptPreview = ref(false);
watch(() => props.slug, () => { promptPreview.value = false; });
const promptLimit = 40000;
const promptFormats = [
  { label: 'Heading', prefix: '## ', line: true },
  { label: 'Bold', prefix: '**', suffix: '**' },
  { label: 'Italic', prefix: '*', suffix: '*' },
  { label: 'Bulleted list', prefix: '- ', line: true },
  { label: 'Numbered list', prefix: '1. ', line: true },
  { label: 'Inline code', prefix: '`', suffix: '`' },
];
function formatPrompt(format: typeof promptFormats[number]) {
  const input = promptInput.value;
  if (!input || !draft.value) return;
  const { value, selectionStart, selectionEnd } = input;
  const start = format.line && selectionStart > 0 ? value.lastIndexOf('\n', selectionStart - 1) + 1 : selectionStart;
  const lineEnd = value.indexOf('\n', selectionEnd > start && value[selectionEnd - 1] === '\n' ? selectionEnd - 1 : selectionEnd);
  const end = format.line ? (lineEnd < 0 ? value.length : lineEnd) : selectionEnd;
  const selected = value.slice(start, end) || format.label;
  const replacement = format.line
    ? selected.split('\n').map(line => format.prefix + line).join('\n')
    : format.prefix + selected + format.suffix;
  if (value.length - (end - start) + replacement.length > promptLimit) return;
  input.setRangeText(replacement, start, end, 'select');
  draft.value.instructions = input.value;
  markAgentDirty();
  input.focus();
  if (!format.line || start === end) input.setSelectionRange(start + format.prefix.length, start + replacement.length - (format.suffix?.length ?? 0));
}
let controller = new AbortController();
const page = (slug = '') => `/workspaces/${props.tenant}/agents${slug ? '/' + slug : ''}`;

function draftFrom(agent: AiAgent): AgentDraft {
  return {
    name: agent.name, purpose: agent.purpose, instructions: agent.instructions ?? '', tools: [...agent.tools],
    allowedRoles: [...agent.allowedRoles], canDelegate: agent.canDelegate,
    models: agent.models.map((item) => ({ provider: item.provider, model: item.model ?? '' })), active: agent.active,
  };
}
function setDraft(agent: AiAgent) {
  draft.value = draftFrom(agent);
  agentDirty.value = false;
  saveProblem.value = '';
  emit('dirty', voiceDirty.value);
}
function markAgentDirty() {
  if (agentDirty.value) return;
  agentDirty.value = true;
  emit('dirty', true);
}

async function load(resetDraft = true) {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<Profile>(`/api/tenants/${props.tenant}/ai-agents/${props.slug}`, 'GET', {}, controller.signal);
    emit('title', data.value.agent.name);
    if (resetDraft && data.value.access.edit) setDraft(data.value.agent);
    else if (!data.value.access.edit) {
      draft.value = undefined;
      agentDirty.value = false;
      emit('dirty', voiceDirty.value);
    }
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

const providerOptions = computed<SelectOption[]>(() =>
  data.value?.providers.map((item) => ({ value: item.provider, label: item.label, detail: item.model })) ?? []);
const savedProvider = (provider: string) => data.value?.providers.find((item) => item.provider === provider);
const modelOptions = (provider: string): SelectOption[] => {
  const entry = savedProvider(provider);
  return [{ value: '', label: 'Workspace default', detail: entry?.model ?? '' }, ...(entry?.models ?? []).map((name) => ({ value: name, label: name }))];
};
const MAX_MODELS = 4;
function addModel() {
  if (!draft.value || !data.value) return;
  const currentDraft = draft.value;
  const next = data.value.providers.find((item) => !currentDraft.models.some((entry) => entry.provider === item.provider)) ?? data.value.providers[0];
  if (next) draft.value.models.push({ provider: next.provider, model: '' });
  markAgentDirty();
}
function moveModel(index: number, by: number) {
  if (!draft.value) return;
  const list = draft.value.models;
  [list[index], list[index + by]] = [list[index + by]!, list[index]!];
  markAgentDirty();
}
function dropModel(index: number) {
  draft.value?.models.splice(index, 1);
  markAgentDirty();
}
function discardAgentChanges() {
  if (!data.value || !draft.value || !window.confirm('Discard unsaved agent changes?')) return;
  setDraft(data.value.agent);
}
async function saveAgent() {
  if (!data.value || !draft.value || !agentDirty.value || savingAgent.value) return;
  if (!draft.value.tools.length && !window.confirm('This agent has no data tools, so it can only reason over the task it is given. Save anyway?')) return;
  const current = data.value.agent;
  const value = draft.value;
  savingAgent.value = true;
  saveProblem.value = '';
  notice.value = '';
  try {
    const saved = await api<AiAgent>(`/api/tenants/${props.tenant}/ai-agents/${current.id}`, 'PATCH', {
      ...value, models: value.models.map((item) => ({ provider: item.provider, model: item.model.trim() || null })), version: current.version,
    });
    data.value.agent = { ...current, ...saved };
    emit('title', saved.name);
    setDraft(saved);
    notice.value = `${saved.name} saved.`;
    voiceRevision.value++;
    await load(false);
  } catch (reason) {
    saveProblem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Your changes are still here; try again.';
  } finally { savingAgent.value = false; }
}
function closeSimulator() {
  simOpen.value = false;
  requestAnimationFrame(() => simButton.value?.focus({ preventScroll: true }));
}
async function remove() {
  const agent = data.value?.agent;
  const unsaved = agentDirty.value || voiceDirty.value;
  if (!agent || !window.confirm(unsaved
    ? `Delete ${agent.name} and discard its unsaved changes? The Command Center stops handing it tasks right away.`
    : `Delete ${agent.name}? The Command Center stops handing it tasks right away.`)) return;
  problem.value = '';
  try {
    await api(`/api/tenants/${props.tenant}/ai-agents/${agent.id}`, 'DELETE', {});
    simOpen.value = false;
    agentDirty.value = false;
    voiceDirty.value = false;
    emit('dirty', false);
    emit('navigate', page());
  } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
// Gatekeeper: the workspace's default inbound agent, set or cleared from the agent itself (admins, server checks).
const gatekeeperBusy = ref(false);
async function setGatekeeper(on: boolean) {
  if (!data.value) return;
  gatekeeperBusy.value = true; problem.value = ''; notice.value = '';
  try {
    await api(`/api/tenants/${props.tenant}/voice/settings`, 'PUT', { inboundAgentId: on ? data.value.agent.id : null });
    notice.value = on ? `${data.value.agent.name} is now the Gatekeeper.` : `${data.value.agent.name} is no longer the Gatekeeper.`;
    await load(false);
  } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
  finally { gatekeeperBusy.value = false; }
}
const takesInbound = computed(() => ['inbound', 'both'].includes(data.value?.connections.voice.direction ?? ''));
const agentTargets = computed(() => {
  const profile = data.value;
  if (!profile) return [];
  const canDelegate = profile.access.edit && draft.value ? draft.value.canDelegate : profile.agent.canDelegate;
  return canDelegate ? profile.agents.filter((agent) => agent.active && agent.id !== profile.agent.id) : [];
});

// One line on what this person can do here, from the server's access answer.
function accessLabel(access: Profile['access']) {
  const can = [access.use && 'use it in the Command Center', access.edit && 'edit it', access.delete && 'delete it'].filter(Boolean);
  return can.length ? `You can ${can.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : 'You can view it.';
}

// ---- Agent configuration and activity ----
type Tab = 'agent' | 'activity' | 'usage';
const tab = ref<Tab>('agent');
// The simulator in the header uses the saved voice profile: it reloads after a save and warns about unsaved edits.
const simOpen = ref(false);
const simButton = ref<HTMLButtonElement>();
const adapterDialog = ref<HTMLDialogElement>();
const drawerOpen = ref(false);
const adapter = ref<'chat' | 'voice'>('chat');
const chatSummary = computed(() => {
  const model = (draft.value?.models ?? data.value?.agent.models)?.[0];
  return model ? model.model || savedProvider(model.provider)?.model || model.provider : 'Command Center default';
});
const voiceSummary = computed(() => {
  const backend = data.value?.connections.voice.backend;
  if (backend === 'vapi') return ['Vapi', data.value?.agent.voice.vapiAssistantName].filter(Boolean).join(': ');
  if (backend === 'livekit') return 'LiveKit';
  return 'Workspace default';
});
function openAdapter(kind: 'chat' | 'voice') {
  adapter.value = kind;
  drawerOpen.value = true;
  if (adapterDialog.value && !adapterDialog.value.open) adapterDialog.value.showModal();
}
function closeAdapter() {
  if (adapter.value === 'voice' && voiceDirty.value && !window.confirm('Discard unsaved voice settings?')) return;
  voiceDirty.value = false;
  emit('dirty', agentDirty.value);
  adapterDialog.value?.close();
}
const tabs = computed(() => [
  { key: 'agent' as const, label: 'Assistant' },
  { key: 'activity' as const, label: 'Logs' },
  ...(data.value?.canManage ? [{ key: 'usage' as const, label: 'Traffic' }] : []),
]);
function selectTab(next: Tab) {
  if (tab.value === 'agent' && next !== 'agent' && (agentDirty.value || voiceDirty.value)) {
    if (!window.confirm('Discard unsaved agent or voice changes?')) return;
    if (agentDirty.value && data.value) setDraft(data.value.agent);
    voiceDirty.value = false;
    emit('dirty', false);
  }
  tab.value = next;
}
async function setupVoice() {
  simOpen.value = false;
  tab.value = 'agent';
  await nextTick();
  openAdapter('voice');
}
const filter = ref<'all' | 'changes' | 'handoffs' | 'calls'>('all');
const groups: Record<typeof filter.value, Activity['kind'][]> = { all: [], changes: ['created', 'edited', 'voice', 'campaign'], handoffs: ['handoff'], calls: ['call'] };
const filters = computed(() => (['all', 'changes', 'handoffs', 'calls'] as const)
  .map((key) => ({ key, label: { all: 'All', changes: 'Changes', handoffs: 'Hand-offs', calls: 'Calls' }[key],
    count: data.value?.activity.filter((item) => key === 'all' || groups[key].includes(item.kind)).length ?? 0 }))
  .filter((item) => item.key === 'all' || item.key !== 'calls' || item.count));
const shown = computed(() => data.value?.activity.filter((item) => filter.value === 'all' || groups[filter.value].includes(item.kind)) ?? []);
const icons: Record<Activity['kind'], string> = { created: 'plus', edited: 'edit', voice: 'calls', campaign: 'campaigns', handoff: 'ai', call: 'inbound' };
const fieldNames: Record<string, string> = { name: 'Name', purpose: 'Purpose', instructions: 'Instructions', tools: 'Data tools', allowedRoles: 'Who can use it',
  canDelegate: 'Hand-offs', models: 'Models', active: 'Status' };
function title(item: Activity) {
  if (item.kind === 'handoff') return item.detail.nested ? 'Handed a task by another agent' : 'Handed a task by the Command Center';
  return item.summary;
}
function badge(item: Activity): [string, string] | undefined {
  if (item.kind === 'handoff') return item.detail.status === 'done' ? ['Done', 'is-closed'] : ['Could not finish', 'lead-lost'];
  if (item.kind === 'call') return item.detail.status === 'ended' ? ['Ended', 'muted-status'] : item.detail.status === 'active' ? ['Live', 'is-open'] : ['Waiting', 'is-pending'];
  return undefined;
}
function detailLine(item: Activity) {
  const seconds = (value: number) => value < 60 ? `${value}s` : `${Math.floor(value / 60)}m ${value % 60}s`;
  if (item.kind === 'handoff') return [item.detail.model, item.detail.tokens != null && `${number(item.detail.tokens)} tokens`, item.detail.durationMs != null && seconds(Math.round(item.detail.durationMs / 1000))].filter(Boolean).join(' · ');
  if (item.kind === 'call') return [item.detail.seconds != null && seconds(item.detail.seconds), item.detail.endReason].filter(Boolean).join(' · ');
  if (item.kind === 'edited' && item.detail.version) return `Version ${item.detail.version}`;
  return '';
}
const memberUrl = (slug: string) => `/workspaces/${props.tenant}/members/${slug}`;
const campaignUrl = (slug: string) => `/workspaces/${props.tenant}/campaigns/${slug}`;
const integrationUrl = () => `/workspaces/${props.tenant}/integrations/assistant`;
const directionLabels: Record<string, string> = { inbound: 'Inbound calls', outbound: 'Outbound calls', both: 'Inbound and outbound calls' };
onMounted(load);
watch(() => props.slug, () => { tab.value = 'agent'; filter.value = 'all'; void load(); });
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="contact-profile agent-profile assistant-workspace">
    <header class="record-head">
      <div class="record-title">
        <p class="back"><a :href="page()" @click.prevent="emit('navigate', page())">← AI Layer</a></p>
        <div class="record-name">
          <div>
            <h1 v-if="data?.access.edit && draft && tab === 'agent'">
              <input form="agent-config-form" aria-label="Agent name" v-model="draft.name" required maxlength="60" autocomplete="off" :disabled="savingAgent" @input="markAgentDirty">
            </h1>
            <h1 v-else>{{ data?.agent.name ?? 'Agent' }}</h1>
            <p v-if="data" class="assistant-identity">
              <span>{{ (draft?.active ?? data.agent.active) ? 'Active' : 'Off' }}</span>
              <span v-if="data.agent.voice.vapiAssistantName">{{ data.agent.voice.vapiAssistantName }}</span>
              <span v-if="data.connections.voice.gatekeeper">Inbound Gatekeeper</span>
            </p>
          </div>
        </div>
      </div>
      <div v-if="data && !simOpen" class="actions record-tools">
        <button v-if="data.access.edit" ref="simButton" class="small sim-open" :class="agentDirty ? 'ghost' : 'primary'" type="button" :aria-pressed="simOpen" :disabled="savingAgent" @click="simOpen = !simOpen"><Icon name="ai" />Simulate</button>
        <button v-if="data.access.edit" class="ghost small" type="button" :disabled="savingAgent || !agentDirty" @click="discardAgentChanges">Discard</button>
        <button v-if="data.access.edit" class="small agent-profile-save" :class="agentDirty || savingAgent ? 'primary' : 'ghost'" type="submit" form="agent-config-form" :disabled="savingAgent || !agentDirty">{{ savingAgent ? 'Saving…' : 'Save changes' }}</button>
        <button v-if="data.access.delete" class="ghost danger-text" type="button" @click="remove">Delete</button>
      </div>
    </header>


    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page()" back-label="Back to the AI Layer" @retry="load" @navigate="(url) => emit('navigate', url)" />
    <p v-if="savingAgent" class="agent-save-status hint" role="status">Saving agent changes…</p>
    <p v-else-if="agentDirty" class="agent-save-status hint" role="status">Unsaved changes</p>
    <p v-if="saveProblem" class="alert" role="alert">{{ saveProblem }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <div v-if="data" class="record" role="region" aria-label="Agent details, activity and connections" tabindex="0">
      <section class="record-feed" aria-label="Agent configuration and activity">
        <div class="filters quality-tabs" role="tablist" aria-label="Agent sections">
          <button v-for="item in tabs" :key="item.key" type="button" role="tab" class="filter" :aria-selected="tab === item.key" :aria-pressed="tab === item.key" :disabled="savingAgent"
            @click="selectTab(item.key)">{{ item.label }}</button>
        </div>

        <component v-if="tab === 'agent'" :is="data.access.edit ? 'form' : 'div'" id="agent-config-form" class="assistant-details"
          :aria-busy="savingAgent" @submit.prevent="saveAgent" @input="markAgentDirty" @change="markAgentDirty">
          <div v-if="data.canManage" class="assistant-adapters" role="group" aria-label="Agent adapters">
            <button type="button" aria-haspopup="dialog" @click="openAdapter('chat')">
              <span><Icon name="ai" />Chat Adapter</span><strong>{{ chatSummary }}</strong>
            </button>
            <button type="button" aria-haspopup="dialog" @click="openAdapter('voice')">
              <span><Icon name="calls" />Voice Adapter</span><strong>{{ voiceSummary }}</strong>
            </button>
          </div>

          <section v-if="data.canManage" class="agent-system-prompt" aria-labelledby="agent-instructions-title">
            <div class="agent-system-prompt-head">
              <h2 id="agent-instructions-title" class="record-label">System prompt</h2>
              <span class="hint">Shared across this agent's channels</span>
            </div>
            <div v-if="data.access.edit && draft" class="prompt-toolbar" role="group" aria-label="System prompt formatting">
              <div class="prompt-formats">
                <button v-for="format in promptFormats" :key="format.label" class="ghost small" type="button"
                  :disabled="savingAgent || promptPreview" @click="formatPrompt(format)">{{ format.label }}</button>
              </div>
              <button class="ghost small" type="button" :aria-pressed="promptPreview" @click="promptPreview = !promptPreview">Preview</button>
            </div>
            <label v-if="data.access.edit && draft" v-show="!promptPreview" class="agent-instructions-field">
              <span class="sr-only">System prompt</span>
              <textarea ref="promptInput" v-model="draft.instructions" rows="14" :maxlength="promptLimit" placeholder="Behavior, rules and response guidance for this agent" :disabled="savingAgent"></textarea>
            </label>
            <div v-if="promptPreview || !data.access.edit" class="prompt-preview" aria-label="Formatted system prompt">
              <div v-if="(draft?.instructions ?? data.agent.instructions)?.trim()" class="cc-text" v-html="render(draft?.instructions ?? data.agent.instructions ?? '')"></div>
              <p v-else class="empty">No system prompt yet.</p>
            </div>
          </section>


          <div class="agent-core">
          <section aria-labelledby="agent-about">
            <h2 id="agent-about" class="record-label">Agent identity</h2>
            <dl class="record-props">
              <div><dt>Purpose</dt><dd v-if="data.access.edit && draft"><input v-model="draft.purpose" required maxlength="300" autocomplete="off" aria-label="Purpose" :disabled="savingAgent"></dd><dd v-else>{{ data.agent.purpose }}</dd></div>
              <div><dt>Status</dt><dd v-if="data.access.edit && draft"><label class="check"><input v-model="draft.active" type="checkbox" :disabled="savingAgent"> Active</label></dd><dd v-else>{{ data.agent.active ? 'Active' : 'Off' }}</dd></div>
              <div><dt>Who can use it</dt><dd v-if="data.access.edit && draft" class="agent-role-options">
                <label v-for="role in data.roles" :key="role" class="check"><input v-model="draft.allowedRoles" type="checkbox" :value="role" :disabled="savingAgent"> {{ roleLabel(role) }}</label>
                <span class="hint">None selected means every role.</span>
              </dd><dd v-else>{{ data.agent.allowedRoles.length ? data.agent.allowedRoles.map(roleLabel).join(', ') : 'Everyone' }}</dd></div>
              <div v-if="data.access.edit && draft"><dt>Hand-offs</dt><dd><label class="check"><input v-model="draft.canDelegate" type="checkbox" :disabled="savingAgent"> Can hand tasks to other agents</label></dd></div>
              <div><dt>Slug</dt><dd class="mono">{{ data.agent.slug }}</dd></div>
              <div v-if="data.canManage"><dt>Last change</dt><dd>{{ ago(data.agent.updatedAt) }} <span class="muted">· version {{ data.agent.version }}</span></dd></div>
              <div v-if="data.canManage && data.agent.usage"><dt>Last 30 days</dt><dd>{{ data.agent.usage.runs }} runs <span class="muted">· {{ number(data.agent.usage.tokens) }} tokens</span></dd></div>
            </dl>
            <p class="agent-access-line"><strong>Your access.</strong> {{ accessLabel(data.access) }}
              <span v-if="data.access.edit && !data.access.use">Your role is outside this agent’s audience.</span>
            </p>
            <p class="hint section-gap">An agent never has access of its own. It reads only what the person asking could open in the dashboard.</p>
          </section>

          <section v-if="data.canManage" aria-labelledby="agent-knowledge-title">
            <h2 id="agent-knowledge-title" class="record-label">Knowledge and memory</h2>
            <p class="related-empty"><strong>Knowledge bases</strong> are not implemented for AI Layer agents yet. This agent currently has no stored knowledge sources; dashboard data is available only through its authorized tools.</p>
            <p class="related-empty"><strong>Shared memory</strong> is not implemented yet. Conversations do not currently share persistent memory across sessions or modalities.</p>
          </section>

          </div>

          <aside class="assistant-connections" aria-label="Capabilities and connections" tabindex="0">
            <section aria-labelledby="agent-tools">
              <div class="record-label-row"><h2 id="agent-tools" class="record-label">{{ data.canManage ? 'Data tools' : 'Reads for you' }}</h2><span>{{ data.access.edit && draft ? draft.tools.length : (data.canManage ? data.agent.tools : data.agent.yourTools).length }}</span></div>
              <fieldset v-if="data.access.edit && draft" class="agent-profile-tools">
                <legend class="sr-only">Data tools</legend>
                <label v-for="tool in data.catalog" :key="tool.name" class="check" :title="tool.description"><input v-model="draft.tools" type="checkbox" :value="tool.name" :disabled="savingAgent"> {{ tool.label }}</label>
                <span class="hint">Read-only. Each person can use only tools their role and plan also allow.</span>
              </fieldset>
              <ul v-else-if="(data.canManage ? data.agent.tools : data.agent.yourTools).length" class="related-list">
                <li v-for="name in (data.canManage ? data.agent.tools : data.agent.yourTools)" :key="name">
                  <div><strong>{{ toolLabel(name) }}</strong><span v-if="data.canManage && !data.agent.yourTools.includes(name)" class="meta"><span>Not for your role</span></span></div></li>
              </ul>
              <p v-else class="related-empty">{{ data.canManage ? 'No data tools. It reasons over the task it is given.' : 'No data tools are available to you.' }}</p>
            </section>
            <section v-if="data.connections.voice.direction || data.connections.voice.gatekeeper || data.canManage" aria-labelledby="agent-voice">
              <h2 id="agent-voice" class="record-label">Voice capability</h2>
              <ul v-if="data.connections.voice.direction || data.connections.voice.gatekeeper" class="related-list">
                <li><div><strong>{{ data.connections.voice.gatekeeper ? 'Workspace Gatekeeper' : 'Voice agent' }}</strong>
                  <span class="meta"><span>{{ directionLabels[data.connections.voice.direction ?? ''] ?? 'Voice off' }}</span><span v-if="data.connections.voice.backend">{{ data.connections.voice.backend === 'livekit' ? 'LiveKit' : 'Vapi' }}</span></span></div></li>
              </ul>
              <p v-else class="related-empty">Voice is off. <button class="ghost small" type="button" @click="setupVoice">Set up voice behavior</button></p>
              <template v-if="data.canManage && (takesInbound || data.connections.voice.gatekeeper)">
                <p class="related-empty">{{ data.connections.voice.gatekeeper ? 'Answers inbound calls for campaigns without their own voice agent, and numbers routed to a queue.' : 'Make it the Gatekeeper to answer inbound calls by default, in place of any current one.' }}</p>
                <button class="ghost small" type="button" :disabled="gatekeeperBusy" @click="setGatekeeper(!data.connections.voice.gatekeeper)">
                  <Icon name="calls" />{{ data.connections.voice.gatekeeper ? 'Stop being the Gatekeeper' : 'Make Gatekeeper' }}</button>
              </template>
            </section>
            <section v-if="data.canManage" aria-labelledby="agent-campaigns">
              <div class="record-label-row"><h2 id="agent-campaigns" class="record-label">Campaigns</h2><span>{{ data.connections.campaigns.length }}</span></div>
              <ul v-if="data.connections.campaigns.length" class="related-list">
                <li v-for="item in data.connections.campaigns" :key="item.slug">
                  <div><a :href="campaignUrl(item.slug)" @click.prevent="emit('navigate', campaignUrl(item.slug))">{{ item.name }}</a>
                    <span class="meta"><span>{{ item.direction === 'inbound' ? 'Inbound' : 'Outbound' }}</span><span>{{ item.status[0]!.toUpperCase() + item.status.slice(1) }}</span></span></div></li>
              </ul>
              <p v-else class="related-empty">No campaign uses it for calls.</p>
            </section>
            <section aria-labelledby="agent-handsto">
              <div class="record-label-row"><h2 id="agent-handsto" class="record-label">Hands tasks to</h2><span>{{ agentTargets.length }}</span></div>
              <ul v-if="agentTargets.length" class="related-list">
                <li v-for="item in agentTargets" :key="item.slug"><div><a :href="page(item.slug)" @click.prevent="emit('navigate', page(item.slug))">{{ item.name }}</a></div></li>
              </ul>
              <p v-else class="related-empty">{{ (draft?.canDelegate ?? data.agent.canDelegate) ? 'No other agents yet.' : 'No one; it works alone.' }}</p>
            </section>
            <section v-if="data.connections.handsFrom.length" aria-labelledby="agent-handsfrom">
              <div class="record-label-row"><h2 id="agent-handsfrom" class="record-label">Gets tasks from</h2><span>{{ data.connections.handsFrom.length + 1 }}</span></div>
              <ul class="related-list">
                <li><div><strong>Command Center</strong></div></li>
                <li v-for="item in data.connections.handsFrom" :key="item.slug"><div><a :href="page(item.slug)" @click.prevent="emit('navigate', page(item.slug))">{{ item.name }}</a></div></li>
              </ul>
            </section>
          </aside>
        </component>
        <template v-if="tab === 'activity'">
          <div v-if="data.activity.length" class="filters agent-filters" role="group" aria-label="Show activity">
            <button v-for="item in filters" :key="item.key" type="button" class="filter" :aria-pressed="filter === item.key" @click="filter = item.key">{{ item.label }} <span>{{ item.count }}</span></button>
          </div>
          <ol v-if="shown.length" class="timeline">
            <li v-for="item in shown" :key="item.id" :class="'tl-' + item.kind">
              <span class="tl-mark" aria-hidden="true"><Icon :name="icons[item.kind]" /></span>
              <div class="tl-body">
                <div class="tl-head"><strong>{{ title(item) }}</strong>
                  <span v-if="badge(item)" class="status" :class="badge(item)![1]">{{ badge(item)![0] }}</span></div>
                <p v-if="item.kind === 'handoff' && item.summary" class="tl-text">{{ item.summary }}</p>
                <p v-if="item.kind === 'edited' && item.detail.fields?.length > 1" class="tl-detail">{{ item.detail.fields.map((key: string) => fieldNames[key] ?? key).join(', ') }}</p>
                <p v-if="detailLine(item)" class="tl-detail">{{ detailLine(item) }}</p>
                <p class="tl-meta"><time :datetime="item.at" :title="new Date(item.at).toLocaleString()">{{ ago(item.at) }}</time><template v-if="item.by"> · 
                  <a v-if="item.bySlug && data.canManage" :href="memberUrl(item.bySlug)" @click.prevent="emit('navigate', memberUrl(item.bySlug))">{{ item.by }}</a><template v-else>{{ item.by }}</template></template></p>
              </div>
              <a v-if="item.kind === 'campaign' && item.detail.campaign && data.canManage" class="view-button" :href="campaignUrl(item.detail.campaign)" aria-label="Open the campaign" data-tip="Open"
                @click.prevent="emit('navigate', campaignUrl(item.detail.campaign))"><Icon name="view" /></a>
            </li>
          </ol>
          <p v-else class="empty">{{ data.canManage ? 'Nothing yet. Changes, hand-offs and test calls show here.' : 'Nothing yet. Setup changes and the tasks it handled for you show here.' }}</p>
        </template>

        <template v-else-if="tab === 'usage'">
          <p v-if="!data.daily.length" class="empty">The Command Center hasn't handed this agent a task in the last 30 days.</p>
          <div v-else class="table-wrap"><table v-cards class="inbox" aria-label="Usage by day, last 30 days">
            <thead><tr><th scope="col">Day</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Tokens</th></tr></thead>
            <tbody><tr v-for="row in data.daily" :key="row.day"><td>{{ row.day }}</td><td class="num">{{ row.runs }}</td><td class="num">{{ number(row.tokens) }}</td></tr></tbody>
          </table></div>
        </template>
        </section>
    </div>
  </div>

  <dialog v-if="data?.canManage" ref="adapterDialog" class="agent-adapter-drawer" aria-labelledby="adapter-title" @cancel.prevent="closeAdapter" @close="drawerOpen = false">
    <header>
      <h2 id="adapter-title">{{ adapter === 'chat' ? 'Chat Adapter' : 'Voice Adapter' }}</h2>
      <button type="button" class="ghost icon-button" aria-label="Close adapter settings" autofocus @click="closeAdapter"><Icon name="close" /></button>
    </header>
    <div v-if="drawerOpen" class="agent-adapter-body">
      <template v-if="adapter === 'chat'">
          <section v-if="data.access.edit && draft" class="adapter-chat" @input="markAgentDirty">
            <div class="agent-model-route-head">
              <div>
                <h3>Model route</h3>
                <p class="hint">Choose from providers connected in workspace integrations.</p>
              </div>
              <button v-if="data.providers.length && draft.models.length < MAX_MODELS" class="ghost small" type="button" :disabled="savingAgent" @click="addModel"><Icon name="plus" />Add a model</button>
            </div>
            <ol v-if="draft.models.length" class="agent-profile-models">
              <li v-for="(item, index) in draft.models" :key="index" class="agent-model-card">
                <div class="agent-model-card-head">
                  <strong>{{ index === 0 ? 'Primary model' : `Fallback ${index}` }}</strong>
                  <span class="model-actions">
                    <button class="icon-button" type="button" :disabled="savingAgent || index === 0" aria-label="Try earlier" @click="moveModel(index, -1)"><Icon name="up" /></button>
                    <button class="icon-button" type="button" :disabled="savingAgent || index === draft.models.length - 1" aria-label="Try later" @click="moveModel(index, 1)"><Icon name="down" /></button>
                    <button class="icon-button" type="button" :disabled="savingAgent" aria-label="Remove" @click="dropModel(index)"><Icon name="close" /></button>
                  </span>
                </div>
                <div class="agent-model-fields">
                  <UiSelect v-model="item.provider" :label="`Provider ${index + 1}`" :options="providerOptions" :disabled="savingAgent" @change="item.model = ''; markAgentDirty()" />
                  <UiSelect v-if="savedProvider(item.provider)?.models" v-model="item.model" :label="`Model ${index + 1}`" :options="modelOptions(item.provider)" :disabled="savingAgent" @change="markAgentDirty" />
                  <input v-else v-model="item.model" :aria-label="`Model ${index + 1}`" maxlength="100" autocomplete="off" :placeholder="savedProvider(item.provider)?.model ?? 'Model name'" :disabled="savingAgent">
                </div>
              </li>
            </ol>
            <p v-else-if="!data.providers.length" class="agent-route-empty">
              No provider route configured. The Command Center default is active.
              <a :href="integrationUrl()" @click.prevent="emit('navigate', integrationUrl())">Connect a model in Settings, Integrations</a>.
            </p>
            <p v-else class="agent-route-empty">No model route added. The Command Center default is active.</p>
            <p v-if="draft.models.length" class="hint">Fallback models are tried in order if the primary model is unavailable.</p>
            <p v-if="saveProblem" class="alert" role="alert">{{ saveProblem }}</p>
            <button type="button" class="primary" :disabled="!agentDirty || savingAgent" @click="saveAgent">{{ savingAgent ? 'Saving…' : 'Save agent changes' }}</button>
          </section>
          <p v-else class="hint">{{ chatSummary }}</p>
      </template>
      <AgentVoice v-else :key="data.agent.id" :tenant="tenant" :agent-id="data.agent.id" :agent-name="data.agent.name"
        @saved="voiceRevision++; load(false)" @dirty="(value) => { voiceDirty = value; emit('dirty', agentDirty || value); }" @navigate="(url) => emit('navigate', url)" />
    </div>
  </dialog>

  <AgentSimulator v-if="data?.access.edit" :key="data.agent.id" :tenant="tenant" :agent-id="data.agent.id" :name="data.agent.name"
    :revision="voiceRevision" :dirty="voiceDirty || agentDirty" :open="simOpen" :action-problem="problem"
    @setup="setupVoice" @delete="remove" @close="closeSimulator" @drawer="(open) => emit('drawer', open)" />

</template>
