<script setup lang="ts">
// The live call marker (docs/UI-STANDARDS.md, "Shared components"): a red dot inside a halo that pulses outward,
// for campaign rows, stat cards and anywhere a call is ringing or connected now. Without `live` it is the small
// grey idle dot, so a column of them lines up. Under reduced motion the halo stays still (web/style.css).
// An empty label makes it decorative (aria-hidden), for places where the text beside it already says "live".
withDefaults(defineProps<{ size?: 'sm' | 'md'; live?: boolean; label?: string }>(), { size: 'md', live: true, label: 'Live call in progress' });
</script>

<template>
  <span v-if="live" class="live-indicator" :class="'is-' + size" :role="label ? 'img' : undefined" :aria-label="label || undefined" :aria-hidden="label ? undefined : 'true'"><span class="live-indicator-halo" aria-hidden="true"></span></span>
  <span v-else class="live-indicator is-idle" :class="'is-' + size" aria-hidden="true"></span>
</template>
