<script setup lang="ts">
// The AI Layer agent editor drawer, used by the AI Layer table (pencil, New agent) and an agent's profile page.
// Admins only; the server checks `ai_manage` and the agent's version on every save.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type AiAgent, type AiLayerView } from './api';
import { ago } from './labels';

const props = defineProps<{ tenant: string; view: Pick<AiLayerView, 'catalog' | 'roles' | 'providers'>; agent: AiAgent | null }>();
const emit = defineEmits<{ close: []; saved: [agent: AiAgent]; deleted: [name: string]; drawer: [open: boolean] }>();

const base = `/api/tenants/${props.tenant}/ai-agents`;
const source = props.agent;
const form = ref({
  name: source?.name ?? '', purpose: source?.purpose ?? '', instructions: source?.instructions ?? '', tools: [...(source?.tools ?? [])],
  allowedRoles: [...(source?.allowedRoles ?? [])], canDelegate: source?.canDelegate ?? false, provider: source?.provider ?? '', active: source?.active ?? true,
});
const problem = ref('');
const busy = ref(false);
const dirty = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

const roleLabel = (role: string) => role[0]!.toUpperCase() + role.slice(1);
const providerOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Command Center default', detail: 'whatever answers in the Command Center' },
  ...props.view.providers.map((item) => ({ value: item.provider, label: item.label, detail: item.model })),
]);

function close() {
  if (dirty.value && !window.confirm('Discard unsaved changes?')) return;
  emit('close');
}

async function save() {
  const value = form.value;
  if (!value.tools.length && !window.confirm('This agent has no data tools, so it can only reason over the task it is given. Save anyway?')) return;
  busy.value = true; problem.value = '';
  try {
    const saved = await api<AiAgent>(source ? `${base}/${source.id}` : base, source ? 'PATCH' : 'POST',
      { ...value, provider: value.provider || null, version: source?.version ?? 0 });
    dirty.value = false;
    emit('saved', saved);
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

async function remove() {
  if (!source || !window.confirm(`Delete ${source.name}? The Command Center stops handing it tasks right away.`)) return;
  busy.value = true; problem.value = '';
  try {
    await api(`${base}/${source.id}`, 'DELETE', {});
    dirty.value = false;
    emit('deleted', source.name);
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

onMounted(() => emit('drawer', true));
onBeforeUnmount(() => emit('drawer', false));
</script>

<template>
  <Teleport to="body">
    <Transition name="slide" appear>
    <div class="panel-layer">
      <QuickView :title="source ? form.name || 'Agent' : 'New agent'" :problem="problem" @close="close">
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
