// Direct messages for the open workspace (server/messages.ts): the inbox, the unread count shown in the header,
// who is online, and the chat windows. New messages arrive on the member's own live channel; without live updates
// the inbox is re-read every 30 seconds and an open chat every 5 seconds (web/chat.ts).
//
// The header's chat button opens the contact list (web/ChatList.vue). Picking a person opens a chat window
// (web/ChatWindows.vue) docked at the bottom right; windows can be minimized to their title bar or closed.
// /workspaces/:workspace/messages/:member-slug still opens the full-page view (web/Messages.vue) for direct links.
import { reactive } from 'vue';
import { api } from './api';
import { channel, followPresence, isLive, listen, onResume } from './realtime';

export type DmThread = { person: { id: string; name: string; slug: string | null; active: boolean }; last: { body: string; createdAt: string; mine: boolean }; unread: number };
export type DmPerson = { id: string; name: string; slug: string; role: string };
// A queue snapshot shared into a chat (server/messages.ts takes the figures at send time; seconds for the waits).
export type QueueSnapshot = { type: 'queue'; queueId: string; queue: string; waiting: number; longestWait: number; averageWait: number; takenAt: string };
export type Dm = { id: string; senderId: string; recipientId: string; body: string; payload?: QueueSnapshot | null; createdAt: string; readAt: string | null; with?: { name: string; slug: string } };
export type DmQueue = { id: string; name: string };
export type ChatWindow = { slug: string; name: string; minimized: boolean };

export const dms = reactive({
  tenant: '', me: '', threads: [] as DmThread[], people: [] as DmPerson[], unread: 0,
  // Queues this person may share into a chat (empty without call-floor access).
  queues: [] as DmQueue[],
  // Who is typing to me right now: their member slug and until when (ms); a signal lasts a few seconds.
  typing: {} as Record<string, number>,
  // The chat open in the two-pane expanded view (web/ChatExpanded.vue), or '' when closed.
  expanded: '',
  // Chats someone is looking at right now (a page or an expanded window), so new messages there count as read.
  reading: [] as string[],
  online: [] as string[],
  listOpen: false,
  windows: [] as ChatWindow[],
});

const watchers = new Set<(message: Dm) => void>();
// An open chat listens for messages with its person, and for read receipts.
export function onDm(fn: (message: Dm) => void) { watchers.add(fn); return () => watchers.delete(fn); }
const readWatchers = new Set<() => void>();
export function onDmRead(fn: () => void) { readWatchers.add(fn); return () => readWatchers.delete(fn); }

export const isReading = (slug: string | null) => !!slug && dms.reading.includes(slug) && !document.hidden;
export function startReading(slug: string) { dms.reading.push(slug); }
export function stopReading(slug: string) {
  const at = dms.reading.indexOf(slug);
  if (at >= 0) dms.reading.splice(at, 1);
}
export const isOnline = (id: string | undefined) => !!id && dms.online.includes(id);

let stops: (() => void)[] = [];
let timer: number | undefined;

export async function loadInbox() {
  const tenant = dms.tenant;
  if (!tenant) return;
  try {
    const data = await api<{ threads: DmThread[]; people: DmPerson[]; unread: number; queues?: DmQueue[] }>(`/api/tenants/${tenant}/messages`);
    if (tenant !== dms.tenant) return;
    dms.threads = data.threads; dms.people = data.people; dms.unread = data.unread; dms.queues = data.queues ?? [];
  } catch { /* Keep what is shown. */ }
}

function received(message: Dm) {
  const slug = message.with?.slug ?? null;
  const mine = message.senderId === dms.me;
  // Their message ends their typing.
  if (!mine && slug) delete dms.typing[slug];
  const reading = !mine && isReading(slug);
  const existing = dms.threads.find((row) => row.person.slug === slug);
  const unread = (existing?.unread ?? 0) + (mine || reading ? 0 : 1);
  const id = existing?.person.id ?? (mine ? message.recipientId : message.senderId);
  const row: DmThread = { person: { id, name: message.with?.name ?? 'Former member', slug, active: true }, last: { body: message.body, createdAt: message.createdAt, mine }, unread };
  dms.threads = [row, ...dms.threads.filter((item) => item !== existing)];
  if (!mine && !reading) dms.unread++;
  // A new message from someone whose window is closed pops it up minimized, as a reminder that stays out of the way.
  if (!mine && !reading && slug && !dms.windows.some((item) => item.slug === slug) && !document.hidden && matchMedia('(min-width: 641px)').matches) {
    addWindow({ slug, name: row.person.name, minimized: true });
  }
  watchers.forEach((fn) => fn(message));
}

export function followDms(tenant: string, me: string) {
  if (dms.tenant === tenant && dms.me === me) return;
  unfollowDms();
  dms.tenant = tenant; dms.me = me;
  void loadInbox();
  stops = [
    listen(channel.user(), 'dm', received),
    listen(channel.user(), 'dm-read', () => { void loadInbox(); readWatchers.forEach((fn) => fn()); }),
    listen(channel.user(), 'dm-typing', (data: { slug?: string }) => { if (data?.slug) typingFrom(data.slug); }),
    onResume(() => { void loadInbox(); }),
    followPresence(channel.online(), (ids) => { dms.online = ids.filter((id) => id !== me); }),
  ];
  timer = window.setInterval(() => { if (!isLive() && !document.hidden) void loadInbox(); }, 30_000);
}

export function unfollowDms() {
  stops.forEach((stop) => stop()); stops = [];
  window.clearInterval(timer);
  typingTimers.forEach((id) => window.clearTimeout(id)); typingTimers.clear();
  Object.assign(dms, { tenant: '', me: '', threads: [], people: [], unread: 0, queues: [], typing: {}, expanded: '', reading: [], online: [], listOpen: false, windows: [] });
}

// Typing. A signal shows "typing…" for TYPING_MS; the sender repeats it at most every TYPING_EVERY_MS while typing.
// Live updates only (server/messages.ts): without them nobody sees it, so nothing is sent.
const TYPING_MS = 6000;
const TYPING_EVERY_MS = 3000;
const typingTimers = new Map<string, number>();
function typingFrom(slug: string) {
  dms.typing[slug] = Date.now() + TYPING_MS;
  window.clearTimeout(typingTimers.get(slug));
  typingTimers.set(slug, window.setTimeout(() => { delete dms.typing[slug]; typingTimers.delete(slug); }, TYPING_MS));
}
// Reactive: the entry is removed when its time is up (typingFrom above) or their message arrives (received).
export const isTyping = (slug: string | null | undefined) => !!slug && slug in dms.typing;
const lastTyped = new Map<string, number>();
export function sendTyping(slug: string) {
  if (!dms.tenant || !isLive()) return;
  const now = Date.now();
  if (now - (lastTyped.get(slug) ?? 0) < TYPING_EVERY_MS) return;
  lastTyped.set(slug, now);
  void api(`/api/tenants/${dms.tenant}/messages/${slug}/typing`, 'POST', {}).catch(() => { /* A missed signal is harmless. */ });
}

// After a chat was read: clear its unread count locally (the server already marked it).
export function markOpenRead(slug: string) {
  const row = dms.threads.find((item) => item.person.slug === slug);
  if (row?.unread) { dms.unread = Math.max(0, dms.unread - row.unread); row.unread = 0; }
}

// Chat windows. Desktop shows up to three side by side (fewer on narrow screens); a phone shows one at a time.
export const maxWindows = () => matchMedia('(max-width: 640px)').matches ? 1 : window.innerWidth < 1100 ? 2 : 3;
function addWindow(chat: ChatWindow) {
  const others = dms.windows.filter((item) => item.slug !== chat.slug);
  dms.windows = [...others, chat].slice(-maxWindows());
}
export function openChat(slug: string, name?: string) {
  const person = dms.people.find((item) => item.slug === slug) ?? dms.threads.find((row) => row.person.slug === slug)?.person;
  addWindow({ slug, name: name ?? person?.name ?? '', minimized: false });
  dms.listOpen = false;
}
export function closeChat(slug: string) {
  dms.windows = dms.windows.filter((item) => item.slug !== slug);
  if (dms.expanded === slug) dms.expanded = '';
}
// Expand a chat window into the two-pane view, and collapse it back into its window.
export function expandChat(slug: string) { dms.expanded = slug; }
export function collapseChat() {
  const slug = dms.expanded;
  dms.expanded = '';
  if (slug) addWindow({ slug, name: dms.windows.find((item) => item.slug === slug)?.name ?? '', minimized: false });
}
