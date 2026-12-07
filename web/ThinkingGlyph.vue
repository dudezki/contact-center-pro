<script setup lang="ts">
// The assistant's working mark: a 3×3 grid of dots whose rhythm says what it is doing. Thinking twinkles at
// random, reading sweeps diagonally, an agent assignment circles the ring, writing scans row by row. Every few
// seconds the timings are drawn again, so the mark never settles into one loop. Delays are set on element.style
// (allowed by the page's Content-Security-Policy, which forbids style attributes in markup).
// Decorative: the summary text beside it carries the meaning, and reduced motion holds the dots still.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

export type GlyphPhase = 'think' | 'read' | 'agent' | 'write';
const props = defineProps<{ phase: GlyphPhase }>();
const dots = ref<SVGCircleElement[]>([]);
// Ring order for the orbit: around the edge, clockwise from the top left.
const ring = [0, 1, 2, 5, 8, 7, 6, 3];

function draw() {
  dots.value.forEach((dot, index) => {
    const x = index % 3, y = Math.floor(index / 3);
    let delay: number, duration = 1.2;
    if (props.phase === 'read') delay = (x + y) * 0.14;
    else if (props.phase === 'write') { delay = y * 0.22 + x * 0.06; duration = 1.4; }
    else if (props.phase === 'agent') { const at = ring.indexOf(index); delay = at < 0 ? 0 : at * 0.12; duration = at < 0 ? 2 : 0.96; }
    else { delay = Math.random() * 1.2; duration = 0.9 + Math.random() * 0.9; }
    dot.style.animationDelay = `-${delay.toFixed(2)}s`;
    dot.style.animationDuration = `${duration.toFixed(2)}s`;
  });
}

let timer: number | undefined;
onMounted(() => { draw(); timer = window.setInterval(() => { if (props.phase === 'think') draw(); }, 2400); });
onBeforeUnmount(() => window.clearInterval(timer));
watch(() => props.phase, draw);
</script>

<template>
  <svg class="tg" :class="'tg-' + phase" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false">
    <circle v-for="index in 9" :key="index" ref="dots" class="tg-dot" :class="{ 'tg-core': index === 5 }"
      :cx="3 + ((index - 1) % 3) * 6" :cy="3 + Math.floor((index - 1) / 3) * 6" r="1.7" />
  </svg>
</template>
