<script setup lang="ts">
// The one chat input every conversation uses (docs/UI-STANDARDS.md, "Shared components"), in the modern chatbot
// layout: a single rounded box with the text on top and its controls inside it underneath, never a text box followed
// by separate buttons. Enter sends, Shift+Enter adds a line, and the field grows with its text up to about six lines,
// then scrolls.
//
// The toolbar row: on the left an attach button (with `attachable`, emits `attach`), an optional context chip
// (`contextLabel`, such as "Caller: Jane Doe") and the `before` slot; on the right the `actions` slot, an optional
// green "Call" pill (`showCall`, emits `call`) and the square send button. Send is muted while the text is empty or
// only spaces and dark once there is something to send (web/chat-groups.ts, canSendText); `canSend` overrides that
// for callers with more to check (attachments, a request in flight). Slot `top` sits above the text (attachment
// chips). Every icon button needs an aria-label and a data-tip. Classes and listeners on the component go to the form.
import { computed, nextTick, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { canSendText } from './chat-groups';

const props = withDefaults(defineProps<{
  id: string; label: string; placeholder?: string; disabled?: boolean; canSend?: boolean;
  maxlength?: number; rows?: number; compact?: boolean; hero?: boolean; sendLabel?: string;
  contextLabel?: string; showCall?: boolean; callLabel?: string; callDisabled?: boolean;
  attachable?: boolean; attachLabel?: string; attachDisabled?: boolean; attachExpanded?: boolean;
}>(), { placeholder: '', disabled: false, canSend: undefined, maxlength: 2000, rows: 1, compact: false, hero: false, sendLabel: 'Send',
  contextLabel: '', showCall: false, callLabel: 'Call', callDisabled: false, attachable: false, attachLabel: 'Attach', attachDisabled: false, attachExpanded: undefined });
const model = defineModel<string>({ required: true });
const emit = defineEmits<{ submit: []; paste: [event: ClipboardEvent]; call: []; attach: []; typing: [] }>();
const field = ref<HTMLTextAreaElement>();

defineExpose({ focus: (options?: FocusOptions) => field.value?.focus(options) });

const ready = computed(() => props.canSend === undefined ? canSendText(model.value, props.disabled) : props.canSend && !props.disabled);

// Grows with the text (browsers without field-sizing), capped by the CSS max-height.
function grow() {
  const element = field.value;
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = element.scrollHeight + 'px';
}
watch(model, () => nextTick(grow));

function submit() {
  if (ready.value) emit('submit');
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
}
function input() { if (model.value.trim()) emit('typing'); }
</script>

<template>
  <form class="cc-compose chat-input" :class="{ 'chat-input-compact': compact, 'cc-compose-hero': hero, 'chat-input-card': !hero && !compact }" @submit.prevent="submit">
    <slot name="top" />
    <!-- Compact: one row. Otherwise the text on top, then a bar inside the box with tools on the left and actions on
         the right. -->
    <div class="cc-compose-row">
      <label class="sr-only" :for="id">{{ label }}</label>
      <textarea :id="id" ref="field" v-model="model" :rows="rows" :maxlength="maxlength" :placeholder="placeholder" :disabled="disabled"
        @keydown="keydown" @input="input" @paste="(event) => emit('paste', event)"></textarea>
      <button v-if="compact" class="primary chat-input-send" type="submit" :disabled="!ready" :aria-label="sendLabel" :data-tip="sendLabel"><Icon name="up" /></button>
    </div>
    <div v-if="!compact" class="chat-input-bar">
      <div class="chat-input-tools">
        <button v-if="attachable" type="button" class="ghost cc-attach" :disabled="disabled || attachDisabled" :aria-label="attachLabel" :data-tip="attachLabel"
          :aria-expanded="attachExpanded" @click="emit('attach')"><Icon name="attach" /></button>
        <span v-if="contextLabel" class="chat-input-chip"><Icon name="human" />{{ contextLabel }}</span>
        <slot name="before" />
      </div>
      <div class="chat-input-actions">
        <slot name="actions" />
        <button v-if="showCall" type="button" class="chat-input-call" :disabled="callDisabled" :aria-label="callLabel" :data-tip="callLabel" @click="emit('call')"><Icon name="calls" />Call</button>
        <button class="chat-input-send" :class="{ ready, primary: hero }" type="submit" :disabled="!ready" :aria-label="sendLabel" :data-tip="sendLabel"><Icon name="up" /></button>
      </div>
    </div>
  </form>
</template>
