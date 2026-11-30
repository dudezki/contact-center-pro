// Vapi helpers (server/vapi.ts): how a linked assistant is summarised, how our voice profile becomes per-call
// overrides in each mode, and how Vapi's messages become transcript lines. No network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOverrides, summarize, transcriptLines, variables } from '../server/vapi.ts';

const assistant = {
  id: 'asst_1', name: 'Concierge',
  model: { provider: 'openai', model: 'gpt-4o', temperature: 0.3, toolIds: ['tool_1'], knowledgeBase: { id: 'kb' },
    messages: [{ role: 'system', content: 'You are the concierge.' }, { role: 'assistant', content: 'Example reply.' }] },
};
const compiled = { instructions: 'OUR FULL PROMPT', greeting: 'Hi from our profile.', maxCallSeconds: 300 };
const vars = variables({ workspace: 'Northstar', agent: 'Ava', direction: 'inbound', campaign: 'Spring', goal: 'Book a visit' });

test('vapi: assistants are summarised without their prompt', () => {
  assert.deepEqual(summarize({ ...assistant, firstMessage: 'Hello', voice: { provider: '11labs', voiceId: 'v1' }, updatedAt: '2026-11-01' }), {
    id: 'asst_1', name: 'Concierge', firstMessage: 'Hello', model: 'openai · gpt-4o', voice: '11labs · v1', updatedAt: '2026-11-01' });
  assert.equal(summarize({ id: 'bad id/../x' }), null);
});

test('vapi: overrides keep the tools, model and voice the tenant built', () => {
  // As built: only the variables.
  assert.deepEqual(buildOverrides('none', assistant, compiled, 'ADDENDUM', vars), { variableValues: vars });
  // Append: their prompt, then ours; their other messages, tools and model settings untouched.
  const appended = buildOverrides('append', assistant, compiled, 'ADDENDUM', vars) as { model: Record<string, unknown>; firstMessage: string; maxDurationSeconds: number };
  assert.equal(appended.model.provider, 'openai');
  assert.deepEqual(appended.model.toolIds, ['tool_1']);
  assert.deepEqual(appended.model.knowledgeBase, { id: 'kb' });
  assert.deepEqual(appended.model.messages, [{ role: 'system', content: 'You are the concierge.\n\nADDENDUM' }, { role: 'assistant', content: 'Example reply.' }]);
  assert.equal(appended.firstMessage, 'Hi from our profile.');
  assert.equal(appended.maxDurationSeconds, 300);
  // Replace: our compiled prompt instead of theirs.
  const replaced = buildOverrides('replace', assistant, compiled, 'ADDENDUM', vars) as { model: { messages: { content: string }[]; toolIds: string[] } };
  assert.equal(replaced.model.messages[0]!.content, 'OUR FULL PROMPT');
  assert.deepEqual(replaced.model.toolIds, ['tool_1']);
  // Without the live assistant (Vapi slow or down), or with no model on it, the call runs as built.
  assert.deepEqual(buildOverrides('append', undefined, compiled, 'ADDENDUM', vars), { variableValues: vars });
  assert.deepEqual(buildOverrides('replace', { id: 'x' }, compiled, 'ADDENDUM', vars), { variableValues: vars });
});

test('vapi: variables carry campaign context and no customer details', () => {
  assert.deepEqual(vars, { workspace_name: 'Northstar', agent_name: 'Ava', call_direction: 'inbound', campaign_name: 'Spring', campaign_goal: 'Book a visit' });
});

test('vapi: messages become caller and agent lines; system and tool messages are left out', () => {
  assert.deepEqual(transcriptLines({ messages: [
    { role: 'system', message: 'prompt' }, { role: 'bot', message: 'Hello, how can I help?' }, { role: 'user', message: '  I need my order. ' },
    { role: 'tool_calls', message: 'lookup' }, { role: 'assistant', content: 'Found it.' }, { role: 'user', message: '' },
  ] }), [{ speaker: 'agent', text: 'Hello, how can I help?' }, { speaker: 'caller', text: 'I need my order.' }, { speaker: 'agent', text: 'Found it.' }]);
  assert.deepEqual(transcriptLines({}), []);
});
