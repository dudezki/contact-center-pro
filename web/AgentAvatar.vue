<script setup lang="ts">
// An AI Layer agent's avatar (docs/UI-STANDARDS.md, "Shared components"): its picture, or its initials on a tone
// derived from the name when it has none or the picture fails to load. Decorative: the agent's name is always next
// to it, so it has no text of its own for screen readers.
import { computed, ref, watch } from 'vue';

const props = withDefaults(defineProps<{ name: string; src?: string | null; size?: 'sm' | 'md' | 'lg' }>(), { src: null, size: 'md' });
const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });
const initials = computed(() => props.name.split(/\s+/).filter((word) => /\w/.test(word)).map((word) => word.replace(/^\W+/, '')[0]).join('').slice(0, 2).toUpperCase() || 'AI');
const tone = computed(() => [...props.name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4);
</script>

<template>
  <span class="agent-avatar" :class="['is-' + size, src && !failed ? 'has-image' : 'tone-' + tone]" aria-hidden="true">
    <img v-if="src && !failed" :src="src" alt="" width="256" height="256" decoding="async" loading="lazy" @error="failed = true">
    <template v-else>{{ initials }}</template>
  </span>
</template>
