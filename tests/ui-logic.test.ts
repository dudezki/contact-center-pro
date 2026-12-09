// Pure UI logic behind the campaign header, the Team tab, chat threads and the shared composer
// (web/staffing.ts, web/chat-groups.ts, web/typing.ts). Run with: node --test tests/ui-logic.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stackOverflow, staffCrew, staffLine, coveredBy, staffingChanged, type StaffTeam } from '../web/staffing.ts';
import { canSendText, clock, dayLabel, groupMessages, receipt } from '../web/chat-groups.ts';
import { shortWorked, templateCode, weekdayLabel } from '../web/schedule-code.ts';
import { shouldSignal, shouldSignalStop, typersWhoLeft, typingLabel, TYPING_EVERY_MS, TYPING_MS } from '../web/typing.ts';

test('stack shows at most three and counts the rest as +N', () => {
  const names = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(stackOverflow(names), { visible: ['a', 'b', 'c'], more: 2 });
  assert.deepEqual(stackOverflow(names.slice(0, 3)), { visible: ['a', 'b', 'c'], more: 0 });
  assert.deepEqual(stackOverflow(names.slice(0, 1)), { visible: ['a'], more: 0 });
  assert.deepEqual(stackOverflow([]), { visible: [], more: 0 });
  assert.deepEqual(stackOverflow(names, 4), { visible: ['a', 'b', 'c', 'd'], more: 1 });
  assert.deepEqual(stackOverflow(names, 0), { visible: [], more: 5 });
});

const billing: StaffTeam = { id: 't1', name: 'Billing desk', people: [{ id: 'leo', name: 'leo.tan' }, { id: 'ana', name: 'ana.cruz' }] };
const renewals: StaffTeam = { id: 't2', name: 'Renewals squad', people: [{ id: 'ns', name: 'ns-agent' }, { id: 'maya', name: 'maya.reyes' }] };
const names: Record<string, string> = { leo: 'leo.tan', ana: 'ana.cruz', maya: 'maya.reyes', ns: 'ns-agent' };
const nameOf = (id: string) => names[id] ?? 'Former member';

test('staffing count counts each person once across teams and agents', () => {
  // Frame 3: Billing desk plus ana, leo (both already in it) and maya: three people.
  const crew = staffCrew([billing], ['ana', 'leo', 'maya'], nameOf);
  assert.equal(crew.length, 3);
  assert.deepEqual(crew.map((person) => person.id).sort(), ['ana', 'leo', 'maya']);
  assert.equal(staffLine([billing], ['ana', 'leo', 'maya'], nameOf), 'Billing desk + maya.reyes');
  // Overlapping teams.
  const overlap: StaffTeam = { id: 't3', name: 'Night', people: [{ id: 'leo', name: 'leo.tan' }, { id: 'maya', name: 'maya.reyes' }] };
  assert.equal(staffCrew([billing, overlap], [], nameOf).length, 3);
  assert.equal(staffCrew([billing, renewals], ['maya'], nameOf).length, 4);
  assert.equal(staffCrew([], [], nameOf).length, 0);
  assert.equal(staffCrew([], ['gone'], nameOf)[0]!.name, 'Former member');
});

test('an agent is covered by the first selected team that has them', () => {
  const overlap: StaffTeam = { id: 't3', name: 'Night', people: [{ id: 'leo', name: 'leo.tan' }] };
  const map = coveredBy([billing, overlap]);
  assert.equal(map.get('leo'), 'Billing desk');
  assert.equal(map.get('ana'), 'Billing desk');
  assert.equal(map.has('maya'), false);
});

test('staffing changes ignore order', () => {
  const saved = { managerId: 'm', teamIds: ['t1', 't2'], agentIds: ['a'] };
  assert.equal(staffingChanged({ managerId: 'm', teamIds: ['t2', 't1'], agentIds: ['a'] }, saved), false);
  assert.equal(staffingChanged({ managerId: 'x', teamIds: ['t1', 't2'], agentIds: ['a'] }, saved), true);
  assert.equal(staffingChanged({ managerId: 'm', teamIds: ['t1'], agentIds: ['a'] }, saved), true);
  assert.equal(staffingChanged({ managerId: 'm', teamIds: ['t1', 't2'], agentIds: ['a', 'b'] }, saved), true);
});

const at = (iso: string) => new Date(iso).toISOString();
const message = (id: string, senderId: string, time: string) => ({ id, senderId, createdAt: at(time) });

test('messages from one sender within five minutes form one group', () => {
  const now = new Date('2026-12-03T12:00:00');
  const items = groupMessages([
    message('1', 'me', '2026-12-03T10:15:00'),
    message('2', 'me', '2026-12-03T10:19:59'),
    message('3', 'me', '2026-12-03T10:25:00'), // more than five minutes after the previous one
    message('4', 'them', '2026-12-03T10:25:30'),
    message('5', 'me', '2026-12-03T10:26:00'),
  ], now);
  assert.deepEqual(items.map((item) => item.kind === 'day' ? 'day:' + item.label : item.messages.map((m) => m.id).join(',')),
    ['day:Today', '1,2', '3', '4', '5']);
});

test('a group boundary is exactly five minutes inclusive', () => {
  const now = new Date('2026-12-03T12:00:00');
  const items = groupMessages([message('1', 'a', '2026-12-03T10:00:00'), message('2', 'a', '2026-12-03T10:05:00')], now);
  assert.equal(items.filter((item) => item.kind === 'group').length, 1);
});

test('a new day starts a new group behind a divider', () => {
  const now = new Date('2026-12-03T12:00:00');
  const items = groupMessages([message('1', 'a', '2026-12-01T23:58:00'), message('2', 'a', '2026-12-02T00:01:00'), message('3', 'a', '2026-12-03T09:00:00')], now);
  assert.deepEqual(items.map((item) => item.kind === 'day' ? item.label : 'g'), ['Tue, Dec 1', 'g', 'Yesterday', 'g', 'Today', 'g']);
  assert.equal(dayLabel('2025-07-04T10:00:00', now), 'Fri, Jul 4, 2025');
});

test('receipts say Delivered until read, then Seen', () => {
  assert.equal(receipt(undefined), null);
  assert.equal(receipt({ readAt: null }), 'Delivered');
  assert.equal(receipt({ readAt: '2026-12-03T10:15:00Z' }), 'Seen');
});

test('send is enabled only with non-whitespace text and not disabled', () => {
  assert.equal(canSendText(''), false);
  assert.equal(canSendText('   \n\t '), false);
  assert.equal(canSendText('hi'), true);
  assert.equal(canSendText('  hi  '), true);
  assert.equal(canSendText('hi', true), false);
});

test('queue clock formats waits', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(42), '0:42');
  assert.equal(clock(605), '10:05');
  assert.equal(clock(3723), '1:02:03');
  assert.equal(clock(-5), '0:00');
});

test('typing label names one or two people, then says several', () => {
  assert.equal(typingLabel([]), '');
  assert.equal(typingLabel(['  ']), '');
  assert.equal(typingLabel(['Ana Cruz']), 'Ana Cruz is typing…');
  assert.equal(typingLabel(['Ana Cruz', 'Ana Cruz']), 'Ana Cruz is typing…');
  assert.equal(typingLabel(['Ana Cruz', 'Leo Tan']), 'Ana Cruz and Leo Tan are typing…');
  assert.equal(typingLabel(['Ana Cruz', 'Leo Tan', 'Maya Reyes']), 'Several people are typing…');
});

test('typing signals are throttled while typing, and "stopped" is sent only while it may still show', () => {
  assert.ok(TYPING_EVERY_MS < TYPING_MS, 'a repeated signal arrives before the last one expires');
  assert.equal(shouldSignal(undefined, 1000), true);
  assert.equal(shouldSignal(1000, 1000 + TYPING_EVERY_MS - 1), false);
  assert.equal(shouldSignal(1000, 1000 + TYPING_EVERY_MS), true);
  assert.equal(shouldSignalStop(undefined, 1000), false, 'nothing was sent, nothing to stop');
  assert.equal(shouldSignalStop(1000, 1000 + TYPING_MS - 1), true);
  assert.equal(shouldSignalStop(1000, 1000 + TYPING_MS), false, 'already expired on the other side');
});

test('typing clears for people who left', () => {
  const typers = { 'ana-cruz': { id: 'a', until: 9 }, 'leo-tan': { id: 'l', until: 9 } };
  assert.deepEqual(typersWhoLeft(typers, ['a', 'l', 'x']), []);
  assert.deepEqual(typersWhoLeft(typers, ['a']), ['leo-tan']);
  assert.deepEqual(typersWhoLeft(typers, []).sort(), ['ana-cruz', 'leo-tan']);
  assert.deepEqual(typersWhoLeft({}, []), []);
});

test('the template code preview matches the database format', () => {
  assert.equal(templateCode({ seq: 1, dept: 'hr', starts: '08:00', ends: '17:00', variant: 0 }), '001-HR080017000-00');
  assert.equal(templateCode({ seq: 12, dept: 'OPS', starts: '22:00', ends: '07:00', variant: 3 }), '012-OPS220007001-03');
  // Before the template is saved its sequence is not known yet.
  assert.equal(templateCode({ dept: 'HR', starts: '09:00', ends: '18:00', variant: 1 }), '###-HR090018000-01');
});

test('work days read as a range when they run on, a list otherwise', () => {
  assert.equal(weekdayLabel([5, 1, 2, 3, 4]), 'Mon–Fri');
  assert.equal(weekdayLabel([1, 3, 5]), 'Mon, Wed, Fri');
  assert.equal(weekdayLabel([6, 7]), 'Sat, Sun');
});

test('the My time chip shows minutes under an hour, then whole hours', () => {
  assert.deepEqual([0, 2, 59, 60, 134].map(shortWorked), ['0m', '2m', '59m', '1h', '2h']);
});
