// A stand-in for the Claude Messages API (and Apollo, below), used by scripts/check-local.sh. It never calls the real APIs.
// First request of a chat: ask for every tool it was offered. Next request: answer with what the tools returned.
// POST /v1/chat/completions does the same in the OpenAI-compatible format used for OpenAI, Google AI and Ollama;
// it accepts the key test-key or no key at all (as a keyless Ollama server would).
// GET /api/tags lists Ollama models for Settings, Integrations.
// POST /api/chat is Ollama's native chat API (server/ollama.ts, the assistants' agent chat backend), with the same
// keys; the model 'missing-model' answers 404 and 'failing-model' 500, so checks can make a backend fail.
// GET /log returns the requests it received, so tests can check which tools each role was offered.
import { createServer } from 'node:http';

// The assistants' hand-off tool takes input: the mock hands every task to the first agent it is offered.
type Schema = { properties?: Record<string, { enum?: string[] }> };
const mockInput = (schema?: Schema) => schema?.properties?.agent?.enum
  ? { agent: schema.properties.agent.enum[0], task: 'Mock task: summarize what you can see.' } : {};
type Block = { type: string; name?: string; content?: string; tool_use_id?: string };
const log: unknown[] = [];
const apolloLog: unknown[] = [];
const ablyLog: unknown[] = [];
// Emails the app sent through the Resend stand-in (server/email.ts), newest last: checks read the links from here.
const emailLog: { to: string[]; subject: string; text: string }[] = [];
const vapiLog: unknown[] = [];
// Vapi phone-number writes and LiveKit server API calls made by the Vapi bridge (server/vapi-bridge.ts).
const bridgeLog: { url: string; body: Record<string, unknown> }[] = [];
let failNextDial = false;
const port = Number(process.env.MOCK_ANTHROPIC_PORT ?? 4181);
// Optional pause between streamed events, for screenshots of an answer in progress.
const pause = Number(process.env.MOCK_STREAM_DELAY_MS ?? 0);

createServer(async (req, res) => {
  const send = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET' && req.url === '/log') return send(200, log);
  if (req.method === 'POST' && req.url === '/v1/chat/completions') return completions(req, send);
  if (req.method === 'POST' && req.url === '/api/chat') return ollamaChat(req, send);
  // Ollama's model list (server/ollama.ts, listModels): a few pulled models, one of them twice, as tags can be.
  if (req.method === 'GET' && req.url === '/api/tags') {
    log.push({ format: 'ollama-tags', keyed: Boolean(req.headers.authorization) });
    return send(200, { models: [{ name: 'qwen3:8b' }, { name: 'llama3.2:latest' }, { model: 'gpt-oss:120b-cloud' }, { name: 'qwen3:8b' }, { name: 'bad name!' }] });
  }
  // OpenAI's transcription endpoint, for Command Center dictation (server/dictation.ts): logs the model and file type.
  if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const form = Buffer.concat(chunks).toString('latin1');
    const auth = req.headers.authorization ?? '';
    log.push({ format: 'transcription', model: /name="model"\r\n\r\n([^\r]*)/.exec(form)?.[1], file: /filename="([^"]+)"/.exec(form)?.[1], keyed: Boolean(auth) });
    if (auth !== 'Bearer test-key') return send(401, { error: { message: 'bad key' } });
    return send(200, { text: ' Show me the queue. ' });
  }
  if (req.method === 'GET' && req.url === '/apollo-log') return send(200, apolloLog);
  if (req.method === 'GET' && req.url === '/ably-log') return send(200, ablyLog);
  if (req.method === 'GET' && req.url === '/email-log') return send(200, emailLog);
  // A stand-in for Resend's send endpoint, with the check's key.
  if (req.method === 'POST' && req.url === '/emails') {
    if (req.headers.authorization !== 'Bearer test-key') return send(401, { name: 'validation_error' });
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (!body.from || !Array.isArray(body.to) || !body.subject || !body.text || !body.html) return send(422, { name: 'validation_error' });
    emailLog.push({ to: body.to, subject: body.subject, text: body.text });
    return send(200, { id: `email-${emailLog.length}` });
  }
  // A stand-in for Ably's REST API: batch publish and token revocation, with the check's key.
  if (req.method === 'POST' && (req.url === '/ably/messages' || req.url?.startsWith('/ably/keys/'))) {
    if (req.headers.authorization !== 'Basic ' + Buffer.from('appid.keyid:check-secret').toString('base64')) return send(401, { error: { code: 40100 } });
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    ablyLog.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    return send(201, req.url === '/ably/messages' ? { successCount: 1, failureCount: 0, results: [] } : {});
  }
  // A stand-in for Vapi's API (server/vapi.ts, the Vapi telephony adapter): one number, one assistant with a prompt and a
  // tool, and call creation. Only the check's key works. GET /vapi-log returns the calls it was asked to place.
  if (req.url?.startsWith('/vapi/')) {
    if (req.method === 'POST' && req.url === '/vapi/call/web') {
      const parts = req.headers.authorization?.replace(/^Bearer /, '').split('.') ?? [];
      if (parts.length !== 3) return send(401, { message: 'Missing web JWT' });
      const { token } = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString());
      if (token?.tag !== 'public' || !token.restrictions.allowedOrigins.includes(req.headers.origin)) return send(403, {});
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (!token.restrictions.allowedAssistantIds.includes(body.assistantId) || !body.assistantOverrides?.model) return send(400, {});
      return send(201, { webCallUrl: 'https://vapi.daily.co/check-web-call' });
    }
    if (req.headers.authorization !== 'Bearer vapi-check-key-0123456789') return send(401, { message: 'Invalid Key.' });
    const assistant = { id: 'asst_check_1', orgId: '00000000-0000-4000-8000-000000000001', name: 'Check concierge', firstMessage: 'Hi, this is Check.', updatedAt: '2026-11-01T00:00:00Z',
      model: { provider: 'openai', model: 'gpt-4o', temperature: 0.3, toolIds: ['tool_lookup_order'], messages: [{ role: 'system', content: 'You are Check, the concierge built in Vapi.' }] },
      voice: { provider: '11labs', voiceId: 'check-voice' } };
    if (req.method === 'GET' && req.url.startsWith('/vapi/phone-number')) return send(200, [{ id: 'pn_check_1', number: '+15550100777', name: 'Check line', provider: 'vapi' }]);
    if (req.method === 'GET' && req.url.startsWith('/vapi/assistant?')) return send(200, [assistant, { id: 'asst_check_2', name: 'Second', model: { provider: 'openai', model: 'gpt-4o-mini' } }]);
    if (req.method === 'GET' && req.url === '/vapi/assistant/asst_check_1') return send(200, assistant);
    if (req.method === 'GET' && req.url.startsWith('/vapi/assistant/')) return send(404, { message: 'Not found' });
    // "Create in Vapi": the new assistant is logged with the bridge's writes, so the check can read what was sent.
    if (req.method === 'POST' && req.url === '/vapi/assistant') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      bridgeLog.push({ url: req.url, body });
      return send(201, { ...body, id: 'asst_created_' + bridgeLog.length, updatedAt: '2026-12-01T00:00:00Z' });
    }
    // The bridge's SIP address: created with no assistant, removed on teardown.
    if (req.method === 'POST' && req.url === '/vapi/phone-number') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      bridgeLog.push({ url: req.url, body });
      return send(201, { id: 'pn_bridge_' + bridgeLog.length, provider: 'vapi', sipUri: body.sipUri, name: body.name });
    }
    if (req.method === 'DELETE' && req.url.startsWith('/vapi/phone-number/')) { bridgeLog.push({ url: req.url, body: {} }); return send(200, {}); }
    if (req.method === 'POST' && req.url === '/vapi/call') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      vapiLog.push(JSON.parse(Buffer.concat(chunks).toString()));
      return send(201, { id: 'call_check_out_' + vapiLog.length, status: 'queued', type: 'outboundPhoneCall' });
    }
    return send(404, { message: 'Not found' });
  }
  if (req.method === 'GET' && req.url === '/vapi-log') return send(200, vapiLog);
  if (req.method === 'GET' && req.url === '/bridge-log') return send(200, bridgeLog);
  if (req.method === 'POST' && req.url === '/livekit-fail-next-dial') { failNextDial = true; return send(200, {}); }
  // A stand-in for the LiveKit server API (Twirp, JSON), as LIVEKIT_API_BASE_URL: the SIP and room calls the bridge makes.
  if (req.method === 'POST' && req.url?.startsWith('/twirp/livekit.')) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    bridgeLog.push({ url: req.url, body });
    if (!String(req.headers.authorization ?? '').startsWith('Bearer ')) return send(401, { code: 'unauthenticated', msg: 'no token' });
    if (req.url === '/twirp/livekit.SIP/CreateSIPOutboundTrunk') return send(200, { sipTrunkId: 'ST_check_vapi', name: body.trunk?.name, address: body.trunk?.address });
    if (req.url === '/twirp/livekit.SIP/CreateSIPParticipant') {
      if (failNextDial) { failNextDial = false; return send(408, { code: 'deadline_exceeded', msg: 'timeout' }); }
      return send(200, { participantId: 'PA_check', participantIdentity: body.participantIdentity, roomName: body.roomName, sipCallId: 'SCL_check' });
    }
    return send(200, {});
  }
  // A stand-in for Apollo's People bulk match, for live-mode enrichment. Any person with a company matches.
  if (req.method === 'POST' && req.url?.startsWith('/api/v1/people/bulk_match')) {
    if (req.headers['x-api-key'] !== 'apollo-test-key') return send(401, { error: 'Invalid access credentials.' });
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    apolloLog.push(body);
    return send(200, { matches: body.details.map((person: { name: string; organization_name?: string }) => person.organization_name ? {
      title: 'Vice president, operations', linkedin_url: 'http://www.linkedin.com/in/' + person.name.toLowerCase().replace(/\W+/g, '-'),
      city: 'Austin', state: 'Texas', country: 'United States', email: 'email_not_unlocked@domain.com',
      organization: { name: person.organization_name, industry: 'logistics and supply chain', estimated_num_employees: 340, website_url: 'http://www.example-org.com' }
    } : null) });
  }
  if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) return send(404, { type: 'error', error: { type: 'not_found_error', message: 'not found' } });
  if (req.headers['x-api-key'] !== 'test-key' && req.headers.authorization !== 'Bearer test-key') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  log.push(body);
  const last = body.messages.at(-1);
  const results: Block[] = Array.isArray(last.content) ? last.content.filter((block: Block) => block.type === 'tool_result') : [];
  const tools: { name: string; input_schema?: Schema }[] = body.tools ?? [];
  const message = (content: Record<string, unknown>[], stop: string) => {
    const value = { id: 'msg_mock_' + log.length, type: 'message', role: 'assistant', model: body.model, content,
      stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 10 } };
    if (!body.stream) return send(200, value);
    // The same message as server-sent events, the way the Messages API streams it.
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const queue: string[] = [];
    const event = (type: string, data: Record<string, unknown>) => queue.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message: { ...value, content: [], stop_reason: null } });
    content.forEach((block, index) => {
      if (block.type === 'thinking') {
        event('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } });
        if (block.thinking) event('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: block.thinking } });
        event('content_block_delta', { index, delta: { type: 'signature_delta', signature: block.signature } });
      } else if (block.type === 'text') {
        event('content_block_start', { index, content_block: { type: 'text', text: '' } });
        for (const part of String(block.text).match(/[\s\S]{1,12}/g) ?? []) event('content_block_delta', { index, delta: { type: 'text_delta', text: part } });
      } else {
        event('content_block_start', { index, content_block: { ...block, input: {} } });
        event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) } });
      }
      event('content_block_stop', { index });
    });
    event('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } });
    event('message_stop', {});
    void (async () => {
      for (const chunk of queue) { res.write(chunk); if (pause) await new Promise((done) => setTimeout(done, pause)); }
      res.end();
    })();
  };
  // Attachments: the stand-in says which images and documents the question carried.
  const question = body.messages.find((item: { role: string; content: unknown }) => item.role === 'user' && Array.isArray(item.content) && item.content.some((block: Block) => block.type === 'image' || block.type === 'document'));
  const seen = question ? question.content.filter((block: Block & { title?: string }) => block.type === 'image' || block.type === 'document')
    .map((block: Block & { title?: string }) => block.type === 'image' ? 'an image' : `document ${block.title}`) : [];
  if (!results.length && tools.length && body.tool_choice?.type !== 'none') {
    return message([{ type: 'thinking', thinking: 'The person wants a briefing, so I will read each source first.', signature: 'mock' },
      ...tools.map((tool, index) => ({ type: 'tool_use', id: `toolu_${log.length}_${index}`, name: tool.name, input: mockInput(tool.input_schema) }))], 'tool_use');
  }
  return message([{ type: 'text', text: `**Checked ${results.length} sources.**${seen.length ? `\n\nAttachments: ${seen.join(', ')}.` : ''}\n\n- ${tools.map((tool) => tool.name).join('\n- ')}` }], 'end_turn');
}).listen(port, '127.0.0.1');

type Send = (status: number, value: unknown) => void;
async function completions(req: import('node:http').IncomingMessage, send: Send) {
  const auth = req.headers.authorization;
  if (auth && auth !== 'Bearer test-key') return send(401, { error: { message: 'Incorrect API key', type: 'invalid_request_error' } });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  log.push({ ...body, format: 'openai', keyed: Boolean(auth) });
  if (body.model === 'missing-model') return send(404, { error: { message: 'model not found' } });
  const messages: { role: string }[] = body.messages;
  let results = 0;
  for (let index = messages.length - 1; index >= 0 && messages[index].role === 'tool'; index--) results++;
  const tools: { function: { name: string; parameters?: Schema } }[] = body.tools ?? [];
  const reply = (message: unknown, finish: string) => send(200, { id: 'chatcmpl_' + log.length, object: 'chat.completion', model: body.model,
    choices: [{ index: 0, message, finish_reason: finish }] });
  if (!results && tools.length && body.tool_choice !== 'none') {
    return reply({ role: 'assistant', content: null, extra_content: { signature: 'mock' },
      tool_calls: tools.map((tool, index) => ({ id: `call_${log.length}_${index}`, type: 'function', function: { name: tool.function.name, arguments: JSON.stringify(mockInput(tool.function.parameters)) } })) }, 'tool_calls');
  }
  return reply({ role: 'assistant', content: tools.length ? `**Checked ${results} sources.**\n\n- ${tools.map((tool) => tool.function.name).join('\n- ')}` : 'OK' }, 'stop');
}

// Ollama's native chat API: tool calls carry arguments as objects and often no id, results come back as
// role 'tool' messages with the tool's name, and token counts are prompt_eval_count and eval_count.
async function ollamaChat(req: import('node:http').IncomingMessage, send: Send) {
  const auth = req.headers.authorization;
  if (auth && auth !== 'Bearer test-key') return send(401, { error: 'unauthorized' });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  log.push({ ...body, format: 'ollama', keyed: Boolean(auth) });
  if (body.model === 'missing-model') return send(404, { error: `model "${body.model}" not found, try pulling it first` });
  if (body.model === 'failing-model') return send(500, { error: 'llama runner process has terminated' });
  if (body.stream !== false || !Array.isArray(body.messages) || !body.options?.num_ctx) return send(400, { error: 'unexpected request' });
  const messages: { role: string }[] = body.messages;
  let results = 0;
  for (let index = messages.length - 1; index >= 0 && messages[index].role === 'tool'; index--) results++;
  const tools: { function: { name: string; parameters?: Schema } }[] = body.tools ?? [];
  const reply = (message: Record<string, unknown>) => send(200, { model: body.model, created_at: new Date().toISOString(), message: { role: 'assistant', ...message },
    done: true, done_reason: 'stop', prompt_eval_count: 900, eval_count: 12 });
  if (!results && tools.length) {
    return reply({ content: '', tool_calls: tools.map((tool) => ({ function: { name: tool.function.name, arguments: mockInput(tool.function.parameters) } })) });
  }
  return reply({ content: `Ollama ${body.model} here.${tools.length ? ` Checked ${results} sources.` : ''}` });
}
