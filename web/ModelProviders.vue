<script setup lang="ts">
// Platform console, Model providers (server/providers.ts, docs/14-model-providers.md). Platform admins see each
// language model platform the product can call, edit its JSON definition (each save is a new version), restore
// an older version, turn a provider off for every workspace, and test a definition with a key pasted for the
// test only. The server validates every definition and checks the platform_admin grant on every call.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import { api, ApiError, type ModelProvider, type ProviderDefinition, type ProviderVersion } from './api';
import { ago } from './labels';
import { toast } from './toasts';
import { confirmAction, confirmDiscard } from './confirm';

const emit = defineEmits<{ drawer: [open: boolean] }>();
const base = '/api/platform/model-providers';
const providers = ref<ModelProvider[]>();
const problem = ref('');
const controller = new AbortController();
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const formats: Record<string, string> = { 'anthropic-messages': 'Anthropic Messages', 'openai-chat': 'OpenAI Chat Completions' };

async function load() {
  try { providers.value = await api<ModelProvider[]>(base, 'GET', {}, controller.signal); problem.value = ''; }
  catch (reason) { if (!controller.signal.aborted) problem.value = describe(reason); }
}

// ---- The editor drawer ----
type Draft = { key: string; label: string; json: string; note: string; current: number | null; versions: ProviderVersion[];
  test: { model: string; endpoint: string; apiKey: string; result: string; ok: boolean | null } };
const draft = ref<Draft>();
// drawerProblem: the version list failed to load or the JSON definition does not parse; save errors are toasts.
const drawerProblem = ref('');
const busy = ref(false);
const dirty = ref(false);
const isNew = computed(() => draft.value?.current === null);
const template: ProviderDefinition = { format: 'openai-chat', endpoint: 'fixed', baseUrl: 'https://api.example.com/v1', path: '/chat/completions', query: {},
  auth: { type: 'bearer' }, headers: {}, body: {}, modelInBody: true, keyRequired: true, models: null, suggestedModel: 'model-name', pdfInput: false, usage: {} };
// Shown in the order docs/14-model-providers.md describes the fields, whatever order the database returns.
const ORDER = ['format', 'endpoint', 'baseUrl', 'path', 'query', 'auth', 'headers', 'body', 'modelInBody', 'keyRequired', 'models', 'suggestedModel', 'pdfInput', 'usage'];
const pretty = (value: unknown) => {
  const record = value as Record<string, unknown>;
  const keys = [...ORDER.filter((key) => key in record), ...Object.keys(record).filter((key) => !ORDER.includes(key))];
  return JSON.stringify(Object.fromEntries(keys.map((key) => [key, record[key]])), null, 2);
};
const emptyTest = () => ({ model: '', endpoint: '', apiKey: '', result: '', ok: null });

async function open(item?: ModelProvider) {
  drawerProblem.value = ''; dirty.value = false;
  if (!item) {
    draft.value = { key: '', label: '', json: pretty(template), note: '', current: null, versions: [], test: emptyTest() };
  } else {
    draft.value = { key: item.key, label: item.label, json: pretty(item.definition), note: '', current: item.version, versions: [], test: { ...emptyTest(), model: item.definition.suggestedModel } };
    await loadVersions();
  }
  emit('drawer', true);
}
async function loadVersions() {
  if (!draft.value) return;
  try {
    const result = await api<{ provider: ModelProvider; versions: ProviderVersion[] }>(`${base}/${draft.value.key}`);
    draft.value.versions = result.versions;
    draft.value.current = result.provider.version;
  } catch (reason) { drawerProblem.value = describe(reason); }
}
async function close() {
  if (dirty.value && !(await confirmDiscard())) return;
  draft.value = undefined;
  emit('drawer', false);
}

function parsed() {
  try { return JSON.parse(draft.value!.json) as unknown; }
  catch { drawerProblem.value = 'The definition is not valid JSON.'; return undefined; }
}

async function save() {
  const value = draft.value!;
  const definition = parsed();
  if (definition === undefined) return;
  const live = providers.value?.find((item) => item.key === value.key);
  if (!isNew.value && live?.workspaces && !(await confirmAction({ title: `Save a new version of ${value.label}?`,
    body: `${live.workspaces} ${live.workspaces === 1 ? 'workspace uses' : 'workspaces use'} it. The new version applies to their next request.`, confirmLabel: 'Save version' }))) return;
  busy.value = true; drawerProblem.value = '';
  try {
    await api(`${base}/${value.key.trim()}`, 'PUT', { label: value.label, definition, note: value.note, ...(isNew.value ? {} : { expectedVersion: value.current }) });
    toast.success(`${value.label} saved${isNew.value ? '' : ' as a new version'}.`);
    dirty.value = false; value.note = '';
    await Promise.all([load(), loadVersions()]);
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

async function restore(version: ProviderVersion) {
  const value = draft.value!;
  if (!(await confirmAction({ title: `Make version ${version.version} current for ${value.label}?`, body: 'Every workspace uses it from its next request.', confirmLabel: 'Make current' }))) return;
  busy.value = true; drawerProblem.value = '';
  try {
    await api(`${base}/${value.key}/rollback`, 'POST', { version: version.version });
    value.json = pretty(version.definition); dirty.value = false;
    toast.success(`${value.label} is back on version ${version.version}.`);
    await Promise.all([load(), loadVersions()]);
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

async function toggle(item: ModelProvider) {
  if (item.active && !(await confirmAction({ title: `Turn ${item.label} off?`,
    body: item.workspaces ? `${item.workspaces} ${item.workspaces === 1 ? 'workspace falls' : 'workspaces fall'} back to the platform default, and agents skip it.` : 'Workspaces can no longer choose it.',
    confirmLabel: 'Turn off', danger: true }))) return;
  try {
    await api(`${base}/${item.key}/active`, 'PUT', { active: !item.active });
    toast.success(`${item.label} turned ${item.active ? 'off' : 'on'}.`);
    await load();
  } catch (reason) { toast.error(describe(reason)); }
}

// Tests the definition in the editor (saved or not) with the key, address and model typed here. Nothing is stored.
async function test() {
  const value = draft.value!;
  const definition = parsed();
  if (definition === undefined || !value.key) return;
  busy.value = true; drawerProblem.value = ''; value.test.result = ''; value.test.ok = null;
  try {
    const result = await api<{ ok: boolean; problem: string | null }>(`${base}/${value.key}/test`, 'POST', {
      definition, model: value.test.model, apiKey: value.test.apiKey, ...(value.test.endpoint ? { endpoint: value.test.endpoint } : {}) });
    value.test.ok = result.ok;
    value.test.result = result.ok ? 'Connected. The model answered.' : ({ auth: 'The provider rejected the key.', model: 'The provider rejected the model name.', rate: 'The provider is rate limiting requests.' } as Record<string, string>)[result.problem ?? ''] ?? 'The provider did not answer.';
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
const needsEndpoint = computed(() => { try { return (JSON.parse(draft.value?.json ?? '{}') as ProviderDefinition).endpoint === 'tenant'; } catch { return false; } });

onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
  <div v-if="!providers && !problem" class="skeleton" role="status"><span class="sr-only">Loading providers…</span><i></i><i></i><i></i></div>

  <section v-if="providers" class="block" aria-labelledby="providers-title">
    <div class="block-head"><h2 id="providers-title">Providers</h2><span>{{ providers.filter((item) => item.active).length }} on</span>
      <button class="primary small head-action" type="button" @click="open()"><Icon name="plus" />New provider</button></div>
    <div class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="providers-title">
      <thead><tr><th scope="col">Provider</th><th scope="col" class="hide-sm">Protocol</th><th scope="col" class="num">Version</th>
        <th scope="col" class="num hide-sm">Workspaces</th><th scope="col" class="status-col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody><tr v-for="item in providers" :key="item.key">
        <td><a class="subject row-link" href="#" @click.prevent="open(item)">{{ item.label }}</a><span class="meta"><span class="mono">{{ item.key }}</span>
          <span>{{ item.definition.endpoint === 'tenant' ? 'Workspace address' : item.definition.baseUrl }}</span></span></td>
        <td class="hide-sm">{{ formats[item.definition.format] ?? item.definition.format }}</td>
        <td class="num">{{ item.version }}<span class="meta"><span>{{ item.versions }} saved</span></span></td>
        <td class="num hide-sm">{{ item.workspaces }}</td>
        <td><button class="status as-button" :class="item.active ? 'is-closed' : 'muted-status'" type="button" :aria-label="`${item.label} is ${item.active ? 'on' : 'off'}. Turn it ${item.active ? 'off' : 'on'}`" @click="toggle(item)">{{ item.active ? 'On' : 'Off' }}</button></td>
        <td class="view-col"><span class="view-actions"><button class="view-button" type="button" :aria-label="'Edit ' + item.label" data-tip="Edit" @click="open(item)"><Icon name="edit" /></button></span></td>
      </tr></tbody>
    </table></div>
    <p class="hint section-note">Definitions are data, not code: endpoint, auth style, request extras and where token counts are reported. The two wire protocols are built in. Keys stay with each workspace.</p>
  </section>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="draft" class="panel-layer">
        <QuickView :title="isNew ? 'New provider' : draft.label" :problem="drawerProblem" wide @close="close">
          <template #eyebrow>Model provider</template>
          <form id="provider-form" class="side-form" @input="dirty = true" @submit.prevent="save">
            <label v-if="isNew">Key<input v-model="draft.key" required maxlength="40" pattern="[a-z0-9]+(-[a-z0-9]+)*" spellcheck="false" autocomplete="off" placeholder="mistral">
              <span class="hint">Lowercase, permanent. Workspaces and agents refer to the provider by it.</span></label>
            <label>Label<input v-model="draft.label" required maxlength="60" autocomplete="off" placeholder="Mistral AI"></label>
            <label>Definition<textarea v-model="draft.json" class="code-input" rows="18" spellcheck="false" aria-describedby="definition-hint"></textarea>
              <span id="definition-hint" class="hint">JSON. See docs/14-model-providers.md for each field. Credentials never go here.</span></label>
            <label>Change note<input v-model="draft.note" maxlength="300" autocomplete="off" placeholder="What changed and why"></label>
          </form>

          <div class="side-form">
          <fieldset class="ai-fieldset provider-test">
            <legend>Test this definition</legend>
            <label>Model<input v-model="draft.test.model" maxlength="100" spellcheck="false" autocomplete="off"></label>
            <label v-if="needsEndpoint">Address<input v-model="draft.test.endpoint" type="url" maxlength="300" spellcheck="false" autocomplete="off" placeholder="https://"></label>
            <label>API key<input v-model="draft.test.apiKey" type="password" maxlength="500" spellcheck="false" autocomplete="off" placeholder="Used for this test only"></label>
            <div class="provider-test-run"><button class="ghost small" type="button" :disabled="busy || !draft.key || !draft.test.model" @click="test">Run test</button>
              <span v-if="draft.test.result" role="status" :class="draft.test.ok ? 'ok-text' : 'danger-text'">{{ draft.test.result }}</span></div>
            <span class="hint">Sends one short message with no workspace data. Nothing typed here is saved.</span>
          </fieldset>

          <template v-if="draft.versions.length">
            <h3 class="drawer-subhead">Versions</h3>
            <ul class="rows version-list">
              <li v-for="version in draft.versions" :key="version.version">
                <span class="row-main"><strong>Version {{ version.version }}</strong><span v-if="version.version === draft.current" class="status is-closed">Current</span></span>
                <span class="muted">{{ version.note || 'No note' }} · {{ version.createdBy ?? 'Built in' }} · {{ ago(version.createdAt) }}</span>
                <button v-if="version.version !== draft.current" class="ghost small" type="button" :disabled="busy" @click="restore(version)">Restore</button>
              </li>
            </ul>
          </template>
          </div>
          <template #footer>
            <span class="foot-spacer"></span>
            <button class="primary" type="submit" form="provider-form" :disabled="busy">{{ isNew ? 'Create provider' : 'Save new version' }}</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
