<script setup lang="ts">
// The turns of a Command Center chat, used by the full page and by the floating chat.
import { render } from './markdown';
import type { Turn } from './assistant';
import Handoffs from './Handoffs.vue';

defineProps<{ turns: Turn[]; thinking: boolean; compact?: boolean }>();
</script>

<template>
  <ol class="cc-log" :class="{ 'cc-log-compact': compact }" aria-live="polite" aria-label="Conversation with the assistant">
    <li v-for="(turn, index) in turns" :key="index" :class="'cc-' + turn.role">
      <p v-if="turn.role === 'user'" class="cc-bubble">{{ turn.content }}</p>
      <div v-else class="cc-answer">
        <Handoffs v-if="turn.handoffs?.length" :handoffs="turn.handoffs" />
        <!-- render() escapes all text before adding its own tags. -->
        <div class="cc-text" v-html="render(turn.content)"></div>
        <p v-if="turn.sources?.length" class="cc-sources">From {{ turn.sources.join(', ') }}</p>
      </div>
    </li>
    <li v-if="thinking" class="cc-assistant cc-wait" role="status"><span class="cc-dots" aria-hidden="true"><i></i><i></i><i></i></span> Looking at your workspace…</li>
  </ol>
</template>
