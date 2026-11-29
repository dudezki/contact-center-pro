<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { api, ApiError, type QualityEvidence, type Reviewable, type Scores } from './api';
import { clock } from './labels';
import { qualitySample } from './qualitySample';
import QuickView from './QuickView.vue';

const props = defineProps<{ tenant: string; item: Reviewable; criteria: readonly (keyof Scores)[]; busy: boolean; problem: string }>();
const emit = defineEmits<{ close: []; dirty: []; save: [scores: Scores, notes: string] }>();
const id = useId();
const title = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const scores = ref<Scores>({ greeting: 0, accuracy: 0, compliance: 0, empathy: 0, resolution: 0 });
const notes = ref('');
const complete = computed(() => props.criteria.every((key) => scores.value[key] > 0));
const tabs = ['recording', 'transcript'] as const;
const tab = ref<(typeof tabs)[number]>('recording');
type EvidenceState = { status: 'loading' } | { status: 'error'; message: string; retry: boolean } |
  { status: 'ready'; data: QualityEvidence };
type Waveform = { state: 'loading' | 'unavailable' } | { state: 'ready'; peaks: number[] };

const evidence = ref<EvidenceState>({ status: 'loading' });
const recordingUrl = ref('');
const player = ref<HTMLAudioElement>();
const duration = ref(0);
const elapsed = ref(0);
const waveform = ref<Waveform>();
const audioProblem = ref('');
let recording: Blob | undefined;
let request: AbortController | undefined;
const transcript = computed(() => {
  if (evidence.value.status !== 'ready') return [];
  const { data } = evidence.value;
  if (data.recording === 'late_fee_demo') return qualitySample.transcript;
  return data.transcript;
});

function selectTab(index: number, event: KeyboardEvent) {
  let target: number;
  switch (event.key) {
    case 'ArrowLeft': target = (index + tabs.length - 1) % tabs.length; break;
    case 'ArrowRight': target = (index + 1) % tabs.length; break;
    case 'Home': target = 0; break;
    case 'End': target = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tab.value = tabs[target]!;
  document.getElementById(id + '-' + tab.value)?.focus();
}

function releaseEvidence() {
  request?.abort();
  if (recordingUrl.value) URL.revokeObjectURL(recordingUrl.value);
  recordingUrl.value = '';
  recording = undefined;
}

async function loadEvidence() {
  releaseEvidence();
  const controller = new AbortController();
  request = controller;
  evidence.value = { status: 'loading' };
  waveform.value = undefined;
  duration.value = elapsed.value = 0;
  audioProblem.value = '';
  try {
    const data = await api<QualityEvidence>(
      `/api/tenants/${props.tenant}/quality/${props.item.id}/evidence`, 'GET', {}, controller.signal);
    if (controller.signal.aborted) return;
    evidence.value = { status: 'ready', data };
    if (data.recording !== 'late_fee_demo') return;
    try {
      const response = await fetch(qualitySample.recording, { signal: controller.signal });
      if (!response.ok) throw new Error('Recording missing');
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      recording = blob;
      recordingUrl.value = URL.createObjectURL(blob);
    } catch {
      if (!controller.signal.aborted) audioProblem.value = 'The call recording could not be loaded.';
    }
  } catch (reason) {
    if (controller.signal.aborted) return;
    const denied = reason instanceof ApiError && [401, 403, 404].includes(reason.status);
    evidence.value = {
      status: 'error',
      message: denied ? 'Review evidence is unavailable for this conversation.' : 'Review evidence could not be loaded.',
      retry: !denied
    };
  }
}

function peakLevels(buffer: AudioBuffer) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const count = 64;
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * buffer.length / count);
    const end = Math.floor((index + 1) * buffer.length / count);
    const stride = Math.max(1, Math.floor((end - start) / 256));
    let peak = 0;
    for (const channel of channels) {
      for (let sample = start; sample < end; sample += stride) {
        peak = Math.max(peak, Math.abs(channel[sample]!));
      }
    }
    return Math.max(6, Math.min(100, Math.sqrt(peak) * 100));
  });
}

async function loadWaveform(event: Event) {
  const audio = event.target as HTMLAudioElement;
  const source = recording;
  const signal = request?.signal;
  if (!source || audio !== player.value || waveform.value || signal?.aborted) return;
  duration.value = Number.isFinite(audio.duration) ? audio.duration : 0;
  if (!duration.value || duration.value > 30 * 60 || source.size > 32 * 1024 * 1024) {
    waveform.value = { state: 'unavailable' };
    return;
  }
  waveform.value = { state: 'loading' };
  try {
    const content = await source.arrayBuffer();
    if (signal?.aborted) return;
    const buffer = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(content);
    if (!signal?.aborted && !audioProblem.value) waveform.value = { state: 'ready', peaks: peakLevels(buffer) };
  } catch {
    if (!signal?.aborted) waveform.value = { state: 'unavailable' };
  }
}

function audioError(event: Event) {
  if (event.target !== player.value) return;
  waveform.value = undefined;
  audioProblem.value = 'The call recording could not be played.';
}

function seek(event: Event) {
  if (player.value) player.value.currentTime = (event.target as HTMLInputElement).valueAsNumber;
}

onMounted(loadEvidence);
onBeforeUnmount(releaseEvidence);
</script>

<template>
  <QuickView :title="item.subject" :problem="problem" wide @close="emit('close')">
    <template #eyebrow>Score conversation</template>
    <div class="quality-review">
      <p class="meta quality-review-meta"><span>{{ item.agent }}</span><span>{{ item.queue }}</span><span>{{ title(item.channel) }}</span><span v-if="item.handleSeconds">{{ clock(item.handleSeconds) }}</span></p>

      <div class="filters quality-tabs" role="tablist" aria-label="Review evidence">
        <button v-for="(name, index) in tabs" :id="id + '-' + name" :key="name" type="button" class="filter"
          role="tab" :aria-selected="tab === name" :aria-controls="id + '-panel-' + name" :tabindex="tab === name ? 0 : -1"
          @click="tab = name" @keydown="selectTab(index, $event)">{{ title(name) }}</button>
      </div>

      <section v-if="recordingUrl" class="quality-player" aria-label="Recording playback">
        <p class="quality-media-name">Synthetic sample call</p>
        <audio :key="recordingUrl" ref="player" :src="recordingUrl" controls preload="metadata" aria-label="Conversation audio"
          @loadedmetadata="loadWaveform" @timeupdate="elapsed = ($event.target as HTMLAudioElement).currentTime" @error="audioError"></audio>
      </section>

      <div v-if="evidence.status === 'error'" class="quality-evidence">
        <p class="alert" role="alert">{{ evidence.message }}</p>
        <button v-if="evidence.retry" class="ghost" type="button" @click="loadEvidence">Retry loading evidence</button>
      </div>
      <p v-else-if="evidence.status === 'loading'" class="hint" role="status">Loading call evidence…</p>

      <section v-show="tab === 'recording'" :id="id + '-panel-recording'" role="tabpanel" :aria-labelledby="id + '-recording'" class="quality-evidence">
        <template v-if="evidence.status === 'ready'">
          <div v-if="audioProblem" class="quality-evidence">
            <p class="alert" role="alert">{{ audioProblem }}</p>
            <button class="ghost" type="button" @click="loadEvidence">Retry recording</button>
          </div>
          <template v-else-if="recordingUrl">
            <template v-if="waveform?.state === 'ready'">
              <div class="quality-waveform">
                <div class="quality-wave-bars" aria-hidden="true">
                  <span v-for="(peak, index) in waveform.peaks" :key="index" :style="{ height: peak + '%' }"
                    :class="{ played: (index + 1) / waveform.peaks.length <= elapsed / duration }"></span>
                </div>
                <input type="range" min="0" :max="duration" step="0.1" :value="elapsed" aria-label="Seek in recording"
                  :aria-valuetext="clock(elapsed) + ' of ' + clock(duration)" @input="seek">
              </div>
              <p class="quality-times"><span>{{ clock(elapsed) }}</span><span>{{ clock(duration) }}</span></p>
            </template>
            <p v-else-if="waveform?.state === 'unavailable'" class="hint">Waveform unavailable. Use the audio player to seek.</p>
            <p v-else class="hint" role="status">Preparing waveform…</p>
          </template>
          <p v-else-if="evidence.data.recording" class="hint" role="status">Loading call recording…</p>
          <p v-else class="empty">No recording is available for this conversation.</p>
        </template>
      </section>

      <section v-show="tab === 'transcript'" :id="id + '-panel-transcript'" role="tabpanel" :aria-labelledby="id + '-transcript'" class="quality-evidence">
        <template v-if="evidence.status === 'ready'">
          <template v-if="transcript.length">
            <p v-if="evidence.data.recording === 'late_fee_demo'" class="hint">Scripted sample transcript</p>
            <ol class="quality-transcript">
              <li v-for="(line, index) in transcript" :key="index"><strong>{{ title(line.speaker) }}</strong><p>{{ line.text }}</p></li>
            </ol>
          </template>
          <p v-else class="empty">No transcript is available for this conversation.</p>
        </template>
      </section>

      <form :id="id + '-score'" class="scorecard quality-scorecard" @input="emit('dirty')" @submit.prevent="complete && emit('save', { ...scores }, notes)">
        <h3>Scorecard</h3>
        <fieldset v-for="key in criteria" :key="key" class="criterion" :disabled="busy">
          <legend>{{ title(key) }}</legend>
          <div class="filters">
            <label v-for="value in 5" :key="value" class="filter pick" :class="{ chosen: scores[key] === value }">
              <input v-model.number="scores[key]" class="sr-only" type="radio" :name="key" :value="value">{{ value }}
            </label>
          </div>
        </fieldset>
        <label class="notes">Notes for the agent<textarea v-model="notes" maxlength="1000" rows="3" :disabled="busy"></textarea></label>
      </form>
    </div>
    <template #footer>
      <button class="ghost" type="button" :disabled="busy" @click="emit('close')">Cancel</button>
      <button class="primary" type="submit" :form="id + '-score'" :disabled="busy || !complete">{{ busy ? 'Saving…' : 'Save scorecard' }}</button>
    </template>
  </QuickView>
</template>
