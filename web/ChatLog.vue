<script setup lang="ts">
// The turns of a Command Center chat, used by the full page and by the floating chat. A question shows its
// attachments; an answer shows the assistant's activity log (steps and reasoning) above the text. While an
// answer is on its way, `live` holds what has streamed so far.
import { render } from './markdown';
import ActivityLog from './ActivityLog.vue';
import Icon from './Icon.vue';
import { fileUrl, type Live, type Turn } from './assistant';
import Handoffs from './Handoffs.vue';

defineProps<{ turns: Turn[]; thinking: boolean; live?: Live | null; compact?: boolean }>();
</script>

<template>
  <ol class="cc-log" :class="{ 'cc-log-compact': compact }" aria-live="polite" aria-label="Conversation with the assistant">
    <li v-for="(turn, index) in turns" :key="index" :class="'cc-' + turn.role">
      <template v-if="turn.role === 'user'">
        <ul v-if="turn.files?.length" class="cc-turn-files" aria-label="Attachments">
          <li v-for="file in turn.files" :key="file.id">
            <a :href="fileUrl(file.id)" target="_blank" rel="noopener" :title="file.name">
              <img v-if="file.type.startsWith('image/')" :src="fileUrl(file.id)" :alt="file.name" loading="lazy" />
              <span v-else class="cc-turn-file"><Icon name="note" />{{ file.name }}</span>
            </a>
          </li>
        </ul>
        <p class="cc-bubble">{{ turn.content }}</p>
      </template>
      <div v-else class="cc-answer">
        <ActivityLog v-if="turn.activity?.length || turn.thinking || turn.plan?.length" :steps="turn.activity ?? []" :plan="turn.plan ?? []" :took="turn.seconds" :thinking="turn.thinking ?? ''" />
        <Handoffs v-if="turn.handoffs?.length" :handoffs="turn.handoffs" />
        <!-- render() escapes all text before adding its own tags. -->
        <div class="cc-text" v-html="render(turn.content)"></div>
        <p v-if="turn.sources?.length" class="cc-sources">From {{ turn.sources.join(', ') }}</p>
      </div>
    </li>
    <li v-if="thinking" class="cc-assistant">
      <!-- The streaming copy is hidden from screen readers, which hear the finished answer once instead. -->
      <span class="sr-only" role="status">The assistant is working on an answer.</span>
      <div class="cc-answer" aria-hidden="true">
        <ActivityLog live :writing="!!live?.text" :steps="live?.steps ?? []" :plan="live?.plan ?? []" :thinking="live?.thinking ?? ''" :started-at="live?.startedAt" />
        <div v-if="live?.text" class="cc-text cc-streaming" v-html="render(live.text)"></div>
      </div>
    </li>
  </ol>
</template>
