<script setup lang="ts">
// The floating chat: while a Command Center conversation is active, or once the header's Assistant button opened it,
// other pages show it at the bottom right, either as a small chat window or minimized to a round chat button. Each
// question also sends what the page shows (web/assistant.ts, currentPage), so it can explain the page. "Open full chat" returns to the
// Command Center, where the same conversation continues.
import { nextTick, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ChatLog from './ChatLog.vue';
import Composer from './Composer.vue';
import { assistant, loadStatus, send } from './assistant';

const props = defineProps<{ workspaceId: string }>();
const emit = defineEmits<{ navigate: [href: string] }>();
const body = ref<HTMLElement>();
const field = ref<InstanceType<typeof Composer>>();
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
async function open() { assistant.dock = 'open'; await scrollDown(); field.value?.focus({ preventScroll: true }); }
async function minimize() { assistant.dock = 'icon'; await nextTick(); toggle.value?.focus(); }
watch(() => assistant.turns.length, () => { if (assistant.dock === 'open') void scrollDown(); });
watch(() => [assistant.live?.text.length, assistant.live?.steps.length], () => {
  const box = body.value;
  if (assistant.dock === 'open' && box && box.scrollHeight - box.scrollTop - box.clientHeight < 120) box.scrollTo({ top: box.scrollHeight });
});
watch(() => assistant.dock, (mode) => { if (mode === 'open') void scrollDown(); });
// Opened from the header's Assistant button, the message box takes focus once the assistant is ready to answer.
onMounted(async () => {
  if (assistant.dock === 'open') void scrollDown();
  // Read again each time it opens: an admin may have added a model in Settings since.
  await loadStatus();
  if (assistant.dock !== 'open') return;
  await nextTick();
  field.value?.focus({ preventScroll: true });
});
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
        <ChatLog v-if="assistant.turns.length || assistant.thinking" :turns="assistant.turns" :thinking="assistant.thinking" :live="assistant.live" compact />
        <div v-else class="cc-float-hello">
          <span class="cc-float-hello-icon" aria-hidden="true"><Icon name="ai" /></span>
          <p>Ask about anything in this workspace, or about the page you’re on. Answers use only what your role can see.</p>
        </div>
      </div>
      <p v-if="assistant.problem" class="alert cc-float-alert" role="alert">{{ assistant.problem }}</p>
      <Composer id="assistant-float-input" ref="field" float :placeholder="assistant.turns.length ? 'Ask a follow-up…' : 'Ask about this page or anything else…'" @submit="ask()" />
    </section>
    <button v-else key="icon" ref="toggle" type="button" class="cc-fab" :aria-label="assistant.thinking ? 'Open chat, answer in progress' : 'Open chat'" data-tip="Open chat" @click="open">
      <Icon name="conversations" />
      <span v-if="assistant.thinking" class="cc-fab-busy" aria-hidden="true"></span>
    </button>
  </Transition>
</template>
