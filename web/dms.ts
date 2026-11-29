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
export type Dm = { id: string; senderId: string; recipientId: string; body: string; createdAt: string; readAt: string | null; with?: { name: string; slug: string } };
export type ChatWindow = { slug: string; name: string; minimized: boolean };

export const dms = reactive({
  tenant: '', me: '', threads: [] as DmThread[], people: [] as DmPerson[], unread: 0,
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
    const data = await api<{ threads: DmThread[]; people: DmPerson[]; unread: number }>(`/api/tenants/${tenant}/messages`);
    if (tenant !== dms.tenant) return;
    dms.threads = data.threads; dms.people = data.people; dms.unread = data.unread;
  } catch { /* Keep what is shown. */ }
}

function received(message: Dm) {
  const slug = message.with?.slug ?? null;
  const mine = message.senderId === dms.me;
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
    onResume(() => { void loadInbox(); }),
    followPresence(channel.online(), (ids) => { dms.online = ids.filter((id) => id !== me); }),
  ];
  timer = window.setInterval(() => { if (!isLive() && !document.hidden) void loadInbox(); }, 30_000);
}

export function unfollowDms() {
  stops.forEach((stop) => stop()); stops = [];
  window.clearInterval(timer);
  Object.assign(dms, { tenant: '', me: '', threads: [], people: [], unread: 0, reading: [], online: [], listOpen: false, windows: [] });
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
export function closeChat(slug: string) { dms.windows = dms.windows.filter((item) => item.slug !== slug); }
