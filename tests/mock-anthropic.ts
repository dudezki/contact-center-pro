// A stand-in for the Claude Messages API, used by scripts/check-local.sh. It never calls the real API.
// First request of a chat: ask for every tool it was offered. Next request: answer with what the tools returned.
// GET /log returns the requests it received, so tests can check which tools each role was offered.
import { createServer } from 'node:http';

type Block = { type: string; name?: string; content?: string; tool_use_id?: string };
const log: unknown[] = [];
const port = Number(process.env.MOCK_ANTHROPIC_PORT ?? 4181);

createServer(async (req, res) => {
  const send = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET' && req.url === '/log') return send(200, log);
  if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) return send(404, { type: 'error', error: { type: 'not_found_error', message: 'not found' } });
  if (req.headers['x-api-key'] !== 'test-key' && req.headers.authorization !== 'Bearer test-key') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  log.push(body);
  const last = body.messages.at(-1);
  const results: Block[] = Array.isArray(last.content) ? last.content.filter((block: Block) => block.type === 'tool_result') : [];
  const tools: { name: string }[] = body.tools ?? [];
  const message = (content: unknown[], stop: string) => send(200, {
    id: 'msg_mock_' + log.length, type: 'message', role: 'assistant', model: body.model, content,
    stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
  });
  if (!results.length && tools.length && body.tool_choice?.type !== 'none') {
    return message([{ type: 'thinking', thinking: '', signature: 'mock' },
      ...tools.map((tool, index) => ({ type: 'tool_use', id: `toolu_${log.length}_${index}`, name: tool.name, input: {} }))], 'tool_use');
  }
  return message([{ type: 'text', text: `**Checked ${results.length} sources.**\n\n- ${tools.map((tool) => tool.name).join('\n- ')}` }], 'end_turn');
}).listen(port, '127.0.0.1');
