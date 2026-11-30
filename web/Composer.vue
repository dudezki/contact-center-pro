<script setup lang="ts">
// The Command Center's message box, used by the full page and the floating chat. Besides typing, a person can
// attach files with the paperclip, drop them on the box, or paste a screenshot from the clipboard. Files upload
// straight away and show as chips; images show a thumbnail served by the API.
import { computed, ref } from 'vue';
import ChatInput from './ChatInput.vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { accepted, assistant, attach, canSend, detach, fileUrl, MAX_FILES, toggleDictation } from './assistant';

const props = defineProps<{ id: string; placeholder: string; rows?: number; hero?: boolean; float?: boolean }>();
const emit = defineEmits<{ submit: [] }>();
const input = ref<InstanceType<typeof ChatInput>>();
const picker = ref<HTMLInputElement>();
const over = ref(false);
const ready = computed(() => !!assistant.status?.available);
const full = computed(() => assistant.attachments.length >= MAX_FILES);
// The model picker: the workspace default, then each connected provider's models. Shown only with a choice to make.
const modelOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Default model', detail: assistant.status?.provider ? `${assistant.status.provider.label} · ${assistant.status.provider.model}` : '' },
  ...(assistant.status?.models ?? []).map((item) => ({ value: `${item.provider}/${item.model}`, label: item.label, detail: item.detail })),
]);
const micLabel = computed(() => assistant.dictation === 'recording' ? 'Stop and transcribe' : assistant.dictation === 'transcribing' ? 'Transcribing…' : 'Dictate');

defineExpose({ focus: (options?: FocusOptions) => input.value?.focus(options) });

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
  input.value?.focus();
}
const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
</script>

<template>
  <ChatInput ref="input" v-model="assistant.draft" :id="props.id" label="Ask the assistant" :placeholder="placeholder" :rows="rows ?? 1" :maxlength="4000"
    :hero="hero" :disabled="!ready || assistant.thinking" :can-send="canSend()" :class="{ 'cc-float-compose': float, 'cc-drop': over }"
    @submit="emit('submit')" @paste="paste" @dragover.prevent="over = ready" @dragleave="over = false" @drop.prevent="drop">
    <template v-if="assistant.attachments.length" #top>
      <ul class="cc-chips" aria-label="Attached files">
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
    </template>
    <template #before>
      <input ref="picker" type="file" class="sr-only" :accept="accepted" multiple tabindex="-1" aria-hidden="true" @change="picked" />
      <button type="button" class="ghost cc-attach" :disabled="!ready || full || assistant.thinking" aria-label="Attach files" :data-tip="full ? `Up to ${MAX_FILES} files` : 'Attach images or documents'" @click="picker?.click()"><Icon name="attach" /></button>
      <UiSelect v-if="assistant.status?.models?.length" v-model="assistant.model" variant="chip" label="Model" :options="modelOptions" :disabled="assistant.thinking" />
    </template>
    <template v-if="assistant.status?.dictation" #actions>
      <button type="button" class="ghost cc-attach chat-input-mic" :class="{ recording: assistant.dictation === 'recording' }" :aria-pressed="assistant.dictation === 'recording'"
        :disabled="!ready || assistant.thinking || assistant.dictation === 'transcribing'" :aria-label="micLabel" :data-tip="micLabel" @click="toggleDictation">
        <span v-if="assistant.dictation === 'transcribing'" class="cc-spin" aria-hidden="true"></span><Icon v-else name="mic" /></button>
    </template>
  </ChatInput>
</template>
