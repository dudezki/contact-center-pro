<script setup lang="ts">
// Settings, System Logs: the workspace's unified AI and platform log (server/traces.ts), for workspace admins.
// Command Center questions, agent hand-offs, calls and platform actions, newest first; each opens its run tree.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import RunLog from './RunLog.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type LogRun } from './api';

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();

const runs = ref<LogRun[]>([]);
const more = ref(false);
const loading = ref(true);
const problem = ref('');
const type = ref('');
const status = ref('');
const search = ref('');
const typeOptions: SelectOption[] = [
  { value: '', label: 'All types' }, { value: 'chain', label: 'Command Center', detail: 'Questions and their steps' },
  { value: 'agent', label: 'Agent hand-offs' }, { value: 'voice', label: 'Calls', detail: 'Test and phone calls' },
  { value: 'event', label: 'Platform events', detail: 'Setup and workspace actions' },
];
const statusOptions: SelectOption[] = [{ value: '', label: 'Any status' }, { value: 'success', label: 'Success' }, { value: 'error', label: 'Error' }, { value: 'running', label: 'Running' }];

let controller = new AbortController();
async function load(append = false) {
  controller.abort(); controller = new AbortController();
  loading.value = true; problem.value = '';
  const query = new URLSearchParams();
  if (type.value) query.set('type', type.value);
  if (status.value) query.set('status', status.value);
  if (search.value.trim()) query.set('q', search.value.trim());
  if (append && runs.value.length) query.set('before', runs.value.at(-1)!.startedAt);
  try {
    const page = await api<{ runs: LogRun[]; more: boolean }>(`/api/tenants/${props.tenant}/logs?${query}`, 'GET', {}, controller.signal);
    runs.value = append ? [...runs.value, ...page.runs] : page.runs;
    more.value = page.more;
  } catch (reason) {
    if (controller.signal.aborted) return;
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  } finally { if (!controller.signal.aborted) loading.value = false; }
}
let timer: ReturnType<typeof setTimeout> | undefined;
watch([type, status], () => load());
watch(search, () => { clearTimeout(timer); timer = setTimeout(() => load(), 300); });
onMounted(() => load());
onBeforeUnmount(() => { controller.abort(); clearTimeout(timer); });
</script>

<template>
  <div class="system-logs">
    <div class="toolbar system-logs-filters" role="search">
      <label class="sr-only" for="system-logs-search">Search logs</label>
      <input id="system-logs-search" v-model="search" type="search" maxlength="80" placeholder="Search names, inputs and outputs" autocomplete="off">
      <UiSelect v-model="type" label="Type" :options="typeOptions" />
      <UiSelect v-model="status" label="Status" :options="statusOptions" />
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load()">Try again</button></p>
    <div v-if="loading && !runs.length" class="skeleton" role="status"><span class="sr-only">Loading logs…</span><i></i></div>
    <RunLog v-else :tenant="tenant" :runs="runs" member-links empty="Nothing logged yet for these filters." @navigate="(url) => emit('navigate', url)" />
    <button v-if="more" class="ghost small system-logs-more" type="button" :disabled="loading" @click="load(true)">{{ loading ? 'Loading…' : 'Load older' }}</button>
    <p class="hint">Logs keep a 200-character preview of each step's input and output, never full prompts or results, and are kept for 90 days.</p>
  </div>
</template>
