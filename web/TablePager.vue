<script setup lang="ts">
// The footer under a long list (docs/UI-STANDARDS.md, "Tables"): "Showing 1–25 of 48" and Previous, page numbers and
// Next. Paging is done by the parent on rows it already has; this only shows and changes the page. It hides when
// everything fits on one page.
import { computed } from 'vue';

const props = defineProps<{ total: number; pageSize: number; label?: string }>();
const page = defineModel<number>('page', { required: true });
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));
// Up to seven buttons: first, last, the current page and its neighbours, with gaps marked.
const numbers = computed(() => {
  const count = pages.value;
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1);
  const keep = new Set([1, count, page.value - 1, page.value, page.value + 1].filter((value) => value >= 1 && value <= count));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  sorted.forEach((value, index) => { if (index && value - sorted[index - 1]! > 1) out.push('gap'); out.push(value); });
  return out;
});
const first = computed(() => (page.value - 1) * props.pageSize + 1);
const last = computed(() => Math.min(props.total, page.value * props.pageSize));
const go = (value: number) => { page.value = Math.min(pages.value, Math.max(1, value)); };
</script>

<template>
  <nav v-if="total > pageSize" class="table-pager" :aria-label="label ?? 'Pages'">
    <p class="table-pager-count">Showing {{ first }}–{{ last }} of {{ total }}</p>
    <div class="table-pager-pages">
      <button type="button" class="ghost table-pager-step" :disabled="page <= 1" @click="go(page - 1)"><span aria-hidden="true">‹</span> Previous</button>
      <template v-for="(value, index) in numbers" :key="index">
        <span v-if="value === 'gap'" class="table-pager-gap" aria-hidden="true">…</span>
        <button v-else type="button" class="ghost table-pager-num" :aria-current="value === page ? 'page' : undefined" :aria-label="'Page ' + value" @click="go(value)">{{ value }}</button>
      </template>
      <button type="button" class="ghost table-pager-step" :disabled="page >= pages" @click="go(page + 1)">Next <span aria-hidden="true">›</span></button>
    </div>
  </nav>
</template>
