<script setup lang="ts">
// Slide-out panel for a call the manager has barged into: who is on it, how long, and the live transcript.
// With live updates the server pushes the call and its transcript to the call's own channel, which only the person
// on the call may subscribe to. Otherwise, or when pushes stop for 10 seconds, it re-reads every 3 seconds, which
// re-checks that the viewer is still on the call. The drawer itself (focus, Escape, backdrop) is the shared QuickView.
// On a real voice-agent call the panel also joins the call's audio, listening only: the microphone is on just while
// the manager holds Speak (pointer, or Space/Enter on the button), and goes off on release, blur or a hidden tab.
// The customer hears the manager; the AI agent keeps listening to the caller only (server/voice.ts, bargeAudio).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Room } from 'livekit-client';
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

// ---- Call audio (voice-agent calls only) ----
type Audio = 'off' | 'connecting' | 'listening' | 'blocked' | 'failed';
const audio = ref<Audio>('off');
const speaking = ref(false);
let room: Room | undefined;
let joining = false;
let wanted = false;
let isolateMic = false;
let isolatedTrack: string | undefined;
let mic = Promise.resolve();

async function joinAudio() {
  if (joining || room || controller.signal.aborted) return;
  joining = true;
  audio.value = 'connecting';
  try {
    const [{ Room, RoomEvent, Track }, grant] = await Promise.all([
      import('livekit-client'),
      api<{ url: string; token: string; isolateMic: boolean }>(`/api/tenants/${props.tenant}/calls/${props.callId}/barge-audio`, 'POST', {}, controller.signal),
    ]);
    if (controller.signal.aborted) return;
    const joined = new Room();
    joined.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind !== Track.Kind.Audio) return;
      const element = track.attach();
      element.hidden = true;
      document.body.append(element);
    });
    joined.on(RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach((element) => element.remove()); });
    joined.on(RoomEvent.AudioPlaybackStatusChanged, () => { if (room === joined) audio.value = joined.canPlaybackAudio ? 'listening' : 'blocked'; });
    joined.on(RoomEvent.Disconnected, () => { if (room === joined) { room = undefined; release(); audio.value = 'off'; } });
    isolateMic = grant.isolateMic;
    isolatedTrack = undefined;
    room = joined;
    await joined.connect(grant.url, grant.token, { autoSubscribe: true });
    await joined.startAudio().catch(() => {});
    audio.value = joined.canPlaybackAudio ? 'listening' : 'blocked';
  } catch (reason) {
    if (controller.signal.aborted) return;
    leaveAudio();
    audio.value = 'failed';
    problem.value = reason instanceof ApiError ? reason.message : 'Could not connect to the call audio.';
  } finally {
    joining = false;
  }
}

function leaveAudio() {
  release();
  const leaving = room;
  room = undefined;
  if (leaving) {
    leaving.remoteParticipants.forEach((participant) => participant.audioTrackPublications.forEach((publication) => publication.track?.detach().forEach((element) => element.remove())));
    void leaving.disconnect();
  }
  audio.value = 'off';
}

// The microphone follows `wanted`, one change at a time, so a quick press and release always ends switched off.
function syncMic() {
  mic = mic.then(async () => {
    const activeRoom = room;
    const local = activeRoom?.localParticipant;
    if (!local) return;
    if (wanted && isolateMic) {
      const { createLocalAudioTrack, Track } = await import('livekit-client');
      if (!wanted || room !== activeRoom) return;
      let publication = local.getTrackPublication(Track.Source.Microphone);
      if (!publication) {
        const track = await createLocalAudioTrack();
        try {
          await track.mute();
          if (!wanted || room !== activeRoom) { track.stop(); return; }
          publication = await local.publishTrack(track, { source: Track.Source.Microphone });
        } catch (error) {
          track.stop();
          throw error;
        }
      }
      if (isolatedTrack !== publication.trackSid) {
        const result = await api<{ isolated: boolean }>(`/api/tenants/${props.tenant}/calls/${props.callId}/barge-track`,
          'POST', { trackSid: publication.trackSid }, controller.signal);
        if (result.isolated) isolatedTrack = publication.trackSid;
      }
      if (room !== activeRoom) return;
    }
    if (local.isMicrophoneEnabled !== wanted) await local.setMicrophoneEnabled(wanted);
    if (room === activeRoom) speaking.value = wanted;
  }).catch((reason) => {
    wanted = false;
    speaking.value = false;
    problem.value = (reason as Error)?.name === 'NotAllowedError' ? 'Allow microphone access to speak on the call.' : reason instanceof ApiError ? reason.message : 'Could not turn on the microphone.';
  });
}
function hold() {
  if (audio.value !== 'listening' || wanted) return;
  problem.value = '';
  wanted = true;
  syncMic();
}
function release() {
  if (!wanted) return;
  wanted = false;
  speaking.value = false;
  syncMic();
}
function press(event: PointerEvent) {
  if (event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  hold();
}
function key(event: KeyboardEvent, down: boolean) {
  if (event.key !== ' ' && event.key !== 'Enter') return;
  event.preventDefault();
  if (event.repeat) return;
  if (down) hold(); else release();
}
const hidden = () => { if (document.hidden) release(); };
const audioNote = computed(() => ({
  connecting: 'Connecting to the call audio…',
  listening: speaking.value ? 'You’re speaking. The customer hears you.' : 'Listening. Hold Speak to talk to the customer.',
  blocked: 'The browser paused the call audio.',
  failed: 'Call audio unavailable.',
  off: '',
} as Record<Audio, string>)[audio.value]);
function leave() { leaveAudio(); emit('leave'); }
function playAudio() { void room?.startAudio().then(() => { if (room?.canPlaybackAudio) audio.value = 'listening'; }); }

// Join the audio once the call is known to be a live voice call; drop it when the call ends or access stops.
watch(() => Boolean(call.value?.live && call.value?.voice), (on) => { if (on) void joinAudio(); else leaveAudio(); });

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
    if (reason instanceof ApiError && [403, 404, 409].includes(reason.status)) { window.clearInterval(poll); leaveAudio(); }
  }
}

onMounted(async () => {
  follow();
  await load();
  poll = window.setInterval(() => { if (!document.hidden && (!isLive() || Date.now() - lastPush > 10_000)) void load(); }, 3000);
  tick = window.setInterval(() => { now.value = Date.now(); }, 1000);
  window.addEventListener('blur', release);
  document.addEventListener('visibilitychange', hidden);
});
watch(() => props.callId, () => { leaveAudio(); view.value = undefined; lastPush = 0; follow(); void load(); });
onBeforeUnmount(() => {
  controller.abort(); leaveAudio(); stopListening.forEach((stop) => stop()); window.clearInterval(poll); window.clearInterval(tick);
  window.removeEventListener('blur', release);
  document.removeEventListener('visibilitychange', hidden);
});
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
      <p v-if="call?.live" class="barge-audio-note" :class="{ speaking }" role="status">
        <template v-if="call.voice">{{ audioNote }}<button v-if="audio === 'blocked'" class="text-button" type="button" @click="playAudio">Play audio</button></template>
        <template v-else>Simulated call: no audio to speak into.</template>
      </p>
      <button v-if="call?.live" class="ghost speak" :class="{ speaking }" type="button" :aria-pressed="speaking"
        :disabled="!call.voice || audio !== 'listening'" aria-describedby="speak-hint"
        @pointerdown="press" @pointerup="release" @pointercancel="release" @lostpointercapture="release"
        @keydown="key($event, true)" @keyup="key($event, false)" @contextmenu.prevent>
        <Icon name="mic" />{{ speaking ? 'Speaking' : 'Hold to speak' }}
      </button>
      <span v-if="call?.live" id="speak-hint" class="sr-only">Hold the button, or hold Space while it has focus, to talk. Release to mute.</span>
      <button v-if="call?.live" class="barge" type="button" :disabled="busy" @click="leave"><Icon name="out" />Leave call</button>
      <button class="ghost" type="button" @click="emit('close')">{{ call?.live ? 'Hide panel' : 'Close' }}</button>
    </template>
  </QuickView>
</template>
