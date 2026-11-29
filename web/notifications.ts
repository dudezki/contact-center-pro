// The signed-in member's notifications in the open workspace (server/notifications.ts). New ones arrive on the
// member's own live channel; without live updates the list is re-read every 30 seconds instead.
import { reactive } from 'vue';
import { api } from './api';
import { dms } from './dms';
import { channel, isLive, listen, onResume } from './realtime';

export type Note = { id: string; kind: string; title: string; body: string; link: string | null; createdAt: string; readAt: string | null };

export const inbox = reactive({ items: [] as Note[], unread: 0, tenant: '' });

let stop: (() => void)[] = [];
let timer: number | undefined;

async function load() {
  const tenant = inbox.tenant;
  if (!tenant) return;
  try {
    const data = await api<{ items: Note[]; unread: number }>(`/api/tenants/${tenant}/notifications`);
    if (tenant === inbox.tenant) { inbox.items = data.items; inbox.unread = data.unread; }
  } catch { /* Keep what is shown; the next push or poll tries again. */ }
}

// Starts following a workspace's notifications, after the live connection for it was opened.
export function follow(tenant: string) {
  if (inbox.tenant === tenant) return;
  unfollow();
  inbox.tenant = tenant;
  void load();
  stop = [
    listen(channel.user(), 'notification', (note: Note) => {
      if (inbox.items.some((item) => item.id === note.id)) return;
      // A message from the person whose chat is open on screen is already being read: no unread badge for it.
      if (note.kind === 'direct_message' && dms.open && !document.hidden && note.link?.endsWith('/messages/' + dms.open)) {
        inbox.items = [{ ...note, readAt: new Date().toISOString() }, ...inbox.items].slice(0, 30);
        void markRead([note.id]);
        return;
      }
      inbox.items = [note, ...inbox.items].slice(0, 30);
      inbox.unread++;
    }),
    // Read in another tab.
    listen(channel.user(), 'read', () => { void load(); }),
    onResume(() => { void load(); }),
  ];
  timer = window.setInterval(() => { if (!isLive() && !document.hidden) void load(); }, 30_000);
}

export function unfollow() {
  stop.forEach((fn) => fn());
  stop = [];
  window.clearInterval(timer);
  inbox.items = []; inbox.unread = 0; inbox.tenant = '';
}

export async function markRead(ids: string[] | 'all') {
  const tenant = inbox.tenant;
  if (!tenant || (ids !== 'all' && !ids.length)) return;
  const stamp = new Date().toISOString();
  inbox.items = inbox.items.map((item) => ids === 'all' || ids.includes(item.id) ? { ...item, readAt: item.readAt ?? stamp } : item);
  try {
    const result = await api<{ unread: number }>(`/api/tenants/${tenant}/notifications/read`, 'POST', ids === 'all' ? { all: true } : { ids });
    if (tenant === inbox.tenant) inbox.unread = result.unread;
  } catch { void load(); }
}
