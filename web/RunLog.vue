<script setup lang="ts">
// A list of runs from the unified AI and platform log (server/traces.ts), shown like a LangSmith trace list: one row
// per top-level run with its type, status, duration and tokens. Opening a row loads its trace and shows the run tree
// (model calls, data tool reads, nested hand-offs) with each step's 200-character input and output previews.
// Used by an agent's Logs tab and by Settings, System Logs.
import { ref } from 'vue';
import Icon from './Icon.vue';
import { api, ApiError, type LogRun } from './api';
import { ago } from './labels';

const props = defineProps<{ tenant: string; runs: LogRun[]; empty: string; memberLinks?: boolean }>();
const emit = defineEmits<{ navigate: [url: string] }>();

const typeLabels: Record<LogRun['type'], string> = { chain: 'Chain', agent: 'Agent', llm: 'LLM', tool: 'Tool', voice: 'Voice', event: 'Event' };
const typeIcons: Record<LogRun['type'], string> = { chain: 'command', agent: 'ai', llm: 'agents', tool: 'analytics', voice: 'calls', event: 'history' };
const statusLabels: Record<LogRun['status'], [string, string]> = { success: ['Success', 'is-ready'], error: ['Error', 'lead-lost'], running: ['Running', 'is-open'] };

// Opened traces, by run id: their runs, loading state or problem.
type Opened = { runs?: LogRun[]; problem?: string };
const opened = ref<Record<string, Opened>>({});
async function toggle(run: LogRun) {
  if (opened.value[run.id]) { delete opened.value[run.id]; return; }
  opened.value[run.id] = {};
  // An event or call has no steps; its own fields are the detail.
  if (!run.steps) { opened.value[run.id] = { runs: [] }; return; }
  try {
    const trace = await api<{ runs: LogRun[] }>(`/api/tenants/${props.tenant}/logs/${run.traceId}`);
    if (opened.value[run.id]) opened.value[run.id] = { runs: trace.runs };
  } catch (reason) {
    if (opened.value[run.id]) opened.value[run.id] = { problem: reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.' };
  }
}
// The steps under a run, depth first, with their depth for indenting.
function tree(root: LogRun, runs: LogRun[]) {
  const out: { run: LogRun; depth: number }[] = [];
  const walk = (parent: string, depth: number) => {
    for (const run of runs.filter((item) => item.parentId === parent)) { out.push({ run, depth }); walk(run.id, depth + 1); }
  };
  walk(root.id, 1);
  return out;
}
function duration(run: LogRun) {
  if (!run.endedAt) return '';
  const ms = Date.parse(run.endedAt) - Date.parse(run.startedAt);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}
const tokens = (run: LogRun) => run.tokens || ((run.inputTokens ?? 0) + (run.outputTokens ?? 0));
const number = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 10_000 ? `${Math.round(value / 1000)}k` : value.toLocaleString();
function facts(run: LogRun) {
  return [
    run.agent && run.type !== 'agent' ? run.agent.name : '',
    run.model ? [run.provider, run.model].filter(Boolean).join(' · ') : run.provider ?? '',
    duration(run),
    tokens(run) ? `${number(tokens(run))} tokens` : '',
    run.steps ? `${run.steps} ${run.steps === 1 ? 'step' : 'steps'}` : '',
  ].filter(Boolean);
}
const memberUrl = (slug: string) => `/workspaces/${props.tenant}/members/${slug}`;
const metaEntries = (run: LogRun) => Object.entries(run.metadata ?? {}).filter(([, value]) => value !== null && value !== '' && !(Array.isArray(value) && !value.length));
const show = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value);
</script>

<template>
  <ol v-if="runs.length" class="run-log">
    <li v-for="run in runs" :key="run.id" :class="['run-' + run.type, { open: opened[run.id] }]">
      <button type="button" class="run-row" :aria-expanded="!!opened[run.id]" @click="toggle(run)">
        <span class="run-mark" aria-hidden="true"><Icon :name="typeIcons[run.type]" /></span>
        <span class="run-main">
          <span class="run-title"><strong>{{ run.name }}</strong><span class="run-type">{{ typeLabels[run.type] }}</span>
            <span class="status" :class="statusLabels[run.status][1]">{{ statusLabels[run.status][0] }}</span></span>
          <span v-if="run.input || run.output || run.error" class="run-preview">{{ run.error ?? run.input ?? run.output }}</span>
          <span class="run-facts"><time :datetime="run.startedAt" :title="new Date(run.startedAt).toLocaleString()">{{ ago(run.startedAt) }}</time>
            <span v-if="run.by">{{ run.by.name }}</span><span v-for="fact in facts(run)" :key="fact">{{ fact }}</span></span>
        </span>
        <Icon :name="opened[run.id] ? 'up' : 'down'" />
      </button>
      <div v-if="opened[run.id]" class="run-detail">
        <dl class="run-io">
          <div v-if="run.input"><dt>Input</dt><dd>{{ run.input }}</dd></div>
          <div v-if="run.output"><dt>Output</dt><dd>{{ run.output }}</dd></div>
          <div v-if="run.error"><dt>Error</dt><dd>{{ run.error }}</dd></div>
          <div v-for="[key, value] in metaEntries(run)" :key="key"><dt>{{ key }}</dt><dd>{{ show(value) }}</dd></div>
          <div><dt>Trace</dt><dd class="mono">{{ run.traceId }}</dd></div>
          <div v-if="run.by && memberLinks"><dt>By</dt><dd><a :href="memberUrl(run.by.slug)" @click.prevent="emit('navigate', memberUrl(run.by.slug))">{{ run.by.name }}</a></dd></div>
        </dl>
        <p v-if="opened[run.id]!.problem" class="alert" role="alert">{{ opened[run.id]!.problem }}</p>
        <div v-else-if="run.steps && !opened[run.id]!.runs" class="skeleton" role="status"><span class="sr-only">Loading the trace…</span><i></i></div>
        <ol v-else-if="opened[run.id]!.runs?.length" class="run-tree" aria-label="Steps in this run">
          <li v-for="{ run: step, depth } in tree(run, opened[run.id]!.runs!)" :key="step.id" :style="{ '--depth': depth }" :class="'run-' + step.type">
            <details>
              <summary>
                <span class="run-mark" aria-hidden="true"><Icon :name="typeIcons[step.type]" /></span>
                <strong>{{ step.name }}</strong><span class="run-type">{{ typeLabels[step.type] }}</span>
                <span v-if="step.status !== 'success'" class="status" :class="statusLabels[step.status][1]">{{ statusLabels[step.status][0] }}</span>
                <span class="run-facts"><span v-for="fact in facts(step)" :key="fact">{{ fact }}</span></span>
              </summary>
              <dl class="run-io">
                <div v-if="step.input"><dt>Input</dt><dd>{{ step.input }}</dd></div>
                <div v-if="step.output"><dt>Output</dt><dd>{{ step.output }}</dd></div>
                <div v-if="step.error"><dt>Error</dt><dd>{{ step.error }}</dd></div>
                <div v-for="[key, value] in metaEntries(step)" :key="key"><dt>{{ key }}</dt><dd>{{ show(value) }}</dd></div>
              </dl>
            </details>
          </li>
        </ol>
      </div>
    </li>
  </ol>
  <p v-else class="empty">{{ empty }}</p>
</template>
