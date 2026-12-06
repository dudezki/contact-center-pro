// The worker's only link to the Contact Center app: /api/voice/worker/* (server/voice.ts).
// Every request carries VOICE_AGENT_SECRET; events also carry the session token the app signed for this call.

export type AgentConfig = {
  name: string;
  instructions: string;
  greeting: string;
  // Added with the standard voice profile; an older app leaves them out.
  speaksFirst?: boolean;
  maxCallSeconds?: number;
  direction?: 'inbound' | 'outbound';
  models: { stt: string; llm: string; tts: string; voice: string; language: string };
};
type Started = { sessionId: string; sessionToken: string; agent: AgentConfig; handoff?: undefined }
  // The app dialed the workspace's Vapi assistant into this room (server/vapi-bridge.ts): leave it to that assistant.
  | { sessionId: string; handoff: 'vapi'; sessionToken?: undefined; agent?: undefined };
type Line = { type: 'line'; speaker: 'caller' | 'agent'; text: string };
type End = { type: 'end'; reason: string };

const base = (process.env.CC_API_URL ?? '').replace(/\/$/, '');
const secret = process.env.VOICE_AGENT_SECRET ?? '';
// Set when a workspace runs this worker in its own LiveKit project: VOICE_AGENT_SECRET is then the credential the
// Assistants generated for that workspace, and the app only lets this worker answer that workspace's calls.
const workspace = process.env.CC_WORKSPACE_ID ?? '';

async function post<T>(path: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 10_000): Promise<T> {
  if (!/^https?:\/\//.test(base) || secret.length < 32) throw new Error('worker_not_configured');
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, ...(workspace ? { 'X-Voice-Workspace': workspace } : {}), ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => ({})) as T & { code?: string };
  if (!response.ok) throw new Error(data.code ?? `http_${response.status}`);
  return data;
}

export const api = {
  // Tells the app this worker is deployed and can reach it (shown in Assistants → Voice agents).
  ping: () => post<{ ok: boolean }>('/api/voice/worker/ping', {}),

  start: (body: { voiceToken: string; room: string } | { dialedNumber: string; callerNumber: string; room: string }) =>
    post<Started>('/api/voice/worker/sessions', body, {}, 25_000),

  // Lines are sent in order, a few at a time. The end of the call is sent once, after any lines still queued.
  events(sessionId: string, sessionToken: string) {
    const queue: (Line | End)[] = [];
    let sending: Promise<void> | undefined;
    let ended = false;
    const flush = (): Promise<void> => sending ??= (async () => {
      while (queue.length) {
        const batch = queue.splice(0, 20);
        await post(`/api/voice/worker/sessions/${sessionId}/events`, { events: batch }, { 'X-Voice-Session': sessionToken })
          .catch((error) => console.warn('voice_events_failed', (error as Error).message));
      }
    })().finally(() => { sending = undefined; if (queue.length) void flush(); });
    return {
      line(speaker: Line['speaker'], text: string) {
        if (ended) return;
        queue.push({ type: 'line', speaker, text: text.slice(0, 2000) });
        void flush();
      },
      async end(reason: string) {
        if (ended) return sending;
        ended = true;
        queue.push({ type: 'end', reason });
        await flush();
      },
    };
  },
};
