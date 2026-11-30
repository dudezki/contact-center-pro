// Dictation for the Command Center's microphone (docs/11-command-center-chat.md, "Dictation"): the browser records a
// short clip, this turns it into text, and the text goes into the message box for the person to read and send.
//
// Speech goes only to a model provider the workspace already connected in Settings, Integrations: OpenAI's
// transcription endpoint, which takes the browser's recording formats as they are. LiveKit Inference and Vapi offer
// speech-to-text only inside live sessions, not as a one-shot endpoint, and Google AI's OpenAI-compatible endpoint
// takes only wav or mp3, so neither is used here. Without a connected OpenAI key the microphone is hidden.
// The audio is never stored; the text is returned once and logged only as an audit event, without its content.
import type { IncomingMessage } from 'node:http';
import { audit, HttpError, reject, transaction, type Actor, type Client } from './db.ts';
import { agentProvider, savedProviders } from './integrations.ts';
import { tenantAction } from './policy.ts';

// A few minutes of speech at the browser's opus bitrate; longer clips are cut off by the client first.
const AUDIO_BYTES = 4 * 1024 * 1024;
const MODEL = 'gpt-4o-mini-transcribe';
const PER_MINUTE = 12;
const types: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };

const recent = new Map<string, number[]>();
function limit(key: string) {
  // Per instance, like the assistant's own limit: it bounds a runaway client rather than metering.
  const now = Date.now();
  const hits = (recent.get(key) ?? []).filter((time) => now - time < 60_000);
  if (hits.length >= PER_MINUTE) reject(429, 'dictation_rate_limited');
  hits.push(now);
  recent.set(key, hits);
  if (recent.size > 5000) for (const [name, times] of recent) if (!times.some((time) => now - time < 60_000)) recent.delete(name);
}

async function readAudio(req: IncomingMessage) {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > AUDIO_BYTES) { req.resume(); return reject(413, 'audio_too_large'); }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > AUDIO_BYTES) { req.resume(); return reject(413, 'audio_too_large'); }
    chunks.push(chunk);
  }
  if (!size) reject(400, 'audio_empty');
  return Buffer.concat(chunks);
}

// Whether this workspace can dictate: an active OpenAI provider is connected.
export async function dictationAvailable(db: Client, tenant: string) {
  return (await savedProviders(db, tenant)).some((item) => item.provider === 'openai');
}

// POST /api/tenants/:id/assistant/transcribe with the recording as the raw body and its type as Content-Type.
// Returns { text }. Anyone who may use the Command Center may dictate.
export async function transcribe(req: IncomingMessage, tenant: string, actor: Actor, correlation: string) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  const extension = types[type] ?? reject(415, 'audio_type_not_allowed');
  limit(actor.id);
  const audio = await readAudio(req);
  // Membership first, as the person; then the provider and its key, read the way agent hand-offs read them.
  await transaction((db) => tenantAction(db, tenant, actor.id, 'overview'));
  const config = await transaction((db) => agentProvider(db, tenant, 'openai'));
  if (!config?.apiKey) return reject(409, 'dictation_unavailable');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type }), `speech.${extension}`);
  form.append('model', MODEL);
  const base = process.env.OPENAI_BASE_URL ?? config.definition.baseUrl ?? 'https://api.openai.com/v1';
  let response: Response;
  try {
    response = await fetch(`${base}/audio/transcriptions`, {
      method: 'POST', headers: { authorization: `Bearer ${config.apiKey}` }, body: form, signal: AbortSignal.timeout(30_000),
    });
  } catch {
    console.error('dictation_failed', correlation, 'unreachable');
    return reject(502, 'dictation_failed');
  }
  if (!response.ok) {
    // The provider's message may echo request details, so only its status is logged.
    console.error('dictation_failed', correlation, response.status);
    if (response.status === 429) reject(429, 'dictation_busy');
    if ([401, 403, 404].includes(response.status)) reject(503, 'dictation_misconfigured');
    reject(502, 'dictation_failed');
  }
  const body = await response.json().catch(() => ({})) as { text?: unknown };
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 4000) : '';
  await transaction((db) => audit(db, actor.id, tenant, 'assistant.dictate', correlation)).catch((error) => {
    if (!(error instanceof HttpError)) console.error('audit_failed', correlation);
  });
  return { text };
}
