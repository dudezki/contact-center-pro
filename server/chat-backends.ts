// Which model runs an AI Layer agent's chat, and how a failed model hands over to the next one
// (docs/13-ai-layer.md, "Chat backends"; docs/14-model-providers.md).
//
// An agent's primary models are its own ordered model list, or the Command Center's provider when it has none.
// A workspace can also set its Ollama connection as the agent chat backend (Settings, Integrations):
// - default: Ollama answers first; the primary models are the fallback if it fails.
// - fallback: the primary models answer; Ollama runs only when every one of them has failed.
// A model "fails" when its first request does (down, rate limited, rejected key or model). Once a model has
// answered or called a tool the run stays on it, so no tool call or hand-off runs twice.
//
// Execution goes through the provider-neutral contract (server/agent-contract.ts): one registry with the
// language-model adapter (registry providers, server/llm.ts) and the Ollama adapter (server/ollama.ts).
import type { Activity } from './activity.ts';
import { AgentAdapterRegistry, capabilitiesForRequest, type AgentChatSession, type AgentExecutionRequest } from './agent-contract.ts';
import type { AgentChatRole, AssistantConfig } from './integrations.ts';
import { languageModelAdapter, ProviderError, startChat, type Chat, type Prompt, type ToolSpec, type Turn } from './llm.ts';
import { OLLAMA_ADAPTER, ollamaAdapter, ollamaChat } from './ollama.ts';

export type ChatBackend = { role: AgentChatRole; config: AssistantConfig };

// The models to try, in order. A primary entry that is the backend's own model is dropped, so it is not tried twice.
export function backendOrder(primary: AssistantConfig[], backend?: ChatBackend): AssistantConfig[] {
  if (!backend) return primary;
  const rest = primary.filter((item) => !(item.provider === backend.config.provider && item.model === backend.config.model));
  return backend.role === 'default' ? [backend.config, ...rest] : [...rest, backend.config];
}

// The contract adapter key that runs a config.
export const adapterKey = (config: AssistantConfig) => config.adapter === 'ollama' ? OLLAMA_ADAPTER : 'language-model';

// A Chat for the simulator (which streams the reply as it is written), on whichever adapter runs the config.
export function startBackendChat(config: AssistantConfig, prompt: Prompt, tools: ToolSpec[], turns: Turn[], activity?: Activity): Chat {
  return config.adapter === 'ollama' ? ollamaChat(config, prompt, tools, turns, activity) : startChat(config, prompt, tools, turns, activity);
}

// Opens a contract chat session for a hand-off. The registry holds both adapters for this config's connection; the
// request's deployment names which one runs it, and a capability it lacks fails here rather than at the provider.
export async function openAgentChat(config: AssistantConfig, request: AgentExecutionRequest): Promise<AgentChatSession> {
  const registry = new AgentAdapterRegistry();
  registry.register(languageModelAdapter(config));
  if (config.adapter === 'ollama') registry.register(ollamaAdapter(config));
  const adapter = registry.resolve(request.deployment.adapterKey, capabilitiesForRequest(request));
  const session = await adapter.open(request);
  if (session.modality !== 'chat') throw new TypeError('The selected adapter did not open a chat session');
  return session;
}

// Runs `attempt` on each config in order until one does not throw a ProviderError. The last model's error is
// thrown; any other error (a bug, a guardrail) is thrown at once and never moves the chat to another model.
export async function firstAvailable<T>(configs: AssistantConfig[], attempt: (config: AssistantConfig) => Promise<T>,
  skipped?: (config: AssistantConfig, error: ProviderError) => void): Promise<{ config: AssistantConfig; result: T }> {
  if (!configs.length) throw new ProviderError('unreachable');
  for (const [index, config] of configs.entries()) {
    try {
      return { config, result: await attempt(config) };
    } catch (error) {
      if (!(error instanceof ProviderError) || index === configs.length - 1) throw error;
      skipped?.(config, error);
    }
  }
  throw new ProviderError('unreachable');
}
