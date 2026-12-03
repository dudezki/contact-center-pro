<script setup lang="ts">
// Who answers or dials, compact enough for a table cell: an optional AI badge (with the dialer's name when given),
// then up to three overlapping avatars of the assigned people and teams and "+N", or an "any agent" icon when nobody
// is assigned (any available agent on the queue takes the calls). The full list is in the tooltip and the label.
// For an overview header with a popover use StaffStack.vue instead (docs/UI-STANDARDS.md).
import { computed } from 'vue';
import AgentAvatar from './AgentAvatar.vue';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{ ai?: boolean; aiName?: string | null; humans?: boolean; names: string[]; max?: number }>(),
  { ai: false, aiName: null, humans: true, max: 3 });
const shown = computed(() => props.names.slice(0, props.max));
const extra = computed(() => props.names.length - shown.value.length);
const people = computed(() => props.names.join(', '));
</script>

<template>
  <span class="staff-avatars">
    <span v-if="ai" class="kind kind-ai" role="img" tabindex="0" :aria-label="aiName ? 'AI agent ' + aiName : 'AI agent'" :data-tip="aiName ?? 'AI agent'"><Icon name="ai" /></span>
    <span v-if="ai && aiName" class="staff-avatars-name">{{ aiName }}</span>
    <template v-if="humans">
      <span v-if="names.length" class="avatar-row" role="img" tabindex="0" :aria-label="'Human agents: ' + people" :data-tip="people">
        <AgentAvatar v-for="name in shown" :key="name" :name="name" size="xs" />
        <span v-if="extra > 0" class="staff-avatars-more">+{{ extra }}</span>
      </span>
      <span v-else class="kind kind-human" role="img" tabindex="0" aria-label="Any available agent" data-tip="Any available agent"><Icon name="members" /></span>
    </template>
  </span>
</template>
