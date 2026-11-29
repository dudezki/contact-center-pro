<script setup lang="ts">
// The agent hand-offs behind one Command Center answer, as collapsible sub-threads. An agent that handed part
// of its task to another agent shows that hand-off nested inside its own.
import { computed } from 'vue';
import Icon from './Icon.vue';
import { render } from './markdown';
import type { Handoff } from './api';

const props = defineProps<{ handoffs: Handoff[]; parent?: string | null }>();
const items = computed(() => props.handoffs.filter((item) => (item.parent ?? null) === (props.parent ?? null)));
const seconds = (ms: number) => ms < 1000 ? '<1s' : `${Math.round(ms / 1000)}s`;
</script>

<template>
  <ul v-if="items.length" class="cc-handoffs" aria-label="Agents that helped">
    <li v-for="item in items" :key="item.id">
      <details class="cc-handoff" :class="item.status">
        <summary><Icon name="ai" /><strong>{{ item.agentName }}</strong>
          <span class="cc-handoff-state">{{ item.status === 'done' ? 'Done' : 'Could not finish' }}</span>
          <span class="cc-handoff-meta">{{ seconds(item.durationMs) }}<template v-if="item.sources.length"> · {{ item.sources.join(', ') }}</template></span></summary>
        <div class="cc-handoff-body">
          <p class="cc-handoff-task"><span class="sr-only">Task: </span>{{ item.task }}</p>
          <p v-if="item.model" class="cc-handoff-model">{{ item.model }}<template v-if="item.skipped?.length"> · after {{ item.skipped.join(', ') }} failed</template></p>
          <Handoffs :handoffs="handoffs" :parent="item.id" />
          <!-- render() escapes all text before adding its own tags. -->
          <div class="cc-text" v-html="render(item.reply)"></div>
        </div>
      </details>
    </li>
  </ul>
</template>
