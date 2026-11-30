<script setup lang="ts">
// Quality drawer: review a closed conversation and score it, in three tabs (Recording, Transcript, Scoring).
// The recording is drawn with wavesurfer.js. A reviewer drags across the waveform (or uses Set start / Set end at
// the playhead) to select a stretch, zooms with the slider, wheel or pinch, then plays, downloads or attaches it.
// Attached clips are cut in the browser (web/clips.ts) and saved with the scorecard (server/clips.ts).
// wavesurfer.js's shadow-root style block is allowed by hash in the CSP (server/csp.ts).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue';
import type WaveSurfer from 'wavesurfer.js';
import type { Region } from 'wavesurfer.js/plugins/regions';
import Icon from './Icon.vue';
import { api, ApiError, type QualityEvidence, type Reviewable, type Scores } from './api';
import { CLIP_BYTES, CLIP_SECONDS, cut, decodeMono, MAX_CLIPS, peaks, type Clip, type Decoded } from './clips';
import { clock } from './labels';
import { callSamples } from './callSamples';
import QuickView from './QuickView.vue';

const props = defineProps<{ tenant: string; item: Reviewable; criteria: readonly (keyof Scores)[]; busy: boolean; problem: string }>();
const emit = defineEmits<{ close: []; dirty: []; save: [scores: Scores, notes: string, clips: Clip[]] }>();
const id = useId();
const title = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const scores = ref<Scores>({ greeting: 0, accuracy: 0, compliance: 0, empathy: 0, resolution: 0 });
const notes = ref('');
const complete = computed(() => props.criteria.every((key) => scores.value[key] > 0));
const tabs = ['recording', 'transcript', 'scoring'] as const;
type Tab = (typeof tabs)[number];
const tab = ref<Tab>('recording');
type EvidenceState = { status: 'loading' } | { status: 'error'; message: string; retry: boolean } |
  { status: 'ready'; data: QualityEvidence };

const evidence = ref<EvidenceState>({ status: 'loading' });
const audioProblem = ref('');
const waveState = ref<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
const waveHost = ref<HTMLElement>();
const playing = ref(false);
const elapsed = ref(0);
const duration = ref(0);
const zoom = ref(0);
const selection = ref<{ start: number; end: number }>();
const clips = ref<Clip[]>([]);
const clipProblem = ref('');
const selectionUrl = ref('');
let recording: Blob | undefined;
let decoded: Decoded | undefined;
let request: AbortController | undefined;
const wave = shallowRef<WaveSurfer>();
let region: Region | undefined;
let regions: { addRegion: (options: { start: number; end: number; color: string; drag: boolean; resize: boolean }) => Region; clearRegions: () => void } | undefined;

const transcript = computed(() => {
  if (evidence.value.status !== 'ready') return [];
  const { data } = evidence.value;
  // A sample recording carries its own transcript, made from that audio.
  return data.recording ? callSamples[data.recording].transcript : data.transcript;
});
const clipBytes = computed(() => clips.value.reduce((sum, clip) => sum + clip.blob.size, 0));
const selectionLength = computed(() => selection.value ? selection.value.end - selection.value.start : 0);
const selectionIssue = computed(() => {
  if (!selection.value) return '';
  if (selectionLength.value < 0.5) return 'Select at least half a second.';
  if (selectionLength.value > CLIP_SECONDS) return `A clip can be up to ${CLIP_SECONDS} seconds. Shorten the selection.`;
  return '';
});
const attachIssue = computed(() => {
  if (clips.value.length >= MAX_CLIPS) return `A scorecard can have up to ${MAX_CLIPS} clips.`;
  if (clipBytes.value + selectionLength.value * 32_000 > CLIP_BYTES) return 'The clips together would be too long. Remove one or shorten the selection.';
  return '';
});
const stamp = (seconds: number) => {
  const whole = Math.floor(seconds);
  return clock(whole) + '.' + Math.floor((seconds - whole) * 10);
};
const fileName = (start: number, end: number) => `${props.item.subject.replace(/[^\w-]+/g, '-').slice(0, 40)}-${Math.round(start)}s-${Math.round(end)}s.wav`
  .replace(/^-+/, '').toLowerCase() || 'clip.wav';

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

function dropSelectionUrl() {
  if (selectionUrl.value) URL.revokeObjectURL(selectionUrl.value);
  selectionUrl.value = '';
}

function destroyWave() {
  wave.value?.destroy();
  wave.value = undefined;
  region = undefined;
  regions = undefined;
  selection.value = undefined;
  dropSelectionUrl();
  playing.value = false;
}

function releaseEvidence() {
  request?.abort();
  destroyWave();
  recording = undefined;
  decoded = undefined;
}

async function loadEvidence() {
  releaseEvidence();
  const controller = new AbortController();
  request = controller;
  evidence.value = { status: 'loading' };
  waveState.value = 'idle';
  duration.value = elapsed.value = 0;
  audioProblem.value = '';
  try {
    const data = await api<QualityEvidence>(
      `/api/tenants/${props.tenant}/quality/${props.item.id}/evidence`, 'GET', {}, controller.signal);
    if (controller.signal.aborted) return;
    evidence.value = { status: 'ready', data };
    if (!data.recording) return;
    const sample = callSamples[data.recording];
    waveState.value = 'loading';
    try {
      const response = await fetch(sample.recording, { signal: controller.signal });
      if (!response.ok) throw new Error('Recording missing');
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      if (blob.size > 32 * 1024 * 1024) { waveState.value = 'unavailable'; return; }
      recording = blob;
      decoded = await decodeMono(blob);
      if (controller.signal.aborted) return;
      if (decoded.duration > 30 * 60) { waveState.value = 'unavailable'; return; }
      await buildWave(controller.signal);
    } catch {
      if (!controller.signal.aborted) { audioProblem.value = 'The call recording could not be loaded.'; waveState.value = 'idle'; }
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

// The selection is a see-through tint of the platform accent. It is written as CSS variables, so it follows a
// light/dark switch without redrawing, and the waveform stays visible under it.
const selectionTint = 'color-mix(in srgb, var(--signal) 16%, transparent)';
// The waveform colours come from the theme tokens in web/style.css, read when the waveform is drawn.
const token = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

async function buildWave(signal: AbortSignal) {
  if (!recording || !decoded) return;
  const [{ default: WaveSurfer }, { default: RegionsPlugin }, { default: ZoomPlugin }] = await Promise.all([
    import('wavesurfer.js'), import('wavesurfer.js/plugins/regions'), import('wavesurfer.js/plugins/zoom'),
  ]);
  waveState.value = 'ready';
  await nextTick();
  if (signal.aborted || !waveHost.value) return;
  const plugin = RegionsPlugin.create();
  const instance = WaveSurfer.create({
    container: waveHost.value, height: 96, normalize: true, dragToSeek: false, autoScroll: true, autoCenter: false,
    // wavesurfer's own continuous waveform (as in its examples), in the theme's colours.
    waveColor: token('--muted', '#888'), progressColor: token('--signal', '#c8432a'), cursorColor: token('--ink', '#111'),
    cursorWidth: 2, minPxPerSec: 0,
    plugins: [plugin, ZoomPlugin.create({ scale: 0.25, maxZoom: 400 })],
  });
  wave.value = instance;
  regions = plugin;
  plugin.enableDragSelection({ color: selectionTint, drag: true, resize: true });
  plugin.on('region-created', (created) => {
    if (region && region !== created) region.remove();
    region = created;
    track(created);
  });
  plugin.on('region-updated', track);
  instance.on('timeupdate', (time) => { elapsed.value = time; });
  instance.on('play', () => { playing.value = true; });
  instance.on('pause', () => { playing.value = false; });
  instance.on('finish', () => { playing.value = false; });
  instance.on('zoom', (pxPerSec) => { zoom.value = Math.round(pxPerSec); });
  instance.on('error', () => { audioProblem.value = 'The call recording could not be played.'; });
  await instance.loadBlob(recording, [peaks(decoded)], decoded.duration);
  if (signal.aborted) return;
  duration.value = instance.getDuration();

  function track(changed: Region) {
    if (changed !== region) return;
    selection.value = { start: changed.start, end: changed.end };
    dropSelectionUrl();
    clipProblem.value = '';
  }
}

function setZoom(event: Event) {
  wave.value?.zoom((event.target as HTMLInputElement).valueAsNumber);
}

function togglePlay() { void wave.value?.playPause(); }

// From the transcript: go back to the recording and play from that line.
function playFrom(seconds: number) {
  if (!wave.value) return;
  tab.value = 'recording';
  wave.value.setTime(seconds);
  void wave.value.play();
}

// Keyboard and touch alternative to dragging: mark the start or end of the selection at the playhead.
function mark(side: 'start' | 'end') {
  if (!wave.value || !regions) return;
  const now = wave.value.getCurrentTime();
  const current = selection.value;
  let start = side === 'start' ? now : current?.start ?? Math.max(0, now - 5);
  let end = side === 'end' ? now : current?.end ?? Math.min(duration.value, now + 5);
  if (end <= start) [start, end] = side === 'start' ? [start, Math.min(duration.value, start + 5)] : [Math.max(0, end - 5), end];
  region?.remove();
  region = regions.addRegion({ start, end, color: selectionTint, drag: true, resize: true });
  selection.value = { start, end };
  dropSelectionUrl();
}

function clearSelection() {
  region?.remove();
  region = undefined;
  selection.value = undefined;
  dropSelectionUrl();
}

function playSelection() { region?.play(true); }

function selectionBlob() {
  if (!decoded || !selection.value || selectionIssue.value) return undefined;
  return cut(decoded, selection.value.start, selection.value.end);
}

// The download link is made on demand so a long session does not hold a file for every selection.
function prepareDownload() {
  const blob = selectionBlob();
  if (!blob) return;
  dropSelectionUrl();
  selectionUrl.value = URL.createObjectURL(blob);
  void nextTick(() => document.getElementById(id + '-download')?.click());
}

function attach() {
  const blob = selectionBlob();
  if (!blob || !selection.value || attachIssue.value) return;
  const { start, end } = selection.value;
  clips.value.push({ key: crypto.randomUUID(), label: '', start, end, blob, url: URL.createObjectURL(blob) });
  clipProblem.value = '';
  emit('dirty');
  clearSelection();
}

function removeClip(key: string) {
  const index = clips.value.findIndex((clip) => clip.key === key);
  if (index < 0) return;
  URL.revokeObjectURL(clips.value[index]!.url);
  clips.value.splice(index, 1);
  emit('dirty');
}

function submit() {
  if (!complete.value) return;
  emit('save', { ...scores.value }, notes.value, clips.value.map((clip) => ({ ...clip, label: clip.label.trim() })));
}

watch(tab, (value) => { if (value !== 'recording' && playing.value) wave.value?.pause(); });
onMounted(loadEvidence);
onBeforeUnmount(() => { releaseEvidence(); clips.value.forEach((clip) => URL.revokeObjectURL(clip.url)); });
</script>

<template>
  <QuickView :title="item.subject" :problem="problem" wide @close="emit('close')">
    <template #eyebrow>Score conversation</template>
    <div class="quality-review">
      <p class="meta quality-review-meta"><span>{{ item.agent }}</span><span>{{ item.queue }}</span><span>{{ title(item.channel) }}</span><span v-if="item.handleSeconds">{{ clock(item.handleSeconds) }}</span></p>
      <div class="filters quality-tabs" role="tablist" aria-label="Review">
        <button v-for="(name, index) in tabs" :id="id + '-' + name" :key="name" type="button" class="filter"
          role="tab" :aria-selected="tab === name" :aria-controls="id + '-panel-' + name" :tabindex="tab === name ? 0 : -1"
          @click="tab = name" @keydown="selectTab(index, $event)">{{ title(name) }}<span v-if="name === 'scoring' && clips.length" class="tab-count">{{ clips.length }}</span></button>
      </div>

      <div v-if="evidence.status === 'error' && tab !== 'scoring'" class="quality-evidence">
        <p class="alert" role="alert">{{ evidence.message }}</p>
        <button v-if="evidence.retry" class="ghost" type="button" @click="loadEvidence">Retry loading evidence</button>
      </div>
      <p v-else-if="evidence.status === 'loading' && tab !== 'scoring'" class="hint" role="status">Loading call evidence…</p>

      <section v-show="tab === 'recording'" :id="id + '-panel-recording'" role="tabpanel" :aria-labelledby="id + '-recording'" class="quality-evidence">
        <template v-if="evidence.status === 'ready'">
          <div v-if="audioProblem" class="quality-evidence">
            <p class="alert" role="alert">{{ audioProblem }}</p>
            <button class="ghost" type="button" @click="loadEvidence">Retry recording</button>
          </div>
          <template v-else-if="waveState === 'ready'">
            <p v-if="evidence.data.recording" class="quality-media-name">{{ callSamples[evidence.data.recording].title }}</p>
            <div ref="waveHost" class="quality-wave" role="group" aria-label="Recording waveform. Drag to select a part; scroll or pinch to zoom."></div>
            <div class="quality-wave-tools">
              <button class="ghost small" type="button" :aria-label="playing ? 'Pause' : 'Play'" @click="togglePlay">{{ playing ? 'Pause' : 'Play' }}</button>
              <span class="quality-times mono"><span>{{ clock(elapsed) }}</span> / <span>{{ clock(duration) }}</span></span>
              <label class="quality-zoom">Zoom
                <input type="range" min="0" max="400" step="10" :value="zoom" aria-label="Zoom the waveform" :aria-valuetext="zoom ? zoom + ' pixels per second' : 'Whole call'" @input="setZoom">
              </label>
            </div>
            <div class="quality-select">
              <div class="quality-select-head">
                <p v-if="selection" class="quality-range" role="status"><strong>Selection</strong> <span class="mono">{{ stamp(selection.start) }} – {{ stamp(selection.end) }}</span> <span class="muted">({{ selectionLength.toFixed(1) }} s)</span></p>
                <p v-else class="hint">Drag across the waveform to select the part you want, or mark it at the playhead.</p>
                <span class="quality-marks">
                  <button class="ghost small" type="button" @click="mark('start')">Set start</button>
                  <button class="ghost small" type="button" @click="mark('end')">Set end</button>
                </span>
              </div>
              <p v-if="selectionIssue" class="hint warn" role="alert">{{ selectionIssue }}</p>
              <div v-if="selection" class="quality-select-actions">
                <button class="ghost small" type="button" :disabled="!!selectionIssue" @click="playSelection">Play selection</button>
                <button class="ghost small" type="button" :disabled="!!selectionIssue" @click="prepareDownload">Download</button>
                <a v-if="selectionUrl" :id="id + '-download'" class="sr-only" :href="selectionUrl" :download="fileName(selection.start, selection.end)" tabindex="-1">Download clip</a>
                <button class="primary small" type="button" :disabled="!!selectionIssue || !!attachIssue" @click="attach"><Icon name="attach" />Attach to scorecard</button>
                <button class="ghost small" type="button" @click="clearSelection">Clear</button>
              </div>
              <p v-if="selection && !selectionIssue && attachIssue" class="hint">{{ attachIssue }}</p>
            </div>
          </template>
          <p v-else-if="waveState === 'unavailable'" class="hint">This recording is too long or too large to show as a waveform.</p>
          <p v-else-if="waveState === 'loading'" class="hint" role="status">Loading call recording…</p>
          <p v-else class="empty">No recording is available for this conversation.</p>
        </template>
      </section>

      <section v-show="tab === 'transcript'" :id="id + '-panel-transcript'" role="tabpanel" :aria-labelledby="id + '-transcript'" class="quality-evidence">
        <template v-if="evidence.status === 'ready'">
          <template v-if="transcript.length">
            <p v-if="evidence.data.recording" class="hint">Transcribed from the sample recording</p>
            <ol class="quality-transcript">
              <li v-for="(line, index) in transcript" :key="index"><strong>{{ title(line.speaker) }}</strong>
                <button v-if="typeof line.at === 'number' && wave" class="text-button mono quality-jump" type="button" :aria-label="'Play from ' + clock(line.at)" @click="playFrom(line.at as number)">{{ clock(line.at as number) }}</button>
                <p>{{ line.text }}</p></li>
            </ol>
          </template>
          <p v-else class="empty">No transcript is available for this conversation.</p>
        </template>
      </section>

      <section v-show="tab === 'scoring'" :id="id + '-panel-scoring'" role="tabpanel" :aria-labelledby="id + '-scoring'" class="quality-evidence">
        <form :id="id + '-score'" class="scorecard quality-scorecard" @input="emit('dirty')" @submit.prevent="submit">
          <fieldset v-for="key in criteria" :key="key" class="criterion" :disabled="busy">
            <legend>{{ title(key) }}</legend>
            <div class="filters">
              <label v-for="value in 5" :key="value" class="filter pick" :class="{ chosen: scores[key] === value }">
                <input v-model.number="scores[key]" class="sr-only" type="radio" :name="key" :value="value">{{ value }}
              </label>
            </div>
          </fieldset>
          <label class="notes">Notes for the agent<textarea v-model="notes" maxlength="1000" rows="3" :disabled="busy"></textarea></label>
          <div class="quality-clips">
            <h3>Clips <span class="muted">{{ clips.length }} of {{ MAX_CLIPS }}</span></h3>
            <ul v-if="clips.length">
              <li v-for="(clip, index) in clips" :key="clip.key">
                <p class="quality-clip-head"><span class="mono">{{ stamp(clip.start) }} – {{ stamp(clip.end) }}</span>
                  <a class="text-button" :href="clip.url" :download="fileName(clip.start, clip.end)">Download</a>
                  <button class="text-button" type="button" :disabled="busy" @click="removeClip(clip.key)">Remove</button></p>
                <audio :src="clip.url" controls preload="none" :aria-label="'Clip ' + (index + 1)"></audio>
                <label class="quality-clip-label">Label<input v-model="clip.label" maxlength="80" placeholder="For example: Missed verification" :disabled="busy"></label>
              </li>
            </ul>
            <p v-else class="hint">Select part of the recording in the Recording tab and attach it to show the agent the moment you mean.</p>
            <p v-if="clipProblem" class="alert" role="alert">{{ clipProblem }}</p>
          </div>
        </form>
      </section>
    </div>
    <template #footer>
      <span v-if="!complete" class="quality-foot-hint">Score every area in the Scoring tab to save.</span>
      <button class="ghost" type="button" :disabled="busy" @click="emit('close')">Cancel</button>
      <button class="primary" type="submit" :form="id + '-score'" :disabled="busy || !complete">{{ busy ? 'Saving…' : 'Save scorecard' }}</button>
    </template>
  </QuickView>
</template>
