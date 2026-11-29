// One conversation with one person, shared by the chat windows (web/ChatWindows.vue) and the full-page view
// (web/Messages.vue). Reading it marks what you received as read; the server checks that you are one of the two
// people in it. New messages and read receipts arrive live; without live updates it is re-read every 5 seconds
// while it is on screen.
import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { api, ApiError } from './api';
import { loadInbox, markOpenRead, onDm, onDmRead, startReading, stopReading, type Dm } from './dms';
import { isLive } from './realtime';

export type Chat = { person: { id: string; name: string; slug: string; role: string; active: boolean }; messages: Dm[] };

export const roleNames: Record<string, string> = { admin: 'Admin', manager: 'Manager', supervisor: 'Supervisor', quality: 'Quality analyst', agent: 'Agent', viewer: 'Viewer' };
export const when = (value: string) => {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};
export const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('') || '?';
export const tone = (name: string) => [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;

// `visible` is false while a window is minimized: the chat then does not mark anything read.
export function useChat(tenant: () => string, slug: () => string, visible: () => boolean, log: Ref<HTMLElement | undefined>) {
  const chat = ref<Chat>();
  const problem = ref('');
  const draft = ref('');
  const sending = ref(false);
  let controller = new AbortController();
  let reading = '';

  const lastMine = computed(() => [...(chat.value?.messages ?? [])].reverse().find((item) => item.senderId !== chat.value?.person.id));

  async function scrollDown() {
    await nextTick();
    const box = log.value;
    if (box) box.scrollTo({ top: box.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  function setReading() {
    const next = slug() && visible() ? slug() : '';
    if (next === reading) return;
    if (reading) stopReading(reading);
    reading = next;
    if (reading) startReading(reading);
  }

  async function load(quiet = false) {
    const current = slug();
    if (!current || !visible()) return;
    try {
      const data = await api<Chat>(`/api/tenants/${tenant()}/messages/${current}`, 'GET', {}, controller.signal);
      if (current !== slug()) return;
      const grew = data.messages.length !== chat.value?.messages.length;
      chat.value = data; problem.value = '';
      markOpenRead(current);
      if (grew) await scrollDown();
    } catch (reason) {
      if (controller.signal.aborted || quiet) return;
      problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
    }
  }

  function open() {
    controller.abort(); controller = new AbortController();
    chat.value = undefined; problem.value = ''; draft.value = '';
    setReading();
    if (slug()) void load();
  }

  async function send() {
    const text = draft.value.trim();
    if (!text || sending.value || !chat.value) return false;
    sending.value = true; problem.value = '';
    try {
      const message = await api<Dm>(`/api/tenants/${tenant()}/messages/${slug()}`, 'POST', { body: text });
      draft.value = '';
      if (!chat.value.messages.some((item) => item.id === message.id)) chat.value.messages.push(message);
      await scrollDown();
      if (!isLive()) void loadInbox();
      return true;
    } catch (reason) {
      problem.value = reason instanceof ApiError ? reason.message : 'The message was not sent. Try again.';
      return false;
    } finally {
      sending.value = false;
    }
  }

  // The other person's message re-reads the chat (which marks it read); ours, from another tab, is appended.
  const stopDm = onDm((message) => {
    if (message.with?.slug !== slug()) return;
    if (!chat.value) { void load(true); return; }
    if (message.senderId === chat.value.person.id) void load(true);
    else if (!chat.value.messages.some((item) => item.id === message.id)) { chat.value.messages.push(message); void scrollDown(); }
  });
  const stopRead = onDmRead(() => { if (chat.value) void load(true); });
  const poll = window.setInterval(() => { if (!isLive() && !document.hidden) void load(true); }, 5000);

  watch(slug, open, { immediate: true });
  // Expanding a minimized window reads what arrived meanwhile.
  watch(visible, (now) => { setReading(); if (now) { if (chat.value) void load(true).then(scrollDown); else void load(); } });
  onBeforeUnmount(() => { controller.abort(); stopDm(); stopRead(); window.clearInterval(poll); if (reading) stopReading(reading); reading = ''; });

  return { chat, problem, draft, sending, lastMine, send, load, scrollDown };
}
