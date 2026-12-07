<script setup lang="ts">
// The assistant editor drawer, used by Assistants table for creation and list edits.
// Admins only; the server checks `ai_manage` and the agent's version on every save.
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type AiAgent, type AiLayerView } from './api';
import { ago } from './labels';
import { toast } from './toasts';
import { confirmAction, confirmDiscard } from './confirm';
// Loaded on demand: the editor (TipTap/ProseMirror) is only needed by people who edit prompts.
const MarkdownEditor = defineAsyncComponent(() => import('./MarkdownEditor.vue'));

const props = defineProps<{ tenant: string; view: Pick<AiLayerView, 'catalog' | 'roles' | 'providers'>; agent: AiAgent | null }>();
const emit = defineEmits<{ close: []; saved: [agent: AiAgent]; deleted: [name: string]; drawer: [open: boolean] }>();

const base = `/api/tenants/${props.tenant}/ai-agents`;
const source = props.agent;
const form = ref({
  nickname: source?.nickname ?? '', name: source?.name ?? '', purpose: source?.purpose ?? '', instructions: source?.instructions ?? '', tools: [...(source?.tools ?? [])],
  allowedRoles: [...(source?.allowedRoles ?? [])], canDelegate: source?.canDelegate ?? false, active: source?.active ?? true,
});
// The ordered model list. A blank model uses the one saved for that provider in Settings, Integrations.
const models = ref((source?.models ?? []).map((item) => ({ provider: item.provider, model: item.model ?? '' })));
const MAX_MODELS = 4;
const busy = ref(false);
const dirty = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

const roleLabel = (role: string) => role[0]!.toUpperCase() + role.slice(1);
const providerOptions = computed<SelectOption[]>(() => props.view.providers.map((item) => ({ value: item.provider, label: item.label, detail: item.model })));
const saved = (provider: string) => props.view.providers.find((item) => item.provider === provider);
const modelOptions = (provider: string): SelectOption[] => {
  const entry = saved(provider);
  return [{ value: '', label: 'Workspace default', detail: entry?.model ?? '' }, ...(entry?.models ?? []).map((name) => ({ value: name, label: name }))];
};
function addModel() {
  const next = props.view.providers.find((item) => !models.value.some((entry) => entry.provider === item.provider)) ?? props.view.providers[0];
  if (next) models.value.push({ provider: next.provider, model: '' });
  dirty.value = true;
}
function move(index: number, by: number) {
  const list = models.value;
  [list[index], list[index + by]] = [list[index + by]!, list[index]!];
  dirty.value = true;
}
function dropModel(index: number) { models.value.splice(index, 1); dirty.value = true; }

async function close() {
  if (dirty.value && !(await confirmDiscard())) return;
  emit('close');
}

async function save() {
  const value = form.value;
  if (!value.tools.length && !(await confirmAction({ title: 'Save without data tools?', body: 'This agent has no data tools, so it can only reason over the task it is given.', confirmLabel: 'Save anyway' }))) return;
  busy.value = true;
  try {
    const saved = await api<AiAgent>(source ? `${base}/${source.id}` : base, source ? 'PATCH' : 'POST',
      { ...value, models: models.value.map((item) => ({ provider: item.provider, model: item.model.trim() || null })), version: source?.version ?? 0 });
    dirty.value = false;
    emit('saved', saved);
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

async function remove() {
  if (!source || !(await confirmAction({ title: `Delete ${source.name}?`, body: 'The Command Center stops handing it tasks right away. This cannot be undone.',
    confirmLabel: 'Delete agent', danger: true, typeToConfirm: source.slug }))) return;
  busy.value = true;
  try {
    await api(`${base}/${source.id}`, 'DELETE', {});
    dirty.value = false;
    emit('deleted', source.name);
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

onMounted(() => emit('drawer', true));
onBeforeUnmount(() => emit('drawer', false));
</script>

<template>
  <Teleport to="body">
    <Transition name="slide" appear>
    <div class="panel-layer">
      <QuickView :title="source ? form.name || 'Agent' : 'New agent'" @close="close">
        <template #eyebrow>Assistant</template>
        <form id="agent-form" class="side-form" @input="dirty = true" @change="dirty = true" @submit.prevent="save">
          <label>Name<input v-model="form.name" required maxlength="60" autocomplete="off" placeholder="Campaign analyst"></label>
          <label>Nickname <span class="muted">optional, what people call it</span><input v-model="form.nickname" maxlength="30" autocomplete="off" placeholder="Cara"></label>
          <label>Purpose<input v-model="form.purpose" required maxlength="300" autocomplete="off" placeholder="What it is for, in one sentence">
            <span class="hint">The Command Center reads this to decide when to hand the agent a task.</span></label>
          <div class="md-field"><span class="md-field-label" aria-hidden="true">General instructions</span>
            <MarkdownEditor v-model="form.instructions" label="General instructions" :maxlength="40000" :min-rows="8" placeholder="Behavior, rules and response guidance for this agent" />
            <span class="hint">The single provider-independent system instruction shared by every deployment. Provider-specific prompts do not override it.</span></div>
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
          <fieldset class="ai-fieldset">
            <legend>Current language-model route</legend>
            <ol v-if="models.length" class="model-list">
              <li v-for="(item, index) in models" :key="index">
                <UiSelect v-model="item.provider" :label="`Provider ${index + 1}`" :options="providerOptions" @change="item.model = ''; dirty = true" />
                <UiSelect v-if="saved(item.provider)?.models" v-model="item.model" :label="`Model ${index + 1}`" :options="modelOptions(item.provider)" @change="dirty = true" />
                <input v-else v-model="item.model" :aria-label="`Model ${index + 1}`" maxlength="100" autocomplete="off" :placeholder="saved(item.provider)?.model ?? 'Model name'"
                  :list="saved(item.provider)?.choices?.length ? `agent-models-${index}` : undefined">
                <!-- The workspace's saved models for this provider (Settings, Integrations); any other name still works. -->
                <datalist v-if="saved(item.provider)?.choices?.length" :id="`agent-models-${index}`">
                  <option v-for="name in saved(item.provider)!.choices" :key="name" :value="name" />
                </datalist>
                <span class="model-actions">
                  <button class="icon-button" type="button" :disabled="index === 0" aria-label="Try earlier" @click="move(index, -1)"><Icon name="up" /></button>
                  <button class="icon-button" type="button" :disabled="index === models.length - 1" aria-label="Try later" @click="move(index, 1)"><Icon name="down" /></button>
                  <button class="icon-button" type="button" aria-label="Remove" @click="dropModel(index)"><Icon name="close" /></button>
                </span>
              </li>
            </ol>
            <button v-if="view.providers.length && models.length < MAX_MODELS" class="ghost" type="button" @click="addModel"><Icon name="plus" />Add a model</button>
            <span class="hint">{{ !view.providers.length ? 'Set up a provider in Settings, Integrations to choose models here. Until then the agent uses the Command Center default.'
              : models.length ? 'Legacy fallback order: if one is down, rate limited or rejects its key, the next one takes the task. Independent deployment records are not available yet.'
                : 'None listed means the Command Center default. Independent deployment records are not available yet.' }}</span>
          </fieldset>
          <label class="check"><input v-model="form.canDelegate" type="checkbox"> Can hand tasks to other agents</label>
          <label class="check"><input v-model="form.active" type="checkbox"> Active</label>
          <p v-if="source" class="hint">Updated {{ ago(source.updatedAt) }}</p>
        </form>
        <template #footer>
          <button v-if="source" class="ghost danger-text" type="button" :disabled="busy" @click="remove">Delete</button>
          <span class="foot-spacer"></span>
          <button class="primary" type="submit" form="agent-form" :disabled="busy">{{ source ? 'Save' : 'Create agent' }}</button>
        </template>
      </QuickView>
    </div>
    </Transition>
  </Teleport>
</template>
