<script setup lang="ts">
// Calls by day (or by hour for today) on the Analytics page: stacked columns, inbound under outbound. Built per
// the chart rules in docs/25-analytics.md: columns at most 24px wide with a 4px rounded top, a 2px surface gap
// between the two parts, hairline grid, a legend, and a tooltip with every series on hover or keyboard focus.
// "Table" shows the same numbers as a table, so nothing depends on colour or on hovering.
// Geometry is computed from the measured width rather than a scaled viewBox so text stays at its real size.
// Positions are set as SVG attributes and the tooltip's place from script (element.style), which the CSP allows.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { Bucket } from './Analytics.vue';

const props = defineProps<{ series: Bucket[]; bucket: 'hour' | 'day'; heading: string; headingId: string }>();

const box = ref<HTMLElement>();
const width = ref(800);
const active = ref<number | null>(null);
const asTable = ref(false);
let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => { width.value = Math.max(280, Math.round(entry.contentRect.width)); });
  if (box.value) observer.observe(box.value);
});
onBeforeUnmount(() => observer?.disconnect());

const height = computed(() => width.value < 560 ? 150 : 210);
const top = 10, axis = 40, bottom = 26;
const max = computed(() => Math.max(0, ...props.series.map((item) => item.inbound + item.outbound)));
// Clean ticks: a step of 1, 2 or 5 times a power of ten, four or five lines high.
const step = computed(() => {
  if (!max.value) return 1;
  const rough = max.value / 4, power = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= rough)!;
});
const ceiling = computed(() => Math.max(step.value, Math.ceil(max.value / step.value) * step.value));
const ticks = computed(() => Array.from({ length: Math.round(ceiling.value / step.value) + 1 }, (_, index) => index * step.value));
const y = (value: number) => top + height.value - value / ceiling.value * height.value;
const band = computed(() => (width.value - axis) / Math.max(1, props.series.length));
const barWidth = computed(() => Math.max(2, Math.min(24, band.value * 0.56)));
const compact = (value: number) => value >= 10_000 ? `${Math.round(value / 100) / 10}K`.replace('.0K', 'K') : value.toLocaleString();

// Buckets are UTC hours or days (server/analytics.ts), so labels read them in UTC.
const label = (at: string, long = false) => props.bucket === 'hour'
  ? new Date(at).toLocaleTimeString([], { hour: 'numeric', timeZone: 'UTC' })
  : new Date(at).toLocaleDateString([], long ? { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });
// Show as many x labels as fit, evenly spaced, always including the last bucket.
const labelEvery = computed(() => Math.max(1, Math.ceil(62 / band.value)));
const showLabel = (index: number) => (props.series.length - 1 - index) % labelEvery.value === 0;

const columns = computed(() => props.series.map((item, index) => {
  const x = axis + band.value * index + (band.value - barWidth.value) / 2;
  const base = y(0);
  const inboundTop = y(item.inbound);
  const gap = item.inbound && item.outbound ? 2 : 0;
  const outboundHeight = Math.max(0, base - y(item.outbound) - gap);
  return {
    item, index, x, centre: x + barWidth.value / 2,
    inbound: item.inbound ? { y: inboundTop, h: base - inboundTop, rounded: !item.outbound } : null,
    outbound: item.outbound ? { y: inboundTop - gap - outboundHeight, h: Math.max(1, outboundHeight) } : null,
  };
}));

// A path for a column part: square at the bottom, 4px rounded top when it is the top of the stack.
function part(x: number, top: number, h: number, rounded: boolean) {
  const w = barWidth.value, r = rounded ? Math.min(4, w / 2, h) : 0;
  return `M${x},${top + h}V${top + r}${r ? `Q${x},${top} ${x + r},${top}` : ''}H${x + w - r}${r ? `Q${x + w},${top} ${x + w},${top + r}` : ''}V${top + h}Z`;
}

const tip = ref<HTMLElement>();
const current = computed(() => active.value === null ? null : columns.value[active.value] ?? null);
function point(event: PointerEvent) {
  const svg = event.currentTarget as SVGElement;
  const left = svg.getBoundingClientRect().left;
  const index = Math.floor((event.clientX - left - axis) / band.value);
  active.value = index >= 0 && index < props.series.length ? index : null;
  place();
}
function place() {
  requestAnimationFrame(() => {
    if (!tip.value || !current.value) return;
    const room = width.value - current.value.centre;
    const tipWidth = tip.value.offsetWidth;
    tip.value.style.left = `${room > tipWidth + 24 ? current.value.centre + 14 : current.value.centre - tipWidth - 14}px`;
  });
}
function key(event: KeyboardEvent) {
  const last = props.series.length - 1;
  const moves: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
  if (event.key in moves) active.value = Math.min(last, Math.max(0, (active.value ?? (moves[event.key] > 0 ? -1 : last + 1)) + moves[event.key]));
  else if (event.key === 'Home') active.value = 0;
  else if (event.key === 'End') active.value = last;
  else if (event.key === 'Escape') active.value = null;
  else return;
  event.preventDefault();
  place();
}
const summary = computed(() => {
  const total = props.series.reduce((sum, item) => sum + item.inbound + item.outbound, 0);
  const busiest = props.series.reduce((best, item) => item.inbound + item.outbound > best.inbound + best.outbound ? item : best, props.series[0]);
  return total && busiest ? `${props.heading}: ${total.toLocaleString()} calls, busiest ${label(busiest.at, true)} with ${(busiest.inbound + busiest.outbound).toLocaleString()}. Use the arrow keys to read each ${props.bucket}.` : `${props.heading}: no calls in this period.`;
});
const readout = computed(() => current.value ? `${label(current.value.item.at, true)}: ${current.value.item.outbound.toLocaleString()} outbound, ${current.value.item.inbound.toLocaleString()} inbound, ${current.value.item.answered.toLocaleString()} answered` : '');
</script>

<template>
  <div class="block-head analytics-chart-head">
    <h2 :id="headingId">{{ heading }}</h2>
    <ul class="analytics-legend" aria-label="Legend">
      <li><span class="analytics-swatch viz-inbound" aria-hidden="true"></span>Inbound</li>
      <li><span class="analytics-swatch viz-outbound" aria-hidden="true"></span>Outbound</li>
    </ul>
    <button class="ghost analytics-table-toggle" type="button" :aria-pressed="asTable" @click="asTable = !asTable">{{ asTable ? 'Chart' : 'Table' }}</button>
  </div>
  <div v-show="!asTable" ref="box" class="analytics-chart">
    <svg :width="width" :height="top + height + bottom" class="analytics-svg" role="img" tabindex="0" :aria-label="summary"
      @pointermove="point" @pointerleave="active = null" @keydown="key" @blur="active = null">
      <g aria-hidden="true">
        <g v-for="value in ticks" :key="value">
          <line :x1="axis" :x2="width" :y1="y(value) + .5" :y2="y(value) + .5" :class="value === 0 ? 'axis-base' : 'axis-grid'" />
          <text :x="axis - 8" :y="y(value) + 4" class="axis-label" text-anchor="end">{{ compact(value) }}</text>
        </g>
        <line v-if="current" :x1="current.centre + .5" :x2="current.centre + .5" :y1="top" :y2="y(0)" class="axis-cross" />
        <g v-for="column in columns" :key="column.item.at" :class="{ dim: active !== null && active !== column.index }">
          <path v-if="column.inbound" :d="part(column.x, column.inbound.y, column.inbound.h, column.inbound.rounded)" class="viz-inbound" />
          <path v-if="column.outbound" :d="part(column.x, column.outbound.y, column.outbound.h, true)" class="viz-outbound" />
          <text v-if="showLabel(column.index)" :x="column.centre" :y="top + height + 18" class="axis-label" text-anchor="middle">{{ label(column.item.at) }}</text>
        </g>
      </g>
    </svg>
    <div v-if="current" ref="tip" class="analytics-tip" aria-hidden="true">
      <span class="analytics-tip-date">{{ label(current.item.at, true) }}{{ bucket === 'hour' ? ' (UTC)' : '' }}</span>
      <span><i class="viz-outbound"></i><strong>{{ current.item.outbound.toLocaleString() }}</strong> Outbound</span>
      <span><i class="viz-inbound"></i><strong>{{ current.item.inbound.toLocaleString() }}</strong> Inbound</span>
      <span><strong>{{ current.item.answered.toLocaleString() }}</strong> answered</span>
    </div>
    <p class="sr-only" aria-live="polite">{{ readout }}</p>
  </div>
  <div v-if="asTable" class="table-wrap"><table v-cards class="inbox analytics-table">
    <thead><tr><th scope="col">{{ bucket === 'hour' ? 'Hour (UTC)' : 'Day' }}</th><th scope="col" class="numeric">Inbound</th><th scope="col" class="numeric">Outbound</th><th scope="col" class="numeric">Answered</th></tr></thead>
    <tbody><tr v-for="item in series" :key="item.at"><td>{{ label(item.at, true) }}</td><td class="numeric">{{ item.inbound.toLocaleString() }}</td><td class="numeric">{{ item.outbound.toLocaleString() }}</td><td class="numeric">{{ item.answered.toLocaleString() }}</td></tr></tbody>
  </table></div>
</template>
