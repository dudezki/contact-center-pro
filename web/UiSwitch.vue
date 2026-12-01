<script setup lang="ts">
// An on/off switch for form data entry (docs/UI-STANDARDS.md): a native checkbox with role="switch", so the label,
// Space key, focus ring and the form's input event all work as for any field. Use it instead of tabs or cards when a
// choice is on or off; a choice among several stays a UiSelect.
const model = defineModel<boolean>({ required: true });
defineProps<{ label: string; detail?: string; disabled?: boolean; title?: string }>();
</script>

<template>
  <label class="ui-switch" :class="{ disabled }" :title="title">
    <span class="ui-switch-text"><span class="ui-switch-label">{{ label }}</span><span v-if="detail" class="ui-switch-detail">{{ detail }}</span></span>
    <input v-model="model" class="ui-switch-input" type="checkbox" role="switch" :disabled="disabled">
    <span class="ui-switch-track" aria-hidden="true"><span class="ui-switch-thumb"></span></span>
  </label>
</template>
