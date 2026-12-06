// Chat and voice as one conversation (server/voice-profile.ts): merging typed turns with call lines, and a call that
// continues an earlier conversation. Run with: node --test tests/conversation.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileProfile, continueConversation, defaultProfile, mergeTurns } from '../server/voice-profile.ts';

test('neighbouring lines from one side join, blanks drop, and the latest turns are kept', () => {
  assert.deepEqual(mergeTurns([
    { role: 'assistant', content: 'Hi, this is Leo.' },
    { role: 'user', content: 'Hello.' }, { role: 'user', content: '  ' }, { role: 'user', content: 'I have a question.' },
    { role: 'assistant', content: 'Sure.' },
  ]), [
    { role: 'assistant', content: 'Hi, this is Leo.' },
    { role: 'user', content: 'Hello. I have a question.' },
    { role: 'assistant', content: 'Sure.' },
  ]);
  const many = Array.from({ length: 50 }, (_, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const, content: String(index) }));
  const kept = mergeTurns(many);
  assert.equal(kept.length, 40);
  assert.equal(kept.at(-1)!.content, '49');
  assert.equal(mergeTurns([{ role: 'user', content: 'x'.repeat(1500) }, { role: 'user', content: 'y'.repeat(1500) }])[0]!.content.length, 2000);
});

test('a call that continues a conversation carries it and does not start over', () => {
  const compiled = compileProfile(defaultProfile('Leo'), 'Qualify leads.', 'inbound', 'Northstar');
  assert.equal(continueConversation(compiled, []), compiled);
  const continued = continueConversation(compiled, [{ role: 'user', content: 'I typed my order number: 42.' }, { role: 'assistant', content: 'Thanks, found it.' }]);
  assert.ok(continued.instructions.startsWith(compiled.instructions));
  assert.match(continued.instructions, /Them: I typed my order number: 42\.\nYou: Thanks, found it\./);
  assert.match(continued.instructions, /do not introduce yourself again/);
  assert.equal(continued.greeting, "It's Leo again. Let's pick up where we left off.");
  const long = continueConversation(compiled, [{ role: 'user', content: 'a'.repeat(2000) }, { role: 'assistant', content: 'b'.repeat(2000) },
    { role: 'user', content: 'c'.repeat(2000) }, { role: 'assistant', content: 'd'.repeat(2000) }, { role: 'user', content: 'end' }]);
  assert.ok(long.instructions.length < compiled.instructions.length + 8300);
  assert.match(long.instructions, /end$/);
});
