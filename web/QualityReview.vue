<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from 'vue';
import type { Reviewable, Scores } from './api';
import { clock } from './labels';
import { qualitySample } from './qualitySample';
import QuickView from './QuickView.vue';

const props = defineProps<{ item: Reviewable; criteria: readonly (keyof Scores)[]; busy: boolean; problem: string }>();
const emit = defineEmits<{ close: []; dirty: []; save: [scores: Scores, notes: string] }>();
const id = useId();
const title = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const scores = ref<Scores>({ greeting: 0, accuracy: 0, compliance: 0, empathy: 0, resolution: 0 });
const notes = ref('');
const complete = computed(() => props.criteria.every((key) => scores.value[key] > 0));
const tabs = ['recording', 'transcript'] as const;
const tab = ref<(typeof tabs)[number]>('recording');
const demoAvailable = computed(() => props.item.channel === 'voice' &&
  props.item.queue === 'Billing line' && props.item.subject === 'Dispute a late fee');

type Recording = { kind: 'sample' | 'file'; url: string; label: string; blob: Blob };
type Waveform = { state: 'loading' | 'unavailable' } | { state: 'ready'; peaks: number[] };
const recording = ref<Recording>();
const player = ref<HTMLAudioElement>();
const duration = ref(0);
const elapsed = ref(0);
const waveform = ref<Waveform>();
const audioProblem = ref('');
const sampleLoading = ref(false);
const transcriptFile = ref<{ name: string; text: string }>();
const transcriptProblem = ref('');
let transcriptRead = 0;
let recordingRead: AbortController | undefined;
let sampleRequest: AbortController | undefined;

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

function releaseRecording() {
  sampleRequest?.abort();
  sampleRequest = undefined;
  sampleLoading.value = false;
  recordingRead?.abort();
  recordingRead = undefined;
  if (recording.value) URL.revokeObjectURL(recording.value.url);
}

function setRecording(next: Recording) {
  releaseRecording();
  audioProblem.value = '';
  waveform.value = undefined;
  duration.value = elapsed.value = 0;
  recording.value = next;
}

function openRecording(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) setRecording({ kind: 'file', blob: file, url: URL.createObjectURL(file), label: file.name });
}

async function openSample() {
  const request = new AbortController();
  sampleRequest = request;
  sampleLoading.value = true;
  audioProblem.value = '';
  try {
    const response = await fetch(qualitySample.recording, { signal: request.signal });
    if (!response.ok) throw new Error('Sample unavailable');
    const blob = await response.blob();
    if (request.signal.aborted) return;
    transcriptRead++;
    transcriptFile.value = undefined;
    transcriptProblem.value = '';
    setRecording({ kind: 'sample', blob, url: URL.createObjectURL(blob), label: 'Synthetic sample call' });
  } catch {
    if (!request.signal.aborted) audioProblem.value = 'The sample call could not be opened. Try again or choose an audio file.';
  } finally {
    if (sampleRequest === request) {
      sampleRequest = undefined;
      sampleLoading.value = false;
    }
  }
}

async function openTranscript(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const read = ++transcriptRead;
  transcriptProblem.value = '';
  if (file.size > 1024 * 1024) {
    transcriptProblem.value = 'Choose a transcript under 1 MB.';
    return;
  }
  try {
    const text = (await file.text()).trim();
    if (transcriptRead !== read) return;
    if (!text) {
      transcriptProblem.value = 'This transcript is empty. Choose another text file.';
      return;
    }
    if (recording.value?.kind === 'sample' || sampleLoading.value) {
      releaseRecording();
      recording.value = undefined;
    }
    transcriptFile.value = { name: file.name, text };
  } catch {
    if (transcriptRead === read) transcriptProblem.value = 'The transcript could not be opened. Choose the file again.';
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
  const source = recording.value;
  if (!source || audio !== player.value || waveform.value) return;
  duration.value = Number.isFinite(audio.duration) ? audio.duration : 0;
  if (!duration.value || duration.value > 30 * 60 || source.blob.size > 32 * 1024 * 1024) {
    waveform.value = { state: 'unavailable' };
    return;
  }
  const controller = new AbortController();
  recordingRead = controller;
  waveform.value = { state: 'loading' };
  try {
    const content = await source.blob.arrayBuffer();
    if (controller.signal.aborted) return;
    const buffer = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(content);
    if (!controller.signal.aborted) waveform.value = { state: 'ready', peaks: peakLevels(buffer) };
  } catch {
    if (!controller.signal.aborted) waveform.value = { state: 'unavailable' };
  }
}

function audioError(event: Event) {
  if (event.target !== player.value) return;
  recordingRead?.abort();
  waveform.value = undefined;
  audioProblem.value = 'This recording could not be played. Try an MP3, WAV or another format supported by your browser.';
}

function seek(event: Event) {
  if (player.value) player.value.currentTime = (event.target as HTMLInputElement).valueAsNumber;
}

onBeforeUnmount(() => { transcriptRead++; releaseRecording(); });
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

      <section v-if="recording" class="quality-player" aria-label="Recording playback">
        <p class="quality-media-name">{{ recording.label }}</p>
        <audio :key="recording.url" ref="player" :src="recording.url" controls preload="metadata" aria-label="Conversation audio"
          @loadedmetadata="loadWaveform" @timeupdate="elapsed = ($event.target as HTMLAudioElement).currentTime" @error="audioError"></audio>
        <p v-if="audioProblem" class="alert" role="alert">{{ audioProblem }}</p>
      </section>

      <section v-show="tab === 'recording'" :id="id + '-panel-recording'" role="tabpanel" :aria-labelledby="id + '-recording'" class="quality-evidence">
        <template v-if="recording && !audioProblem">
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
        <p v-else-if="sampleLoading" class="hint" role="status">Loading sample call…</p>
        <p v-else-if="!recording && audioProblem" class="alert" role="alert">{{ audioProblem }}</p>
        <p v-else-if="!recording" class="empty">{{ item.channel === 'voice' ? 'No recording is attached to this conversation.' : 'This conversation has no audio recording.' }}</p>
        <p v-if="recording?.kind === 'file'" class="hint">This audio file stays in your browser.</p>
        <div class="actions">
          <label class="button-link quality-file">{{ recording ? 'Change audio file' : 'Open audio file' }}<input class="sr-only" type="file" accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm" @change="openRecording"></label>
          <button v-if="demoAvailable && !recording && !transcriptFile" class="ghost" type="button" :disabled="sampleLoading" @click="openSample">Load sample call</button>
        </div>
      </section>

      <section v-show="tab === 'transcript'" :id="id + '-panel-transcript'" role="tabpanel" :aria-labelledby="id + '-transcript'" class="quality-evidence">
        <template v-if="transcriptFile">
          <p class="quality-media-name">{{ transcriptFile.name }}</p>
          <p class="quality-transcript-text">{{ transcriptFile.text }}</p>
        </template>
        <template v-else-if="recording?.kind === 'sample'">
          <p class="hint">Scripted sample transcript</p>
          <ol class="quality-transcript">
            <li v-for="(line, index) in qualitySample.transcript" :key="index"><strong>{{ line.speaker }}</strong><p>{{ line.text }}</p></li>
          </ol>
        </template>
        <p v-else class="empty">No transcript is attached to this conversation.</p>
        <p v-if="transcriptProblem" class="alert" role="alert">{{ transcriptProblem }}</p>
        <label class="button-link quality-file">{{ transcriptFile ? 'Change transcript file' : 'Open transcript file' }}<input class="sr-only" type="file" accept=".txt,.vtt,.srt,text/plain,text/vtt" @change="openTranscript"></label>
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
