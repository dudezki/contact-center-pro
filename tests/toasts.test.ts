// Pure rules behind the floating toasts and the type-to-confirm dialog (web/toast-queue.ts, web/confirm-match.ts).
// Run with: node --test tests/toasts.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addToast, expired, pauseToast, removeToast, resumeToast, timeLeft, toastRules, type Toast } from '../web/toast-queue.ts';
import { canConfirm, lastDigits, phraseMatches } from '../web/confirm-match.ts';

function fill(count: number, start = 0): Toast[] {
  let list: Toast[] = [];
  for (let i = 0; i < count; i++) list = addToast(list, 'success', `Saved ${i}.`, start + i * 2000, i + 1).list;
  return list;
}

test('a toast starts running with the duration of its kind', () => {
  const { list, added } = addToast([], 'success', 'Saved.', 1000, 1);
  assert.equal(list.length, 1);
  assert.equal(added?.duration, toastRules.durations.success);
  assert.equal(added?.runningSince, 1000);
  assert.equal(addToast([], 'error', 'No.', 0, 2).added?.duration, 7000);
  assert.ok(toastRules.durations.error > toastRules.durations.success);
});

test('newest goes to the end and at most four stay, oldest leaving first', () => {
  const list = fill(6);
  assert.equal(list.length, toastRules.max);
  assert.deepEqual(list.map((item) => item.text), ['Saved 2.', 'Saved 3.', 'Saved 4.', 'Saved 5.']);
});

test('the same kind and text within a second is one toast', () => {
  const first = addToast([], 'success', 'Campaign archived.', 0, 1);
  const again = addToast(first.list, 'success', '  Campaign archived. ', 900, 2);
  assert.equal(again.added, null);
  assert.equal(again.list.length, 1);
  // After the window, or as a different kind, it shows again.
  assert.equal(addToast(first.list, 'success', 'Campaign archived.', 1000, 3).list.length, 2);
  assert.equal(addToast(first.list, 'error', 'Campaign archived.', 100, 4).list.length, 2);
});

test('empty text adds nothing', () => {
  assert.equal(addToast([], 'info', '   ', 0, 1).added, null);
});

test('time left counts down while running and holds while paused', () => {
  const toast = addToast([], 'success', 'Saved.', 0, 1).added!;
  assert.equal(timeLeft(toast, 1500), 2500);
  const paused = pauseToast(toast, 1500);
  assert.equal(paused.runningSince, null);
  assert.equal(timeLeft(paused, 60_000), 2500);
  assert.equal(pauseToast(paused, 70_000), paused, 'pausing twice changes nothing');
  const resumed = resumeToast(paused, 60_000);
  assert.equal(timeLeft(resumed, 61_000), 1500);
  assert.equal(resumeToast(resumed, 62_000), resumed, 'resuming twice changes nothing');
  assert.equal(timeLeft(resumed, 99_000), 0);
});

test('expired lists only running toasts whose time is up', () => {
  let list = addToast([], 'success', 'One.', 0, 1).list;
  list = addToast(list, 'error', 'Two.', 0, 2).list;
  assert.deepEqual(expired(list, 3999), []);
  assert.deepEqual(expired(list, 4000), [1]);
  assert.deepEqual(expired(list, 7000), [1, 2]);
  const held = list.map((item) => item.id === 1 ? pauseToast(item, 1000) : item);
  assert.deepEqual(expired(held, 8000), [2]);
  assert.deepEqual(removeToast(list, 1).map((item) => item.id), [2]);
});

test('type to confirm: ids match case, names do not, spaces around never count', () => {
  const slug = { phrase: 'rcbc-credit-card-collections', matchCase: true };
  assert.equal(phraseMatches('rcbc-credit-card-collections', slug), true);
  assert.equal(phraseMatches('  rcbc-credit-card-collections \n', slug), true);
  assert.equal(phraseMatches('RCBC-credit-card-collections', slug), false);
  assert.equal(phraseMatches('rcbc-credit-card', slug), false);
  assert.equal(phraseMatches('rcbc credit-card-collections', slug), false);
  const name = { phrase: 'OpenAI', matchCase: false };
  assert.equal(phraseMatches('openai', name), true);
  assert.equal(phraseMatches(' OPENAI ', name), true);
  assert.equal(phraseMatches('open ai', name), false);
});

test('a plain confirm needs nothing typed; a sensitive one needs the phrase', () => {
  assert.equal(canConfirm('', null), true);
  assert.equal(canConfirm('', undefined), true);
  assert.equal(canConfirm('', { phrase: 'INC-12', matchCase: true }), false);
  assert.equal(canConfirm('INC-12', { phrase: 'INC-12', matchCase: true }), true);
});

test('a phone number is confirmed by its last four digits', () => {
  assert.equal(lastDigits('+14155550142'), '0142');
  assert.equal(lastDigits('+1 (415) 555-0142'), '0142');
  assert.equal(lastDigits('+44 20 7946 0958', 6), '460958');
});
