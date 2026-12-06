// One conversation with one person, shared by the chat windows (web/ChatWindows.vue) and the full-page view
// (web/Messages.vue). Reading it marks what you received as read; the server checks that you are one of the two
// people in it. New messages and read receipts arrive live; without live updates it is re-read every 5 seconds
// while it is on screen.
import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { api, ApiError } from './api';
import { loadInbox, markOpenRead, onDm, onDmRead, startReading, stopReading, typingSent, type Dm } from './dms';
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

  // Stick to the newest message: while the reader is at the bottom, anything that changes the height of the log
  // (new messages, the composer growing, a phone keyboard opening) keeps them there. Scrolling up to read older
  // messages lets go until they scroll back down.
  let stick = true;
  const atBottom = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < 48;
  const toBottom = (smooth = false) => {
    const box = log.value;
    if (!box) return;
    const motion = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: box.scrollHeight, behavior: motion ? 'smooth' : 'auto' });
  };
  async function scrollDown(smooth = false) {
    stick = true;
    await nextTick();
    toBottom(smooth);
    // Once more after late layout (fonts, the window's open animation).
    requestAnimationFrame(() => { if (stick) toBottom(); });
  }
  const onScroll = () => { if (log.value) stick = atBottom(log.value); };
  const sizes = new ResizeObserver(() => { if (stick) toBottom(); });
  watch(log, (box, old) => {
    old?.removeEventListener('scroll', onScroll);
    sizes.disconnect();
    if (!box) return;
    box.addEventListener('scroll', onScroll, { passive: true });
    sizes.observe(box);
    // The log's content: observe whatever is inside, now and after it is replaced (skeleton, then messages).
    for (const child of Array.from(box.children)) sizes.observe(child);
  }, { immediate: true, flush: 'post' });
  const contents = new MutationObserver(() => {
    const box = log.value;
    if (!box) return;
    for (const child of Array.from(box.children)) sizes.observe(child);
    if (stick) toBottom();
  });
  watch(log, (box) => { contents.disconnect(); if (box) contents.observe(box, { childList: true }); }, { immediate: true, flush: 'post' });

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
      const first = !chat.value;
      const grew = data.messages.length !== chat.value?.messages.length;
      chat.value = data; problem.value = '';
      markOpenRead(current);
      // Opening a chat lands on the newest message at once; later arrivals follow only a reader at the bottom.
      if (first) await scrollDown();
      else if (grew && stick) await scrollDown(true);
    } catch (reason) {
      if (controller.signal.aborted || quiet) return;
      problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
    }
  }

  function open() {
    controller.abort(); controller = new AbortController();
    chat.value = undefined; problem.value = ''; draft.value = ''; stick = true;
    setReading();
    if (slug()) void load();
  }

  // Send what is typed, or share a queue snapshot (server/messages.ts takes the figures; any typed text goes with it).
  async function send(share?: { queueId: string }) {
    const text = draft.value.trim();
    if ((!text && !share) || sending.value || !chat.value) return false;
    sending.value = true; problem.value = '';
    try {
      const message = await api<Dm>(`/api/tenants/${tenant()}/messages/${slug()}`, 'POST', share ? { body: text, share } : { body: text });
      // The message itself ends "typing…" on the other side, so emptying the box sends no "stopped" signal.
      typingSent(slug());
      draft.value = '';
      if (!chat.value.messages.some((item) => item.id === message.id)) chat.value.messages.push(message);
      await scrollDown(true);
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
    else if (!chat.value.messages.some((item) => item.id === message.id)) { chat.value.messages.push(message); if (stick) void scrollDown(true); }
  });
  const stopRead = onDmRead(() => { if (chat.value) void load(true); });
  const poll = window.setInterval(() => { if (!isLive() && !document.hidden) void load(true); }, 5000);

  watch(slug, open, { immediate: true });
  // Expanding a minimized window reads what arrived meanwhile.
  watch(visible, (now) => { setReading(); if (now) { if (chat.value) void load(true).then(() => scrollDown()); else void load(); } });
  onBeforeUnmount(() => { sizes.disconnect(); contents.disconnect(); controller.abort(); stopDm(); stopRead(); window.clearInterval(poll); if (reading) stopReading(reading); reading = ''; });

  return { chat, problem, draft, sending, lastMine, send, load, scrollDown };
}

// On a phone the contact list and an open chat cover the screen. While one does, the page behind stops scrolling,
// and the sheet follows the visible part of the screen (visualViewport), so a phone keyboard pushes the composer
// up instead of covering it or scrolling the page.
let sheets = 0;
function fit() {
  const view = window.visualViewport;
  const root = document.documentElement;
  root.style.setProperty('--sheet-top', (view ? view.offsetTop : 0) + 'px');
  root.style.setProperty('--sheet-height', (view ? view.height : window.innerHeight) + 'px');
}
function holdSheet() {
  if (sheets++ === 0) {
    document.documentElement.classList.add('sheet-lock');
    fit();
    window.visualViewport?.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('scroll', fit);
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--sheets === 0) {
      document.documentElement.classList.remove('sheet-lock');
      window.visualViewport?.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('scroll', fit);
    }
  };
}
export function usePhoneSheet(active: () => boolean) {
  const phone = matchMedia('(max-width: 640px)');
  let release: (() => void) | undefined;
  const sync = () => {
    const want = active() && phone.matches;
    if (want && !release) release = holdSheet();
    else if (!want && release) { release(); release = undefined; }
  };
  watch(active, sync, { immediate: true });
  phone.addEventListener('change', sync);
  onBeforeUnmount(() => { phone.removeEventListener('change', sync); release?.(); release = undefined; });
}
