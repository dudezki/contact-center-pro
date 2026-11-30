// Audio helpers for the Quality drawer (web/QualityReview.vue): decode a recording once, draw it, and cut clips.
// A clip is written as the canonical 16-bit mono PCM WAV that server/clips.ts accepts, at the decode rate below.
export const CLIP_RATE = 16_000; // Speech stays clear; one minute is about 1.9 MB.
export const MAX_CLIPS = 3;
export const CLIP_SECONDS = 60;
export const CLIP_BYTES = 3_000_000; // All clips of one scorecard together, as the server checks.

export type Decoded = { samples: Float32Array; rate: number; duration: number };
export type Clip = { key: string; label: string; start: number; end: number; blob: Blob; url: string };

// Decodes at CLIP_RATE and mixes the channels down to one.
export async function decodeMono(blob: Blob): Promise<Decoded> {
  const buffer = await new OfflineAudioContext(1, 1, CLIP_RATE).decodeAudioData(await blob.arrayBuffer());
  const samples = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < data.length; index++) samples[index]! += data[index]! / buffer.numberOfChannels;
  }
  return { samples, rate: buffer.sampleRate, duration: buffer.duration };
}

// Highest and lowest sample per bucket, interleaved, so the waveform keeps its shape when zoomed without handing
// wavesurfer every sample of a long call.
export function peaks({ samples, rate }: Decoded, perSecond = 400) {
  const size = Math.max(1, Math.floor(rate / perSecond));
  const out = new Float32Array(Math.ceil(samples.length / size) * 2);
  for (let bucket = 0, at = 0; at < samples.length; bucket++, at += size) {
    let high = 0, low = 0;
    for (let index = at; index < Math.min(at + size, samples.length); index++) {
      const value = samples[index]!;
      if (value > high) high = value; else if (value < low) low = value;
    }
    out[bucket * 2] = high;
    out[bucket * 2 + 1] = low;
  }
  return out;
}

// The stretch from `start` to `end` seconds as a WAV file.
export function cut({ samples, rate }: Decoded, start: number, end: number): Blob {
  const from = Math.max(0, Math.round(start * rate));
  const to = Math.min(samples.length, Math.round(end * rate));
  const count = Math.max(1, to - from);
  const view = new DataView(new ArrayBuffer(44 + count * 2));
  const text = (offset: number, value: string) => { for (let index = 0; index < 4; index++) view.setUint8(offset + index, value.charCodeAt(index)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, count * 2, true);
  for (let index = 0; index < count; index++) {
    const value = Math.max(-1, Math.min(1, samples[from + index] ?? 0));
    view.setInt16(44 + index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

export async function base64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
