<script setup lang="ts">
// The editor for prompts and instructions (docs/UI-STANDARDS.md, "Shared components"): a formatted view (TipTap on
// ProseMirror, with a toolbar) and a Markdown view (the raw text in a textarea), switched from the toolbar. The value
// is always Markdown: the formatted view reads and writes it through @tiptap/markdown, so saved prompts stay plain
// text and nothing else changes on the server. TipTap's own <style> injection is off (strict CSP); its rules are in
// web/style.css.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Editor, EditorContent } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from '@tiptap/markdown';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{ modelValue: string; label: string; placeholder?: string; maxlength?: number; disabled?: boolean; minRows?: number }>(),
  { placeholder: '', maxlength: 40000, disabled: false, minRows: 12 });
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const view = ref<'formatted' | 'markdown'>('formatted');
// What the editor last produced, so an outside change (Discard, a reload) is told apart from typing.
let last = props.modelValue;
const editor = new Editor({
  extensions: [StarterKit.configure({ link: false }), Markdown, Placeholder.configure({ placeholder: props.placeholder })],
  content: props.modelValue,
  contentType: 'markdown',
  injectCSS: false,
  editable: !props.disabled,
  editorProps: { attributes: { 'aria-label': props.label, role: 'textbox', 'aria-multiline': 'true', class: 'md-editor-content' } },
  // Only a real change is reported: locking or unlocking the editor, or re-reading the same text, is not an edit.
  onUpdate: ({ editor: current }) => {
    const markdown = current.getMarkdown();
    if (markdown === last) return;
    last = markdown;
    emit('update:modelValue', markdown);
  },
});
watch(() => props.modelValue, (value) => {
  if (value === last) return;
  last = value;
  editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
});
watch(() => props.disabled, (value) => editor.setEditable(!value, false));
// The Markdown view edits the text directly; switching back re-reads it into the formatted view.
function show(next: 'formatted' | 'markdown') {
  if (next === view.value) return;
  if (next === 'formatted') { last = props.modelValue; editor.commands.setContent(props.modelValue, { contentType: 'markdown', emitUpdate: false }); }
  view.value = next;
}
function typed(event: Event) {
  last = (event.target as HTMLTextAreaElement).value;
  emit('update:modelValue', last);
}
onBeforeUnmount(() => editor.destroy());

// Toolbar state follows the selection; Vue re-reads it on each transaction.
const tick = ref(0);
editor.on('transaction', () => { tick.value++; });
const active = (name: string, attrs?: Record<string, unknown>) => (tick.value, editor.isActive(name, attrs));
const tools = computed(() => [
  { label: 'Heading', icon: 'heading', name: 'heading', attrs: { level: 2 }, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
  { label: 'Bold', icon: 'bold', name: 'bold', run: () => editor.chain().focus().toggleBold().run() },
  { label: 'Italic', icon: 'italic', name: 'italic', run: () => editor.chain().focus().toggleItalic().run() },
  { label: 'Bulleted list', icon: 'list-bullet', name: 'bulletList', run: () => editor.chain().focus().toggleBulletList().run() },
  { label: 'Numbered list', icon: 'list-ordered', name: 'orderedList', run: () => editor.chain().focus().toggleOrderedList().run() },
  { label: 'Inline code', icon: 'code', name: 'code', run: () => editor.chain().focus().toggleCode().run() },
  { label: 'Code block', icon: 'code-block', name: 'codeBlock', run: () => editor.chain().focus().toggleCodeBlock().run() },
]);
const over = computed(() => props.modelValue.length > props.maxlength);
</script>

<template>
  <div class="md-editor" :class="{ 'is-disabled': disabled }" :style="{ '--md-rows': minRows }">
    <div class="md-editor-bar" role="toolbar" :aria-label="label + ' formatting'">
      <div class="md-editor-tools">
        <button v-for="tool in tools" :key="tool.label" type="button" class="md-tool" :aria-label="tool.label" :data-tip="tool.label"
          :aria-pressed="view === 'formatted' && active(tool.name, tool.attrs)" :disabled="disabled || view !== 'formatted'" @click="tool.run()"><Icon :name="tool.icon" /></button>
      </div>
      <div class="md-editor-views" role="group" :aria-label="label + ' view'">
        <button type="button" class="md-tool" aria-label="Formatted view" data-tip="Formatted" :aria-pressed="view === 'formatted'" @click="show('formatted')"><Icon name="eye" /></button>
        <button type="button" class="md-tool" aria-label="Markdown view" data-tip="Markdown" :aria-pressed="view === 'markdown'" @click="show('markdown')"><Icon name="markdown" /></button>
      </div>
    </div>
    <EditorContent v-show="view === 'formatted'" :editor="editor" class="md-editor-body cc-text" />
    <textarea v-if="view === 'markdown'" class="md-editor-source" :value="modelValue" :aria-label="label" :placeholder="placeholder" :maxlength="maxlength"
      :disabled="disabled" spellcheck="false" @input="typed"></textarea>
    <p class="md-editor-count" :class="{ warn: over }">{{ modelValue.length.toLocaleString() }} / {{ maxlength.toLocaleString() }}<template v-if="over"> · too long to save</template></p>
  </div>
</template>
