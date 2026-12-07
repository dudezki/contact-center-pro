<script setup lang="ts">
// Settings, Integrations: which language model answers in the Command Center, and the data providers that
// contact enrichment may use. Admins only; the server checks that on every request (server/integrations.ts and
// the enrichment module). API keys are write-only: they go to the server once and only their last four
// characters ever come back.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import Telephony from './Telephony.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type DataSource, type DataSourcesView, type IntegrationsView, type LlmIntegration } from './api';
import { ago } from './labels';
import { integrationTabs, type IntegrationTab } from './integrationTabs';
import { toast } from './toasts';
import { confirmAction, confirmDiscard } from './confirm';
import { assistant, loadStatus } from './assistant';

const props = defineProps<{ tenant: string; tab: IntegrationTab }>();
const emit = defineEmits<{ drawer: [open: boolean]; navigate: [path: string] }>();

// ---- Tabs ----
// Each tab is a link to its own address, so it can be shared, bookmarked and refreshed. On a phone only the
// first tabs fit; the rest move into a More menu.
const tabUrl = (key: string) => `/workspaces/${props.tenant}/integrations/${key}`;
const shown = 2;
const extra = integrationTabs.slice(shown);
const moreOpen = ref(false);
const moreButton = ref<HTMLButtonElement>();
const moreMenu = ref<HTMLElement>();
const activeExtra = computed(() => extra.find((item) => item.key === props.tab));
function open(key: string) {
  moreOpen.value = false;
  if (key !== props.tab) emit('navigate', tabUrl(key));
}
function toggleMore() {
  moreOpen.value = !moreOpen.value;
  if (moreOpen.value) void nextTick(() => moreMenu.value?.querySelector<HTMLElement>('a')?.focus());
}
function closeMore(event: Event) {
  if (!moreOpen.value) return;
  if (event instanceof KeyboardEvent) { if (event.key !== 'Escape') return; moreOpen.value = false; moreButton.value?.focus(); return; }
  const target = event.target as Node;
  if (!moreMenu.value?.contains(target) && !moreButton.value?.contains(target)) moreOpen.value = false;
}
onMounted(() => { document.addEventListener('pointerdown', closeMore); document.addEventListener('keydown', closeMore); });
onBeforeUnmount(() => { document.removeEventListener('pointerdown', closeMore); document.removeEventListener('keydown', closeMore); });
const telephonyPart = computed(() => ({ telephony: 'providers', numbers: 'numbers', webhooks: 'events' } as const)[props.tab as 'telephony']);

const base = `/api/tenants/${props.tenant}`;
const view = ref<IntegrationsView>();
const sources = ref<DataSourcesView | null>();
const problem = ref('');
const busy = ref(false);
const controller = new AbortController();
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function load() {
  problem.value = '';
  try {
    const [llm, data] = await Promise.all([
      api<IntegrationsView>(`${base}/integrations`, 'GET', {}, controller.signal),
      // The enrichment module may not be deployed yet; the section then says so instead of failing the page.
      api<DataSourcesView>(`${base}/enrichment/sources`, 'GET', {}, controller.signal)
        .catch((reason) => { if (reason instanceof ApiError && reason.status === 404) return null; throw reason; }),
    ]);
    view.value = llm; sources.value = data;
  } catch (reason) {
    if (!controller.signal.aborted) problem.value = describe(reason);
  }
}

// ---- Command Center provider ----
const keyLabel = (item: { hasKey: boolean; keyHint: string | null }) => item.hasKey ? `•••• ${item.keyHint}` : '–';
const usePlatform = computed(() => view.value?.active === 'platform');

async function choose(provider: string) {
  busy.value = true; problem.value = '';
  try {
    view.value = await api<IntegrationsView>(`${base}/integrations/assistant`, 'PUT', { provider });
    toast.success(provider === 'platform' ? 'The assistant now uses the platform default.'
      : `The assistant now uses ${view.value.providers.find((item) => item.provider === provider)?.label}.`);
    if (assistant.tenant === props.tenant) void loadStatus();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

type Drawer =
  | { kind: 'llm'; item: LlmIntegration; model: string; endpoint: string; apiKey: string; clearKey: boolean; use: boolean; useAs: string;
      extra: string[]; newModel: string }
  | { kind: 'data'; item: DataSource; enabled: boolean; mode: 'sandbox' | 'live'; apiKey: string; clearKey: boolean };
const drawer = ref<Drawer>();
const testResult = ref<{ ok: boolean; text: string }>();
const dirty = ref(false);
watch(drawer, (value, previous) => { if (!!value !== !!previous) emit('drawer', !!value); });

function configure(item: LlmIntegration) {
  testResult.value = undefined; dirty.value = false;
  drawer.value = { kind: 'llm', item, model: item.model ?? item.suggestedModel, endpoint: item.endpoint ?? '', apiKey: '', clearKey: false,
    use: item.active || (!item.configured && view.value?.active === 'platform' && !view.value.platform.available), useAs: item.useAs ?? '',
    extra: [...item.extraModels], newModel: '' };
  found.value = null;
}

// ---- More models ----
// A provider that takes any model name keeps a default and as many further models as the admin adds; people pick
// among them in the Command Center and for agents. "Find models" lists what the saved Ollama server offers.
const MAX_EXTRA = 100;
const modelPattern = /^[\w][\w.:/@-]{0,99}$/;
const found = ref<string[] | null>(null);
const finding = ref(false);
const findProblem = ref('');
const notAdded = computed(() => {
  const form = drawer.value;
  return form?.kind === 'llm' && found.value ? found.value.filter((name) => name !== form.model.trim() && !form.extra.includes(name)) : [];
});
function addModel(name?: string) {
  const form = drawer.value;
  if (form?.kind !== 'llm') return;
  const value = (name ?? form.newModel).trim();
  if (!value) return;
  if (!modelPattern.test(value)) { toast.error('Use the model name as the server spells it: letters, numbers and . : / @ - _ only.'); return; }
  if (value !== form.model.trim() && !form.extra.includes(value)) {
    if (form.extra.length >= MAX_EXTRA) { toast.error(`A provider can keep up to ${MAX_EXTRA} models.`); return; }
    form.extra.push(value);
  }
  if (name === undefined) form.newModel = '';
  dirty.value = true;
}
function addAll() { for (const name of notAdded.value) addModel(name); }
function dropExtra(name: string) {
  const form = drawer.value;
  if (form?.kind !== 'llm') return;
  form.extra = form.extra.filter((item) => item !== name);
  dirty.value = true;
}
async function findModels() {
  const form = drawer.value;
  if (form?.kind !== 'llm') return;
  finding.value = true; findProblem.value = ''; found.value = null;
  try {
    const result = await api<{ models: string[]; problem: string | null }>(`${base}/integrations/${form.item.provider}/models`, 'GET', {}, controller.signal);
    if (result.problem) findProblem.value = problems[result.problem] ?? 'The server did not list its models.';
    else found.value = result.models;
  } catch (reason) { findProblem.value = describe(reason); } finally { finding.value = false; }
}
function configureSource(item: DataSource) {
  testResult.value = undefined; dirty.value = false;
  drawer.value = { kind: 'data', item, enabled: item.enabled, mode: item.mode, apiKey: '', clearKey: false };
}
async function close() {
  if (dirty.value && !(await confirmDiscard())) return;
  drawer.value = undefined;
}

async function save() {
  const form = drawer.value;
  if (!form) return;
  busy.value = true; testResult.value = undefined;
  try {
    if (form.kind === 'llm') {
      const body: Record<string, unknown> = { model: form.model.trim() };
      if (form.item.customEndpoint) body.endpoint = form.endpoint.trim();
      if (!form.item.models) body.models = form.extra.filter((name) => name !== form.model.trim());
      if (form.apiKey) body.apiKey = form.apiKey;
      else if (form.clearKey) body.apiKey = '';
      if (form.item.agentChat) body.useAs = form.useAs || null;
      let next = await api<IntegrationsView>(`${base}/integrations/${form.item.provider}`, 'PUT', body);
      if (form.use && !form.item.active) next = await api<IntegrationsView>(`${base}/integrations/assistant`, 'PUT', { provider: form.item.provider });
      view.value = next;
      const item = next.providers.find((entry) => entry.provider === form.item.provider)!;
      drawer.value = { ...form, item, apiKey: '', clearKey: false, use: item.active, useAs: item.useAs ?? '', extra: [...item.extraModels], newModel: '' };
      toast.success(`${item.label} saved.`);
      // The Command Center's model list follows this page: refresh it so a new model shows without a reload.
      if (assistant.tenant === props.tenant) void loadStatus();
    } else {
      const body: Record<string, unknown> = { enabled: form.enabled, mode: form.mode };
      if (form.apiKey) body.apiKey = form.apiKey;
      else if (form.clearKey) body.apiKey = '';
      await api(`${base}/enrichment/sources/${form.item.provider}`, 'PUT', body);
      sources.value = await api<DataSourcesView>(`${base}/enrichment/sources`);
      const item = sources.value.sources.find((entry) => entry.provider === form.item.provider)!;
      drawer.value = { ...form, item, apiKey: '', clearKey: false };
      toast.success(`${item.label} saved.`);
    }
    dirty.value = false;
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

const problems: Record<string, string> = {
  auth: 'The provider rejected the API key.',
  model: 'The provider does not offer that model to this key.',
  rate: 'The provider is rate limiting this key. Try again in a minute.',
  unreachable: 'The provider could not be reached.',
  failed: 'The provider returned an error.',
};
async function test() {
  const form = drawer.value;
  if (form?.kind !== 'llm') return;
  busy.value = true; testResult.value = undefined;
  try {
    const result = await api<{ ok: boolean; problem: string | null }>(`${base}/integrations/${form.item.provider}/test`, 'POST', {});
    testResult.value = result.ok ? { ok: true, text: `Connected. ${form.item.label} answered with ${form.item.model}.` }
      : { ok: false, text: problems[result.problem ?? ''] ?? 'The test did not get an answer.' };
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

async function remove() {
  const form = drawer.value;
  if (form?.kind !== 'llm' || !(await confirmAction({ title: `Remove ${form.item.label}?`, body: 'Its saved key is deleted from this workspace. To use it again, add the key again.',
    confirmLabel: 'Remove key', danger: true, typeToConfirm: form.item.label, matchCase: false }))) return;
  busy.value = true; 
  try {
    view.value = await api<IntegrationsView>(`${base}/integrations/${form.item.provider}`, 'DELETE', {});
    toast.success(`${form.item.label} removed.${form.item.active ? ' The assistant now uses the platform default.' : ''}`);
    dirty.value = false; drawer.value = undefined;
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

const modelOptions = computed<SelectOption[]>(() => drawer.value?.kind === 'llm'
  ? (drawer.value.item.models ?? []).map((value) => ({ value, label: value })) : []);
// How assistants use a provider that can run their chats (server/chat-backends.ts).
const useAsOptions: SelectOption[] = [
  { value: '', label: 'Not used', detail: 'agents run on their own models' },
  { value: 'default', label: 'Default', detail: 'answers first; agents’ own models are the fallback' },
  { value: 'fallback', label: 'Fallback', detail: 'answers only when an agent’s own model fails' },
];
const useAsLabel = (value: LlmIntegration['useAs']) => value === 'default' ? 'Default for assistant chat' : value === 'fallback' ? 'Fallback for assistant chat' : '';
// The server address field's example and hint. Local development servers (localEndpoints) also accept http:// and
// loopback addresses, such as Ollama on this machine; everywhere else the server needs public HTTPS.
const endpointPlaceholder = (provider: string) => provider === 'azure-openai' ? 'https://your-resource.openai.azure.com'
  : provider === 'ollama' ? (view.value?.localEndpoints ? 'http://127.0.0.1:11434' : 'https://ollama.example.com') : 'https://llm.example.com';
const endpointHint = (item: LlmIntegration) => item.provider === 'azure-openai'
  ? 'Your Azure OpenAI resource endpoint. Enter the deployment name as the model.'
  : view.value?.localEndpoints
    ? `Your ${item.label} server. This server also accepts http:// and local addresses${item.provider === 'ollama' ? ', such as http://127.0.0.1:11434 for Ollama on this machine' : ''}.`
    : `Your ${item.label} server, reachable over HTTPS from the internet.`;
const modeOptions: SelectOption[] = [
  { value: 'sandbox', label: 'Sandbox', detail: 'sample data, no provider credits' },
  { value: 'live', label: 'Live', detail: 'calls the provider with this key' },
];

onMounted(load);
onBeforeUnmount(() => { controller.abort(); if (drawer.value) emit('drawer', false); });
</script>

<template>
  <div class="filters integration-tabs" role="navigation" aria-label="Integration categories">
    <a v-for="(item, index) in integrationTabs" :key="item.key" class="filter" :class="{ 'tab-extra': index >= shown }" :href="tabUrl(item.key)"
      :aria-current="item.key === tab ? 'page' : undefined" @click.prevent="open(item.key)">{{ item.label }}</a>
    <span class="tab-more">
      <button ref="moreButton" type="button" class="filter" :aria-pressed="!!activeExtra" aria-haspopup="true" :aria-expanded="moreOpen" aria-controls="integration-more"
        @click="toggleMore">More<span class="caret" aria-hidden="true"></span></button>
      <Transition name="pop">
        <span v-if="moreOpen" id="integration-more" ref="moreMenu" class="tab-more-list">
          <a v-for="item in extra" :key="item.key" :href="tabUrl(item.key)" :aria-current="item.key === tab ? 'page' : undefined" @click.prevent="open(item.key)">{{ item.label }}</a>
        </span>
      </Transition>
    </span>
  </div>

  <template v-if="tab === 'assistant' || tab === 'enrichment'">
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
  <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading integrations…</span><i></i><i></i><i></i></div>

  <template v-if="view">
    <p v-if="!view.secretStorage" class="notice warn" role="status">This server cannot store API keys yet. Set <code>INTEGRATIONS_SECRET</code> in its environment and redeploy, then add keys here.</p>

    <template v-if="tab === 'assistant'">
    <div class="block-head"><h2 id="llm-title"><Icon name="command" class="head-icon" />Command Center assistant</h2><span>the language model that answers questions</span></div>
    <div class="table-wrap bleed"><table v-cards class="inbox integrations" aria-labelledby="llm-title">
      <thead><tr><th scope="col">Provider</th><th scope="col">Model</th><th scope="col" class="hide-sm">API key</th><th scope="col" class="status-col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>
        <tr>
          <td><span class="subject">Platform default</span><span class="meta"><span>{{ view.platform.label }}, managed by the platform</span></span></td>
          <td><span class="mono">{{ view.platform.model }}</span></td>
          <td class="hide-sm muted">Platform key</td>
          <td><span v-if="usePlatform && view.platform.available" class="status is-closed">In use</span>
            <span v-else-if="usePlatform" class="status is-open">Not set up</span>
            <span v-else-if="view.platform.available" class="status muted-status">Available</span>
            <span v-else class="status muted-status">Not set up</span></td>
          <td class="view-col"><button v-if="!usePlatform" class="ghost small" type="button" :disabled="busy" @click="choose('platform')">Use</button></td>
        </tr>
        <tr v-for="item in view.providers" :key="item.provider">
          <td><span class="subject">{{ item.label }}</span><span class="meta"><span v-if="item.configured && item.updatedAt">Saved {{ ago(item.updatedAt) }}<template v-if="item.updatedBy"> by {{ item.updatedBy }}</template></span><span v-else>Not connected</span><span v-if="item.endpoint" class="hide-sm">{{ item.endpoint }}</span><span v-if="item.useAs">{{ useAsLabel(item.useAs) }}</span></span></td>
          <td><span class="mono">{{ item.model ?? '–' }}</span></td>
          <td class="hide-sm"><span class="mono">{{ keyLabel(item) }}</span></td>
          <td><span v-if="item.active" class="status is-closed">In use</span>
            <span v-else-if="item.configured" class="status muted-status">Ready</span>
            <span v-else class="muted">–</span></td>
          <td class="view-col"><span class="view-actions">
            <button v-if="item.configured && !item.active" class="ghost small" type="button" :disabled="busy" @click="choose(item.provider)">Use</button>
            <button class="view-button" type="button" :aria-label="(item.configured ? 'Edit ' : 'Set up ') + item.label" :data-tip="item.configured ? 'Edit' : 'Set up'" @click="configure(item)"><Icon :name="item.configured ? 'edit' : 'plus'" /></button>
          </span></td>
        </tr>
      </tbody>
    </table></div>
    <p class="hint section-note">The assistant gets the same read-only data whichever provider answers. Questions and the figures it reads are sent to the provider you choose.</p>
    </template>

    <template v-else>
    <div class="block-head"><h2 id="data-title"><Icon name="contacts" class="head-icon" />Data providers</h2><span>sources contact enrichment can use</span></div>
    <p v-if="sources === null" class="empty">Contact enrichment is not available on this deployment yet.</p>
    <div v-else-if="sources" class="table-wrap bleed"><table v-cards class="inbox integrations" aria-labelledby="data-title">
      <thead><tr><th scope="col">Provider</th><th scope="col">Mode</th><th scope="col" class="hide-sm">API key</th><th scope="col" class="status-col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody><tr v-for="item in sources.sources" :key="item.provider">
        <td><span class="subject">{{ item.label }}</span><span class="meta"><span>{{ item.kind === 'native' ? 'Built in: this workspace’s own contact center data' : 'External provider' }}</span></span></td>
        <td>{{ item.kind === 'native' ? '–' : item.mode === 'live' ? 'Live' : 'Sandbox' }}</td>
        <td class="hide-sm"><span class="mono">{{ item.kind === 'native' ? 'Not needed' : keyLabel(item) }}</span></td>
        <td><span v-if="item.enabled" class="status is-closed">On</span><span v-else class="status muted-status">Off</span></td>
        <td class="view-col"><button v-if="item.kind !== 'native' && sources.canConfigure" class="view-button" type="button" :aria-label="'Edit ' + item.label" data-tip="Edit" @click="configureSource(item)"><Icon name="edit" /></button></td>
      </tr></tbody>
    </table></div>
    </template>
  </template>
  </template>

  <Telephony v-else :tenant="tenant" :part="telephonyPart" @drawer="(value) => emit('drawer', value)" @navigate="(url) => emit('navigate', url)" />

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="drawer" class="panel-layer">
        <QuickView :title="drawer.item.label" @close="close">
          <template #eyebrow>{{ drawer.kind === 'llm' ? 'Command Center provider' : 'Data provider' }}</template>
          <form id="integration-form" class="side-form" @input="dirty = true" @submit.prevent="save">
            <template v-if="drawer.kind === 'llm'">
              <label v-if="drawer.item.models">Model<UiSelect v-model="drawer.model" label="Model" :options="modelOptions" @change="dirty = true" /></label>
              <label v-else>Model<input v-model="drawer.model" required maxlength="100" spellcheck="false" autocomplete="off" :placeholder="drawer.item.suggestedModel">
                <span class="hint">As {{ drawer.item.label }} spells it, for example {{ drawer.item.suggestedModel }}.</span></label>
              <fieldset v-if="!drawer.item.models" class="extra-models">
                <legend>More models <span class="hint">{{ drawer.extra.length ? `${drawer.extra.length} added` : 'optional' }}</span></legend>
                <p class="hint">People can pick these in the Command Center’s message box and for agents. The model above stays the default.</p>
                <ul v-if="drawer.extra.length" class="model-chips" aria-label="More models">
                  <li v-for="name in drawer.extra" :key="name"><span class="mono">{{ name }}</span>
                    <button class="icon-button" type="button" :aria-label="`Remove ${name}`" data-tip="Remove" @click="dropExtra(name)"><Icon name="close" /></button></li>
                </ul>
                <div class="model-add">
                  <input v-model="drawer.newModel" maxlength="100" spellcheck="false" autocomplete="off" aria-label="Model name to add"
                    :placeholder="drawer.item.provider === 'ollama' ? 'For example qwen3:8b or gpt-oss:120b-cloud' : 'Model name'" @keydown.enter.prevent="addModel()">
                  <button class="ghost" type="button" :disabled="!drawer.newModel.trim()" @click="addModel()"><Icon name="plus" />Add</button>
                </div>
                <template v-if="drawer.item.canList && drawer.item.configured">
                  <button class="ghost small find-models" type="button" :disabled="finding" @click="findModels">
                    <span v-if="finding" class="cc-spin" aria-hidden="true"></span><Icon v-else name="view" />{{ found ? 'Refresh the list' : 'Find models on the server' }}</button>
                  <p v-if="findProblem" class="test-result bad" role="status">{{ findProblem }}</p>
                  <div v-else-if="found" class="found-models" role="status">
                    <p class="hint">{{ found.length ? (notAdded.length ? `${notAdded.length} more on the saved server:` : 'Every model on the saved server is added.') : 'The saved server lists no models yet. Pull one there (ollama pull), or type a model name above.' }}
                      <button v-if="notAdded.length > 1" class="link-button" type="button" @click="addAll">Add all</button></p>
                    <ul v-if="notAdded.length" class="model-chips">
                      <li v-for="name in notAdded" :key="name"><button class="model-chip-add" type="button" :aria-label="`Add ${name}`" @click="addModel(name)"><Icon name="plus" /><span class="mono">{{ name }}</span></button></li>
                    </ul>
                  </div>
                </template>
              </fieldset>
              <label v-if="drawer.item.customEndpoint">Server address<input v-model="drawer.endpoint" required type="url" maxlength="300" spellcheck="false" autocomplete="off" :placeholder="endpointPlaceholder(drawer.item.provider)">
                <span class="hint">{{ endpointHint(drawer.item) }}</span></label>
              <label><span>API key <span v-if="!drawer.item.keyRequired" class="hint">optional</span></span>
                <input v-model="drawer.apiKey" type="password" maxlength="500" spellcheck="false" autocomplete="off" :required="drawer.item.keyRequired && !drawer.item.hasKey"
                  :placeholder="drawer.item.hasKey ? `Saved, ends in ${drawer.item.keyHint}` : 'Paste the key'">
                <span class="hint">{{ drawer.item.hasKey ? 'Leave empty to keep the saved key.' : 'Stored encrypted. It is never shown again.' }}</span></label>
              <label v-if="drawer.item.hasKey && !drawer.item.keyRequired" class="check"><input v-model="drawer.clearKey" type="checkbox" :disabled="!!drawer.apiKey"> Remove the saved key</label>
              <label v-if="drawer.item.agentChat">Use for assistant chat<UiSelect v-model="drawer.useAs" label="Use for assistant chat" :options="useAsOptions" @change="dirty = true" />
                <span class="hint">Agent chats (the simulator and Command Center hand-offs) with the agent’s profile and campaign context.</span></label>
              <label v-if="!drawer.item.active" class="check"><input v-model="drawer.use" type="checkbox"> Use for the Command Center assistant</label>
              <p v-else class="hint">The Command Center assistant uses this provider.</p>
              <p v-if="testResult" class="test-result" :class="testResult.ok ? 'ok' : 'bad'" role="status">{{ testResult.text }}</p>
            </template>
            <template v-else>
              <label class="check"><input v-model="drawer.enabled" type="checkbox"> Available for enrichment</label>
              <label>Mode<UiSelect v-model="drawer.mode" label="Mode" :options="modeOptions" @change="dirty = true" /></label>
              <label><span>API key <span v-if="drawer.mode === 'sandbox'" class="hint">needed for live mode</span></span>
                <input v-model="drawer.apiKey" type="password" maxlength="500" spellcheck="false" autocomplete="off"
                  :placeholder="drawer.item.hasKey ? `Saved, ends in ${drawer.item.keyHint}` : 'Paste the key'">
                <span class="hint">{{ drawer.item.hasKey ? 'Leave empty to keep the saved key.' : 'Stored encrypted for this workspace only. It is never shown again.' }}</span></label>
              <label v-if="drawer.item.hasKey" class="check"><input v-model="drawer.clearKey" type="checkbox" :disabled="!!drawer.apiKey"> Remove the saved key</label>
            </template>
          </form>
          <template #footer>
            <button v-if="drawer.kind === 'llm' && drawer.item.configured" class="ghost danger-text" type="button" :disabled="busy" @click="remove">Remove</button>
            <span class="foot-spacer"></span>
            <button v-if="drawer.kind === 'llm' && drawer.item.configured" class="ghost" type="button" :disabled="busy || dirty" :title="dirty ? 'Save first, then test' : undefined" @click="test">Test connection</button>
            <button class="primary" type="submit" form="integration-form" :disabled="busy">Save</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
