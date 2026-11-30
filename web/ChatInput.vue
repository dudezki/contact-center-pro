<script setup lang="ts">
// The one chat input every conversation uses (docs/UI-STANDARDS.md, "Shared components"), in the modern chatbot
// layout: a single rounded box with the text on top and its controls inside it underneath (attach and model picker
// on the left, microphone and Send on the right), never a text box followed by separate buttons. Enter sends, Shift+Enter adds a
// line, and the field grows with its text up to a cap. Slots: `top` (above the text, such as attachment chips),
// `before` (icon buttons on the left, such as attach) and `actions` (icon buttons before Send, such as the mic).
// Every icon button needs an aria-label and a data-tip. Classes and listeners on the component go to the form.
import { nextTick, ref, watch } from 'vue';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{
  id: string; label: string; placeholder?: string; disabled?: boolean; canSend: boolean;
  maxlength?: number; rows?: number; compact?: boolean; hero?: boolean; sendLabel?: string;
}>(), { placeholder: '', disabled: false, maxlength: 2000, rows: 1, compact: false, hero: false, sendLabel: 'Send' });
const model = defineModel<string>({ required: true });
const emit = defineEmits<{ submit: []; paste: [event: ClipboardEvent] }>();
const field = ref<HTMLTextAreaElement>();

defineExpose({ focus: (options?: FocusOptions) => field.value?.focus(options) });

// Grows with the text (browsers without field-sizing), capped by the CSS max-height.
function grow() {
  const element = field.value;
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = element.scrollHeight + 'px';
}
watch(model, () => nextTick(grow));

function submit() {
  if (props.canSend && !props.disabled) emit('submit');
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
}
</script>

<template>
  <form class="cc-compose chat-input" :class="{ 'chat-input-compact': compact, 'cc-compose-hero': hero }" @submit.prevent="submit">
    <slot name="top" />
    <!-- Compact (chat windows): one row. Otherwise the modern chatbot layout: the text on top, then a bar inside the
         box with tools on the left (attach, model) and actions on the right (mic, send). -->
    <div class="cc-compose-row">
      <label class="sr-only" :for="id">{{ label }}</label>
      <textarea :id="id" ref="field" v-model="model" :rows="rows" :maxlength="maxlength" :placeholder="placeholder" :disabled="disabled"
        @keydown="keydown" @paste="(event) => emit('paste', event)"></textarea>
      <button v-if="compact" class="primary chat-input-send" type="submit" :disabled="disabled || !canSend" :aria-label="sendLabel" :data-tip="sendLabel"><Icon name="arrow" /></button>
    </div>
    <div v-if="!compact" class="chat-input-bar">
      <div class="chat-input-tools"><slot name="before" /></div>
      <div class="chat-input-actions">
        <slot name="actions" />
        <button class="primary chat-input-send" type="submit" :disabled="disabled || !canSend" :aria-label="sendLabel" :data-tip="sendLabel"><Icon name="arrow" /></button>
      </div>
    </div>
  </form>
</template>
