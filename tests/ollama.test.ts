// The Ollama agent chat backend (server/ollama.ts) and how a backend is chosen (server/chat-backends.ts): default
// vs fallback order, fallback only when the primary model fails, the native request Ollama gets, and the chat form
// of the compiled voice profile. Runs against a stand-in started here, never a real Ollama server.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { backendOrder, firstAvailable, startBackendChat, adapterKey, type ChatBackend } from '../server/chat-backends.ts';
import { contextWindow, listModels, ollamaMessage } from '../server/ollama.ts';
import { ProviderError } from '../server/llm.ts';
import { wireModel, type AssistantConfig } from '../server/integrations.ts';
import type { ProviderDefinition } from '../server/providers.ts';
import { compileProfile, defaultProfile } from '../server/voice-profile.ts';
import type { CampaignSetup } from '../server/campaigns.ts';
import { conversationContext } from '../server/agents.ts';

const compat: ProviderDefinition = { format: 'openai-chat', endpoint: 'tenant', baseUrl: null, path: '/v1/chat/completions', query: {},
  auth: { type: 'bearer' }, headers: {}, body: {}, modelInBody: true, keyRequired: false, models: null, suggestedModel: 'llama3.1', pdfInput: false, usage: {} };
const config = (provider: string, model: string, extra: Partial<AssistantConfig> = {}): AssistantConfig =>
  ({ provider, label: provider, model, source: 'workspace', definition: compat, ...extra });
const primaryA = config('openai', 'gpt-a');
const primaryB = config('google', 'gemini-b');
const ollama = config('ollama', 'llama3.1', { adapter: 'ollama', endpoint: 'http://127.0.0.1:1' });

test('chat backends: no backend keeps the agent\'s own models', () => {
  assert.deepEqual(backendOrder([primaryA, primaryB]), [primaryA, primaryB]);
});

test('chat backends: a default backend answers first, the agent\'s models become the fallback', () => {
  const backend: ChatBackend = { role: 'default', config: ollama };
  assert.deepEqual(backendOrder([primaryA, primaryB], backend), [ollama, primaryA, primaryB]);
  assert.equal(adapterKey(ollama), 'ollama');
  assert.equal(adapterKey(primaryA), 'language-model');
});

test('chat backends: a fallback backend runs after every one of the agent\'s models', () => {
  assert.deepEqual(backendOrder([primaryA, primaryB], { role: 'fallback', config: ollama }), [primaryA, primaryB, ollama]);
  // The same Ollama model already in the agent's list is not tried twice.
  const listed = config('ollama', 'llama3.1');
  assert.deepEqual(backendOrder([listed, primaryA], { role: 'fallback', config: ollama }), [primaryA, ollama]);
});

test('chat backends: the fallback runs only when the primary fails', async () => {
  const tried: string[] = [];
  const answer = (failing: Set<string>) => (item: AssistantConfig) => {
    tried.push(item.provider);
    if (failing.has(item.provider)) return Promise.reject(new ProviderError('unreachable'));
    return Promise.resolve(`answered by ${item.provider}`);
  };
  const order = backendOrder([primaryA], { role: 'fallback', config: ollama });

  const healthy = await firstAvailable(order, answer(new Set()));
  assert.equal(healthy.result, 'answered by openai');
  assert.deepEqual(tried, ['openai'], 'a working primary never reaches the fallback');

  tried.length = 0;
  const skipped: string[] = [];
  const failed = await firstAvailable(order, answer(new Set(['openai'])), (item, error) => skipped.push(`${item.provider}:${error.kind}`));
  assert.equal(failed.config, ollama);
  assert.equal(failed.result, 'answered by ollama');
  assert.deepEqual(tried, ['openai', 'ollama']);
  assert.deepEqual(skipped, ['openai:unreachable']);

  // A bug or guardrail is not a provider failure: it never moves the chat to another model.
  tried.length = 0;
  await assert.rejects(firstAvailable(order, (item) => { tried.push(item.provider); throw new TypeError('bug'); }), TypeError);
  assert.deepEqual(tried, ['openai']);

  // Every model failing reports the last one's problem.
  await assert.rejects(firstAvailable(order, answer(new Set(['openai', 'ollama']))), (error: unknown) => error instanceof ProviderError && error.kind === 'unreachable');
  await assert.rejects(firstAvailable([], answer(new Set())), ProviderError);
});

test('ollama: the context window fits the compiled prompt', () => {
  assert.equal(contextWindow(0), 8192);
  assert.equal(contextWindow(40_000), 16_384);
  assert.equal(contextWindow(80_000), 32_768);
  assert.equal(contextWindow(10_000_000), 32_768);
});

test('ollama: attachments become images or inline text; PDFs are named as unread', () => {
  const file = (name: string, type: string, text: string) => ({ id: name, name, type: type as 'text/plain', size: text.length, data: Buffer.from(text) });
  const message = ollamaMessage({ role: 'user', content: 'Look', files: [file('a.png', 'image/png', 'PNG'), file('b.pdf', 'application/pdf', '%PDF'), file('c.txt', 'text/plain', 'hello')] });
  assert.deepEqual(message.images, [Buffer.from('PNG').toString('base64')]);
  assert.match(message.content, /Contents of the attached file "c.txt":\nhello/);
  assert.match(message.content, /cannot read PDF attachments: b.pdf/);
  assert.deepEqual(ollamaMessage({ role: 'assistant', content: 'Hi' }), { role: 'assistant', content: 'Hi' });
});

// A stand-in that answers Ollama's /api/chat and OpenAI-format requests, recording each.
async function standIn(handle: (url: string, body: Record<string, any>, req: IncomingMessage, res: ServerResponse) => void) {
  const requests: { url: string; body: Record<string, any>; auth?: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    requests.push({ url: req.url!, body, auth: req.headers.authorization });
    handle(req.url!, body, req, res);
  }).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => new Promise((done) => server.close(done)) };
}
const json = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };

test('ollama: the native chat request, tool loop and token counts', async (t) => {
  const server = await standIn((_url, body, _req, res) => {
    const last = body.messages.at(-1);
    if (body.tools && last.role !== 'tool') return json(res, 200, { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'overview', arguments: { range: 'today' } } }] }, prompt_eval_count: 50, eval_count: 5 });
    json(res, 200, { message: { role: 'assistant', content: ` Done: ${last.role === 'tool' ? last.tool_name : 'no tools'}. ` }, prompt_eval_count: 70, eval_count: 7 });
  });
  t.after(server.close);
  const previous = process.env.OLLAMA_BASE_URL;
  process.env.OLLAMA_BASE_URL = server.url;
  t.after(() => { if (previous === undefined) delete process.env.OLLAMA_BASE_URL; else process.env.OLLAMA_BASE_URL = previous; });

  const chat = startBackendChat({ ...ollama, apiKey: 'secret-key' }, { stable: 'SYSTEM PROFILE', person: 'PERSON' },
    [{ name: 'overview', description: 'Today' }], [{ role: 'user', content: 'How are we doing?' }]);
  const first = await chat.next(false);
  assert.equal(first.kind, 'tools');
  assert.deepEqual(first.kind === 'tools' && first.calls.map((call) => [call.name, call.input]), [['overview', { range: 'today' }]]);
  chat.results(first.kind === 'tools' ? [{ id: first.calls[0]!.id, content: '{"open":3}', isError: false }] : []);
  const second = await chat.next(true);
  assert.deepEqual(second, { kind: 'answer', text: 'Done: overview.' });
  assert.deepEqual(chat.usage, { input: 120, output: 12 });

  const [opening, closing] = server.requests;
  assert.equal(opening!.url, '/api/chat');
  assert.equal(opening!.auth, 'Bearer secret-key');
  assert.equal(opening!.body.model, 'llama3.1');
  assert.equal(opening!.body.stream, false);
  assert.equal(opening!.body.options.num_ctx, 8192);
  assert.deepEqual(opening!.body.messages[0], { role: 'system', content: 'SYSTEM PROFILE\n\nPERSON' });
  assert.equal(opening!.body.tools.length, 1);
  assert.equal(closing!.body.tools, undefined, 'the last step offers no tools');
  assert.deepEqual(closing!.body.messages.at(-1), { role: 'tool', tool_name: 'overview', content: '{"open":3}' });
});

test('ollama: server errors become provider failures, and a failing primary falls back to Ollama', async (t) => {
  const server = await standIn((url, body, _req, res) => {
    if (url === '/v1/chat/completions') return json(res, 500, { error: { message: 'primary is down' } });
    if (body.model === 'missing-model') return json(res, 404, { error: 'model not found' });
    json(res, 200, { message: { role: 'assistant', content: 'Ollama answered.' } });
  });
  t.after(server.close);
  const previous = [process.env.OLLAMA_BASE_URL, process.env.ALLOW_PRIVATE_LLM_ENDPOINTS];
  process.env.OLLAMA_BASE_URL = server.url;
  process.env.ALLOW_PRIVATE_LLM_ENDPOINTS = '1';
  t.after(() => {
    for (const [name, value] of [['OLLAMA_BASE_URL', previous[0]], ['ALLOW_PRIVATE_LLM_ENDPOINTS', previous[1]]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const prompt = { stable: 'S', person: 'P' };
  const turns = [{ role: 'user' as const, content: 'Hi' }];
  await assert.rejects(startBackendChat({ ...ollama, model: 'missing-model' }, prompt, [], turns).next(true),
    (error: unknown) => error instanceof ProviderError && error.kind === 'model');

  // The primary: an OpenAI-format provider on the same stand-in, which fails with a 500.
  const primary = config('custom', 'primary-model', { endpoint: server.url });
  const order = backendOrder([primary], { role: 'fallback', config: ollama });
  const answered = await firstAvailable(order, async (item) => startBackendChat(item, prompt, [], turns).next(true));
  assert.equal(answered.config, ollama);
  assert.deepEqual(answered.result, { kind: 'answer', text: 'Ollama answered.' });
  assert.deepEqual(server.requests.slice(-2).map((request) => request.url), ['/v1/chat/completions', '/api/chat']);
});

test('voice profile: chat agents get the same compiled profile and campaign context as calls', () => {
  const profile = { ...defaultProfile('Gwen', 'the front desk'), inbound: { greeting: 'Hello, Gwen here.' } };
  const setup = { objective: 'Book a demo.', script: 'Ask about their current tools.', questions: ['How big is the team?'], objections: [], closing: '',
    industries: [], companySizes: [], regions: [], jobTitles: [], painPoints: '', valueProposition: '', disqualifiers: '', guardrails: 'Never quote discounts.', handoff: '',
    knowledge: { companyName: 'Acme', website: '', industry: '', description: '', hours: '9 to 5', contact: '', products: '', pricing: '', policies: '', rulesDo: '', faqs: [] },
    documentText: [{ name: 'Guide.pdf', content: 'Returns within 30 days.' }] } as unknown as CampaignSetup;
  const campaign = { name: 'Spring outreach', setup };
  const voice = compileProfile(profile, 'Shared instruction.', 'outbound', 'Northstar', campaign);
  const chat = compileProfile(profile, 'Shared instruction.', 'outbound', 'Northstar', campaign, 'chat');
  for (const text of ['Shared instruction.', 'Book a demo.', 'Ask about their current tools.', 'Business hours: 9 to 5', 'Returns within 30 days.', 'Never quote discounts.']) {
    assert.ok(voice.instructions.includes(text), `voice has ${text}`);
    assert.ok(chat.instructions.includes(text), `chat has ${text}`);
  }
  assert.equal(chat.greeting, voice.greeting);
  assert.match(chat.instructions, /working in a text chat/);
  assert.match(chat.instructions, /This conversation belongs to the campaign "Spring outreach"/);
  assert.doesNotMatch(chat.instructions, /voicemail|phone call/);
  assert.match(voice.instructions, /This call belongs to the campaign/);
});

test('hand-offs: the conversation so far is carried in, recent turns first cut to size', () => {
  const actor = { id: 'u1', name: 'Mia' } as never;
  assert.equal(conversationContext({ actor, conversation: [] }), '');
  const turns = Array.from({ length: 10 }, (_, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, content: `turn ${index}` }));
  turns[9] = { role: 'assistant', content: 'x'.repeat(2000) };
  const text = conversationContext({ actor, conversation: turns });
  assert.match(text, /^The conversation so far between Mia and the Command Center/);
  assert.doesNotMatch(text, /turn 1\n/, 'only the last eight turns');
  assert.match(text, /Mia: turn 2\nCommand Center: turn 3/);
  assert.match(text, /Command Center: x{1500}…$/);
});

test('Ollama Cloud gets cloud model names without the local ":cloud" tag; other servers get them as saved', () => {
  assert.equal(wireModel('ollama', 'https://ollama.com', 'glm-5.3-flash:cloud'), 'glm-5.3-flash');
  assert.equal(wireModel('ollama', 'https://ollama.com', 'gpt-oss:120b-cloud'), 'gpt-oss:120b');
  assert.equal(wireModel('ollama', 'https://api.ollama.com', 'qwen3-coder:480b-cloud'), 'qwen3-coder:480b');
  assert.equal(wireModel('ollama', 'https://ollama.com', 'gemma4:31b'), 'gemma4:31b');
  assert.equal(wireModel('ollama', 'http://127.0.0.1:11434', 'glm-5.3-flash:cloud'), 'glm-5.3-flash:cloud');
  assert.equal(wireModel('ollama', 'https://notollama.com', 'gpt-oss:120b-cloud'), 'gpt-oss:120b-cloud');
  assert.equal(wireModel('openai', 'https://ollama.com', 'gpt-oss:120b-cloud'), 'gpt-oss:120b-cloud');
});

test('find models: Ollama\'s own list, or an OpenAI-compatible gateway\'s /v1/models when /api/tags is missing', async (t) => {
  let gateway = false;
  const server = await standIn((url, _body, req, res) => {
    if (req.headers.authorization !== 'Bearer gw-key') return json(res, 401, { error: { message: 'missing key' } });
    if (url === '/api/tags') return gateway ? json(res, 404, { error: { message: 'Not found' } })
      : json(res, 200, { models: [{ name: 'qwen3:8b' }, { model: 'gemma4:31b-cloud' }] });
    if (url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'glm-5.3-flash' }, { id: 'gemma4:31b-cloud' }, { id: 'bad name!' }, { id: 'glm-5.3-flash' }] });
    json(res, 404, {});
  });
  const previous = process.env.OLLAMA_BASE_URL;
  process.env.OLLAMA_BASE_URL = server.url;
  t.after(async () => { if (previous === undefined) delete process.env.OLLAMA_BASE_URL; else process.env.OLLAMA_BASE_URL = previous; await server.close(); });
  const keyed = { ...ollama, apiKey: 'gw-key' };
  assert.deepEqual(await listModels(keyed), ['gemma4:31b-cloud', 'qwen3:8b']);
  gateway = true;
  assert.deepEqual(await listModels(keyed), ['gemma4:31b-cloud', 'glm-5.3-flash']);
  assert.deepEqual(server.requests.slice(-2).map((item) => item.url), ['/api/tags', '/v1/models']);
  await assert.rejects(listModels({ ...ollama, apiKey: 'wrong' }), (error: ProviderError) => error.kind === 'auth');
});
