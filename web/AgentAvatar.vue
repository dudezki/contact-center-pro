<script setup lang="ts">
// The avatar of an AI Layer agent, a person or a team (docs/UI-STANDARDS.md, "Shared components"): its picture, or
// its initials on a tone derived from the name when it has none or the picture fails to load. Words split on spaces
// and hyphens ("Billing desk" BD, "ns-agent" NA, "leo.tan" L). Decorative: the name is always next to it or in the
// control's label, so it has no text of its own for screen readers. Inside a stack (.staff-dot, .avatar-row) it gets a
// ring in the surface colour so overlapping circles stay apart.
import { computed, ref, watch } from 'vue';

const props = withDefaults(defineProps<{ name: string; src?: string | null; size?: 'xs' | 'sm' | 'md' | 'lg' }>(), { src: null, size: 'md' });
const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });
const initials = computed(() => props.name.split(/[\s-]+/).filter((word) => /\w/.test(word)).map((word) => word.replace(/^\W+/, '')[0]).join('').slice(0, 2).toUpperCase() || 'AI');
const tone = computed(() => [...props.name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4);
</script>

<template>
  <span class="agent-avatar" :class="['is-' + size, src && !failed ? 'has-image' : 'tone-' + tone]" aria-hidden="true">
    <img v-if="src && !failed" :src="src" alt="" width="256" height="256" decoding="async" loading="lazy" @error="failed = true">
    <template v-else>{{ initials }}</template>
  </span>
</template>
