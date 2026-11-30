<script setup lang="ts">
// An AI Layer agent's linked Vapi assistant (admins, workspaces on the Vapi backend). The assistant itself, with its
// persona, prompt, voice and tools, is built in the tenant's own Vapi dashboard; here it is picked from their live
// list and the agent's voice profile is applied per call as chosen. The server checks the assistant exists in the
// workspace's own Vapi account (server/vapi.ts, docs/19-vapi.md).
import { computed, onMounted, ref } from 'vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';

type Assistant = { id: string; name: string; firstMessage: string | null; model: string | null; voice: string | null; updatedAt: string | null };
type View = { assistantId: string | null; assistantName: string | null; override: 'none' | 'append' | 'replace'; assistants: Assistant[]; problem: string | null };

const props = defineProps<{ tenant: string; agentId: string; telephonyPage: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();
const base = `/api/tenants/${props.tenant}/ai-agents/${props.agentId}/voice/vapi`;
const view = ref<View>();
const form = ref({ assistantId: '', override: 'append' });
const problem = ref('');
const notice = ref('');
const busy = ref(false);
const messages: Record<string, string> = {
  vapi_not_connected: 'Vapi is not connected yet.',
  vapi_auth_failed: 'Vapi refused the private API key.',
  vapi_unreachable: 'Vapi did not answer, so your assistants could not be listed.',
  vapi_failed: 'Vapi could not list your assistants.',
};

function show(next: View) {
  view.value = next;
  form.value = { assistantId: next.assistantId ?? '', override: next.override };
}
async function load() {
  try { show(await api<View>(base)); problem.value = ''; } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
async function save() {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    show(await api<View>(base, 'PUT', { assistantId: form.value.assistantId || null, override: form.value.override }));
    notice.value = form.value.assistantId ? 'Linked. New calls to this agent use the Vapi assistant.' : 'Unlinked.';
  } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; } finally { busy.value = false; }
}

const assistantOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Not linked', detail: 'This agent does not take Vapi calls' },
  ...(view.value?.assistants ?? []).map((item) => ({ value: item.id, label: item.name, detail: item.model ?? undefined })),
  // A linked assistant Vapi no longer lists stays visible, so it is clear what is linked.
  ...(view.value?.assistantId && !view.value.assistants.some((item) => item.id === view.value!.assistantId)
    ? [{ value: view.value.assistantId, label: view.value.assistantName ?? view.value.assistantId, detail: 'Not found in Vapi now' }] : []),
]);
const overrideOptions: SelectOption[] = [
  { value: 'append', label: 'Add our profile', detail: 'Its prompt, plus our goal, instructions, facts, campaign context and guardrails; our greeting' },
  { value: 'replace', label: 'Replace its prompt', detail: 'Our voice profile instead of its prompt; our greeting' },
  { value: 'none', label: 'Use as built', detail: 'Only campaign details, as {{variables}} its prompt can use' },
];
// The variables server/vapi.ts sends with every call, written the way a Vapi prompt uses them.
const variableNames = ['campaign_name', 'campaign_goal', 'agent_name', 'workspace_name', 'call_direction'].map((name) => `{{${name}}}`);
const selected = computed(() => view.value?.assistants.find((item) => item.id === form.value.assistantId));
const dirty = computed(() => !!view.value && (form.value.assistantId !== (view.value.assistantId ?? '') || form.value.override !== view.value.override));
onMounted(load);
</script>

<template>
  <section class="agent-vapi" aria-labelledby="agent-vapi-title">
    <div class="block-head"><h3 id="agent-vapi-title">Vapi assistant</h3><span>built in your Vapi dashboard</span></div>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading your Vapi assistants…</span><i></i></div>
    <template v-if="view">
      <p v-if="view.problem" class="hint warn">{{ messages[view.problem] ?? messages.vapi_failed }}
        <a class="row-link" :href="telephonyPage" @click.prevent="emit('navigate', telephonyPage)">Check Telephony</a></p>
      <form class="agent-vapi-form" @submit.prevent="save">
        <label>Assistant<UiSelect v-model="form.assistantId" label="Vapi assistant" :options="assistantOptions" :disabled="busy" /></label>
        <label>Our voice profile<UiSelect v-model="form.override" label="How the voice profile applies" :options="overrideOptions" :disabled="busy || !form.assistantId" /></label>
        <div class="agent-vapi-actions"><button class="primary small" type="submit" :disabled="busy || !dirty">Save</button></div>
      </form>
      <dl v-if="selected" class="agent-vapi-facts">
        <div><dt>Model</dt><dd>{{ selected.model ?? '–' }}</dd></div>
        <div><dt>Voice</dt><dd>{{ selected.voice ?? '–' }}</dd></div>
        <div class="wide"><dt>First message in Vapi</dt><dd>{{ selected.firstMessage ?? 'None (it waits for the caller)' }}</dd></div>
      </dl>
      <p class="hint">Persona, prompt, voice and tools are edited in <a class="row-link" href="https://dashboard.vapi.ai" target="_blank" rel="noopener">your Vapi dashboard</a>.
        Tools, model and voice always stay as built there. Every call carries these variables for its prompt:
        <template v-for="(name, index) in variableNames" :key="name"><span class="mono">{{ name }}</span>{{ index < variableNames.length - 1 ? ', ' : '.' }}</template></p>
    </template>
  </section>
</template>
