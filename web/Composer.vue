<script setup lang="ts">
// The Command Center's message box, used by the full page and the floating chat. Besides typing, a person can
// attach files with the paperclip, drop them on the box, or paste a screenshot from the clipboard. Files upload
// straight away and show as chips; images show a thumbnail served by the API.
import { computed, ref } from 'vue';
import Icon from './Icon.vue';
import { accepted, assistant, attach, canSend, detach, fileUrl, MAX_FILES } from './assistant';

const props = defineProps<{ id: string; placeholder: string; rows?: number; hero?: boolean; float?: boolean }>();
const emit = defineEmits<{ submit: [] }>();
const field = ref<HTMLTextAreaElement>();
const picker = ref<HTMLInputElement>();
const over = ref(false);
const ready = computed(() => !!assistant.status?.available);
const full = computed(() => assistant.attachments.length >= MAX_FILES);

defineExpose({ focus: (options?: FocusOptions) => field.value?.focus(options) });

function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (canSend()) emit('submit'); }
}
function paste(event: ClipboardEvent) {
  const files = [...(event.clipboardData?.files ?? [])];
  if (!files.length || !ready.value) return;
  // Pasted text still goes into the box; only the files are taken out.
  if (!event.clipboardData?.getData('text/plain')) event.preventDefault();
  attach(files);
}
function drop(event: DragEvent) {
  over.value = false;
  const files = [...(event.dataTransfer?.files ?? [])];
  if (files.length && ready.value) attach(files);
}
function picked() {
  if (picker.value?.files) attach(picker.value.files);
  if (picker.value) picker.value.value = '';
  field.value?.focus();
}
const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
</script>

<template>
  <form class="cc-compose" :class="{ 'cc-compose-hero': hero, 'cc-float-compose': float, 'cc-drop': over }" @submit.prevent="canSend() && emit('submit')"
    @dragover.prevent="over = ready" @dragleave="over = false" @drop.prevent="drop">
    <ul v-if="assistant.attachments.length" class="cc-chips" aria-label="Attached files">
      <li v-for="item in assistant.attachments" :key="item.key" class="cc-chip" :class="'cc-chip-' + item.status" :title="item.problem || item.name">
        <img v-if="item.status === 'ready' && item.file?.type.startsWith('image/')" :src="fileUrl(item.file.id)" alt="" class="cc-chip-thumb" />
        <span v-else class="cc-chip-icon" aria-hidden="true"><span v-if="item.status === 'uploading'" class="cc-spin"></span><Icon v-else :name="item.status === 'failed' ? 'close' : 'note'" /></span>
        <span class="cc-chip-text">
          <span class="cc-chip-name">{{ item.name }}</span>
          <span class="cc-chip-meta">{{ item.status === 'uploading' ? 'Uploading…' : item.status === 'failed' ? item.problem : size(item.size) }}</span>
        </span>
        <button type="button" class="icon-button cc-chip-remove" :aria-label="'Remove ' + item.name" @click="detach(item.key)"><Icon name="close" /></button>
      </li>
    </ul>
    <div class="cc-compose-row">
      <input ref="picker" type="file" class="sr-only" :accept="accepted" multiple tabindex="-1" aria-hidden="true" @change="picked" />
      <button type="button" class="ghost cc-attach" :disabled="!ready || full || assistant.thinking" aria-label="Attach files" :data-tip="full ? `Up to ${MAX_FILES} files` : 'Attach images or documents'" @click="picker?.click()"><Icon name="attach" /></button>
      <label class="sr-only" :for="props.id">Ask the assistant</label>
      <textarea :id="props.id" ref="field" v-model="assistant.draft" :rows="rows ?? 1" maxlength="4000" :placeholder="placeholder"
        :disabled="!ready || assistant.thinking" @keydown="keydown" @paste="paste"></textarea>
      <button class="primary" type="submit" :disabled="!canSend()" aria-label="Send"><Icon name="arrow" /></button>
    </div>
  </form>
</template>
