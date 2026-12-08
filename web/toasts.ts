// Floating feedback after an action: saved, updated, confirmed, deleted, or why it failed. One stack for the whole
// app, shown bottom right by web/Toasts.vue (mounted once in the App.vue shell). The rules (limit, timers, repeats)
// live in web/toast-queue.ts; this module adds the clock, the timers and a short synthesized chime.
//
// Use it for the result of something the person did. Page-load errors, empty states and field validation stay
// inline next to what they describe (docs/UI-STANDARDS.md).
import { reactive } from 'vue';
import { addToast, expired, pauseToast, removeToast, resumeToast, timeLeft, type Toast, type ToastKind } from './toast-queue';

export type { Toast, ToastKind };

const muteKey = 'cc-toast-sound';

function savedMute(): boolean {
  try { return localStorage.getItem(muteKey) === 'off'; } catch { return false; }
}

// `polite` and `assertive` feed two screen-reader live regions in Toasts.vue (errors are announced at once).
export const toasts = reactive({ items: [] as Toast[], muted: typeof localStorage === 'undefined' ? false : savedMute(),
  polite: '', assertive: '' });

let nextId = 1;
const timers = new Map<number, number>();

function schedule(item: Toast) {
  window.clearTimeout(timers.get(item.id));
  if (item.runningSince === null) { timers.delete(item.id); return; }
  timers.set(item.id, window.setTimeout(sweep, timeLeft(item, Date.now()) + 16));
}

function sweep() {
  for (const id of expired(toasts.items, Date.now())) dismissToast(id);
}

function show(kind: ToastKind, text: string) {
  const { list, added } = addToast(toasts.items, kind, text, Date.now(), nextId++);
  if (!added) return;
  // Toasts pushed out by the limit lose their timers too.
  for (const id of timers.keys()) if (!list.some((item) => item.id === id)) { window.clearTimeout(timers.get(id)); timers.delete(id); }
  toasts.items = list;
  schedule(added);
  announce(kind, added.text);
  chime(kind);
}

// Emptied first, then filled on the next frame, so the same words twice are still read twice.
function announce(kind: ToastKind, text: string) {
  const key = kind === 'error' ? 'assertive' : 'polite';
  toasts[key] = '';
  window.requestAnimationFrame(() => { toasts[key] = text; });
}

export const heldText = 'Sent for approval.';

export const toast = {
  success: (text: string) => show('success', text),
  // A save held for approval reaches the caller as an error (web/api.ts HeldError) but is not one: web/approvals.ts
  // has already shown what happened.
  error: (text: string) => { if (text !== heldText) show('error', text); },
  info: (text: string) => show('info', text),
};

export function dismissToast(id: number) {
  window.clearTimeout(timers.get(id));
  timers.delete(id);
  toasts.items = removeToast(toasts.items, id);
}

// Hover or focus inside a toast stops its clock (and its progress bar, through the paused class).
export function holdToast(id: number, hold: boolean) {
  const now = Date.now();
  toasts.items = toasts.items.map((item) => {
    if (item.id !== id) return item;
    const next = hold ? pauseToast(item, now) : resumeToast(item, now);
    if (next !== item) schedule(next);
    return next;
  });
}

// Signing out or switching person: nothing from the last session lingers on screen.
export function clearToasts() {
  for (const timer of timers.values()) window.clearTimeout(timer);
  timers.clear();
  toasts.items = [];
  toasts.polite = ''; toasts.assertive = '';
}

export function toggleToastSound() {
  toasts.muted = !toasts.muted;
  try {
    if (toasts.muted) localStorage.setItem(muteKey, 'off');
    else localStorage.removeItem(muteKey);
  } catch { /* the choice still holds for this visit */ }
}

// Sound. Browsers only let a page start audio after the person has interacted with it, so the AudioContext is
// made lazily on the first toast after a click or key press, and never before. Any failure is silent: a toast
// without its chime is still a toast.
let context: AudioContext | null = null;
let gestured = false;

if (typeof window !== 'undefined') {
  const mark = () => { gestured = true; };
  window.addEventListener('pointerdown', mark, { once: true, capture: true, passive: true });
  window.addEventListener('keydown', mark, { once: true, capture: true, passive: true });
}

function audio(): AudioContext | null {
  if (context) return context;
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  if (!(activation?.hasBeenActive ?? gestured)) return null;
  const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  context = new Context();
  return context;
}

// Two quick notes: rising and bright for success, one soft note for info, falling and lower for an error.
const tunes: Record<ToastKind, { notes: number[]; wave: OscillatorType; peak: number }> = {
  success: { notes: [880, 1318.5], wave: 'sine', peak: 0.07 },
  info: { notes: [987.8], wave: 'sine', peak: 0.05 },
  error: { notes: [392, 311.1], wave: 'triangle', peak: 0.06 },
};

function chime(kind: ToastKind) {
  if (toasts.muted) return;
  try {
    const ctx = audio();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const tune = tunes[kind];
    const start = ctx.currentTime + 0.01;
    tune.notes.forEach((frequency, index) => {
      const at = start + index * 0.085;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = tune.wave;
      osc.frequency.setValueAtTime(frequency, at);
      // Fast attack, soft exponential tail: a chime, not a beep.
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(tune.peak, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.34);
    });
  } catch { /* no audio on this device */ }
}
