import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AgentAdapterNotFoundError,
  AgentAdapterRegistry,
  UnsupportedAgentCapabilityError,
  capabilitiesForRequest,
  type AgentExecutionRequest,
  type AgentAdapter,
} from '../server/agent-contract.ts';

const adapter: AgentAdapter = {
  key: 'test-chat',
  capabilities: ['text.input', 'text.output', 'tools'],
  async open() {
    return {
      events: (async function* () {})(),
      async send() {},
      async close() {},
    };
  },
};

test('adapter registry resolves an adapter that supports all requested capabilities', () => {
  const registry = new AgentAdapterRegistry();
  registry.register(adapter);

  assert.equal(registry.resolve('test-chat', ['text.input', 'tools']), adapter);
});

test('adapter registry explicitly rejects unsupported capabilities', () => {
  const registry = new AgentAdapterRegistry();
  registry.register(adapter);

  assert.throws(
    () => registry.resolve('test-chat', ['text.input', 'audio.output', 'memory']),
    (error: unknown) => error instanceof UnsupportedAgentCapabilityError
      && error.adapterKey === 'test-chat'
      && error.missing.join(',') === 'audio.output,memory',
  );
});

test('adapter registry rejects unknown and duplicate adapter keys', () => {
  const registry = new AgentAdapterRegistry();
  assert.throws(() => registry.resolve('missing'), AgentAdapterNotFoundError);

  registry.register(adapter);
  assert.throws(() => registry.register(adapter), /already registered/);
});

test('execution requirements include modality, tools, memory, attachments, and normalized runtime parameters', () => {
  const request: AgentExecutionRequest = {
    requestId: 'request-1',
    tenantId: 'tenant-1',
    userId: 'user-1',
    agent: { id: 'agent-1', version: 3 },
    deployment: { id: null, modality: 'chat', adapterKey: 'test-chat', connectionId: null },
    conversation: { id: null, sessionId: 'session-1' },
    instructions: { system: 'You are helpful.', templates: {} },
    context: { knowledge: [], memory: [{ id: 'memory-1', content: 'Shared context' }] },
    messages: [],
    tools: [{ name: 'lookup', description: 'Read authorized data' }],
    requiredCapabilities: ['streaming'],
    runtime: { temperature: 0.2, maxOutputTokens: 100 },
    input: { modality: 'chat', text: 'Help me.', attachments: [{ id: 'file-1', name: 'brief.txt', mediaType: 'text/plain', data: new Uint8Array() }] },
    metadata: {},
  };

  assert.deepEqual(new Set(capabilitiesForRequest(request)), new Set([
    'text.input',
    'text.output',
    'tools',
    'attachments',
    'memory',
    'runtime.temperature',
    'runtime.max-output-tokens',
    'streaming',
  ]));
});

test('execution requirements reject a deployment/input modality mismatch', () => {
  const request: AgentExecutionRequest = {
    requestId: 'request-2',
    tenantId: 'tenant-1',
    userId: null,
    agent: { id: 'agent-1', version: 1 },
    deployment: { id: 'deployment-1', modality: 'voice', adapterKey: 'voice-adapter', connectionId: null },
    conversation: { id: null, sessionId: 'session-1' },
    instructions: { system: '', templates: {} },
    context: { knowledge: [], memory: [] },
    messages: [],
    tools: [],
    requiredCapabilities: [],
    runtime: {},
    input: { modality: 'chat', text: 'Not a voice input.' },
    metadata: {},
  };

  assert.throws(() => capabilitiesForRequest(request), /modality must match/);
});
