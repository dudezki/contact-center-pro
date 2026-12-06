// Language model adapters for the Command Center assistant. One small interface over each provider's own API,
// so server/assistant.ts runs the same tool loop (and the same guardrails) whichever provider a workspace picks.
// - Anthropic: the official @anthropic-ai/sdk, as before.
// - OpenAI, Google AI and Ollama: their OpenAI-compatible Chat Completions endpoints, over fetch.
// Keys come from server/integrations.ts and never leave the server.
//
// Attachments (server/files.ts) go to the model as data: images as image input, PDFs as documents where the
// provider reads them, and text files as text. Anthropic replies stream, so the reasoning summary and the answer
// reach the Command Center while they are written (server/activity.ts); the other providers answer per step.
import Anthropic from '@anthropic-ai/sdk';
import { HttpError } from './db.ts';
import { createActivity, type Activity } from './activity.ts';
import { isImage, type MediaType, type StoredFile } from './files.ts';
import { endpointUrl, type AssistantConfig } from './integrations.ts';
import { pathNumber } from './providers.ts';
import type { AgentAdapter, AgentCapability, AgentToolResult } from './agent-contract.ts';

// `parameters` is a JSON schema for tools that take input (the assistants' delegate tool). Data tools take none.
export type ToolSpec = { name: string; description: string; parameters?: Record<string, unknown> };
// `files` are the attachments of a question; `missing` names attachments no longer stored.
export type Turn = { role: 'user' | 'assistant'; content: string; files?: StoredFile[]; missing?: string[] };
export type Prompt = { stable: string; person: string };
export type ToolOutcome = { id: string; content: string; isError: boolean };
export type Step =
  | { kind: 'answer'; text: string }
  | { kind: 'refusal' }
  | { kind: 'tools'; calls: ToolCall[] };
export type ToolCall = { id: string; name: string; input: Record<string, unknown> };
export type Usage = { input: number; output: number };
export interface Chat {
  next(final: boolean): Promise<Step>;
  results(outcomes: ToolOutcome[]): void;
  // Tokens used so far by this chat, as the provider reports them (zero when it reports none).
  readonly usage: Usage;
}

const emptySchema = { type: 'object', properties: {}, required: [], additionalProperties: false };
const asInput = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

// Why a provider call failed, without its message (which may echo request details).
export class ProviderError extends Error {
  constructor(kind: 'auth' | 'rate' | 'model' | 'unreachable' | 'failed', status?: number) {
    super(kind);
    this.kind = kind;
    this.status = status;
  }
  readonly kind: 'auth' | 'rate' | 'model' | 'unreachable' | 'failed';
  readonly status?: number;
}

const TIMEOUT_MS = 40_000;
// A text attachment is cut here before it reaches the model, so one large log cannot fill the context.
const TEXT_CHARS = 200_000;

export const fileText = (file: StoredFile) => {
  const text = file.data.toString('utf8');
  return text.length > TEXT_CHARS ? text.slice(0, TEXT_CHARS) + `\n… (the rest of ${file.name} was cut)` : text;
};
// The question with a line naming its attachments, so the model can refer to them by name.
export const questionText = (turn: Turn) => {
  const names = (turn.files ?? []).map((file) => file.name);
  const lines = [turn.content];
  if (names.length) lines.push(`(Attached: ${names.join(', ')})`);
  if (turn.missing?.length) lines.push(`(Earlier attachments no longer available: ${turn.missing.join(', ')})`);
  return lines.join('\n\n');
};
const RESPONSE_BYTES = 2_000_000;

function supportedMediaType(value: string): MediaType {
  switch (value) {
    case 'image/png':
    case 'image/jpeg':
    case 'image/webp':
    case 'image/gif':
    case 'application/pdf':
    case 'text/plain':
    case 'text/csv':
    case 'text/markdown':
    case 'application/json':
      return value;
    default:
      throw new TypeError(`The chat adapter does not support attachment type "${value}"`);
  }
}

// ---- Anthropic -------------------------------------------------------------------------------------------------

// Claude Opus 5.5 and Sonnet 5.5 take the server-side refusal fallback; Haiku 5.5 has none.
const withFallback = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);
// The client follows the registry definition (server/providers.ts): base URL, static headers and query, and whether
// the key goes in x-api-key or as a bearer token. ANTHROPIC_BASE_URL still wins, so tests run against a stand-in.
// Every request gets its own client, so one workspace's key is never used for another.
function anthropicClient(config: AssistantConfig) {
  const definition = config.definition;
  const bearer = definition.auth.type === 'bearer';
  return new Anthropic({
    apiKey: bearer ? null : config.apiKey ?? null, authToken: bearer ? config.apiKey ?? null : null,
    baseURL: process.env.ANTHROPIC_BASE_URL ?? definition.baseUrl ?? undefined,
    defaultHeaders: definition.headers, defaultQuery: definition.query, timeout: TIMEOUT_MS, maxRetries: 1,
  });
}

function anthropicError(error: unknown): ProviderError {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new ProviderError('auth', error.status);
  if (error instanceof Anthropic.RateLimitError) return new ProviderError('rate', 429);
  if (error instanceof Anthropic.NotFoundError) return new ProviderError('model', 404);
  if (error instanceof Anthropic.APIConnectionError) return new ProviderError('unreachable');
  if (error instanceof Anthropic.APIError) return new ProviderError('failed', error.status);
  throw error;
}

function anthropicContent(turn: Turn): string | Anthropic.Beta.BetaContentBlockParam[] {
  if (!turn.files?.length && !turn.missing?.length) return turn.content;
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = (turn.files ?? []).map((file) => {
    if (isImage(file.type)) return { type: 'image', source: { type: 'base64', media_type: file.type as 'image/png', data: file.data.toString('base64') } };
    if (file.type === 'application/pdf') return { type: 'document', title: file.name, source: { type: 'base64', media_type: 'application/pdf', data: file.data.toString('base64') } };
    return { type: 'document', title: file.name, source: { type: 'text', media_type: 'text/plain', data: fileText(file) } };
  });
  blocks.push({ type: 'text', text: questionText(turn) });
  return blocks;
}

function anthropicChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[], activity: Activity): Chat {
  const client = anthropicClient(config);
  const messages: Anthropic.Beta.BetaMessageParam[] = turns.map((turn): Anthropic.Beta.BetaMessageParam => turn.role === 'assistant'
    ? { role: 'assistant', content: turn.content } : { role: 'user', content: anthropicContent(turn) });
  const definitions: Anthropic.Beta.BetaTool[] = tools.map((tool) => ({
    name: tool.name, description: tool.description, strict: true,
    input_schema: (tool.parameters ?? emptySchema) as Anthropic.Beta.BetaTool.InputSchema,
  }));
  const usage: Usage = { input: 0, output: 0 };
  const system = [{ type: 'text' as const, text: prompt.stable, cache_control: { type: 'ephemeral' as const } }, { type: 'text' as const, text: prompt.person }];
  return {
    usage,
    async next(final) {
      let response: Anthropic.Beta.BetaMessage;
      let streamed = '';
      try {
        const stream = client.beta.messages.stream({
          // Extra parameters from the provider's definition first, so the ones the server sets always win.
          ...(config.definition.body as object),
          model: config.model,
          max_tokens: 16000,
          ...(withFallback.has(config.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
          // A readable summary of the model's reasoning, shown collapsed above the answer.
          thinking: { type: 'adaptive', display: 'summarized' },
          output_config: { effort: 'low' },
          system,
          ...(definitions.length ? { tools: definitions, tool_choice: final ? { type: 'none' as const } : { type: 'auto' as const } } : {}),
          messages,
        });
        for await (const event of stream) {
          if (event.type !== 'content_block_delta') continue;
          if (event.delta.type === 'thinking_delta') activity.thinking(event.delta.thinking);
          else if (event.delta.type === 'text_delta') { streamed += event.delta.text; activity.text(event.delta.text); }
        }
        response = await stream.finalMessage();
      } catch (error) {
        throw anthropicError(error);
      }
      usage.input += (response.usage?.input_tokens ?? 0) + (response.usage?.cache_read_input_tokens ?? 0) + (response.usage?.cache_creation_input_tokens ?? 0);
      usage.output += response.usage?.output_tokens ?? 0;
      if (response.stop_reason === 'refusal') { if (streamed) activity.discard(); return { kind: 'refusal' }; }
      const text = response.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('').trim();
      if (response.stop_reason !== 'tool_use') return { kind: 'answer', text };
      // Text written before a tool call is a note on what the model is about to do, not the answer.
      if (streamed) { activity.discard(); if (text) activity.note(text.length > 120 ? text.slice(0, 117) + '…' : text, text); }
      // Keep the assistant turn exactly as returned (thinking blocks included) for the next step.
      messages.push({ role: 'assistant', content: response.content });
      return { kind: 'tools', calls: response.content.flatMap((block) => block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: asInput(block.input) }] : []) };
    },
    results(outcomes) {
      messages.push({ role: 'user', content: outcomes.map((item) => ({ type: 'tool_result' as const, tool_use_id: item.id, content: item.content, ...(item.isError ? { is_error: true } : {}) })) });
    },
  };
}

// ---- OpenAI-compatible (OpenAI, Google AI, Azure OpenAI, Ollama and any registry provider in that format) -------------------------------------------------------------

// The request URL from the provider's definition. A fixed base URL and a workspace endpoint are both checked
// again before every request, since a name may resolve somewhere else than when it was saved.
// OPENAI_BASE_URL, GOOGLE_AI_BASE_URL and OLLAMA_BASE_URL override the built-ins and the workspace's Ollama address
// for local checks against a stand-in.
async function requestUrl(config: AssistantConfig) {
  const definition = config.definition;
  const override = config.provider === 'openai' ? process.env.OPENAI_BASE_URL : config.provider === 'google' ? process.env.GOOGLE_AI_BASE_URL
    : config.provider === 'ollama' ? process.env.OLLAMA_BASE_URL : undefined;
  let base: string;
  try {
    base = override ?? (definition.endpoint === 'tenant' ? await endpointUrl(config.endpoint) : await endpointUrl(definition.baseUrl, true));
  } catch (error) {
    if (error instanceof HttpError) throw new ProviderError('unreachable');
    throw error;
  }
  const query = new URLSearchParams(definition.query).toString();
  return base + definition.path.replaceAll('{model}', encodeURIComponent(config.model)) + (query ? '?' + query : '');
}

function authHeaders(config: AssistantConfig): Record<string, string> {
  const { auth } = config.definition;
  if (!config.apiKey || auth.type === 'none') return {};
  return auth.type === 'bearer' ? { authorization: `Bearer ${config.apiKey}` } : { [auth.header!]: config.apiKey };
}

export async function readCapped(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > RESPONSE_BYTES) { await reader.cancel(); throw new ProviderError('failed'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

type CompatMessage = { role: string; content?: string | unknown[] | null; refusal?: string | null;
  tool_calls?: { id: string; type: string; function: { name: string; arguments?: string } }[]; [key: string]: unknown };

async function completion(config: AssistantConfig, body: Record<string, unknown>) {
  const url = await requestUrl(config);
  const definition = config.definition;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { ...definition.headers, 'content-type': 'application/json', ...authHeaders(config) },
      body: JSON.stringify({ ...definition.body, ...(definition.modelInBody ? { model: config.model } : {}), ...body }),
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
    const data = JSON.parse(text) as { choices?: { message?: CompatMessage; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const choice = data.choices?.[0];
    if (!choice?.message) throw new Error('no choice');
    // Token counts where the definition says the provider reports them, else the usual place.
    const usage = { prompt_tokens: pathNumber(data, definition.usage.input) ?? data.usage?.prompt_tokens,
      completion_tokens: pathNumber(data, definition.usage.output) ?? data.usage?.completion_tokens };
    return { ...choice, usage } as { message: CompatMessage; finish_reason?: string; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  } catch {
    throw new ProviderError('failed', response.status);
  }
}

// OpenAI-style content parts. Images go as data URLs (OpenAI, Gemini and vision models on Ollama read them).
// Only OpenAI takes PDFs on this endpoint; for the others the model is told the PDF could not be read.
function compatContent(config: AssistantConfig, turn: Turn): CompatMessage['content'] {
  if (turn.role === 'assistant' || (!turn.files?.length && !turn.missing?.length)) return turn.content;
  const parts: unknown[] = [];
  const unread: string[] = [];
  for (const file of turn.files ?? []) {
    const url = () => `data:${file.type};base64,${file.data.toString('base64')}`;
    if (isImage(file.type)) parts.push({ type: 'image_url', image_url: { url: url() } });
    else if (file.type === 'application/pdf') {
      if (config.definition.pdfInput) parts.push({ type: 'file', file: { filename: file.name, file_data: url() } });
      else unread.push(file.name);
    } else parts.push({ type: 'text', text: `Contents of the attached file "${file.name}":\n${fileText(file)}` });
  }
  const note = unread.length ? `\n\n(This model provider cannot read PDF attachments here: ${unread.join(', ')}. Say so if the question depends on them.)` : '';
  parts.push({ type: 'text', text: questionText(turn) + note });
  return parts;
}

function parseArguments(value: string | undefined) {
  try { return asInput(JSON.parse(value || '{}')); } catch { return {}; }
}

function compatChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[], activity: Activity): Chat {
  const messages: CompatMessage[] = [{ role: 'system', content: `${prompt.stable}\n\n${prompt.person}` },
    ...turns.map((turn) => ({ role: turn.role, content: compatContent(config, turn) }))];
  // Tools without arguments send no parameter schema (some providers reject an empty object schema).
  const definitions = tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, ...(tool.parameters ? { parameters: tool.parameters } : {}) } }));
  const usage: Usage = { input: 0, output: 0 };
  return {
    usage,
    async next(final) {
      const choice = await completion(config, {
        messages, ...(definitions.length ? { tools: definitions, tool_choice: final ? 'none' : 'auto' } : {}),
      });
      usage.input += choice.usage?.prompt_tokens ?? 0;
      usage.output += choice.usage?.completion_tokens ?? 0;
      const message = choice.message;
      if (message.refusal || choice.finish_reason === 'content_filter') return { kind: 'refusal' };
      const calls = (message.tool_calls ?? []).filter((call) => call.type === 'function' && call.id && call.function?.name);
      if (calls.length && !final) {
        if (typeof message.content === 'string' && message.content.trim()) activity.note(message.content.trim().slice(0, 120), message.content.trim());
        // Echo the assistant turn back unchanged: some providers attach state (such as thought signatures) to it.
        messages.push(message);
        return { kind: 'tools', calls: calls.map((call) => ({ id: call.id, name: call.function.name, input: parseArguments(call.function.arguments) })) };
      }
      const text = typeof message.content === 'string' ? message.content.trim() : '';
      activity.text(text);
      return { kind: 'answer', text };
    },
    results(outcomes) {
      for (const item of outcomes) messages.push({ role: 'tool', tool_call_id: item.id, content: item.isError ? `Error: ${item.content}` : item.content });
    },
  };
}

export function startChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[], activity: Activity = createActivity()): Chat {
  return config.definition.format === 'anthropic-messages' ? anthropicChat(config, prompt, tools, turns, activity) : compatChat(config, prompt, tools, turns, activity);
}

// A chat adapter for the execution contract (server/agent-contract.ts): maps the normalized request to a prompt,
// turns and tools, and opens a Chat with `start`. Shared by the language-model adapter below and the Ollama
// adapter (server/ollama.ts), so both read the same request the same way.
export function chatAdapter(key: string, capabilities: readonly AgentCapability[],
  start: (prompt: Prompt, tools: ToolSpec[], turns: Turn[]) => Chat): AgentAdapter {
  return {
    key,
    capabilities,
    async open(request) {
      if (request.deployment.modality !== 'chat' || request.input.modality !== 'chat') {
        throw new TypeError(`The ${key} adapter only accepts chat requests`);
      }
      const turns: Turn[] = request.messages.map((message) => {
        if (message.role !== 'user' && message.role !== 'assistant') {
          throw new TypeError(`The chat adapter does not support ${message.role} history messages`);
        }
        return { role: message.role, content: message.content };
      });
      turns.push({
        role: 'user',
        content: request.input.text,
        ...(request.input.attachments?.length ? {
          files: request.input.attachments.map((file): StoredFile => ({
            id: file.id,
            name: file.name,
            type: supportedMediaType(file.mediaType),
            size: file.data.byteLength,
            data: Buffer.from(file.data),
          })),
        } : {}),
      });
      const prompt: Prompt = {
        stable: request.instructions.system,
        person: Object.entries(request.instructions.templates)
          .map(([name, content]) => name === 'person' ? content : `${name}:\n${content}`)
          .join('\n\n'),
      };
      const tools: ToolSpec[] = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        ...(tool.inputSchema ? { parameters: tool.inputSchema } : {}),
      }));
      const chat = start(prompt, tools, turns);
      return {
        modality: 'chat',
        next: (final) => chat.next(final),
        results: (outcomes: AgentToolResult[]) => chat.results(outcomes),
        get usage() {
          return { inputTokens: chat.usage.input, outputTokens: chat.usage.output };
        },
      };
    },
  };
}

// The registry's model providers in their own wire format (Anthropic Messages or OpenAI Chat Completions).
export const languageModelAdapter = (config: AssistantConfig) => chatAdapter('language-model',
  ['text.input', 'text.output', 'tools', 'attachments'], (prompt, tools, turns) => startChat(config, prompt, tools, turns));

// A connection test: one short request with no tools and no workspace data.
export async function probe(config: AssistantConfig) {
  const chat = startChat(config, { stable: 'You are checking a connection. Reply with the single word OK.', person: 'This is a settings test.' }, [], [{ role: 'user', content: 'Reply with OK.' }]);
  const step = await chat.next(true);
  return step.kind === 'answer';
}
