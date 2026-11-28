<script setup lang="ts">
defineProps<{ name: string }>();
const paths: Record<string, string> = {
  overview: 'M4 4h6.5v8H4zM13.5 4H20v4.5h-6.5zM13.5 11.5H20V20h-6.5zM4 15h6.5v5H4z',
  conversations: 'M4.5 5.5h15v10h-9l-4.5 3.5v-3.5H4.5z',
  analytics: 'M4 20h16M7 16.5V11M12 16.5V6M17 16.5v-4',
  exports: 'M12 4v10m0 0-3.5-3.5M12 14l3.5-3.5M5 16.5V20h14v-3.5',
  members: 'M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3.5 20a6 6 0 0 1 12 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.5a6 6 0 0 1 2.5 5.5',
  platform: 'M4 6.5h16M4 12h16M4 17.5h16M8 4v5M15 9.5v5M10 15v5',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9h-13z',
  arrow: 'M5 12h14m0 0-5-5m5 5-5 5',
  out: 'M14 5h5v14h-5M10 8l-4 4 4 4M6 12h9'
};
</script>

<template>
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path :d="paths[name]" /></svg>
</template>
