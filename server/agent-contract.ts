export type AgentModality = 'chat' | 'voice';

export type AgentCapability =
  | 'text.input'
  | 'text.output'
  | 'audio.input'
  | 'audio.output'
  | 'transcript.partial'
  | 'transcript.final'
  | 'tools'
  | 'attachments'
  | 'streaming'
  | 'interruptions'
  | 'knowledge'
  | 'memory'
  | 'runtime.temperature'
  | 'runtime.max-output-tokens'
  | 'runtime.timeout';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type AgentMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  createdAt?: string;
  metadata?: JsonObject;
};

export type AgentContextItem = {
  id: string;
  content: string;
  source?: string;
  metadata?: JsonObject;
};

export type AgentTool = {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
};

export type AgentAttachment = {
  id: string;
  name: string;
  mediaType: string;
  data: Uint8Array;
};

export type AgentInput =
  | { modality: 'chat'; text: string; attachments?: AgentAttachment[] }
  | { modality: 'voice'; kind: 'audio'; data: Uint8Array; mediaType: string; final: boolean }
  | { modality: 'voice'; kind: 'transcript'; text: string; final: boolean };

export type AgentRuntimeParameters = {
  locale?: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  metadata?: JsonObject;
};

export type AgentExecutionRequest = {
  requestId: string;
  tenantId: string;
  userId: string | null;
  agent: { id: string; version: number };
  deployment: {
    id: string | null;
    modality: AgentModality;
    adapterKey: string;
    connectionId: string | null;
  };
  conversation: { id: string | null; sessionId: string | null };
  instructions: { system: string; templates: Record<string, string> };
  context: { knowledge: AgentContextItem[]; memory: AgentContextItem[] };
  messages: AgentMessage[];
  tools: AgentTool[];
  requiredCapabilities: AgentCapability[];
  runtime: AgentRuntimeParameters;
  input: AgentInput;
  metadata: JsonObject;
};

export function capabilitiesForRequest(request: AgentExecutionRequest): AgentCapability[] {
  if (request.deployment.modality !== request.input.modality) {
    throw new TypeError('Execution modality and input modality must match');
  }
  const required = new Set(request.requiredCapabilities);
  if (request.input.modality === 'chat') {
    required.add('text.input');
    required.add('text.output');
  } else {
    required.add('audio.output');
    if (request.input.kind === 'audio') required.add('audio.input');
    else {
      required.add('text.input');
      required.add('transcript.final');
    }
  }
  if (request.input.modality === 'chat' && request.input.attachments?.length) required.add('attachments');
  if (request.tools.length) required.add('tools');
  if (request.context.knowledge.length) required.add('knowledge');
  if (request.context.memory.length) required.add('memory');
  if (request.runtime.temperature !== undefined) required.add('runtime.temperature');
  if (request.runtime.maxOutputTokens !== undefined) required.add('runtime.max-output-tokens');
  if (request.runtime.timeoutMs !== undefined) required.add('runtime.timeout');
  return [...required];
}

export type AgentUsage = {
  inputTokens: number;
  outputTokens: number;
  audioInputSeconds?: number;
  audioOutputSeconds?: number;
};

export type AgentEvent =
  | { type: 'text.delta'; eventId: string; sessionId: string; sequence: number; at: string; text: string }
  | { type: 'transcript.partial' | 'transcript.final'; eventId: string; sessionId: string; sequence: number; at: string; speaker: 'user' | 'agent'; text: string }
  | { type: 'audio.chunk'; eventId: string; sessionId: string; sequence: number; at: string; mediaType: string; data: Uint8Array; final: boolean }
  | { type: 'tool.call'; eventId: string; sessionId: string; sequence: number; at: string; callId: string; name: string; input: JsonObject }
  | { type: 'tool.result'; eventId: string; sessionId: string; sequence: number; at: string; callId: string; output: string; isError: boolean }
  | { type: 'interrupted'; eventId: string; sessionId: string; sequence: number; at: string }
  | { type: 'usage'; eventId: string; sessionId: string; sequence: number; at: string; usage: AgentUsage }
  | { type: 'completed'; eventId: string; sessionId: string; sequence: number; at: string; reason: string }
  | { type: 'failed'; eventId: string; sessionId: string; sequence: number; at: string; code: string; retryable: boolean };

export type AgentExecutionResponse = {
  requestId: string;
  conversationId: string | null;
  sessionId: string | null;
  modality: AgentModality;
  text?: string;
  audio?: { mediaType: string; data: Uint8Array };
  finishReason: 'completed' | 'interrupted' | 'tool_call' | 'failed';
  usage: AgentUsage;
};

export type AgentTurn =
  | { kind: 'answer'; text: string }
  | { kind: 'refusal' }
  | { kind: 'tools'; calls: { id: string; name: string; input: Record<string, unknown> }[] };

export type AgentToolResult = { id: string; content: string; isError: boolean };

export type AgentChatSession = {
  modality: 'chat';
  next(final: boolean): Promise<AgentTurn>;
  results(outcomes: AgentToolResult[]): void;
  readonly usage: AgentUsage;
};

export type AgentVoiceSession = {
  modality: 'voice';
  events: AsyncIterable<AgentEvent>;
  send(input: Extract<AgentInput, { modality: 'voice' }>): Promise<void>;
  close(): Promise<void>;
};

export type AgentAdapterSession = AgentChatSession | AgentVoiceSession;

export class UnsupportedAgentCapabilityError extends Error {
  readonly adapterKey: string;
  readonly missing: AgentCapability[];

  constructor(adapterKey: string, missing: AgentCapability[]) {
    super(`Adapter "${adapterKey}" does not support: ${missing.join(', ')}`);
    this.name = 'UnsupportedAgentCapabilityError';
    this.adapterKey = adapterKey;
    this.missing = missing;
  }
}

export class AgentAdapterNotFoundError extends Error {
  readonly adapterKey: string;

  constructor(adapterKey: string) {
    super(`Agent adapter "${adapterKey}" is not registered`);
    this.name = 'AgentAdapterNotFoundError';
    this.adapterKey = adapterKey;
  }
}

export type AgentAdapter = {
  key: string;
  capabilities: readonly AgentCapability[];
  open(request: AgentExecutionRequest, signal?: AbortSignal): Promise<AgentAdapterSession>;
};

export class AgentAdapterRegistry {
  private readonly adapters = new Map<string, AgentAdapter>();

  register(adapter: AgentAdapter) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(adapter.key)) throw new TypeError('Invalid agent adapter key');
    if (this.adapters.has(adapter.key)) throw new TypeError(`Agent adapter "${adapter.key}" is already registered`);
    this.adapters.set(adapter.key, adapter);
  }

  resolve(key: string, required: readonly AgentCapability[] = []) {
    const adapter = this.adapters.get(key);
    if (!adapter) throw new AgentAdapterNotFoundError(key);
    const supported = new Set(adapter.capabilities);
    const missing = [...new Set(required)].filter((capability) => !supported.has(capability));
    if (missing.length) throw new UnsupportedAgentCapabilityError(key, missing);
    return adapter;
  }
}
