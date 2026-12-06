// Vapi helpers (server/vapi.ts): how a linked assistant is summarised, how our voice profile becomes per-call
// overrides in each mode, and how Vapi's messages become transcript lines. No network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOverrides, summarize, transcriptLines } from '../server/vapi.ts';

const assistant = {
  id: 'asst_1', name: 'Concierge',
  model: { provider: 'openai', model: 'gpt-4o', temperature: 0.3, toolIds: ['tool_1'], knowledgeBase: { id: 'kb' },
    messages: [{ role: 'system', content: 'You are the concierge.' }, { role: 'assistant', content: 'Example reply.' }] },
};
const compiled = { instructions: 'OUR FULL PROMPT', greeting: 'Hi from our profile.', maxCallSeconds: 300 };

test('vapi: assistants are summarised without their prompt', () => {
  assert.deepEqual(summarize({ ...assistant, firstMessage: 'Provider greeting is unused.', voice: { provider: '11labs', voiceId: 'v1' }, updatedAt: '2026-11-01' }), {
    id: 'asst_1', name: 'Concierge', model: 'openai · gpt-4o', transcriber: null, voice: '11labs · v1', updatedAt: '2026-11-01' });
  assert.equal(summarize({ id: 'bad id/../x' }), null);
});

test('vapi: the shared assistant instruction replaces the provider prompt and keeps its model and tools', () => {
  const overrides = buildOverrides(assistant, compiled) as { model: Record<string, any>; firstMessage: string; maxDurationSeconds: number };
  assert.equal(overrides.model.provider, 'openai');
  assert.deepEqual(overrides.model.toolIds, ['tool_1']);
  assert.deepEqual(overrides.model.knowledgeBase, { id: 'kb' });
  assert.deepEqual(overrides.model.messages, [{ role: 'system', content: 'OUR FULL PROMPT' }, { role: 'assistant', content: 'Example reply.' }]);
  assert.equal(overrides.firstMessage, 'Hi from our profile.');
  assert.equal(overrides.maxDurationSeconds, 300);
  assert.equal(buildOverrides({ id: 'x' }, compiled), undefined, 'do not start a call without the assistant model needed to apply shared instructions');
});

test('vapi: messages become caller and agent lines; system and tool messages are left out', () => {
  assert.deepEqual(transcriptLines({ messages: [
    { role: 'system', message: 'prompt' }, { role: 'bot', message: 'Hello, how can I help?' }, { role: 'user', message: '  I need my order. ' },
    { role: 'tool_calls', message: 'lookup' }, { role: 'assistant', content: 'Found it.' }, { role: 'user', message: '' },
  ] }), [{ speaker: 'agent', text: 'Hello, how can I help?' }, { speaker: 'caller', text: 'I need my order.' }, { speaker: 'agent', text: 'Found it.' }]);
  assert.deepEqual(transcriptLines({}), []);
});
