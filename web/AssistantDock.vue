<script setup lang="ts">
// The floating chat: while a Command Center conversation is active, other pages show it at the bottom right,
// either as a small chat window or minimized to a round chat button. "Open full chat" returns to the
// Command Center, where the same conversation continues.
import { nextTick, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ChatLog from './ChatLog.vue';
import { assistant, send } from './assistant';

const props = defineProps<{ workspaceId: string }>();
const emit = defineEmits<{ navigate: [href: string] }>();
const body = ref<HTMLElement>();
const field = ref<HTMLTextAreaElement>();
const toggle = ref<HTMLButtonElement>();
const full = () => '/workspaces/' + props.workspaceId + '/command';

async function scrollDown() {
  await nextTick();
  body.value?.scrollTo({ top: body.value.scrollHeight });
  // Once more after the open animation and late layout (tables, wrapped lines).
  setTimeout(() => body.value?.scrollTo({ top: body.value.scrollHeight }), 260);
}
async function ask() {
  const sending = send();
  void scrollDown();
  await sending;
  void scrollDown();
  await nextTick();
  field.value?.focus();
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void ask(); }
}
async function open() { assistant.dock = 'open'; await scrollDown(); field.value?.focus({ preventScroll: true }); }
async function minimize() { assistant.dock = 'icon'; await nextTick(); toggle.value?.focus(); }
watch(() => assistant.turns.length, () => { if (assistant.dock === 'open') void scrollDown(); });
watch(() => assistant.dock, (mode) => { if (mode === 'open') void scrollDown(); });
onMounted(() => { if (assistant.dock === 'open') void scrollDown(); });
</script>

<template>
  <Transition name="dock" mode="out-in">
    <section v-if="assistant.dock === 'open'" key="open" class="cc-float" aria-labelledby="cc-float-title" @keydown.esc.prevent="minimize">
      <header class="cc-float-head">
        <h2 id="cc-float-title"><Icon name="ai" />Assistant</h2>
        <span v-if="assistant.status?.mode === 'basic'" class="cc-badge">Basic mode</span>
        <button class="icon-button cc-float-action" type="button" aria-label="Open full chat" data-tip="Open full chat" @click="emit('navigate', full())"><Icon name="expand" /></button>
        <button class="icon-button cc-float-action" type="button" aria-label="Minimize chat" data-tip="Minimize" @click="minimize"><Icon name="minus" /></button>
      </header>
      <div ref="body" class="cc-float-body">
        <ChatLog :turns="assistant.turns" :thinking="assistant.thinking" compact />
      </div>
      <p v-if="assistant.problem" class="alert cc-float-alert" role="alert">{{ assistant.problem }}</p>
      <form class="cc-compose cc-float-compose" @submit.prevent="ask()">
        <label class="sr-only" for="assistant-float-input">Ask the assistant</label>
        <textarea id="assistant-float-input" ref="field" v-model="assistant.draft" rows="1" maxlength="4000" placeholder="Ask a follow-up…"
          :disabled="!assistant.status?.available || assistant.thinking" @keydown="keydown"></textarea>
        <button class="primary" type="submit" :disabled="!assistant.status?.available || assistant.thinking || !assistant.draft.trim()" aria-label="Send"><Icon name="arrow" /></button>
      </form>
    </section>
    <button v-else key="icon" ref="toggle" type="button" class="cc-fab" :aria-label="assistant.thinking ? 'Open chat, answer in progress' : 'Open chat'" data-tip="Open chat" @click="open">
      <Icon name="conversations" />
      <span v-if="assistant.thinking" class="cc-fab-busy" aria-hidden="true"></span>
    </button>
  </Transition>
</template>
