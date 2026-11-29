<script setup lang="ts">
// Test call: talk to a voice agent from the browser, with a live transcript. Used by a campaign's Setup tab and by
// an AI Layer agent's simulator. The server checks who may test, then returns a LiveKit room token that also
// dispatches the voice agent worker (server/voice.ts, agent/). Audio goes browser ↔ LiveKit ↔ agent; nothing passes
// through our API. The agent reads the saved setup when it picks up, so unsaved edits are not part of the call.
import { computed, onBeforeUnmount, ref } from 'vue';
import Icon from './Icon.vue';
import { api, ApiError } from './api';
import type { Room } from 'livekit-client';

const props = withDefaults(defineProps<{ endpoint: string; body?: Record<string, unknown>; unsaved: boolean; agent: string; title?: string; intro?: string }>(),
  { body: () => ({}), title: 'Test call', intro: '' });

type Line = { id: string; speaker: 'caller' | 'agent'; text: string };
type Phase = 'idle' | 'connecting' | 'waiting' | 'live' | 'ended';
const phase = ref<Phase>('idle');
const problem = ref('');
const muted = ref(false);
const agentState = ref('');
const lines = ref<Line[]>([]);
const log = ref<HTMLElement>();
let room: Room | undefined;
let pickup: number | undefined;

const stateLabel = computed(() => ({ listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', initializing: 'Joining' } as Record<string, string>)[agentState.value] ?? 'On the call');
const live = computed(() => ['connecting', 'waiting', 'live'].includes(phase.value));

function upsert(id: string, speaker: Line['speaker'], text: string) {
  const line = lines.value.find((item) => item.id === id);
  if (line) line.text = text; else lines.value.push({ id, speaker, text });
  requestAnimationFrame(() => log.value?.lastElementChild?.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
}

async function start() {
  problem.value = '';
  lines.value = [];
  agentState.value = '';
  phase.value = 'connecting';
  try {
    const [{ Room, RoomEvent, Track }, grant] = await Promise.all([
      import('livekit-client'),
      api<{ url: string; token: string }>(props.endpoint, 'POST', props.body),
    ]);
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
    room.registerTextStreamHandler('lk.transcription', async (reader, from) => {
      const id = reader.info.attributes?.['lk.segment_id'] ?? reader.info.id;
      const speaker = from.identity === room?.localParticipant.identity ? 'caller' : 'agent';
      let text = '';
      for await (const chunk of reader) { text += chunk; if (text.trim()) upsert(id, speaker, text); }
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
    problem.value = reason instanceof ApiError ? reason.message
      : (reason as Error)?.name === 'NotAllowedError' ? 'Allow microphone access to talk to the agent.' : 'Could not start the test call. Try again.';
    await hangUp();
    phase.value = 'idle';
  }
}

async function toggleMute() {
  if (!room) return;
  muted.value = !muted.value;
  await room.localParticipant.setMicrophoneEnabled(!muted.value);
}

function cleanup() {
  window.clearTimeout(pickup);
  muted.value = false;
}

async function hangUp() {
  const current = room;
  room = undefined;
  if (live.value) phase.value = 'ended';
  await current?.disconnect().catch(() => {});
  cleanup();
}

onBeforeUnmount(() => { void hangUp(); });
</script>

<template>
  <section class="test-call" aria-labelledby="test-call-title">
    <div class="test-call-head">
      <div>
        <h3 id="test-call-title"><span v-if="live" class="live-dot" :class="{ off: phase !== 'live' }" aria-hidden="true"></span>{{ title }}</h3>
        <p class="hint">{{ phase === 'live' ? `${agent} · ${stateLabel}` : phase === 'waiting' ? 'Waiting for the agent to pick up…'
          : phase === 'connecting' ? 'Connecting…' : intro || `Talk to ${agent} from your browser, using the saved setup.` }}</p>
      </div>
      <div class="test-call-actions">
        <template v-if="live">
          <button type="button" class="ghost small" :aria-pressed="muted" :disabled="phase === 'connecting'" @click="toggleMute">{{ muted ? 'Unmute' : 'Mute' }}</button>
          <button type="button" class="barge small" @click="hangUp"><Icon name="out" />Hang up</button>
        </template>
        <button v-else type="button" class="primary small" :disabled="unsaved" @click="start">{{ phase === 'ended' ? 'Call again' : 'Start test call' }}</button>
      </div>
    </div>
    <p v-if="unsaved && !live" class="hint warn">Save the setup first: the agent uses the saved version.</p>
    <p v-if="problem" class="hint warn" role="alert">{{ problem }}</p>
    <ol v-if="lines.length" ref="log" class="test-call-log barge-transcript" aria-live="polite" aria-label="Transcript">
      <li v-for="line in lines" :key="line.id" :class="'line-' + line.speaker">
        <p class="line-who">{{ line.speaker === 'agent' ? agent : 'You' }}</p>
        <p class="line-text">{{ line.text }}</p>
      </li>
    </ol>
    <p v-else-if="phase === 'live'" class="hint">Say hello. The transcript appears here as you talk.</p>
  </section>
</template>
