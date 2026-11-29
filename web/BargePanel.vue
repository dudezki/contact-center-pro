<script setup lang="ts">
// Slide-out panel for a call the manager has barged into: who is on it, how long, and the live transcript.
// With live updates the server pushes the call and its transcript to the call's own channel, which only the person
// on the call may subscribe to. Otherwise, or when pushes stop for 10 seconds, it re-reads every 3 seconds, which
// re-checks that the viewer is still on the call. The drawer itself (focus, Escape, backdrop) is the shared QuickView.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import { api, ApiError, type BargeView } from './api';
import { channel, isLive, listen, onResume } from './realtime';

const props = defineProps<{ tenant: string; callId: string; busy: boolean }>();
const emit = defineEmits<{ close: []; leave: [] }>();

const view = ref<BargeView>();
const problem = ref('');
const now = ref(Date.now());
const log = ref<HTMLElement>();
let offset = 0;
let poll: number | undefined;
let tick: number | undefined;
let lastPush = 0;
let stopListening: (() => void)[] = [];
const controller = new AbortController();

const labels: Record<string, string> = { ringing: 'Ringing', active: 'Talking', hold: 'On hold', wrap_up: 'Wrap-up', ended: 'Ended', abandoned: 'Abandoned', completed: 'Ended' };
const clock = (from: string | null, to?: string | null) => {
  if (!from) return '–';
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : now.value + offset) - Date.parse(from)) / 1000));
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = seconds % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(s).padStart(2, '0');
};
const stamp = (value: string) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const call = computed(() => view.value?.call);

async function show(data: BargeView) {
  if (data.call.id !== props.callId) return;
  offset = Date.parse(data.serverTime) - Date.now();
  const grew = data.transcript.length !== view.value?.transcript.length;
  view.value = data;
  problem.value = '';
  if (grew) { await nextTick(); log.value?.lastElementChild?.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
}

function follow() {
  stopListening.forEach((stop) => stop());
  stopListening = [
    listen(channel.call(props.callId), 'barge', (data: BargeView) => { lastPush = Date.now(); if (!controller.signal.aborted) void show(data); }),
    onResume(() => { void load(); }),
  ];
}

async function load() {
  try {
    await show(await api<BargeView>(`/api/tenants/${props.tenant}/calls/${props.callId}/barge`, 'GET', {}, controller.signal));
  } catch (reason) {
    if (controller.signal.aborted) return;
    problem.value = reason instanceof ApiError && reason.status === 409 ? 'You are no longer on this call.' : reason instanceof ApiError ? reason.message : 'Connection interrupted. Retrying…';
    if (reason instanceof ApiError && [403, 404, 409].includes(reason.status)) window.clearInterval(poll);
  }
}

onMounted(async () => {
  follow();
  await load();
  poll = window.setInterval(() => { if (!document.hidden && (!isLive() || Date.now() - lastPush > 10_000)) void load(); }, 3000);
  tick = window.setInterval(() => { now.value = Date.now(); }, 1000);
});
watch(() => props.callId, () => { view.value = undefined; lastPush = 0; follow(); void load(); });
onBeforeUnmount(() => { controller.abort(); stopListening.forEach((stop) => stop()); window.clearInterval(poll); window.clearInterval(tick); });
</script>

<template>
  <QuickView :title="call ? (call.direction === 'inbound' ? 'Inbound call' : 'Outbound call') : 'Joining call…'" :problem="problem" :scroll="false" @close="emit('close')">
    <template #eyebrow><span class="live-dot" :class="{ off: !call?.live }" aria-hidden="true"></span>{{ call?.live ? 'You’re on this call' : 'Call ended' }}</template>

    <dl v-if="call" class="side-facts">
      <div><dt>Status</dt><dd><span class="status" :class="'call-' + call.status">{{ labels[call.status] ?? call.status }}</span></dd></div>
      <div><dt>You joined</dt><dd class="mono">{{ call.bargedAt ? clock(call.bargedAt, call.live ? null : call.endedAt) + ' ago' : '–' }}</dd></div>
      <div><dt>Agent</dt><dd class="side-agent"><span class="kind" :class="'kind-' + call.kind" role="img" :aria-label="call.kind === 'ai' ? 'AI agent' : 'Human agent'"><Icon :name="call.kind ?? 'human'" /></span>{{ call.agent }}</dd></div>
      <div><dt>Talk time</dt><dd class="mono">{{ clock(call.answeredAt, call.live ? null : call.endedAt) }}</dd></div>
      <div><dt>Caller</dt><dd class="mono">{{ call.customer }}</dd></div>
      <div><dt>Queue</dt><dd><span class="queue-tag">{{ call.queue }}</span></dd></div>
    </dl>

    <section class="barge-transcript" aria-labelledby="transcript-title">
      <div class="barge-transcript-head"><h3 id="transcript-title">Transcript</h3><span>{{ call?.voice ? 'Live · from the voice agent' : 'Simulated demo call' }}</span></div>
      <ol v-if="view?.transcript.length" ref="log" aria-live="polite">
        <li v-for="(line, index) in view.transcript" :key="index" :class="'line-' + line.speaker">
          <p class="line-who">{{ line.speaker === 'agent' ? call?.agent : 'Caller' }} <time :datetime="line.at">{{ stamp(line.at) }}</time></p>
          <p class="line-text">{{ line.text }}</p>
        </li>
      </ol>
      <p v-else-if="view" class="empty">Nothing said yet.</p>
      <div v-else class="skeleton" role="status"><span class="sr-only">Loading the call…</span><i></i><i></i></div>
    </section>

    <template #footer>
      <button v-if="call?.live" class="barge" type="button" :disabled="busy" @click="emit('leave')"><Icon name="out" />Leave call</button>
      <button class="ghost" type="button" @click="emit('close')">{{ call?.live ? 'Hide panel' : 'Close' }}</button>
    </template>
  </QuickView>
</template>
