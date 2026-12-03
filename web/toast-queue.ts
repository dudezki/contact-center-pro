// Pure rules behind the floating toasts (web/toasts.ts, web/Toasts.vue): how many stay on screen, how long each
// stays, pausing on hover or focus, and dropping a repeat of the same message. No Vue, DOM or timers here, so
// tests/toasts.test.ts can drive it with a fake clock.

export type ToastKind = 'success' | 'error' | 'info';

export type Toast = {
  id: number;
  kind: ToastKind;
  text: string;
  createdAt: number;
  // Total time on screen, in milliseconds.
  duration: number;
  // Time left when the clock last stopped or started.
  remaining: number;
  // When the clock last started; null while paused (pointer over it or focus inside it).
  runningSince: number | null;
};

export const toastRules = {
  max: 4,
  // The same kind and text again within this window is one toast, not two (a double click, a retried request).
  dedupeMs: 1000,
  // Errors stay longer: they are read more carefully and often name what to fix.
  durations: { success: 4000, info: 4000, error: 7000 } as Record<ToastKind, number>,
};

// Adds a toast at the end (newest at the bottom of the stack). Returns the new list and the toast that was added,
// or null when it repeated one still on screen from the last second. Past the limit the oldest leave first.
export function addToast(list: readonly Toast[], kind: ToastKind, text: string, now: number, id: number,
  rules = toastRules): { list: Toast[]; added: Toast | null } {
  const clean = text.trim();
  if (!clean) return { list: [...list], added: null };
  if (list.some((item) => item.kind === kind && item.text === clean && now - item.createdAt < rules.dedupeMs)) {
    return { list: [...list], added: null };
  }
  const duration = rules.durations[kind];
  const added: Toast = { id, kind, text: clean, createdAt: now, duration, remaining: duration, runningSince: now };
  const next = [...list, added];
  return { list: next.length > rules.max ? next.slice(next.length - rules.max) : next, added };
}

// Milliseconds until the toast should leave. A paused toast keeps what it had left.
export function timeLeft(item: Toast, now: number): number {
  const spent = item.runningSince === null ? 0 : now - item.runningSince;
  return Math.max(0, item.remaining - spent);
}

export function pauseToast(item: Toast, now: number): Toast {
  if (item.runningSince === null) return item;
  return { ...item, remaining: timeLeft(item, now), runningSince: null };
}

export function resumeToast(item: Toast, now: number): Toast {
  if (item.runningSince !== null) return item;
  return { ...item, runningSince: now };
}

// Ids of the toasts whose time is up.
export function expired(list: readonly Toast[], now: number): number[] {
  return list.filter((item) => item.runningSince !== null && timeLeft(item, now) <= 0).map((item) => item.id);
}

export function removeToast(list: readonly Toast[], id: number): Toast[] {
  return list.filter((item) => item.id !== id);
}
