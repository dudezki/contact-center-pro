<script setup lang="ts">
// Loading and error states shared by the profile pages. A missing or forbidden record offers a way back to its list.
defineProps<{ problem: string; missing: boolean; loading: boolean; back: string; backLabel: string }>();
const emit = defineEmits<{ retry: []; navigate: [url: string] }>();
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }}
    <a v-if="missing" class="text-action" :href="back" @click.prevent="emit('navigate', back)">{{ backLabel }}</a>
    <button v-else class="ghost small" type="button" @click="emit('retry')">Retry</button></p>
  <div v-else-if="loading" class="skeleton" role="status"><span class="sr-only">Loading…</span><i></i><i></i><i></i></div>
</template>
