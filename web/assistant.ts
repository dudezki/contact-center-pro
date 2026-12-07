// Shared Command Center chat state. The open conversation outlives the Command Center page, so the floating
// chat on other pages shows the same turns and can keep a question that is still being answered. The state
// belongs to one person in one workspace: App.vue calls `resetAssistant` on workspace changes and sign-out.
// Saved chats live on the server (per person and workspace); nothing here is written to browser storage.
//
// Questions can carry attachments (images, PDFs, text files), uploaded as soon as they are added so the composer
// can show them from the server (the page's Content-Security-Policy allows no blob: or data: images). Answers
// stream: the activity log, the reasoning summary and the answer text arrive while the assistant works.
import { reactive } from 'vue';
import { api, ApiError, type Handoff } from './api';

export type FileMeta = { id: string; name: string; type: string; size: number };
export type Step = { id: string; kind: 'read' | 'file' | 'agent' | 'note' | 'error'; label: string; status: 'running' | 'done' | 'error';
  parent?: string | null; agent?: string; detail?: string; startedAt: string; endedAt?: string };
// The system's plan for one answer (server/planner.ts): a checklist the activity ticks off as it happens.
export type PlanItem = { id: string; kind: 'think' | 'file' | 'page' | 'read' | 'agent' | 'answer'; label: string;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'error'; step?: string; added?: boolean; agent?: string; via?: string };
export type Turn = { role: 'user' | 'assistant'; content: string; sources?: string[]; files?: FileMeta[]; activity?: Step[]; thinking?: string; handoffs?: Handoff[]; plan?: PlanItem[]; seconds?: number;
  model?: string; usage?: AnswerUsage; at?: string };
// Tokens an answer used: the assistant's own, and those of agents it handed work to (server/assistant.ts).
export type AnswerUsage = { input: number; output: number; agents: number };
export type Attachment = { key: number; name: string; size: number; status: 'uploading' | 'ready' | 'failed'; file?: FileMeta; problem?: string };
export type Live = { steps: Step[]; plan: PlanItem[]; thinking: string; text: string; startedAt: number };

export const MAX_FILES = 4;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const accepted = 'image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain,text/csv,text/markdown,application/json,.md,.csv,.txt,.json,.log';
export type ChatSummary = { id: string; title: string; updatedAt: string; turns: number };
// models: what a person may pick in the message box (the workspace's connected providers); dictation: whether the
// microphone can transcribe (an OpenAI key is connected, server/dictation.ts).
export type ModelOption = { provider: string; model: string; label: string; detail: string };
export type AssistantStatus = { available: boolean; mode: 'model' | 'basic'; sources: string[]; provider: { label: string; model: string; source: 'workspace' | 'platform' } | null;
  models?: ModelOption[]; dictation?: boolean };

const blank = () => ({
  tenant: '',
  status: undefined as AssistantStatus | undefined,
  turns: [] as Turn[],
  chatId: null as string | null,
  draft: '',
  // The picked model as "provider/model", or '' for the workspace default.
  model: '',
  // Dictation: recording the microphone, then sending the clip for transcription.
  dictation: 'idle' as 'idle' | 'recording' | 'transcribing',
  thinking: false,
  live: null as Live | null,
  attachments: [] as Attachment[],
  problem: '',
  chats: [] as ChatSummary[],
  chatsLoaded: false,
  historyOpen: false,
  // The floating chat on pages other than the Command Center: a round icon, or an open panel.
  dock: 'icon' as 'icon' | 'open',
  // Opened from the header's Assistant button: the floating chat shows even before the first question.
  summoned: false,
});

export const assistant = reactive(blank());
let controller = new AbortController();
const base = () => `/api/tenants/${assistant.tenant}/assistant`;
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

export function resetAssistant(tenant = '') {
  // A recording in progress belongs to the old workspace: stop it without transcribing.
  const active = recorder;
  recorder = undefined;
  if (active?.state === 'recording') active.stop();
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

type Done = { reply: string; sources: string[]; chatId: string | null; activity?: Step[]; thinking?: string; handoffs?: Handoff[]; plan?: PlanItem[]; seconds?: number;
  model?: string; usage?: AnswerUsage; at?: string };
type Event = { type: 'step'; step: Step } | { type: 'plan'; plan: PlanItem[] } | { type: 'thinking' | 'text'; text: string } | { type: 'discard' }
  | ({ type: 'done' } & Done) | { type: 'error'; code: string };

const sending = () => assistant.attachments.some((item) => item.status === 'uploading');
export const canSend = () => !assistant.thinking && !!assistant.status?.available && !sending()
  && (!!assistant.draft.trim() || assistant.attachments.some((item) => item.status === 'ready'));

// Reads the streamed answer, one JSON event per line, into `assistant.live` until the final event.
async function stream(response: Response, live: Live): Promise<Done> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      const event = JSON.parse(line) as Event;
      if (event.type === 'step') {
        const index = live.steps.findIndex((item) => item.id === event.step.id);
        if (index >= 0) live.steps[index] = event.step; else live.steps.push(event.step);
      } else if (event.type === 'plan') live.plan = event.plan;
      else if (event.type === 'thinking') live.thinking += event.text;
      else if (event.type === 'text') live.text += event.text;
      else if (event.type === 'discard') live.text = '';
      else if (event.type === 'error') throw new ApiError(500, event.code);
      else if (event.type === 'done') return event;
    }
  }
  throw new ApiError(502, 'assistant_failed');
}

// The header's Assistant button: the Command Center chat over the page the person is on.
export function openAssistant() {
  assistant.summoned = true;
  assistant.dock = 'open';
  void loadStatus();
}

// What the person is looking at, sent with each question so "this page" means something (server/assistant.ts,
// pageContext): the address, the page's heading and its visible text, an open drawer's first. Not on the Command
// Center itself, where the page is the chat. The server removes emails and phone numbers and caps the size.
function currentPage() {
  const path = location.pathname;
  if (!(path === `/workspaces/${assistant.tenant}` || path.startsWith(`/workspaces/${assistant.tenant}/`)) || /\/command\/?$/.test(path)) return undefined;
  const main = document.querySelector<HTMLElement>('main');
  const drawer = document.querySelector<HTMLElement>('.panel-layer .side-panel');
  const heading = drawer?.querySelector('h2')?.textContent ?? main?.querySelector('h1')?.textContent ?? document.title;
  const text = [drawer ? `Open panel:\n${drawer.innerText}` : '', main?.innerText ?? ''].filter(Boolean).join('\n\n');
  return { path, title: heading.trim().slice(0, 200), text: text.slice(0, 6000) };
}

export async function send(text = assistant.draft) {
  const ready = assistant.attachments.filter((item) => item.status === 'ready').map((item) => item.file!);
  const question = text.trim() || (ready.length ? (ready.length === 1 ? 'What does this file show?' : 'What do these files show?') : '');
  if (!question || assistant.thinking || sending() || !assistant.status?.available) return false;
  const tenant = assistant.tenant;
  const signal = controller.signal;
  const pending = assistant.attachments;
  // Read before the question goes into the chat, so the snapshot is the page, not the reply that follows.
  const page = currentPage();
  assistant.problem = '';
  assistant.turns.push({ role: 'user', content: question, ...(ready.length ? { files: ready } : {}) });
  assistant.draft = '';
  assistant.attachments = [];
  assistant.thinking = true;
  const live: Live = reactive({ steps: [], plan: [], thinking: '', text: '', startedAt: Date.now() });
  assistant.live = live;
  // Send at most the last 19 turns, starting on a question, so the request stays within the server's limit.
  let history = assistant.turns.slice(-19);
  if (history[0]?.role === 'assistant') history = history.slice(1);
  try {
    const response = await fetch(base(), {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson', 'X-Dashboard-Action': '1' },
      body: JSON.stringify({
        chatId: assistant.chatId,
        ...(chosenModel() ? { model: chosenModel() } : {}),
        ...(page ? { page } : {}),
        messages: history.map(({ role, content, files }) => ({ role, content: content.slice(0, 4000), ...(role === 'user' && files?.length ? { files: files.map((file) => file.id) } : {}) })),
      }),
    });
    if (!response.ok) {
      const { code } = await response.json().catch(() => ({ code: '' }));
      throw new ApiError(response.status, code);
    }
    const answer = (response.headers.get('content-type') ?? '').includes('ndjson') ? await stream(response, live) : await response.json() as Done;
    if (signal.aborted || tenant !== assistant.tenant) return false;
    assistant.turns.push({ role: 'assistant', content: answer.reply, sources: answer.sources,
      ...(answer.activity?.length ? { activity: answer.activity } : {}), ...(answer.thinking ? { thinking: answer.thinking } : {}),
      ...(answer.handoffs?.length ? { handoffs: answer.handoffs } : {}), ...(answer.plan?.length ? { plan: answer.plan } : {}), ...(answer.seconds != null ? { seconds: answer.seconds } : {}),
      ...(answer.model ? { model: answer.model } : {}), ...(answer.usage ? { usage: answer.usage } : {}), ...(answer.at ? { at: answer.at } : {}) });
    if (answer.chatId) assistant.chatId = answer.chatId;
    if (assistant.chatsLoaded) void loadChats();
    return true;
  } catch (reason) {
    if (signal.aborted || tenant !== assistant.tenant) return false;
    assistant.turns.pop();
    assistant.draft = question;
    assistant.attachments = pending;
    assistant.problem = describe(reason);
    return false;
  } finally {
    if (!signal.aborted && tenant === assistant.tenant) { assistant.thinking = false; assistant.live = null; }
  }
}

// ---- Attachments -----------------------------------------------------------------------------------------------

let nextKey = 1;
const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const textName = /\.(txt|log|csv|md|markdown|json)$/i;
export const fileUrl = (id: string) => `${base()}/files/${id}`;

// Photos are scaled to at most 2048 px on the long side and re-encoded, which also drops their metadata (such
// as GPS location). GIFs are sent as they are. The server checks every file again.
async function prepare(file: File): Promise<Blob> {
  if (!imageTypes.includes(file.type) || typeof createImageBitmap !== 'function') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const encode = (type: string, quality?: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));
    let blob = await encode(file.type, 0.9);
    if (blob && blob.size > MAX_FILE_BYTES) blob = await encode('image/jpeg', 0.85);
    return blob ?? file;
  } catch {
    return file;
  }
}

async function upload(item: Attachment, file: File) {
  const tenant = assistant.tenant;
  try {
    const body = await prepare(file);
    if (body.size > MAX_FILE_BYTES) throw new ApiError(413, 'file_too_large');
    const extension = body !== file && body.type === 'image/jpeg' && !/\.jpe?g$/i.test(item.name) ? item.name.replace(/\.[^.]*$/, '') + '.jpg' : item.name;
    const response = await fetch(base() + '/files', {
      method: 'POST', signal: controller.signal, body,
      headers: { 'Content-Type': body.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(extension), 'X-Dashboard-Action': '1' },
    });
    if (!response.ok) {
      const { code } = await response.json().catch(() => ({ code: '' }));
      throw new ApiError(response.status, code);
    }
    const meta = await response.json() as FileMeta;
    if (tenant !== assistant.tenant) return;
    Object.assign(item, { status: 'ready', file: meta, name: meta.name, size: meta.size });
  } catch (reason) {
    if (controller.signal.aborted || tenant !== assistant.tenant) return;
    Object.assign(item, { status: 'failed', problem: describe(reason) });
  }
}

// Adds files from the picker, a drop, or the clipboard. Returns a problem to show, if any were refused.
export function attach(files: Iterable<File>) {
  let problem = '';
  for (const file of files) {
    if (assistant.attachments.length >= MAX_FILES) { problem = `You can attach up to ${MAX_FILES} files to a question.`; break; }
    const known = accepted.split(',').includes(file.type) || textName.test(file.name);
    if (!known) { problem = describe(new ApiError(415, 'file_type_not_allowed')); continue; }
    if (file.size > MAX_FILE_BYTES && !imageTypes.includes(file.type)) { problem = describe(new ApiError(413, 'file_too_large')); continue; }
    // A pasted screenshot arrives as "image.png"; give it a name that says what it is.
    const name = file.name && file.name !== 'image.png' ? file.name : `Pasted image ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.png`;
    const item = reactive<Attachment>({ key: nextKey++, name, size: file.size, status: 'uploading' });
    assistant.attachments.push(item);
    void upload(item, file);
  }
  assistant.problem = problem;
  return problem;
}

// Removes an attachment from the composer and deletes the upload, which no question uses yet.
export function detach(key: number) {
  const item = assistant.attachments.find((entry) => entry.key === key);
  assistant.attachments = assistant.attachments.filter((entry) => entry.key !== key);
  if (item?.file) void api(base() + '/files/' + item.file.id, 'DELETE', {}, controller.signal).catch(() => {});
}

export function newChat() {
  if (assistant.thinking) return;
  assistant.turns = []; assistant.chatId = null; assistant.problem = ''; assistant.draft = '';
  for (const item of [...assistant.attachments]) detach(item.key);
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

const chosenModel = () => {
  const [provider, ...rest] = assistant.model.split('/');
  const model = rest.join('/');
  return provider && model && assistant.status?.models?.some((item) => item.provider === provider && item.model === model) ? { provider, model } : null;
};

// ---- Dictation ------------------------------------------------------------------------------------------------
// The microphone records until pressed again (or two minutes), then the clip is transcribed by the workspace's
// connected provider and the text is added to the draft to read, edit and send. Nothing is sent on its own.
const MAX_DICTATION_MS = 120_000;
let recorder: MediaRecorder | undefined;
let stopTimer: number | undefined;

export async function toggleDictation() {
  if (assistant.dictation === 'recording') { recorder?.stop(); return; }
  if (assistant.dictation !== 'idle' || !assistant.status?.dictation) return;
  const tenant = assistant.tenant;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    assistant.problem = 'Allow microphone access to dictate.';
    return;
  }
  const chunks: Blob[] = [];
  const current = new MediaRecorder(stream);
  recorder = current;
  current.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  current.onstop = async () => {
    window.clearTimeout(stopTimer);
    stream.getTracks().forEach((track) => track.stop());
    if (recorder !== current || tenant !== assistant.tenant) return;
    recorder = undefined;
    const clip = new Blob(chunks, { type: current.mimeType || 'audio/webm' });
    if (!clip.size) { assistant.dictation = 'idle'; return; }
    assistant.dictation = 'transcribing';
    try {
      const response = await fetch(base() + '/transcribe', {
        method: 'POST', body: clip, signal: controller.signal,
        headers: { 'Content-Type': clip.type.split(';')[0]!, 'X-Dashboard-Action': '1' },
      });
      const body = await response.json().catch(() => ({})) as { text?: string; code?: string };
      if (!response.ok) throw new ApiError(response.status, body.code ?? '');
      if (tenant !== assistant.tenant) return;
      const text = body.text?.trim() ?? '';
      if (text) assistant.draft = assistant.draft.trim() ? `${assistant.draft.trimEnd()} ${text}` : text;
      else assistant.problem = 'No speech was heard. Try again a little closer to the microphone.';
    } catch (reason) {
      if (!controller.signal.aborted && tenant === assistant.tenant) assistant.problem = describe(reason);
    } finally {
      if (tenant === assistant.tenant) assistant.dictation = 'idle';
    }
  };
  assistant.problem = '';
  assistant.dictation = 'recording';
  current.start();
  stopTimer = window.setTimeout(() => { if (recorder === current && current.state === 'recording') current.stop(); }, MAX_DICTATION_MS);
}
