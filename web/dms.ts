// Direct messages for the open workspace (server/messages.ts): the inbox, the unread count shown in the sidebar,
// and a hook for the open chat. New messages arrive on the member's own live channel; without live updates the
// inbox is re-read every 30 seconds and an open chat every 5 seconds (web/Messages.vue).
import { reactive } from 'vue';
import { api } from './api';
import { channel, isLive, listen, onResume } from './realtime';

export type DmThread = { person: { name: string; slug: string | null; active: boolean }; last: { body: string; createdAt: string; mine: boolean }; unread: number };
export type DmPerson = { name: string; slug: string; role: string };
export type Dm = { id: string; senderId: string; recipientId: string; body: string; createdAt: string; readAt: string | null; with?: { name: string; slug: string } };

export const dms = reactive({ tenant: '', me: '', threads: [] as DmThread[], people: [] as DmPerson[], unread: 0, open: '' });

const watchers = new Set<(message: Dm) => void>();
// The open chat listens for messages with its person, and for read receipts.
export function onDm(fn: (message: Dm) => void) { watchers.add(fn); return () => watchers.delete(fn); }
const readWatchers = new Set<() => void>();
export function onDmRead(fn: () => void) { readWatchers.add(fn); return () => readWatchers.delete(fn); }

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
  const reading = !mine && dms.open === slug && !document.hidden;
  const existing = dms.threads.find((row) => row.person.slug === slug);
  const unread = (existing?.unread ?? 0) + (mine || reading ? 0 : 1);
  const row: DmThread = { person: { name: message.with?.name ?? 'Former member', slug, active: true }, last: { body: message.body, createdAt: message.createdAt, mine }, unread };
  dms.threads = [row, ...dms.threads.filter((item) => item !== existing)];
  if (!mine && !reading) dms.unread++;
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
  ];
  timer = window.setInterval(() => { if (!isLive() && !document.hidden) void loadInbox(); }, 30_000);
}

export function unfollowDms() {
  stops.forEach((stop) => stop()); stops = [];
  window.clearInterval(timer);
  Object.assign(dms, { tenant: '', me: '', threads: [], people: [], unread: 0, open: '' });
}

// After the open chat was read: clear its unread count locally (the server already marked it).
export function markOpenRead(slug: string) {
  const row = dms.threads.find((item) => item.person.slug === slug);
  if (row?.unread) { dms.unread = Math.max(0, dms.unread - row.unread); row.unread = 0; }
}
