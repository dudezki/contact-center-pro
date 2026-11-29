// A stand-in for the Claude Messages API (and Apollo, below), used by scripts/check-local.sh. It never calls the real APIs.
// First request of a chat: ask for every tool it was offered. Next request: answer with what the tools returned.
// POST /v1/chat/completions does the same in the OpenAI-compatible format used for OpenAI, Google AI and Ollama;
// it accepts the key test-key or no key at all (as a keyless Ollama server would).
// GET /log returns the requests it received, so tests can check which tools each role was offered.
import { createServer } from 'node:http';

// The AI Layer's hand-off tool takes input: the mock hands every task to the first agent it is offered.
type Schema = { properties?: Record<string, { enum?: string[] }> };
const mockInput = (schema?: Schema) => schema?.properties?.agent?.enum
  ? { agent: schema.properties.agent.enum[0], task: 'Mock task: summarize what you can see.' } : {};
type Block = { type: string; name?: string; content?: string; tool_use_id?: string };
const log: unknown[] = [];
const apolloLog: unknown[] = [];
const ablyLog: unknown[] = [];
const port = Number(process.env.MOCK_ANTHROPIC_PORT ?? 4181);

createServer(async (req, res) => {
  const send = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET' && req.url === '/log') return send(200, log);
  if (req.method === 'POST' && req.url === '/v1/chat/completions') return completions(req, send);
  if (req.method === 'GET' && req.url === '/apollo-log') return send(200, apolloLog);
  if (req.method === 'GET' && req.url === '/ably-log') return send(200, ablyLog);
  // A stand-in for Ably's REST API: batch publish and token revocation, with the check's key.
  if (req.method === 'POST' && (req.url === '/ably/messages' || req.url?.startsWith('/ably/keys/'))) {
    if (req.headers.authorization !== 'Basic ' + Buffer.from('appid.keyid:check-secret').toString('base64')) return send(401, { error: { code: 40100 } });
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    ablyLog.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    return send(201, req.url === '/ably/messages' ? { successCount: 1, failureCount: 0, results: [] } : {});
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
  const message = (content: unknown[], stop: string) => send(200, {
    id: 'msg_mock_' + log.length, type: 'message', role: 'assistant', model: body.model, content,
    stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 10 },
  });
  if (!results.length && tools.length && body.tool_choice?.type !== 'none') {
    return message([{ type: 'thinking', thinking: '', signature: 'mock' },
      ...tools.map((tool, index) => ({ type: 'tool_use', id: `toolu_${log.length}_${index}`, name: tool.name, input: mockInput(tool.input_schema) }))], 'tool_use');
  }
  return message([{ type: 'text', text: `**Checked ${results.length} sources.**\n\n- ${tools.map((tool) => tool.name).join('\n- ')}` }], 'end_turn');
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
