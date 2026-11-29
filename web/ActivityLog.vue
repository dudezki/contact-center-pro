<script setup lang="ts">
// What the assistant did for one answer: its reasoning summary and its steps ("Reading Call dashboard",
// "Looking at screenshot.png"), like the activity of a chat or coding agent. While the answer is being written
// the log is open and updates live; afterwards it folds into one line ("Worked for 6s · 3 steps").
// Steps an agent took for the assistant nest under the step that called it.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import type { Step } from './assistant';

const props = defineProps<{ steps: Step[]; thinking: string; live?: boolean; writing?: boolean; startedAt?: number }>();
const open = ref(!!props.live);
const now = ref(Date.now());
const timer = props.live ? setInterval(() => { now.value = Date.now(); }, 1000) : undefined;
onBeforeUnmount(() => clearInterval(timer));
watch(() => props.live, (live) => { if (!live) { open.value = false; clearInterval(timer); } });

const top = computed(() => props.steps.filter((step) => !step.parent));
const children = (id: string) => props.steps.filter((step) => step.parent === id);
const seconds = computed(() => {
  const start = props.startedAt ?? Date.parse(props.steps[0]?.startedAt ?? '');
  const end = props.live ? now.value : Math.max(...props.steps.map((step) => Date.parse(step.endedAt ?? step.startedAt)));
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 1000)) : null;
});
const running = computed(() => [...props.steps].reverse().find((step) => step.status === 'running'));
const summary = computed(() => {
  if (props.live) return running.value ? running.value.label + '…' : props.writing ? 'Writing the answer…' : props.thinking ? 'Thinking…' : 'Working…';
  const count = props.steps.length;
  const parts = [seconds.value ? `Worked for ${seconds.value}s` : 'Worked on it'];
  if (count) parts.push(`${count} ${count === 1 ? 'step' : 'steps'}`);
  if (props.steps.some((step) => step.status === 'error')) parts.push('some steps failed');
  return parts.join(' · ');
});
const icon = (step: Step) => step.status === 'error' ? 'close' : step.kind === 'file' ? 'attach' : step.kind === 'agent' ? 'ai' : step.kind === 'read' ? 'view' : 'check';
</script>

<template>
  <details class="cc-activity" :class="{ 'cc-activity-live': live }" :open="open" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>
      <span v-if="live" class="cc-spin" aria-hidden="true"></span><Icon v-else name="command" />
      <span class="cc-activity-summary">{{ summary }}</span>
      <span v-if="live && seconds" class="cc-activity-time">{{ seconds }}s</span>
    </summary>
    <div class="cc-activity-body">
      <p v-if="thinking" class="cc-thought">{{ thinking }}</p>
      <ol v-if="steps.length" class="cc-steps">
        <li v-for="step in top" :key="step.id" :class="'cc-step-' + step.status">
          <span class="cc-step-mark" aria-hidden="true"><span v-if="step.status === 'running'" class="cc-spin"></span><Icon v-else :name="icon(step)" /></span>
          <span class="cc-step-text">{{ step.agent ? step.agent + ': ' : '' }}{{ step.label }}<span v-if="step.detail && step.detail !== step.label" class="cc-step-detail"> — {{ step.detail }}</span></span>
          <ol v-if="children(step.id).length" class="cc-steps cc-substeps" :aria-label="(step.agent || step.label) + ' steps'">
            <li v-for="sub in children(step.id)" :key="sub.id" :class="'cc-step-' + sub.status">
              <span class="cc-step-mark" aria-hidden="true"><span v-if="sub.status === 'running'" class="cc-spin"></span><Icon v-else :name="icon(sub)" /></span>
              <span class="cc-step-text">{{ sub.label }}<span v-if="sub.detail && sub.detail !== sub.label" class="cc-step-detail"> — {{ sub.detail }}</span></span>
            </li>
          </ol>
        </li>
      </ol>
      <p v-else-if="!thinking" class="cc-step-detail">Getting started…</p>
    </div>
  </details>
</template>
