// The attendance rules (server/attendance-rules.ts, docs/28-attendance-payroll.md): pure arithmetic, no database.
// Times are built in UTC here; the server turns the workspace's local times into instants before calling these.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amounts, defaultRules, evaluateDay, openPeriods, periodFor, sumDays, type DayInput, type Rules } from '../server/attendance-rules.ts';

const at = (value: string) => Date.parse(value + ':00Z');
const span = (from: string, to: string) => ({ start: at(from), end: at(to) });
// Night windows 22:00–06:00 around the days used below.
const nights = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09'].map((day) => {
  const next = new Date(day + 'T00:00:00Z'); next.setUTCDate(next.getUTCDate() + 1);
  return span(`${day}T22:00`, `${next.toISOString().slice(0, 10)}T06:00`);
});
const day = (input: Partial<DayInput>): DayInput => ({
  date: '2026-12-08', shifts: [{ ...span('2026-12-08T09:00', '2026-12-08T18:00'), breakMinutes: 60 }], leave: null,
  work: [], breaks: [], nights, overtime: null, now: at('2026-12-10T00:00'), ...input
});
const rules = (change: Partial<Rules> = {}): Rules => ({ ...defaultRules, ...change });

test('a full day on time: eight regular hours, nothing else', () => {
  const result = evaluateDay(day({ work: [span('2026-12-08T09:00', '2026-12-08T18:00')], breaks: [span('2026-12-08T12:00', '2026-12-08T13:00')] }), rules());
  assert.equal(result.status, 'present');
  assert.equal(result.scheduledMinutes, 480);
  assert.equal(result.regularMinutes, 480);
  assert.equal(result.workedMinutes, 480);
  assert.deepEqual([result.lateMinutes, result.undertimeMinutes, result.overbreakMinutes, result.otMinutes, result.ndMinutes], [0, 0, 0, 0, 0]);
});

test('grace: within it is on time, one minute past it counts in full', () => {
  const within = evaluateDay(day({ work: [span('2026-12-08T09:05', '2026-12-08T18:00')] }), rules({ graceMinutes: 5 }));
  assert.equal(within.lateMinutes, 0);
  const past = evaluateDay(day({ work: [span('2026-12-08T09:06', '2026-12-08T18:00')] }), rules({ graceMinutes: 5 }));
  assert.equal(past.lateMinutes, 6);
  const strict = evaluateDay(day({ work: [span('2026-12-08T09:01', '2026-12-08T18:00')] }), rules({ graceMinutes: 0 }));
  assert.equal(strict.lateMinutes, 1);
});

test('undertime and overbreak', () => {
  const result = evaluateDay(day({ work: [span('2026-12-08T09:00', '2026-12-08T17:30')], breaks: [span('2026-12-08T12:00', '2026-12-08T13:20')] }), rules());
  assert.equal(result.undertimeMinutes, 30);
  assert.equal(result.overbreakMinutes, 20);
  assert.equal(result.breakMinutes, 80);
  assert.equal(result.regularMinutes, 430);
});

test('overtime waits for approval, then counts up to what was approved', () => {
  const input = day({ work: [span('2026-12-08T09:00', '2026-12-08T20:00')], breaks: [span('2026-12-08T12:00', '2026-12-08T13:00')] });
  const pending = evaluateDay(input, rules());
  assert.equal(pending.otWorkedMinutes, 120);
  assert.equal(pending.otMinutes, 0);
  assert.equal(pending.otPendingMinutes, 120);
  const approved = evaluateDay({ ...input, overtime: 90 }, rules());
  assert.equal(approved.otMinutes, 90);
  assert.equal(approved.otPendingMinutes, 0);
  const rejected = evaluateDay({ ...input, overtime: 'rejected' }, rules());
  assert.deepEqual([rejected.otMinutes, rejected.otPendingMinutes], [0, 0]);
  const automatic = evaluateDay(input, rules({ otRequiresApproval: false }));
  assert.deepEqual([automatic.otMinutes, automatic.otPendingMinutes], [120, 0]);
});

test('an overnight shift across midnight: night hours split from regular ones', () => {
  // 22:00 to 07:00 with an hour's break at 02:00; the night window is 22:00–06:00.
  const night = day({
    shifts: [{ ...span('2026-12-08T22:00', '2026-12-09T07:00'), breakMinutes: 60 }],
    work: [span('2026-12-08T21:58', '2026-12-09T07:00')], breaks: [span('2026-12-09T02:00', '2026-12-09T03:00')]
  });
  const result = evaluateDay(night, rules({ otRequiresApproval: false }));
  assert.equal(result.lateMinutes, 0);
  assert.equal(result.regularMinutes, 480);
  // 22:00–06:00 is 8 hours, minus the hour's break inside it.
  assert.equal(result.ndMinutes, 420);
  // The two minutes before 22:00 are under the overtime minimum, so they are not overtime at all.
  assert.equal(result.otWorkedMinutes, 0);
  assert.equal(result.ndOtMinutes, 0);
  // With no minimum they count, outside the night window.
  const strict = evaluateDay(night, rules({ otRequiresApproval: false, otMinimumMinutes: 0 }));
  assert.deepEqual([strict.otWorkedMinutes, strict.otMinutes, strict.ndOtMinutes], [2, 2, 0]);
});

test('overtime under the minimum is neither paid nor sent for approval', () => {
  const input = day({
    shifts: [{ ...span('2026-12-08T09:00', '2026-12-08T18:00'), breakMinutes: 60 }],
    work: [span('2026-12-08T08:40', '2026-12-08T18:00')]
  });
  const short = evaluateDay(input, rules());
  assert.deepEqual([short.otWorkedMinutes, short.otPendingMinutes, short.regularMinutes], [0, 0, 480]);
  const longer = evaluateDay({ ...input, work: [span('2026-12-08T08:40', '2026-12-08T18:30')] }, rules());
  // 20 minutes early plus 30 late reach the 30-minute minimum together.
  assert.deepEqual([longer.otWorkedMinutes, longer.otPendingMinutes], [50, 50]);
});

test('night overtime follows the overtime share', () => {
  const input = day({
    shifts: [{ ...span('2026-12-08T14:00', '2026-12-08T22:00'), breakMinutes: 0 }],
    work: [span('2026-12-08T14:00', '2026-12-09T00:00')]
  });
  const all = evaluateDay({ ...input, overtime: 120 }, rules());
  assert.deepEqual([all.otMinutes, all.ndOtMinutes, all.ndMinutes], [120, 120, 0]);
  const half = evaluateDay({ ...input, overtime: 60 }, rules());
  assert.deepEqual([half.otMinutes, half.ndOtMinutes], [60, 60]);
  const none = evaluateDay(input, rules());
  assert.equal(none.ndOtMinutes, 0);
});

test('rest day work, absence, leave and an upcoming shift', () => {
  const rest = evaluateDay(day({ shifts: [], work: [span('2026-12-08T10:00', '2026-12-08T14:00')], overtime: 240 }), rules());
  assert.equal(rest.status, 'rest_day_work');
  assert.equal(rest.restDay, true);
  assert.equal(rest.otMinutes, 240);
  assert.equal(evaluateDay(day({ shifts: [] }), rules()).status, 'rest');
  assert.equal(evaluateDay(day({}), rules()).status, 'absent');
  assert.equal(evaluateDay(day({ now: at('2026-12-08T08:00') }), rules()).status, 'upcoming');
  assert.equal(evaluateDay(day({ now: at('2026-12-08T10:00') }), rules()).status, 'not_in');
  const leave = evaluateDay(day({ leave: { minutes: 480, paid: true } }), rules());
  assert.equal(leave.status, 'leave');
  assert.deepEqual([leave.leaveMinutes, leave.leavePaid, leave.scheduledMinutes], [480, true, 0]);
});

test('a running shift counts up to now and is not undertime', () => {
  const result = evaluateDay(day({ work: [{ ...span('2026-12-08T09:00', '2026-12-08T11:00'), open: true }], now: at('2026-12-08T11:00') }), rules());
  assert.equal(result.status, 'on_clock');
  assert.equal(result.workedMinutes, 120);
  assert.equal(result.undertimeMinutes, 0);
  assert.equal(result.lastOut, null);
});

test('pay amounts: overtime, rest-day and night premiums, rounded to cents', () => {
  const totals = sumDays([
    evaluateDay(day({ work: [span('2026-12-08T09:00', '2026-12-08T18:00')], breaks: [span('2026-12-08T12:00', '2026-12-08T13:00')] }), rules()),
    evaluateDay(day({ date: '2026-12-09', shifts: [{ ...span('2026-12-09T14:00', '2026-12-09T22:00'), breakMinutes: 0 }],
      work: [span('2026-12-09T14:00', '2026-12-10T00:00')], overtime: 120 }), rules()),
    evaluateDay(day({ date: '2026-12-07', shifts: [], work: [span('2026-12-07T10:00', '2026-12-07T12:00')], overtime: 120 }), rules()),
    evaluateDay(day({ date: '2026-12-06', leave: { minutes: 480, paid: true } }), rules())
  ]);
  assert.equal(totals.regularMinutes, 960);
  assert.equal(totals.otMinutes, 120);
  assert.equal(totals.restDayMinutes, 120);
  assert.equal(totals.ndOtMinutes, 120);
  assert.equal(totals.paidLeaveMinutes, 480);
  const pay = amounts(totals, 100, rules());
  assert.equal(pay.regular, 1600);
  assert.equal(pay.overtime, 250);
  assert.equal(pay.restDay, 260);
  // 2 night overtime hours × 100 × 1.25 × 0.10
  assert.equal(pay.nightDifferential, 25);
  assert.equal(pay.paidLeave, 800);
  assert.equal(pay.total, 2935);
  assert.equal(amounts(totals, 100, rules({ ndOnOt: false })).nightDifferential, 20);
  assert.equal(amounts({ ...totals, regularMinutes: 1, otMinutes: 0, restDayMinutes: 0, ndOtMinutes: 0, paidLeaveMinutes: 0 }, 33.33, rules()).regular, 0.56);
});

test('pay periods by frequency', () => {
  assert.deepEqual(periodFor('2026-02-20', 'semi_monthly', '2026-01-05'), { starts: '2026-02-16', ends: '2026-02-28' });
  assert.deepEqual(periodFor('2028-02-20', 'semi_monthly', '2026-01-05'), { starts: '2028-02-16', ends: '2028-02-29' });
  assert.deepEqual(periodFor('2026-12-15', 'semi_monthly', '2026-01-05'), { starts: '2026-12-01', ends: '2026-12-15' });
  assert.deepEqual(periodFor('2026-12-08', 'monthly', '2026-01-05'), { starts: '2026-12-01', ends: '2026-12-31' });
  assert.deepEqual(periodFor('2026-12-08', 'weekly', '2026-01-05'), { starts: '2026-12-07', ends: '2026-12-13' });
  assert.deepEqual(periodFor('2026-12-08', 'biweekly', '2026-01-05'), { starts: '2026-12-07', ends: '2026-12-20' });
  // An anchor after the date still finds the right fortnight.
  assert.deepEqual(periodFor('2026-01-01', 'biweekly', '2026-01-05'), { starts: '2025-12-22', ends: '2026-01-04' });
});

test('open periods follow the last locked one, even after a frequency change', () => {
  assert.deepEqual(openPeriods('2026-11-30', '2026-12-20', 'semi_monthly', '2026-01-05'),
    [{ starts: '2026-12-01', ends: '2026-12-15' }, { starts: '2026-12-16', ends: '2026-12-31' }]);
  assert.deepEqual(openPeriods('2026-12-15', '2026-12-20', 'weekly', '2026-01-05'),
    [{ starts: '2026-12-16', ends: '2026-12-20' }]);
  assert.deepEqual(openPeriods(null, '2026-12-08', 'semi_monthly', '2026-01-05'), [{ starts: '2026-12-01', ends: '2026-12-15' }]);
});

test('a template block brings its own grace period and absent-after time', () => {
  const shift = { ...span('2026-12-08T09:00', '2026-12-08T18:00'), breakMinutes: 60, graceMinutes: 10, absentAfterMinutes: 240 };
  // Within the template's 10 minutes: not late, even though the workspace allows 5.
  const ontime = evaluateDay(day({ shifts: [shift], work: [span('2026-12-08T09:08', '2026-12-08T18:00')] }), rules({ graceMinutes: 5 }));
  assert.equal(ontime.lateMinutes, 0);
  const late = evaluateDay(day({ shifts: [shift], work: [span('2026-12-08T09:11', '2026-12-08T18:00')] }), rules({ graceMinutes: 5 }));
  assert.equal(late.lateMinutes, 11);
  // No clock-in: upcoming, then not in, late once past the grace period, absent four hours after the start.
  const at9 = (time: string) => evaluateDay(day({ shifts: [shift], now: at(`2026-12-08T${time}`) }), rules());
  assert.equal(at9('08:30').status, 'upcoming');
  assert.deepEqual([at9('09:05').status, at9('09:05').overdue], ['not_in', false]);
  assert.deepEqual([at9('09:10').status, at9('09:10').overdue], ['not_in', true]);
  assert.equal(at9('12:59').status, 'not_in');
  assert.deepEqual([at9('13:00').status, at9('13:00').overdue], ['absent', false]);
});

test('without a template policy the day is absent only once the shift has ended', () => {
  const shift = { ...span('2026-12-08T09:00', '2026-12-08T18:00'), breakMinutes: 60 };
  assert.equal(evaluateDay(day({ shifts: [shift], now: at('2026-12-08T17:59') }), rules()).status, 'not_in');
  assert.equal(evaluateDay(day({ shifts: [shift], now: at('2026-12-08T18:00') }), rules()).status, 'absent');
});
