// The Ollama adapter: runs assistant chats on a workspace's own Ollama server when an admin sets that
// connection as the agent chat backend (Settings, Integrations, "Use for assistant chat"; server/chat-backends.ts).
//
// It speaks Ollama's native chat API (POST <server>/api/chat) rather than the OpenAI-compatible endpoint the
// Command Center uses for Ollama (server/llm.ts), for one reason: the native API takes `options.num_ctx`. Ollama
// otherwise runs a small default context window and silently drops the start of a long prompt, and an agent's
// compiled profile (instructions, campaign script, knowledge and documents, up to 40,000 characters) is exactly
// that start. The window is sized here to fit the prompt.
//
// Rules, as for every model provider:
// - The address is the workspace's saved endpoint, checked again before every request (public HTTPS unless
//   ALLOW_PRIVATE_LLM_ENDPOINTS=1, server/integrations.ts). OLLAMA_BASE_URL overrides it for local checks, so they
//   run against tests/mock-anthropic.ts and never call a real server.
// - The optional key (encrypted with INTEGRATIONS_SECRET) goes as a bearer token, for servers behind a proxy.
// - Errors become ProviderError kinds without the server's text, so the caller can fall back to another backend.
import { HttpError } from './db.ts';
import { createActivity, type Activity } from './activity.ts';
import { isImage } from './files.ts';
import { endpointUrl, type AssistantConfig } from './integrations.ts';
import { chatAdapter, fileText, ProviderError, questionText, readCapped, type Chat, type Prompt, type ToolSpec, type Turn, type Usage } from './llm.ts';

export const OLLAMA_ADAPTER = 'ollama';
const TIMEOUT_MS = 60_000;

// The context window for a prompt of this many characters: about three characters a token, room for the reply,
// rounded up to a power of two between 8k and 32k tokens (the most a typical self-hosted model is run with).
export function contextWindow(characters: number) {
  const tokens = Math.ceil(characters / 3) + 2048;
  return Math.min(32_768, Math.max(8192, 2 ** Math.ceil(Math.log2(tokens))));
}

async function chatUrl(config: AssistantConfig, path = '/api/chat') {
  try {
    const base = process.env.OLLAMA_BASE_URL ?? await endpointUrl(config.endpoint);
    return base.replace(/\/+$/, '') + path;
  } catch (error) {
    if (error instanceof HttpError) throw new ProviderError('unreachable');
    throw error;
  }
}

// The models an Ollama server offers: Ollama's own list (GET /api/tags: what a local server has pulled, or what
// Ollama Cloud offers the key), or, for an OpenAI-compatible gateway in front of Ollama that has no /api/tags, the
// OpenAI list (GET /v1/models). Names only, sorted, at most 500; for an admin to add in Settings, Integrations.
async function getList(config: AssistantConfig, path: string) {
  const url = await chatUrl(config, path);
  let response: Response;
  try {
    response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {} });
  } catch {
    throw new ProviderError('unreachable');
  }
  const text = await readCapped(response).catch((error) => { throw error instanceof ProviderError ? error : new ProviderError('unreachable'); });
  if (response.status === 401 || response.status === 403) throw new ProviderError('auth', response.status);
  if (!response.ok) throw new ProviderError(response.status === 404 ? 'model' : 'failed', response.status);
  try { return JSON.parse(text) as Record<string, unknown>; } catch { throw new ProviderError('failed'); }
}

const named = (item: unknown, keys: string[]) => {
  const entry = item as Record<string, unknown> | null;
  const key = keys.find((name) => typeof entry?.[name] === 'string');
  return key ? entry![key] as string : '';
};

export async function listModels(config: AssistantConfig): Promise<string[]> {
  let names: string[];
  try {
    const body = await getList(config, '/api/tags');
    names = (Array.isArray(body.models) ? body.models : []).map((item) => named(item, ['name', 'model']));
  } catch (error) {
    // No Ollama list here (404): an OpenAI-compatible gateway; ask for its list instead.
    if (!(error instanceof ProviderError) || error.kind !== 'model') throw error;
    const body = await getList(config, '/v1/models').catch((fallback) => {
      throw fallback instanceof ProviderError && fallback.kind === 'model' ? new ProviderError('failed', 404) : fallback;
    });
    names = (Array.isArray(body.data) ? body.data : []).map((item) => named(item, ['id', 'name']));
  }
  const valid = names.filter((name) => /^[\w][\w.:/@-]{0,99}$/.test(name));
  return [...new Set(valid)].sort((a, b) => a.localeCompare(b)).slice(0, 500);
}

type OllamaMessage = { role: string; content: string; images?: string[]; tool_name?: string;
  tool_calls?: { id?: string; function: { name: string; arguments?: unknown } }[] };
type OllamaReply = { message?: OllamaMessage; done_reason?: string; prompt_eval_count?: number; eval_count?: number };

// A turn as an Ollama message: images as base64 (vision models read them), text files inline. Ollama cannot read
// PDFs, so the model is told which ones it did not get.
export function ollamaMessage(turn: Turn): OllamaMessage {
  if (turn.role === 'assistant' || (!turn.files?.length && !turn.missing?.length)) return { role: turn.role, content: turn.content };
  const images: string[] = [];
  const parts: string[] = [];
  const unread: string[] = [];
  for (const file of turn.files ?? []) {
    if (isImage(file.type)) images.push(file.data.toString('base64'));
    else if (file.type === 'application/pdf') unread.push(file.name);
    else parts.push(`Contents of the attached file "${file.name}":\n${fileText(file)}`);
  }
  if (unread.length) parts.push(`(This model cannot read PDF attachments: ${unread.join(', ')}. Say so if the question depends on them.)`);
  parts.push(questionText(turn));
  return { role: 'user', content: parts.join('\n\n'), ...(images.length ? { images } : {}) };
}

async function send(config: AssistantConfig, body: Record<string, unknown>): Promise<OllamaReply> {
  const url = await chatUrl(config);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ProviderError('unreachable');
  }
  const text = await readCapped(response).catch((error) => { throw error instanceof ProviderError ? error : new ProviderError('unreachable'); });
  if (response.status === 401 || response.status === 403) throw new ProviderError('auth', response.status);
  if (response.status === 404) throw new ProviderError('model', 404);
  if (response.status === 429) throw new ProviderError('rate', 429);
  if (!response.ok) throw new ProviderError('failed', response.status);
  try {
    const reply = JSON.parse(text) as OllamaReply;
    if (!reply.message || typeof reply.message.content !== 'string') throw new Error('no message');
    return reply;
  } catch {
    throw new ProviderError('failed', response.status);
  }
}

// The same Chat interface as the other providers (server/llm.ts), so the simulator and hand-offs run it unchanged.
// Ollama has no tool_choice: the last step simply offers no tools.
export function ollamaChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[], activity: Activity = createActivity()): Chat {
  const system = `${prompt.stable}\n\n${prompt.person}`;
  const messages: OllamaMessage[] = [{ role: 'system', content: system }, ...turns.map(ollamaMessage)];
  const definitions = tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description,
    parameters: tool.parameters ?? { type: 'object', properties: {} } } }));
  const usage: Usage = { input: 0, output: 0 };
  // Tool call id -> tool name, so each result names its tool (Ollama matches results by name and order).
  const names = new Map<string, string>();
  return {
    usage,
    async next(final) {
      const size = JSON.stringify(messages).length;
      const reply = await send(config, {
        model: config.model, stream: false, messages, options: { num_ctx: contextWindow(size) },
        ...(definitions.length && !final ? { tools: definitions } : {}),
      });
      usage.input += reply.prompt_eval_count ?? 0;
      usage.output += reply.eval_count ?? 0;
      const message = reply.message!;
      const requested = (message.tool_calls ?? []).filter((call) => typeof call.function?.name === 'string');
      if (requested.length && !final) {
        messages.push(message);
        // Older Ollama versions give tool calls no id; the result is matched by order and tool name instead.
        return { kind: 'tools', calls: requested.map((call) => {
          const id = call.id || `ollama_${names.size + 1}`;
          names.set(id, call.function.name);
          const input = call.function.arguments && typeof call.function.arguments === 'object' && !Array.isArray(call.function.arguments)
            ? call.function.arguments as Record<string, unknown> : {};
          return { id, name: call.function.name, input };
        }) };
      }
      const text = message.content.trim();
      activity.text(text);
      return { kind: 'answer', text };
    },
    results(outcomes) {
      for (const item of outcomes) messages.push({ role: 'tool', ...(names.get(item.id) ? { tool_name: names.get(item.id) } : {}),
        content: item.isError ? `Error: ${item.content}` : item.content });
    },
  };
}

// The adapter as the execution contract registers it (server/chat-backends.ts).
export const ollamaAdapter = (config: AssistantConfig) => chatAdapter(OLLAMA_ADAPTER,
  ['text.input', 'text.output', 'tools', 'attachments'], (prompt, tools, turns) => ollamaChat(config, prompt, tools, turns));
