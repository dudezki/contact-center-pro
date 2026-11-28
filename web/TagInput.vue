<script setup lang="ts">
// A short list of words typed as chips: Enter or comma adds one, Backspace on an empty field removes the last,
// and each chip has its own remove button. Used for ICP industries, regions and job titles.
import { ref, useId } from 'vue';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{ modelValue: string[]; label: string; placeholder?: string; max?: number; maxLength?: number; disabled?: boolean }>(),
  { placeholder: 'Type and press Enter', max: 20, maxLength: 60 });
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();
const draft = ref('');
const id = useId();

function add() {
  const value = draft.value.replace(/,/g, ' ').trim().slice(0, props.maxLength);
  draft.value = '';
  if (!value || props.modelValue.length >= props.max) return;
  if (props.modelValue.some((item) => item.toLowerCase() === value.toLowerCase())) return;
  emit('update:modelValue', [...props.modelValue, value]);
}
function remove(index: number) {
  emit('update:modelValue', props.modelValue.filter((_, at) => at !== index));
}
function key(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); add(); }
  else if (event.key === 'Backspace' && !draft.value && props.modelValue.length) remove(props.modelValue.length - 1);
}
</script>

<template>
  <div class="tag-input" :class="{ off: disabled }" @click="($refs.field as HTMLInputElement | undefined)?.focus()">
    <ul v-if="modelValue.length" class="tag-chips" :aria-label="label">
      <li v-for="(item, index) in modelValue" :key="item"><span>{{ item }}</span>
        <button type="button" class="tag-remove" :disabled="disabled" :aria-label="'Remove ' + item" @click.stop="remove(index)"><Icon name="close" /></button></li>
    </ul>
    <input :id="id" ref="field" v-model="draft" :aria-label="label" :placeholder="modelValue.length >= max ? `Up to ${max}` : placeholder"
      :disabled="disabled || modelValue.length >= max" :maxlength="maxLength" @keydown="key" @blur="add">
  </div>
</template>
