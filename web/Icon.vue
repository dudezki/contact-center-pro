<script setup lang="ts">
defineProps<{ name: string }>();
const paths: Record<string, string> = {
  command: 'M12 3.5l1.6 4.4 4.4 1.6-4.4 1.6L12 15.5l-1.6-4.4L6 9.5l4.4-1.6zM18 15l.8 2.2 2.2.8-2.2.8L18 21l-.8-2.2-2.2-.8 2.2-.8zM5.5 15.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z',
  overview: 'M4 4h6.5v8H4zM13.5 4H20v4.5h-6.5zM13.5 11.5H20V20h-6.5zM4 15h6.5v5H4z',
  conversations: 'M4.5 5.5h15v10h-9l-4.5 3.5v-3.5H4.5z',
  analytics: 'M4 20h16M7 16.5V11M12 16.5V6M17 16.5v-4',
  exports: 'M12 4v10m0 0-3.5-3.5M12 14l3.5-3.5M5 16.5V20h14v-3.5',
  members: 'M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3.5 20a6 6 0 0 1 12 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.5a6 6 0 0 1 2.5 5.5',
  platform: 'M4 6.5h16M4 12h16M4 17.5h16M8 4v5M15 9.5v5M10 15v5',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9h-13z',
  arrow: 'M5 12h14m0 0-5-5m5 5-5 5',
  operations: 'M4 19h16M6 15V9m4 6V5m4 10v-4m4 4V7',
  calls: 'M6.5 4h3l1.5 4-2 1.5a10 10 0 0 0 5.5 5.5l1.5-2 4 1.5v3a2 2 0 0 1-2 2A15 15 0 0 1 4.5 6a2 2 0 0 1 2-2z',
  crm: 'M4 5h16v14H4zM9 10.5a2 2 0 1 0 0-.01M6 16a3 3 0 0 1 6 0M14 9h4M14 12h4M14 15h3',
  contacts: 'M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20a7 7 0 0 1 14 0',
  prospecting: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5 20 20',
  leads: 'M4 5h16l-6 7.5V19l-4-2v-4.5z',
  campaigns: 'M4 10v4h3l6 4V6l-6 4zM16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11',
  quality: 'M12 3.5l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z',
  performance: 'M4 17l5-5 4 3 7-8M15 7h5v5',
  inbound: 'M17 7 7 17m0 0h7m-7 0v-7',
  outbound: 'M7 17 17 7m0 0h-7m7 0v7',
  ai: 'M7 8h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zM12 4v4M9.5 13h.01M14.5 13h.01',
  human: 'M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20a7 7 0 0 1 14 0',
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6 6 18',
  note: 'M6 3.5h8.5L18 7v13.5H6zM14 3.5V7.5h4M9 11h6M9 14.5h6M9 18h3.5',
  view: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5 20 20',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  out: 'M14 5h5v14h-5M10 8l-4 4 4 4M6 12h9'
};
</script>

<template>
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path :d="paths[name]" /></svg>
</template>
