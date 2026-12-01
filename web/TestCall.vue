<script setup lang="ts">
// Test call: talk to a voice agent from the browser, with a live transcript. Used by a campaign's Setup tab and by
// an AI Layer agent's simulator. The server checks who may test, then returns a LiveKit room token that also
// dispatches the voice agent worker (server/voice.ts, agent/). Audio goes browser ↔ LiveKit ↔ agent; nothing passes
// through our API. The agent reads the saved setup when it picks up, so unsaved edits are not part of the call.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { api, ApiError } from './api';
import type { Room } from 'livekit-client';
import type Vapi from '@vapi-ai/web';

const props = withDefaults(defineProps<{ endpoint: string; body?: Record<string, unknown>; unsaved: boolean; agent: string; title?: string; intro?: string; controlsAtBottom?: boolean; hideControls?: boolean; headless?: boolean;
  startRequest?: number; hideStartControl?: boolean; hideTranscript?: boolean }>(),
  { body: () => ({}), title: 'Test call', intro: '', controlsAtBottom: false, hideControls: false, headless: false, startRequest: 0, hideStartControl: false, hideTranscript: false });

// partial: still being spoken. Its text is replaced in place until the final transcript of the segment arrives.
type Line = { id: string; speaker: 'caller' | 'agent'; text: string; partial?: boolean };
type Phase = 'idle' | 'connecting' | 'waiting' | 'live' | 'ended';
const emit = defineEmits<{ line: [line: Line]; phase: [phase: Phase] }>();
const phase = ref<Phase>('idle');
const problem = ref('');
let request: AbortController | undefined;
const muted = ref(false);
const agentState = ref('');
const lines = ref<Line[]>([]);
const log = ref<HTMLElement>();
let room: Room | undefined;
let vapi: Vapi | undefined;
let pickup: number | undefined;
let callId = '';

const stateLabel = computed(() => ({ listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', initializing: 'Joining' } as Record<string, string>)[agentState.value] ?? 'On the call');
const live = computed(() => ['connecting', 'waiting', 'live'].includes(phase.value));

watch(phase, (value) => emit('phase', value), { immediate: true });
// A new start request starts a call. Never on mount: a remounted component (a reopened drawer) must not dial again.
watch(() => props.startRequest, (value, previous) => { if (value > (previous ?? 0)) void start(); });

function upsert(id: string, speaker: Line['speaker'], text: string, partial = false) {
  const eventId = `${callId}:${id}`;
  const line = lines.value.find((item) => item.id === eventId);
  if (line) { line.text = text; line.partial = partial; } else lines.value.push({ id: eventId, speaker, text, partial });
  emit('line', { id: eventId, speaker, text, partial });
  requestAnimationFrame(() => log.value?.lastElementChild?.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
}

async function start() {
  if (live.value) return;
  callId = crypto.randomUUID();
  problem.value = '';
  lines.value = [];
  agentState.value = '';
  phase.value = 'connecting';
  try {
    const controller = new AbortController();
    request = controller;
    const grant = await api<{ url: string; token: string; provider?: undefined } | { provider: 'vapi'; url: string; callToken?: string }>(
      props.endpoint, 'POST', props.body, controller.signal);
    if (controller.signal.aborted) return;
    if (grant.provider === 'vapi') {
      const sdk = (await import('@vapi-ai/web')).default;
      // Vapi publishes a CommonJS default; bundled imports can retain that wrapper.
      const VapiClient = typeof sdk === 'function' ? sdk : (sdk as { default: typeof sdk }).default;
      if (controller.signal.aborted) return;
      // The server has already created the call. Reconnect only joins its audio.
      const client = new VapiClient('', undefined, { avoidEval: true });
      vapi = client;
      client.on('call-start', () => { if (vapi === client) phase.value = 'live'; });
      client.on('call-end', () => { if (vapi === client) { vapi = undefined; phase.value = 'ended'; cleanup(); } });
      client.on('error', () => {
        if (vapi !== client) return;
        problem.value = 'Vapi could not connect the audio. Check microphone access and try again.';
      });
      // Vapi sends each side's words as partial transcripts while they are spoken (the caller's speech as it is
      // recognized, the assistant's reply as it is voiced), then one final transcript for the segment. Partials
      // update one line in place; the final replaces it and closes the segment, so the next words start a new line.
      const segment: Partial<Record<Line['speaker'], string>> = {};
      client.on('message', (message) => {
        if (vapi !== client || message.type !== 'transcript' || typeof message.transcript !== 'string' || !message.transcript.trim()) return;
        const speaker: Line['speaker'] = message.role === 'user' ? 'caller' : 'agent';
        const id = segment[speaker] ??= crypto.randomUUID();
        const final = message.transcriptType === 'final';
        upsert(id, speaker, message.transcript, !final);
        if (final) delete segment[speaker];
      });
      await client.reconnect({ webCallUrl: grant.url, artifactPlan: { videoRecordingEnabled: false },
        transport: grant.callToken ? { callToken: grant.callToken } : undefined }, { clientSideNoiseCancellationEnabled: false });
      if (controller.signal.aborted || vapi !== client) { await client.stop().catch(() => {}); return; }
      if (phase.value === 'connecting') phase.value = 'live';
      return;
    }
    const { Room, RoomEvent, Track } = await import('livekit-client');
    if (controller.signal.aborted) return;
    room = new Room();
    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind !== Track.Kind.Audio) return;
      const element = track.attach();
      element.hidden = true;
      document.body.append(element);
    });
    room.on(RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach((element) => element.remove()); });
    room.on(RoomEvent.ParticipantConnected, (participant) => { if (participant.isAgent) { phase.value = 'live'; window.clearTimeout(pickup); } });
    room.on(RoomEvent.ParticipantAttributesChanged, (_changed, participant) => {
      if (participant.isAgent) agentState.value = participant.attributes['lk.agent.state'] ?? '';
    });
    room.on(RoomEvent.ParticipantDisconnected, (participant) => { if (participant.isAgent) void hangUp(); });
    room.on(RoomEvent.Disconnected, () => { if (live.value) phase.value = 'ended'; cleanup(); });
    // The agent publishes both sides of the conversation as text streams, one stream per segment.
    // A segment is partial until a stream marks it final (lk.transcription_final); the line updates in place.
    room.registerTextStreamHandler('lk.transcription', async (reader, from) => {
      const id = reader.info.attributes?.['lk.segment_id'] ?? reader.info.id;
      const speaker = from.identity === room?.localParticipant.identity ? 'caller' : 'agent';
      const final = reader.info.attributes?.['lk.transcription_final'] === 'true';
      let text = '';
      for await (const chunk of reader) { text += chunk; if (text.trim()) upsert(id, speaker, text, true); }
      if (text.trim()) upsert(id, speaker, text, !final);
    });
    await room.connect(grant.url, grant.token);
    await room.startAudio();
    await room.localParticipant.setMicrophoneEnabled(true);
    if (phase.value === 'connecting') phase.value = [...room.remoteParticipants.values()].some((p) => p.isAgent) ? 'live' : 'waiting';
    pickup = window.setTimeout(() => {
      if (phase.value !== 'waiting') return;
      problem.value = 'The voice agent did not pick up. Check that the agent worker is deployed in LiveKit Cloud.';
      void hangUp();
    }, 25_000);
  } catch (reason) {
    if (request?.signal.aborted) return;
    problem.value = reason instanceof ApiError ? reason.message
      : (reason as Error)?.name === 'NotAllowedError' ? 'Allow microphone access to talk to the agent.' : 'Could not start the test call. Try again.';
    await hangUp();
    phase.value = 'idle';
  }
}

async function toggleMute() {
  if (!room && !vapi) return;
  muted.value = !muted.value;
  if (vapi) vapi.setMuted(muted.value);
  else await room?.localParticipant.setMicrophoneEnabled(!muted.value);
}

function cleanup() {
  window.clearTimeout(pickup);
  // A segment cut off by the hang-up keeps its last words as final.
  for (const line of lines.value.filter((item) => item.partial)) { line.partial = false; emit('line', { ...line }); }
  muted.value = false;
}

async function hangUp() {
  request?.abort();
  const current = room;
  const direct = vapi;
  room = undefined;
  vapi = undefined;
  if (live.value) phase.value = 'ended';
  await Promise.all([current?.disconnect().catch(() => {}), direct?.stop().catch(() => {})]);
  cleanup();
}

onBeforeUnmount(() => { void hangUp(); });
// A host with its own call buttons (the simulator's chat input) hides ours and drives the call through these.
defineExpose({ start, hangUp, toggleMute, muted, stateLabel });
</script>

<template>
  <!-- headless: the host shows the call's status itself (the simulator's header); only a problem shows here. -->
  <p v-if="headless && problem" class="hint warn test-call-problem" role="alert">{{ problem }}</p>
  <section v-if="!headless" class="test-call" :class="{ 'test-call-bottom-controls': controlsAtBottom }" aria-labelledby="test-call-title">
    <div class="test-call-head">
      <div>
        <h3 id="test-call-title"><span v-if="live" class="live-dot" :class="{ off: phase !== 'live' }" aria-hidden="true"></span>{{ title }}</h3>
        <p class="hint">{{ phase === 'live' ? `${agent} · ${stateLabel}` : phase === 'waiting' ? 'Waiting for the agent to pick up…'
          : phase === 'connecting' ? 'Connecting…' : intro || `Talk to ${agent} from your browser, using the saved setup.` }}</p>
      </div>
      <div v-if="!controlsAtBottom && !hideControls" class="test-call-actions">
        <template v-if="live">
          <button type="button" class="ghost small" :aria-pressed="muted" :disabled="phase === 'connecting'" @click="toggleMute">{{ muted ? 'Unmute' : 'Mute' }}</button>
          <button type="button" class="barge small" @click="hangUp"><Icon name="out" />Hang up</button>
        </template>
        <button v-else-if="!hideStartControl" type="button" class="primary small" :disabled="unsaved" @click="start">{{ phase === 'ended' ? 'Call again' : 'Start test call' }}</button>
      </div>
    </div>
    <p v-if="unsaved && !live" class="hint warn">Save the setup first: the agent uses the saved version.</p>
    <p v-if="problem" class="hint warn" role="alert">{{ problem }}</p>
    <ol v-if="lines.length && !hideTranscript" ref="log" class="test-call-log barge-transcript" aria-live="polite" aria-label="Transcript">
      <li v-for="line in lines" :key="line.id" :class="['line-' + line.speaker, { 'line-partial': line.partial }]">
        <p class="line-who">{{ line.speaker === 'agent' ? agent : 'You' }}</p>
        <p class="line-text">{{ line.text }}</p>
      </li>
    </ol>
    <p v-else-if="phase === 'live' && !hideTranscript" class="hint">Say hello. The transcript appears here as you talk.</p>
    <footer v-if="controlsAtBottom && !hideControls" class="test-call-footer">
      <div class="test-call-actions">
        <template v-if="live">
          <button type="button" class="ghost small" :aria-pressed="muted" :disabled="phase === 'connecting'" @click="toggleMute">{{ muted ? 'Unmute' : 'Mute' }}</button>
          <button type="button" class="barge small" @click="hangUp"><Icon name="out" />Hang up</button>
        </template>
        <button v-else-if="!hideStartControl" type="button" class="primary small" :disabled="unsaved" @click="start">{{ phase === 'ended' ? 'Call again' : 'Start test call' }}</button>
      </div>
    </footer>
  </section>
</template>
