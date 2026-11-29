// Language model adapters for the Command Center assistant. One small interface over each provider's own API,
// so server/assistant.ts runs the same tool loop (and the same guardrails) whichever provider a workspace picks.
// - Anthropic: the official @anthropic-ai/sdk, as before.
// - OpenAI, Google AI and Ollama: their OpenAI-compatible Chat Completions endpoints, over fetch.
// Keys come from server/integrations.ts and never leave the server.
import Anthropic from '@anthropic-ai/sdk';
import { HttpError } from './db.ts';
import { endpointUrl, type AssistantConfig } from './integrations.ts';

// `parameters` is a JSON schema for tools that take input (the AI Layer's delegate tool). Data tools take none.
export type ToolSpec = { name: string; description: string; parameters?: Record<string, unknown> };
export type Turn = { role: 'user' | 'assistant'; content: string };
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
const RESPONSE_BYTES = 2_000_000;

// ---- Anthropic -------------------------------------------------------------------------------------------------

// Claude Opus 5.5 and Sonnet 5.5 take the server-side refusal fallback; Haiku 5.5 has none.
const withFallback = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);
let platformClient: Anthropic | undefined;

function anthropicClient(config: AssistantConfig) {
  // ANTHROPIC_BASE_URL is honored by the SDK, which lets tests run against a local stand-in.
  // A workspace's own key gets its own client, so one workspace's key is never used for another.
  if (config.source === 'platform') return platformClient ??= new Anthropic({ timeout: TIMEOUT_MS, maxRetries: 1 });
  return new Anthropic({ apiKey: config.apiKey, authToken: null, timeout: TIMEOUT_MS, maxRetries: 1 });
}

function anthropicError(error: unknown): ProviderError {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new ProviderError('auth', error.status);
  if (error instanceof Anthropic.RateLimitError) return new ProviderError('rate', 429);
  if (error instanceof Anthropic.NotFoundError) return new ProviderError('model', 404);
  if (error instanceof Anthropic.APIConnectionError) return new ProviderError('unreachable');
  if (error instanceof Anthropic.APIError) return new ProviderError('failed', error.status);
  throw error;
}

function anthropicChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[]): Chat {
  const client = anthropicClient(config);
  const messages: Anthropic.Beta.BetaMessageParam[] = turns.map((turn) => ({ role: turn.role, content: turn.content }));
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
      try {
        response = await client.beta.messages.create({
          model: config.model,
          max_tokens: 8000,
          ...(withFallback.has(config.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
          thinking: { type: 'adaptive' },
          output_config: { effort: 'low' },
          system,
          ...(definitions.length ? { tools: definitions, tool_choice: final ? { type: 'none' as const } : { type: 'auto' as const } } : {}),
          messages,
        });
      } catch (error) {
        throw anthropicError(error);
      }
      usage.input += (response.usage?.input_tokens ?? 0) + (response.usage?.cache_read_input_tokens ?? 0) + (response.usage?.cache_creation_input_tokens ?? 0);
      usage.output += response.usage?.output_tokens ?? 0;
      if (response.stop_reason === 'refusal') return { kind: 'refusal' };
      const text = response.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('').trim();
      if (response.stop_reason !== 'tool_use') return { kind: 'answer', text };
      // Keep the assistant turn exactly as returned (thinking blocks included) for the next step.
      messages.push({ role: 'assistant', content: response.content });
      return { kind: 'tools', calls: response.content.flatMap((block) => block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: asInput(block.input) }] : []) };
    },
    results(outcomes) {
      messages.push({ role: 'user', content: outcomes.map((item) => ({ type: 'tool_result' as const, tool_use_id: item.id, content: item.content, ...(item.isError ? { is_error: true } : {}) })) });
    },
  };
}

// ---- OpenAI-compatible (OpenAI, Google AI, Ollama) -------------------------------------------------------------

async function baseUrl(config: AssistantConfig) {
  if (config.provider === 'openai') return process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1';
  if (config.provider === 'google') return process.env.GOOGLE_AI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai';
  // Checked again on every request: the name may resolve somewhere else than when it was saved.
  try { return (await endpointUrl(config.endpoint)) + '/v1'; } catch (error) {
    if (error instanceof HttpError) throw new ProviderError('unreachable');
    throw error;
  }
}

async function readCapped(response: Response) {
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

type CompatMessage = { role: string; content?: string | null; refusal?: string | null;
  tool_calls?: { id: string; type: string; function: { name: string; arguments?: string } }[]; [key: string]: unknown };

async function completion(config: AssistantConfig, body: Record<string, unknown>) {
  const url = (await baseUrl(config)) + '/chat/completions';
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify({ model: config.model, ...body }),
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
    return { ...choice, usage: data.usage } as { message: CompatMessage; finish_reason?: string; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  } catch {
    throw new ProviderError('failed', response.status);
  }
}

function parseArguments(value: string | undefined) {
  try { return asInput(JSON.parse(value || '{}')); } catch { return {}; }
}

function compatChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[]): Chat {
  const messages: CompatMessage[] = [{ role: 'system', content: `${prompt.stable}\n\n${prompt.person}` }, ...turns];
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
        // Echo the assistant turn back unchanged: some providers attach state (such as thought signatures) to it.
        messages.push(message);
        return { kind: 'tools', calls: calls.map((call) => ({ id: call.id, name: call.function.name, input: parseArguments(call.function.arguments) })) };
      }
      return { kind: 'answer', text: typeof message.content === 'string' ? message.content.trim() : '' };
    },
    results(outcomes) {
      for (const item of outcomes) messages.push({ role: 'tool', tool_call_id: item.id, content: item.isError ? `Error: ${item.content}` : item.content });
    },
  };
}

export function startChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[]): Chat {
  return config.provider === 'anthropic' ? anthropicChat(config, prompt, tools, turns) : compatChat(config, prompt, tools, turns);
}

// A connection test: one short request with no tools and no workspace data.
export async function probe(config: AssistantConfig) {
  const chat = startChat(config, { stable: 'You are checking a connection. Reply with the single word OK.', person: 'This is a settings test.' }, [], [{ role: 'user', content: 'Reply with OK.' }]);
  const step = await chat.next(true);
  return step.kind === 'answer';
}
