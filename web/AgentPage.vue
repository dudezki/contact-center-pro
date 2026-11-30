<script setup lang="ts">
// An AI Layer agent's profile at /workspaces/:workspace/agents/:slug, laid out like a contact record: basic details on
// the left, the activity log in the middle (with tabs for instructions, voice and simulator, and usage), and
// connections and tools on the right. Everyone who may use the agent sees what it is for, what it reads for them and
// their own hand-offs; admins see everything and get the edit and delete controls. The server decides all of that.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AgentEditor from './AgentEditor.vue';
import AgentSimulator from './AgentSimulator.vue';
import AgentVoice from './AgentVoice.vue';
import Icon from './Icon.vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError, type AiAgent, type AiLayerView } from './api';
import { ago } from './labels';

// `access` comes from the server: what this person may do with the agent. Each action's endpoint checks again.
type Activity = { id: string; kind: 'created' | 'edited' | 'voice' | 'campaign' | 'handoff' | 'call'; at: string; summary: string;
  detail: Record<string, any>; by: string | null; bySlug: string | null };
type Profile = AiLayerView & { agent: AiAgent; daily: { day: string; runs: number; tokens: number }[]; handsTo: { slug: string; name: string }[];
  access: { use: boolean; edit: boolean; delete: boolean }; activity: Activity[];
  connections: { voice: { direction: string | null; backend: string | null; gatekeeper: boolean };
    campaigns: { name: string; slug: string; direction: string; status: string }[]; handsFrom: { slug: string; name: string }[] } };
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
// Gatekeeper: the workspace's default inbound agent, set or cleared from the agent itself (admins, server checks).
const gatekeeperBusy = ref(false);
async function setGatekeeper(on: boolean) {
  if (!data.value) return;
  gatekeeperBusy.value = true; problem.value = ''; notice.value = '';
  try {
    await api(`/api/tenants/${props.tenant}/voice/settings`, 'PUT', { inboundAgentId: on ? data.value.agent.id : null });
    notice.value = on ? `${data.value.agent.name} is now the Gatekeeper.` : `${data.value.agent.name} is no longer the Gatekeeper.`;
    await load();
  } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
  finally { gatekeeperBusy.value = false; }
}
const takesInbound = computed(() => ['inbound', 'both'].includes(data.value?.connections.voice.direction ?? ''));

// One line on what this person can do here, from the server's access answer.
function accessLabel(access: Profile['access']) {
  const can = [access.use && 'use it in the Command Center', access.edit && 'edit it', access.delete && 'delete it'].filter(Boolean);
  return can.length ? `You can ${can.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : 'You can view it.';
}

// ---- Center column: the activity log and, for admins, the agent's setup in tabs ----
type Tab = 'activity' | 'instructions' | 'voice' | 'usage';
const tab = ref<Tab>('activity');
// The simulator in the header uses the saved voice profile: it reloads after a save and warns about unsaved edits.
const voiceRevision = ref(0);
const voiceDirty = ref(false);
const simOpen = ref(false);
// Leaving the Voice tab drops its unsaved edits, so the simulator no longer needs to warn about them.
watch(tab, (value) => { if (value !== 'voice') voiceDirty.value = false; });
const tabs = computed(() => [
  { key: 'activity' as const, label: 'Activity', count: data.value?.activity.length },
  ...(data.value?.canManage ? [{ key: 'instructions' as const, label: 'Instructions' }, { key: 'voice' as const, label: 'Voice' },
    { key: 'usage' as const, label: 'Usage', count: data.value.daily.length }] : []),
]);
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
const directionLabels: Record<string, string> = { inbound: 'Inbound calls', outbound: 'Outbound calls', both: 'Inbound and outbound calls' };
const initials = computed(() => (data.value?.agent.name ?? '').split(/\s+/).filter((word) => /^[A-Za-z0-9]/.test(word)).slice(0, 2).map((word) => word[0]!.toUpperCase()).join(''));

onMounted(load);
watch(() => props.slug, () => { tab.value = 'activity'; filter.value = 'all'; void load(); });
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="contact-profile agent-profile">
    <header class="record-head">
      <div class="record-title">
        <p class="back"><a :href="page()" @click.prevent="emit('navigate', page())">← AI Layer</a></p>
        <div class="record-name">
          <span v-if="data" class="record-avatar agent-avatar-ai" aria-hidden="true"><Icon name="ai" /></span>
          <div>
            <h1>{{ data?.agent.name ?? 'Agent' }}</h1>
            <p v-if="data" class="subtitle">{{ data.agent.purpose }}</p>
          </div>
        </div>
      </div>
      <div v-if="data" class="record-compose record-access">
        <button v-if="data.access.edit" class="ghost small sim-open" type="button" :aria-pressed="simOpen" @click="simOpen = true"><Icon name="ai" />Simulate</button>
        <p class="access-line"><strong>Your access.</strong> {{ accessLabel(data.access) }}
          <span v-if="data.access.edit && !data.access.use" class="muted">Your role is not in its audience, so the Command Center won't hand it your questions.</span></p>
      </div>
      <div v-if="data" class="actions record-tools">
        <button v-if="data.access.edit" class="ghost" type="button" @click="editing = true"><Icon name="edit" />Edit agent</button>
        <button v-if="data.access.delete" class="ghost danger-text" type="button" @click="remove">Delete</button>
        <span class="status" :class="data.agent.active ? 'is-closed' : 'muted-status'">{{ data.agent.active ? 'Active' : 'Off' }}</span>
      </div>
    </header>
    <AgentSimulator v-if="data?.access.edit && simOpen" :key="data.agent.id" :tenant="tenant" :agent-id="data.agent.id" :name="data.agent.name" :revision="voiceRevision" :dirty="voiceDirty"
      @setup="tab = 'voice'" @close="simOpen = false" />

    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page()" back-label="Back to the AI Layer" @retry="load" @navigate="(url) => emit('navigate', url)" />
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <div v-if="data" class="record" role="region" aria-label="Agent details, activity and connections" tabindex="0">
      <section class="record-about" aria-labelledby="agent-about" tabindex="0">
        <h2 id="agent-about" class="record-label">About</h2>
        <dl class="record-props">
          <div><dt>Status</dt><dd>{{ data.agent.active ? 'Active' : 'Off' }}</dd></div>
          <div><dt>Who can use it</dt><dd>{{ data.agent.allowedRoles.length ? data.agent.allowedRoles.map(roleLabel).join(', ') : 'Everyone' }}</dd></div>
          <div v-if="data.canManage"><dt>Models</dt><dd><ol class="model-order"><li v-for="label in modelLabels(data.agent)" :key="label">{{ label }}</li></ol>
            <span v-if="data.agent.models.length > 1" class="muted small-note">Tried in order. The next answers if one fails.</span></dd></div>
          <div v-if="data.connections.voice.direction"><dt>Voice</dt><dd>{{ directionLabels[data.connections.voice.direction] }}</dd></div>
          <div><dt>Slug</dt><dd class="mono">{{ data.agent.slug }}</dd></div>
          <div v-if="data.canManage"><dt>Last change</dt><dd>{{ ago(data.agent.updatedAt) }} <span class="muted">· version {{ data.agent.version }}</span></dd></div>
          <div v-if="data.canManage && data.agent.usage"><dt>Last 30 days</dt><dd>{{ data.agent.usage.runs }} runs <span class="muted">· {{ number(data.agent.usage.tokens) }} tokens</span></dd></div>
        </dl>
        <p class="hint section-gap">An agent never has access of its own. It reads only what the person asking could open in the dashboard.</p>
      </section>

      <section class="record-feed" aria-label="Agent activity and setup">
        <div class="filters quality-tabs" role="tablist" aria-label="Agent sections">
          <button v-for="item in tabs" :key="item.key" type="button" role="tab" class="filter" :aria-selected="tab === item.key" :aria-pressed="tab === item.key"
            @click="tab = item.key">{{ item.label }}<span v-if="item.count != null"> {{ item.count }}</span></button>
        </div>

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

        <template v-else-if="tab === 'instructions'">
          <p v-if="data.agent.instructions" class="agent-instructions">{{ data.agent.instructions }}</p>
          <p v-else class="empty">No instructions. The agent works from its purpose alone.</p>
          <p class="hint">What the agent is told, after the platform's own rules. Change it with Edit agent.</p>
        </template>

        <AgentVoice v-else-if="tab === 'voice'" :key="data.agent.id" :tenant="tenant" :agent-id="data.agent.id" :agent-name="data.agent.name"
          @saved="voiceRevision++" @dirty="(value) => voiceDirty = value" @navigate="(url) => emit('navigate', url)" />

        <template v-else-if="tab === 'usage'">
          <p v-if="!data.daily.length" class="empty">The Command Center hasn't handed this agent a task in the last 30 days.</p>
          <div v-else class="table-wrap"><table v-cards class="inbox" aria-label="Usage by day, last 30 days">
            <thead><tr><th scope="col">Day</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Tokens</th></tr></thead>
            <tbody><tr v-for="row in data.daily" :key="row.day"><td>{{ row.day }}</td><td class="num">{{ row.runs }}</td><td class="num">{{ number(row.tokens) }}</td></tr></tbody>
          </table></div>
        </template>
      </section>

      <aside class="record-related" aria-label="Connections and tools" tabindex="0">
        <section aria-labelledby="agent-tools">
          <div class="record-label-row"><h2 id="agent-tools" class="record-label">{{ data.canManage ? 'Data tools' : 'Reads for you' }}</h2><span>{{ (data.canManage ? data.agent.tools : data.agent.yourTools).length }}</span></div>
          <ul v-if="(data.canManage ? data.agent.tools : data.agent.yourTools).length" class="related-list">
            <li v-for="name in (data.canManage ? data.agent.tools : data.agent.yourTools)" :key="name">
              <div><strong>{{ toolLabel(name) }}</strong><span v-if="data.canManage && !data.agent.yourTools.includes(name)" class="meta"><span>Not for your role</span></span></div></li>
          </ul>
          <p v-else class="related-empty">No data tools. It reasons over the task it is given.</p>
        </section>
        <section v-if="data.connections.voice.direction || data.connections.voice.gatekeeper || data.canManage" aria-labelledby="agent-voice">
          <h2 id="agent-voice" class="record-label">Voice</h2>
          <ul v-if="data.connections.voice.direction || data.connections.voice.gatekeeper" class="related-list">
            <li><div><strong>{{ data.connections.voice.gatekeeper ? 'Workspace Gatekeeper' : 'Voice agent' }}</strong>
              <span class="meta"><span>{{ directionLabels[data.connections.voice.direction ?? ''] ?? 'Voice off' }}</span><span v-if="data.connections.voice.backend">{{ data.connections.voice.backend === 'livekit' ? 'LiveKit' : data.connections.voice.backend }}</span></span></div></li>
          </ul>
          <p v-else class="related-empty">Voice is off. <button class="ghost small" type="button" @click="tab = 'voice'">Set up voice</button></p>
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
          <div class="record-label-row"><h2 id="agent-handsto" class="record-label">Hands tasks to</h2><span>{{ data.handsTo.length }}</span></div>
          <ul v-if="data.handsTo.length" class="related-list">
            <li v-for="item in data.handsTo" :key="item.slug"><div><a :href="page(item.slug)" @click.prevent="emit('navigate', page(item.slug))">{{ item.name }}</a></div></li>
          </ul>
          <p v-else class="related-empty">{{ data.agent.canDelegate ? 'No other agents yet.' : 'No one; it works alone.' }}</p>
        </section>
        <section v-if="data.connections.handsFrom.length" aria-labelledby="agent-handsfrom">
          <div class="record-label-row"><h2 id="agent-handsfrom" class="record-label">Gets tasks from</h2><span>{{ data.connections.handsFrom.length + 1 }}</span></div>
          <ul class="related-list">
            <li><div><strong>Command Center</strong></div></li>
            <li v-for="item in data.connections.handsFrom" :key="item.slug"><div><a :href="page(item.slug)" @click.prevent="emit('navigate', page(item.slug))">{{ item.name }}</a></div></li>
          </ul>
        </section>
      </aside>
    </div>
  </div>

  <AgentEditor v-if="editing && data" :tenant="tenant" :view="data" :agent="data.agent"
    @close="editing = false" @saved="saved" @deleted="deleted" @drawer="(open) => emit('drawer', open)" />
</template>
