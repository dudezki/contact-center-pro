// Pure helpers for the "typing…" indicator in chats (web/dms.ts keeps the state, server/messages.ts relays the
// signals). No imports, so the node tests (tests/ui-logic.test.ts) load this file directly.

// A received signal shows "typing…" this long unless another one renews it; the typer's browser repeats the signal at
// most every TYPING_EVERY_MS while keys keep coming, so one missed signal does not make the indicator flicker.
export const TYPING_MS = 6000;
export const TYPING_EVERY_MS = 3000;

// What a screen reader (and the minimized chat head's tooltip) says: one name, two names, or "Several people".
// Today a chat has one other person; the plural forms are ready for group chats.
export function typingLabel(names: string[]) {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (!unique.length) return '';
  if (unique.length === 1) return `${unique[0]} is typing…`;
  if (unique.length === 2) return `${unique[0]} and ${unique[1]} are typing…`;
  return 'Several people are typing…';
}

// The sender's throttle: send a "typing" signal only if none went out for this chat within `every` milliseconds.
export function shouldSignal(last: number | undefined, now: number, every = TYPING_EVERY_MS) {
  return last === undefined || now - last >= every;
}

// The sender's "stopped" signal is worth sending only while the other side may still be showing "typing…" because of
// us, that is within TYPING_MS of our last signal. After that it has already cleared by itself.
export function shouldSignalStop(last: number | undefined, now: number, shown = TYPING_MS) {
  return last !== undefined && now - last < shown;
}

// Who is typing, keyed by chat (the other member's slug), with their member id so presence can clear it.
export type Typers = Record<string, { id: string; until: number }>;

// Chats whose typer has left (no longer has the app open, by presence), so their indicator should clear now
// instead of waiting for it to expire.
export function typersWhoLeft(typers: Typers, online: string[]) {
  const here = new Set(online);
  return Object.keys(typers).filter((key) => !here.has(typers[key]!.id));
}
