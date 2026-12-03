<script setup lang="ts">
// An AI Layer agent's linked Vapi assistant (admins, workspaces on the Vapi backend). The assistant is selected from
// the tenant's Vapi account; its model, tools and voice remain there, while AI Layer instructions control behavior.
// The server checks the assistant exists in the workspace's own Vapi account (server/vapi.ts, docs/19-vapi.md).
// "Create in Vapi" makes a new assistant for this agent in that account instead, copying the model, tools, voice and
// transcriber of a template assistant (the workspace default unless another is picked), and links it.
import { computed, onMounted, ref } from 'vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { toast } from './toasts';

type Assistant = { id: string; name: string; model: string | null; transcriber: string | null; voice: string | null; updatedAt: string | null };
type View = { assistantId: string | null; assistantName: string | null; defaultAssistantId: string | null; assistants: Assistant[]; problem: string | null };

const props = defineProps<{ tenant: string; agentId: string; telephonyPage: string }>();
const emit = defineEmits<{ navigate: [url: string]; saved: [] }>();
const base = `/api/tenants/${props.tenant}/ai-agents/${props.agentId}/voice/vapi`;
const view = ref<View>();
const form = ref({ assistantId: '' });
const creating = ref(false);
const templateId = ref('');
const problem = ref('');
const busy = ref(false);
const messages: Record<string, string> = {
  vapi_not_connected: 'Vapi is not connected yet.',
  vapi_auth_failed: 'Vapi refused the private API key.',
  vapi_unreachable: 'Vapi did not answer, so your assistants could not be listed.',
  vapi_failed: 'Vapi could not list your assistants.',
};

function openCreate() {
  templateId.value = view.value?.defaultAssistantId ?? '';
  creating.value = true;
}
async function create() {
  busy.value = true;
  try {
    const next = await api<View>(base, 'POST', { templateId: templateId.value || null });
    show(next);
    creating.value = false;
    emit('saved');
    toast.success(`Created ${next.assistantName ?? 'the assistant'} in Vapi and linked it to this agent.`);
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); } finally { busy.value = false; }
}
const templateOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Vapi defaults', detail: 'No template' },
  ...(view.value?.assistants ?? []).map((item) => ({ value: item.id, label: item.name, detail: item.id === view.value?.defaultAssistantId ? 'Workspace default' : item.model ?? undefined })),
]);

function show(next: View) {
  view.value = next;
  form.value = { assistantId: next.assistantId ?? '' };
}
async function load() {
  try { show(await api<View>(base)); problem.value = ''; } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
async function save() {
  busy.value = true;
  try {
    show(await api<View>(base, 'PUT', { assistantId: form.value.assistantId || null }));
    emit('saved');
    toast.success(form.value.assistantId ? 'Linked. New calls to this agent use the Vapi assistant.' : 'Unlinked.');
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); } finally { busy.value = false; }
}

const assistantOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Not linked', detail: 'This agent does not take Vapi calls' },
  ...(view.value?.assistants ?? []).map((item) => ({ value: item.id, label: item.name, detail: item.id === view.value?.defaultAssistantId ? 'Workspace default' : item.model ?? undefined })),
  // A linked assistant Vapi no longer lists stays visible, so it is clear what is linked.
  ...(view.value?.assistantId && !view.value.assistants.some((item) => item.id === view.value!.assistantId)
    ? [{ value: view.value.assistantId, label: view.value.assistantName ?? view.value.assistantId, detail: 'Not found in Vapi now' }] : []),
]);
const selected = computed(() => view.value?.assistants.find((item) => item.id === form.value.assistantId));
const dirty = computed(() => !!view.value && form.value.assistantId !== (view.value.assistantId ?? ''));
onMounted(load);
</script>

<template>
  <section class="agent-vapi" aria-labelledby="agent-vapi-title">
    <div class="block-head"><h3 id="agent-vapi-title">Vapi assistant</h3><span>built in your Vapi dashboard</span></div>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading your Vapi assistants…</span><i></i></div>
    <template v-if="view">
      <p v-if="view.problem" class="hint warn">{{ messages[view.problem] ?? messages.vapi_failed }}
        <a class="row-link" :href="telephonyPage" @click.prevent="emit('navigate', telephonyPage)">Check Telephony</a></p>
      <form class="agent-vapi-form" @submit.prevent="save">
        <label>Assistant<UiSelect v-model="form.assistantId" label="Vapi assistant" :options="assistantOptions" :disabled="busy" /></label>
        <div class="agent-vapi-actions">
          <button class="primary small" type="submit" :disabled="busy || !dirty">Save</button>
          <button v-if="!view.problem && !creating" class="ghost small" type="button" :disabled="busy" @click="openCreate">Create in Vapi</button>
        </div>
      </form>
      <form v-if="creating" class="agent-vapi-form agent-vapi-create" aria-label="Create a Vapi assistant" @submit.prevent="create">
        <label>Copy model, tools and voice from<UiSelect v-model="templateId" label="Template assistant" :options="templateOptions" :disabled="busy" /></label>
        <p class="hint">A new assistant named after this agent is created in your Vapi account and linked here. Its prompt comes from the AI Layer on every call.</p>
        <div class="agent-vapi-actions">
          <button class="primary small" type="submit" :disabled="busy">{{ busy ? 'Creating…' : 'Create and link' }}</button>
          <button class="ghost small" type="button" :disabled="busy" @click="creating = false">Cancel</button>
        </div>
      </form>
      <dl v-if="selected" class="agent-vapi-facts">
        <div><dt>Transcriber</dt><dd>{{ selected.transcriber ?? '–' }}</dd></div>
        <div><dt>Model</dt><dd>{{ selected.model ?? '–' }}</dd></div>
        <div><dt>Voice</dt><dd>{{ selected.voice ?? '–' }}</dd></div>
      </dl>
      <p class="hint">AI Layer instructions and greeting control the assistant's behavior. Its model, tools and voice are kept from <a class="row-link" href="https://dashboard.vapi.ai" target="_blank" rel="noopener">your Vapi dashboard</a>.</p>
    </template>
  </section>
</template>
