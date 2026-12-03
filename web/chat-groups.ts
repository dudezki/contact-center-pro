// Pure helpers for chat threads (web/ChatThread.vue) and the shared composer (web/ChatInput.vue). No imports, so the
// node tests (tests/ui-logic.test.ts) load this file directly.

export type GroupMessage = { id: string; senderId: string; createdAt: string };
export type ThreadItem<M extends GroupMessage> =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'group'; key: string; senderId: string; messages: M[] };

// Messages from one sender less than this far apart sit in one group, with one time under the last bubble.
export const GROUP_GAP_MS = 5 * 60 * 1000;

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

// "Today", "Yesterday", then "Mon, Dec 1" (with the year when it is not this year).
export function dayLabel(value: string | Date, now = new Date()) {
  const date = new Date(value);
  if (dayKey(date) === dayKey(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(date) === dayKey(yesterday)) return 'Yesterday';
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

// Oldest first in, oldest first out: a day divider before each new day, then runs of one sender within the gap.
export function groupMessages<M extends GroupMessage>(messages: M[], now = new Date(), gap = GROUP_GAP_MS): ThreadItem<M>[] {
  const items: ThreadItem<M>[] = [];
  let day = '';
  let group: Extract<ThreadItem<M>, { kind: 'group' }> | null = null;
  for (const message of messages) {
    const at = new Date(message.createdAt);
    const thisDay = dayKey(at);
    if (thisDay !== day) {
      day = thisDay;
      items.push({ kind: 'day', key: 'day-' + thisDay, label: dayLabel(at, now) });
      group = null;
    }
    const last = group?.messages.at(-1);
    if (group && last && group.senderId === message.senderId && at.getTime() - Date.parse(last.createdAt) <= gap) {
      group.messages.push(message);
    } else {
      group = { kind: 'group', key: 'group-' + message.id, senderId: message.senderId, messages: [message] };
      items.push(group);
    }
  }
  return items;
}

// The receipt under my last group: "Seen" once the other person read my latest message, else "Delivered".
export const receipt = (lastMine: { readAt?: string | null } | undefined) => !lastMine ? null : lastMine.readAt ? 'Seen' as const : 'Delivered' as const;

// The composer's send button: only with something other than whitespace to send, and not while disabled.
export const canSendText = (text: string, disabled = false) => !disabled && text.trim().length > 0;

// "0:42" for queue waits, "12:05" past ten minutes, "1:02:03" past an hour.
export function clock(seconds: number) {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
