// Shared Command Center chat state. The open conversation outlives the Command Center page, so the floating
// chat on other pages shows the same turns and can keep a question that is still being answered. The state
// belongs to one person in one workspace: App.vue calls `resetAssistant` on workspace changes and sign-out.
// Saved chats live on the server (per person and workspace); nothing here is written to browser storage.
import { reactive } from 'vue';
import { api, ApiError, type Handoff } from './api';

export type Turn = { role: 'user' | 'assistant'; content: string; sources?: string[]; handoffs?: Handoff[] };
export type ChatSummary = { id: string; title: string; updatedAt: string; turns: number };
export type AssistantStatus = { available: boolean; mode: 'model' | 'basic'; sources: string[]; provider: { label: string; model: string; source: 'workspace' | 'platform' } | null };

const blank = () => ({
  tenant: '',
  status: undefined as AssistantStatus | undefined,
  turns: [] as Turn[],
  chatId: null as string | null,
  draft: '',
  thinking: false,
  problem: '',
  chats: [] as ChatSummary[],
  chatsLoaded: false,
  historyOpen: false,
  // The floating chat on pages other than the Command Center: a round icon, or an open panel.
  dock: 'icon' as 'icon' | 'open',
});

export const assistant = reactive(blank());
let controller = new AbortController();
const base = () => `/api/tenants/${assistant.tenant}/assistant`;
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

export function resetAssistant(tenant = '') {
  controller.abort();
  controller = new AbortController();
  Object.assign(assistant, blank(), { tenant });
}

export async function loadStatus() {
  const tenant = assistant.tenant;
  try {
    const status = await api<AssistantStatus>(base(), 'GET', {}, controller.signal);
    if (tenant === assistant.tenant) assistant.status = status;
  } catch (reason) {
    if (!controller.signal.aborted && tenant === assistant.tenant) assistant.problem = describe(reason);
  }
}

export async function send(text = assistant.draft) {
  const question = text.trim();
  if (!question || assistant.thinking || !assistant.status?.available) return false;
  const tenant = assistant.tenant;
  const signal = controller.signal;
  assistant.problem = '';
  assistant.turns.push({ role: 'user', content: question });
  assistant.draft = '';
  assistant.thinking = true;
  // Send at most the last 19 turns, starting on a question, so the request stays within the server's limit.
  let history = assistant.turns.slice(-19);
  if (history[0]?.role === 'assistant') history = history.slice(1);
  try {
    const answer = await api<{ reply: string; sources: string[]; chatId: string | null; handoffs?: Handoff[] }>(base(), 'POST', {
      chatId: assistant.chatId,
      messages: history.map(({ role, content }) => ({ role, content: content.slice(0, 4000) })),
    }, signal);
    if (signal.aborted || tenant !== assistant.tenant) return false;
    assistant.turns.push({ role: 'assistant', content: answer.reply, sources: answer.sources, handoffs: answer.handoffs });
    if (answer.chatId) assistant.chatId = answer.chatId;
    if (assistant.chatsLoaded) void loadChats();
    return true;
  } catch (reason) {
    if (signal.aborted || tenant !== assistant.tenant) return false;
    assistant.turns.pop();
    assistant.draft = question;
    assistant.problem = describe(reason);
    return false;
  } finally {
    if (!signal.aborted && tenant === assistant.tenant) assistant.thinking = false;
  }
}

export function newChat() {
  if (assistant.thinking) return;
  assistant.turns = []; assistant.chatId = null; assistant.problem = ''; assistant.draft = '';
}

export async function loadChats() {
  const tenant = assistant.tenant;
  try {
    const chats = await api<ChatSummary[]>(base() + '/chats', 'GET', {}, controller.signal);
    if (tenant !== assistant.tenant) return;
    assistant.chats = chats; assistant.chatsLoaded = true;
  } catch (reason) {
    if (!controller.signal.aborted && tenant === assistant.tenant) assistant.problem = describe(reason);
  }
}

export async function openChat(id: string) {
  if (assistant.thinking) return;
  const tenant = assistant.tenant;
  try {
    const chat = await api<{ id: string; turns: Turn[] }>(base() + '/chats/' + id, 'GET', {}, controller.signal);
    if (tenant !== assistant.tenant) return;
    assistant.turns = chat.turns; assistant.chatId = chat.id; assistant.problem = ''; assistant.historyOpen = false;
  } catch (reason) {
    if (!controller.signal.aborted && tenant === assistant.tenant) assistant.problem = describe(reason);
  }
}

export async function removeChat(id: string) {
  const tenant = assistant.tenant;
  try {
    await api(base() + '/chats/' + id, 'DELETE', {}, controller.signal);
    if (tenant !== assistant.tenant) return;
    assistant.chats = assistant.chats.filter((item) => item.id !== id);
    if (assistant.chatId === id) newChat();
  } catch (reason) {
    if (!controller.signal.aborted && tenant === assistant.tenant) assistant.problem = describe(reason);
  }
}
