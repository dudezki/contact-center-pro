<script setup lang="ts">
// What the assistant did for one answer. The system's plan (server/planner.ts) is the checklist: what it will
// do, ticked off as it happens, with skipped items left visible. Agents it handed work to are listed as
// assignments, only when a hand-off really ran. Below it, the reasoning summary and the full step log.
// The log starts folded, live or not: the header names the phase ("Fetching… Reading Call dashboard") and a
// progress ring shows how much of the plan is done; the checklist opens on demand. Afterwards the header reads
// "Worked for 6s · 1 agent" beside the ring's "3/4".
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ThinkingGlyph, { type GlyphPhase } from './ThinkingGlyph.vue';
import type { PlanItem, Step } from './assistant';

const props = defineProps<{ steps: Step[]; plan?: PlanItem[]; thinking: string; live?: boolean; writing?: boolean; startedAt?: number; took?: number }>();
const open = ref(false);
const details = ref(false);
const now = ref(Date.now());
const timer = props.live ? setInterval(() => { now.value = Date.now(); }, 1000) : undefined;
onBeforeUnmount(() => clearInterval(timer));
watch(() => props.live, (live) => { if (!live) { open.value = false; clearInterval(timer); } });

const plan = computed(() => props.plan ?? []);
const top = computed(() => props.steps.filter((step) => !step.parent));
const children = (id?: string) => id ? props.steps.filter((step) => step.parent === id) : [];
const agents = computed(() => props.steps.filter((step) => step.kind === 'agent'));
const seconds = computed(() => {
  if (!props.live && props.took != null) return props.took;
  const start = props.startedAt ?? Date.parse(props.steps[0]?.startedAt ?? '');
  const end = props.live ? now.value : Math.max(...props.steps.map((step) => Date.parse(step.endedAt ?? step.startedAt)));
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 1000)) : null;
});
const running = computed(() => [...props.steps].reverse().find((step) => step.status === 'running' && !step.parent)
  ?? [...props.steps].reverse().find((step) => step.status === 'running'));

// The phase drives the mark's rhythm and the verb. The verbs rotate within a phase, so a long read still moves.
const phase = computed<GlyphPhase>(() => props.writing ? 'write' : running.value?.kind === 'agent' ? 'agent'
  : running.value ? 'read' : 'think');
const verbs: Record<GlyphPhase, string[]> = {
  think: ['Pondering', 'Thinking', 'Considering', 'Planning'],
  read: ['Fetching', 'Reading', 'Executing', 'Gathering'],
  agent: ['Delegating', 'Coordinating', 'Waiting on agents'],
  write: ['Writing', 'Composing', 'Drafting'],
};
const verb = computed(() => {
  const list = verbs[phase.value];
  const reasoning = phase.value === 'think' && props.thinking ? ['Reasoning', 'Weighing it up'] : list;
  return reasoning[Math.floor((now.value - (props.startedAt ?? 0)) / 2400) % reasoning.length]!;
});

const done = computed(() => plan.value.filter((item) => item.status === 'done').length);
// Progress for the header ring: done items over the plan, leaving out what was skipped once the answer is in.
const total = computed(() => plan.value.filter((item) => item.status !== 'skipped').length);
const RING = 2 * Math.PI * 6;
const filled = computed(() => total.value ? Math.min(1, done.value / total.value) : 0);
const failed = computed(() => plan.value.some((item) => item.status === 'error'));
const summary = computed(() => {
  if (props.live) return verb.value + '…';
  const parts = [seconds.value ? `Worked for ${seconds.value}s` : 'Worked on it'];
  // With a plan the progress ring carries the count.
  if (!plan.value.length && props.steps.length) parts.push(`${props.steps.length} ${props.steps.length === 1 ? 'step' : 'steps'}`);
  if (agents.value.length) parts.push(`${agents.value.length} ${agents.value.length === 1 ? 'agent' : 'agents'}`);
  if (props.steps.some((step) => step.status === 'error') || plan.value.some((item) => item.status === 'error')) parts.push('some steps failed');
  return parts.join(' · ');
});
const doing = computed(() => props.live && !props.writing ? running.value?.label ?? '' : '');
const icon = (step: Step) => step.status === 'error' ? 'close' : step.kind === 'file' ? 'attach' : step.kind === 'agent' ? 'ai' : step.kind === 'read' ? 'view' : 'check';
const stateText: Record<PlanItem['status'], string> = { pending: 'To do', running: 'In progress', done: 'Done', skipped: 'Skipped', error: 'Failed' };
const stepOf = (item: PlanItem) => props.steps.find((step) => step.id === item.step);
</script>

<template>
  <details class="cc-activity" :class="{ 'cc-activity-live': live }" :open="open" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>
      <ThinkingGlyph v-if="live" :phase="phase" /><Icon v-else name="command" />
      <span class="cc-activity-summary">{{ summary }}</span>
      <span v-if="doing" class="cc-activity-doing">{{ doing }}</span>
      <span v-if="plan.length" class="cc-progress" :class="{ 'cc-progress-error': failed, 'cc-progress-done': !live && filled === 1 }">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <circle class="cc-progress-track" cx="8" cy="8" r="6" />
          <circle class="cc-progress-fill" cx="8" cy="8" r="6" :stroke-dasharray="`${(filled * RING).toFixed(2)} ${RING.toFixed(2)}`" />
        </svg>
        <span aria-hidden="true">{{ done }}/{{ total }}</span><span class="sr-only">{{ done }} of {{ total }} steps done</span>
      </span>
      <span v-if="live && seconds" class="cc-activity-time">{{ seconds }}s</span>
    </summary>
    <div class="cc-activity-body">
      <section v-if="plan.length" class="cc-plan" aria-label="Plan">
        <ol class="cc-plan-list">
          <li v-for="item in plan" :key="item.id" :class="['cc-plan-' + item.status, { 'cc-plan-added': item.added }]">
            <span class="cc-plan-mark" aria-hidden="true">
              <span v-if="item.status === 'running'" class="cc-spin"></span>
              <Icon v-else-if="item.status === 'done'" name="check" />
              <Icon v-else-if="item.status === 'error'" name="close" />
              <span v-else class="cc-plan-ring"></span>
            </span>
            <span class="cc-plan-text">
              {{ item.label }}<span class="sr-only"> ({{ stateText[item.status] }})</span>
              <span v-if="item.status === 'skipped'" class="cc-plan-note" aria-hidden="true">Skipped</span>
              <span v-else-if="item.via" class="cc-plan-note">via {{ item.via }}</span>
              <span v-else-if="item.added && item.kind !== 'agent'" class="cc-plan-note">Added</span>
              <span v-if="stepOf(item)?.detail && item.kind === 'agent'" class="cc-plan-detail">{{ stepOf(item)!.detail }}</span>
            </span>
            <ol v-if="item.kind === 'agent' && children(item.step).length" class="cc-steps cc-substeps" :aria-label="(item.agent || item.label) + ' steps'">
              <li v-for="sub in children(item.step)" :key="sub.id" :class="'cc-step-' + sub.status">
                <span class="cc-step-mark" aria-hidden="true"><span v-if="sub.status === 'running'" class="cc-spin"></span><Icon v-else :name="icon(sub)" /></span>
                <span class="cc-step-text">{{ sub.label }}</span>
              </li>
            </ol>
          </li>
        </ol>
        <p v-if="agents.length" class="cc-assigned">
          <span class="cc-assigned-label">Assigned to</span>
          <span v-for="step in agents" :key="step.id" class="cc-agent-chip" :class="'cc-agent-' + step.status">
            <Icon name="ai" />{{ step.label.replace(/^Asking /, '') }}<span class="sr-only"> ({{ step.status === 'running' ? 'working' : step.status === 'error' ? 'failed' : 'done' }})</span>
          </span>
        </p>
      </section>
      <p v-if="thinking && (!plan.length || live)" class="cc-thought">{{ thinking }}</p>
      <!-- Without a plan (chats saved before the planner) the steps are the log, as before. -->
      <ol v-if="!plan.length && steps.length" class="cc-steps">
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
      <p v-else-if="!plan.length && !thinking" class="cc-step-detail">Getting started…</p>
      <details v-if="plan.length && !live && (thinking || steps.length)" class="cc-trace" :open="details" @toggle="details = ($event.target as HTMLDetailsElement).open">
        <summary>Reasoning and step log</summary>
        <p v-if="thinking" class="cc-thought">{{ thinking }}</p>
        <ol v-if="steps.length" class="cc-steps">
          <li v-for="step in steps" :key="step.id" :class="'cc-step-' + step.status">
            <span class="cc-step-mark" aria-hidden="true"><Icon :name="icon(step)" /></span>
            <span class="cc-step-text">{{ step.agent ? step.agent + ': ' : '' }}{{ step.label }}<span v-if="step.detail && step.detail !== step.label" class="cc-step-detail"> — {{ step.detail }}</span></span>
          </li>
        </ol>
      </details>
    </div>
  </details>
</template>
