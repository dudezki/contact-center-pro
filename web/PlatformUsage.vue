<script setup lang="ts">
// Platform console, AI usage: language model tokens across every workspace for the last 30 days, by workspace,
// by provider and model, and by day (server/providers.ts, platformUsage). Platform admins only. Counts only.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, ApiError, type PlatformUsage } from './api';

const data = ref<PlatformUsage>();
const problem = ref('');
const controller = new AbortController();
const number = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : String(value);
const total = computed(() => data.value?.workspaces.reduce((sum, row) => sum + row.input + row.output, 0) ?? 0);
const peak = computed(() => Math.max(1, ...(data.value?.days.map((row) => row.tokens) ?? [])));

async function load() {
  try { data.value = await api<PlatformUsage>('/api/platform/ai-usage', 'GET', {}, controller.signal); problem.value = ''; }
  catch (reason) { if (!controller.signal.aborted) problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
  <div v-if="!data && !problem" class="skeleton" role="status"><span class="sr-only">Loading usage…</span><i></i><i></i><i></i></div>
  <template v-if="data">
    <section class="block" aria-labelledby="usage-days">
      <div class="block-head"><h2 id="usage-days">By day</h2><span>{{ number(total) }} tokens in 30 days</span></div>
      <p v-if="!data.days.length" class="empty">No language model usage in the last 30 days.</p>
      <ol v-else class="usage-bars" aria-label="Tokens per day">
        <li v-for="row in data.days" :key="row.day" :title="`${row.day}: ${row.tokens.toLocaleString()} tokens, ${row.runs} runs`">
          <span :style="{ height: Math.max(2, row.tokens / peak * 100) + '%' }"></span><span class="sr-only">{{ row.day }}: {{ row.tokens }} tokens</span></li>
      </ol>
    </section>

    <section class="block section-gap" aria-labelledby="usage-workspaces">
      <div class="block-head"><h2 id="usage-workspaces">By workspace</h2><span>{{ data.workspaces.length }}</span></div>
      <p v-if="!data.workspaces.length" class="empty">No workspace has used a model in the last 30 days.</p>
      <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="usage-workspaces">
        <thead><tr><th scope="col">Workspace</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Input tokens</th><th scope="col" class="num">Output tokens</th></tr></thead>
        <tbody><tr v-for="row in data.workspaces" :key="row.tenantId"><td>{{ row.workspace }}</td><td class="num">{{ row.runs }}</td><td class="num">{{ number(row.input) }}</td><td class="num">{{ number(row.output) }}</td></tr></tbody>
      </table></div>
    </section>

    <section class="block section-gap" aria-labelledby="usage-models">
      <div class="block-head"><h2 id="usage-models">By provider and model</h2><span>{{ data.models.length }}</span></div>
      <p v-if="!data.models.length" class="empty">No usage yet.</p>
      <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="usage-models">
        <thead><tr><th scope="col">Provider and model</th><th scope="col" class="num">Workspaces</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Input tokens</th><th scope="col" class="num">Output tokens</th></tr></thead>
        <tbody><tr v-for="row in data.models" :key="row.provider + row.model">
          <td>{{ row.provider ? `${row.provider} · ${row.model}` : 'Before per-model tracking' }}</td><td class="num">{{ row.workspaces }}</td><td class="num">{{ row.runs }}</td>
          <td class="num">{{ number(row.input) }}</td><td class="num">{{ number(row.output) }}</td></tr></tbody>
      </table></div>
    </section>
    <p class="hint section-note">Token counts as each provider reports them. Prices per model are not set yet, so there are no costs here.</p>
  </template>
</template>
