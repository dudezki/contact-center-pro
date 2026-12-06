<script setup lang="ts">
// The composer of a chat with a person (the popup, the expanded view and the Messages page): the shared ChatInput,
// plus what direct messages add to it. Typing sends a throttled "typing…" signal (web/dms.ts); emptying the box
// without sending, switching to another chat or closing this one sends "stopped", so the other side clears it at
// once. The attach button
// shares a live queue snapshot (server/messages.ts takes the figures), so it shows only for people who may see the
// call floor; direct messages take no files. The queue menu sits above the box; Escape or a click outside closes it.
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import ChatInput from './ChatInput.vue';
import { dms, sendTyping, stopTyping } from './dms';

const props = defineProps<{ id: string; slug: string; name: string; sending: boolean }>();
const draft = defineModel<string>({ required: true });
const emit = defineEmits<{ send: []; share: [queueId: string] }>();
const input = ref<InstanceType<typeof ChatInput>>();
const root = ref<HTMLElement>();
const menu = ref<HTMLElement>();
const open = ref(false);

defineExpose({ focus: (options?: FocusOptions) => input.value?.focus(options) });

async function toggle() {
  open.value = !open.value;
  if (open.value) { await nextTick(); menu.value?.querySelector<HTMLElement>('button')?.focus(); }
}
function close(refocus = false) {
  open.value = false;
  if (refocus) input.value?.focus();
}
function pick(queueId: string) {
  close(true);
  emit('share', queueId);
}
const outside = (event: PointerEvent) => { if (!root.value?.contains(event.target as Node)) close(); };
watch(open, (now) => {
  if (now) document.addEventListener('pointerdown', outside, true);
  else document.removeEventListener('pointerdown', outside, true);
});
watch(() => !draft.value.trim(), (empty) => { if (empty) stopTyping(props.slug); });
watch(() => props.slug, (_next, previous) => stopTyping(previous));
onBeforeUnmount(() => { document.removeEventListener('pointerdown', outside, true); stopTyping(props.slug); });
</script>

<template>
  <div ref="root" class="chat-composer">
    <div v-if="open" :id="id + '-share'" ref="menu" class="chat-share-menu" role="menu" aria-label="Share a live queue" @keydown.esc.stop.prevent="close(true)">
      <p class="chat-share-title">Share a live queue</p>
      <button v-for="queue in dms.queues" :key="queue.id" type="button" role="menuitem" @click="pick(queue.id)">{{ queue.name }}</button>
    </div>
    <ChatInput ref="input" v-model="draft" :id="id" :label="'Message ' + name" :placeholder="'Message ' + name + '…'"
      :can-send="!sending && !!draft.trim()" :attachable="dms.queues.length > 0" attach-label="Share a live queue" :attach-disabled="sending" :attach-expanded="open"
      @attach="toggle" @typing="sendTyping(slug)" @submit="emit('send')" />
  </div>
</template>
