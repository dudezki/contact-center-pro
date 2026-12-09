// The attendance rules (docs/28-attendance-payroll.md): one person's day from their schedule and their clocked time,
// and pay periods. Pure: no database, no clock, no time zones. The caller turns the workspace's local wall times into
// instants in SQL (AT TIME ZONE), so shifts and night windows arrive here as millisecond spans and daylight-saving
// changes are already accounted for. Everything is counted in whole minutes.

export type Span = { start: number; end: number };
export type Rules = {
  graceMinutes: number; nightRate: number; otRate: number; restDayRate: number;
  ndOnOt: boolean; otRequiresApproval: boolean;
  // Work outside the schedule shorter than this in a day is not overtime (early clock-ins, a few minutes past the
  // end): it is neither paid nor sent for approval.
  otMinimumMinutes: number;
};
export const defaultRules: Rules = { graceMinutes: 5, nightRate: 0.1, otRate: 0.25, restDayRate: 0.3, ndOnOt: true, otRequiresApproval: true, otMinimumMinutes: 30 };

export type DayInput = {
  date: string;
  // Scheduled work blocks (shift and training) and the unpaid break minutes they include. A block from a schedule
  // template carries that template's policy: its grace period, and how long after the start a day with no clock-in
  // counts as absent. Without them the workspace's grace period applies and the day is absent once the shift ends.
  shifts: (Span & { breakMinutes: number; graceMinutes?: number | null; absentAfterMinutes?: number | null })[];
  // Approved leave that day, in minutes, and whether it is paid. Leave replaces the schedule.
  leave: { minutes: number; paid: boolean } | null;
  // Clocked work and breaks. An open entry ends at `now` and marks the day as still running.
  work: (Span & { open?: boolean })[];
  breaks: Span[];
  // Night windows that overlap the day.
  nights: Span[];
  // Overtime decision for the date: minutes approved, 'rejected', or null when nobody decided yet.
  overtime: number | 'rejected' | null;
  now: number;
};
export type DayStatus = 'leave' | 'rest' | 'upcoming' | 'not_in' | 'absent' | 'on_clock' | 'present' | 'rest_day_work';
export type DayResult = {
  date: string; status: DayStatus; restDay: boolean; open: boolean;
  // No clock-in yet and the grace period has passed: the day is late now (status not_in until it turns absent).
  overdue: boolean;
  firstIn: number | null; lastOut: number | null;
  scheduledMinutes: number; workedMinutes: number; breakMinutes: number; regularMinutes: number;
  lateMinutes: number; undertimeMinutes: number; overbreakMinutes: number;
  // Work outside the schedule (or on a rest day): what was worked, what counts, and what still waits for approval.
  otWorkedMinutes: number; otMinutes: number; otPendingMinutes: number;
  ndMinutes: number; ndOtMinutes: number;
  leaveMinutes: number; leavePaid: boolean;
};

const minute = 60_000;
const minutes = (ms: number) => Math.floor(ms / minute + 1e-9);

// Sorted, merged spans with nothing empty.
export function normalize(spans: Span[]): Span[] {
  const sorted = spans.filter((span) => span.end > span.start).map((span) => ({ start: span.start, end: span.end })).sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const span of sorted) {
    const last = out.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else out.push(span);
  }
  return out;
}
export const length = (spans: Span[]) => normalize(spans).reduce((sum, span) => sum + span.end - span.start, 0);
export function intersect(a: Span[], b: Span[]): Span[] {
  const out: Span[] = [];
  for (const x of normalize(a)) for (const y of normalize(b)) {
    const start = Math.max(x.start, y.start), end = Math.min(x.end, y.end);
    if (end > start) out.push({ start, end });
  }
  return normalize(out);
}
export function subtract(a: Span[], b: Span[]): Span[] {
  let out = normalize(a);
  for (const cut of normalize(b)) {
    out = out.flatMap((span) => {
      if (cut.end <= span.start || cut.start >= span.end) return [span];
      return [{ start: span.start, end: cut.start }, { start: cut.end, end: span.end }].filter((part) => part.end > part.start);
    });
  }
  return out;
}

export function evaluateDay(input: DayInput, rules: Rules): DayResult {
  const work = input.work.map((span) => ({ start: span.start, end: Math.min(span.end, Math.max(span.start, input.now)) }));
  const open = input.work.some((span) => span.open);
  const breaks = intersect(input.breaks.map((span) => ({ start: span.start, end: Math.min(span.end, input.now) })), work);
  const net = subtract(work, breaks);
  const onLeave = !!input.leave;
  const shifts = onLeave ? [] : normalize(input.shifts);
  const restDay = !onLeave && !shifts.length;
  const scheduled = Math.max(0, minutes(length(shifts)) - (onLeave ? 0 : input.shifts.reduce((sum, shift) => sum + shift.breakMinutes, 0)));
  const allowedBreak = input.shifts.reduce((sum, shift) => sum + shift.breakMinutes, 0);

  const inside = intersect(net, shifts);
  const outside = subtract(net, shifts);
  const regular = Math.min(minutes(length(inside)), scheduled);
  const outsideMinutes = minutes(length(outside));
  const otWorked = outsideMinutes >= rules.otMinimumMinutes ? outsideMinutes : 0;
  let otCounted = otWorked;
  if (rules.otRequiresApproval) otCounted = typeof input.overtime === 'number' ? Math.min(input.overtime, otWorked) : 0;
  const otPending = rules.otRequiresApproval && input.overtime === null ? otWorked : 0;

  const ndInside = minutes(length(intersect(inside, input.nights)));
  const ndOutside = minutes(length(intersect(outside, input.nights)));
  // Night minutes on overtime count in the same share as the overtime itself.
  const ndOt = otWorked ? Math.floor(ndOutside * otCounted / otWorked) : 0;

  const firstIn = work.length ? Math.min(...work.map((span) => span.start)) : null;
  const lastOut = work.length && !open ? Math.max(...work.map((span) => span.end)) : null;
  const shiftStart = shifts[0]?.start;
  const shiftEnd = shifts.at(-1)?.end;
  // The policy of the day's first block (the one lateness is measured from).
  const first = onLeave ? undefined : [...input.shifts].sort((a, b) => a.start - b.start)[0];
  const grace = first?.graceMinutes ?? rules.graceMinutes;
  const absentAt = shiftStart === undefined ? undefined
    : first?.absentAfterMinutes ? Math.min(shiftEnd!, shiftStart + first.absentAfterMinutes * minute) : shiftEnd;
  const late = firstIn !== null && shiftStart !== undefined ? minutes(Math.max(0, firstIn - shiftStart)) : 0;
  const undertime = lastOut !== null && shiftEnd !== undefined ? minutes(Math.max(0, shiftEnd - lastOut)) : 0;
  const breakMinutes = minutes(length(breaks));

  let status: DayStatus;
  if (onLeave) status = 'leave';
  else if (!work.length) status = restDay ? 'rest' : input.now < shiftStart! ? 'upcoming' : input.now < absentAt! ? 'not_in' : 'absent';
  else if (open) status = 'on_clock';
  else status = restDay ? 'rest_day_work' : 'present';

  return {
    date: input.date, status, restDay, open, firstIn, lastOut,
    overdue: status === 'not_in' && input.now >= shiftStart! + grace * minute,
    scheduledMinutes: scheduled, workedMinutes: minutes(length(net)), breakMinutes, regularMinutes: regular,
    lateMinutes: late > grace ? late : 0,
    undertimeMinutes: undertime,
    overbreakMinutes: Math.max(0, breakMinutes - allowedBreak),
    otWorkedMinutes: otWorked, otMinutes: otCounted, otPendingMinutes: otPending,
    ndMinutes: Math.min(ndInside, regular), ndOtMinutes: ndOt,
    leaveMinutes: input.leave?.minutes ?? 0, leavePaid: input.leave?.paid ?? false
  };
}

// A period's buckets, summed from its days. Rest-day overtime is kept apart because its rate differs.
export type Totals = {
  days: number; absentDays: number; lateDays: number;
  scheduledMinutes: number; workedMinutes: number; regularMinutes: number;
  lateMinutes: number; undertimeMinutes: number; overbreakMinutes: number;
  otMinutes: number; restDayMinutes: number; otPendingMinutes: number;
  ndMinutes: number; ndOtMinutes: number; ndRestDayMinutes: number;
  paidLeaveMinutes: number; unpaidLeaveMinutes: number;
};
export function sumDays(days: DayResult[]): Totals {
  const totals: Totals = { days: 0, absentDays: 0, lateDays: 0, scheduledMinutes: 0, workedMinutes: 0, regularMinutes: 0, lateMinutes: 0,
    undertimeMinutes: 0, overbreakMinutes: 0, otMinutes: 0, restDayMinutes: 0, otPendingMinutes: 0, ndMinutes: 0, ndOtMinutes: 0,
    ndRestDayMinutes: 0, paidLeaveMinutes: 0, unpaidLeaveMinutes: 0 };
  for (const day of days) {
    if (day.workedMinutes) totals.days++;
    if (day.status === 'absent') totals.absentDays++;
    if (day.lateMinutes) totals.lateDays++;
    totals.scheduledMinutes += day.scheduledMinutes;
    totals.workedMinutes += day.workedMinutes;
    totals.regularMinutes += day.regularMinutes;
    totals.lateMinutes += day.lateMinutes;
    totals.undertimeMinutes += day.undertimeMinutes;
    totals.overbreakMinutes += day.overbreakMinutes;
    totals.otPendingMinutes += day.otPendingMinutes;
    totals.ndMinutes += day.ndMinutes;
    if (day.restDay) { totals.restDayMinutes += day.otMinutes; totals.ndRestDayMinutes += day.ndOtMinutes; }
    else { totals.otMinutes += day.otMinutes; totals.ndOtMinutes += day.ndOtMinutes; }
    if (day.leavePaid) totals.paidLeaveMinutes += day.leaveMinutes; else totals.unpaidLeaveMinutes += day.leaveMinutes;
  }
  return totals;
}

export type Amounts = { regular: number; overtime: number; restDay: number; nightDifferential: number; paidLeave: number; total: number };
const cents = (value: number) => Math.round(value * 100 + Number.EPSILON) / 100;
// Pay for a period's buckets at one hourly rate. Late, undertime and absences are simply not paid: only worked
// regular minutes are. With ndOnOt, the night premium on overtime is a share of the overtime rate, not the base rate.
export function amounts(totals: Totals, hourlyRate: number, rules: Rules): Amounts {
  const perMinute = hourlyRate / 60;
  const ot = 1 + rules.otRate, rest = 1 + rules.restDayRate;
  const result = {
    regular: cents(totals.regularMinutes * perMinute),
    overtime: cents(totals.otMinutes * perMinute * ot),
    restDay: cents(totals.restDayMinutes * perMinute * rest),
    nightDifferential: cents(perMinute * rules.nightRate * (totals.ndMinutes
      + totals.ndOtMinutes * (rules.ndOnOt ? ot : 1) + totals.ndRestDayMinutes * (rules.ndOnOt ? rest : 1))),
    paidLeave: cents(totals.paidLeaveMinutes * perMinute)
  };
  return { ...result, total: cents(result.regular + result.overtime + result.restDay + result.nightDifferential + result.paidLeave) };
}

// Pay periods. Dates are YYYY-MM-DD and computed in UTC, which is safe for whole calendar dates.
export type Frequency = 'weekly' | 'biweekly' | 'semi_monthly' | 'monthly';
export type Period = { starts: string; ends: string };
const toDate = (value: string) => new Date(value + 'T00:00:00Z');
const iso = (date: Date) => date.toISOString().slice(0, 10);
export const addDays = (value: string, days: number) => { const date = toDate(value); date.setUTCDate(date.getUTCDate() + days); return iso(date); };
const lastOfMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
const pad = (value: number) => String(value).padStart(2, '0');

export function periodFor(date: string, frequency: Frequency, anchor: string): Period {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const ym = `${year}-${pad(month)}`;
  if (frequency === 'monthly') return { starts: `${ym}-01`, ends: `${ym}-${pad(lastOfMonth(year, month - 1))}` };
  if (frequency === 'semi_monthly') return day <= 15 ? { starts: `${ym}-01`, ends: `${ym}-15` } : { starts: `${ym}-16`, ends: `${ym}-${pad(lastOfMonth(year, month - 1))}` };
  const span = frequency === 'weekly' ? 7 : 14;
  const offset = Math.round((toDate(date).getTime() - toDate(anchor).getTime()) / 86_400_000);
  const starts = addDays(anchor, Math.floor(offset / span) * span);
  return { starts, ends: addDays(starts, span - 1) };
}

// Open periods from the day after the last locked one up to the period holding `today`. A period cut short by a
// frequency change starts the day after the lock.
export function openPeriods(lastLockedEnd: string | null, today: string, frequency: Frequency, anchor: string, max = 6): Period[] {
  const out: Period[] = [];
  let from = lastLockedEnd ? addDays(lastLockedEnd, 1) : periodFor(today, frequency, anchor).starts;
  while (from <= today && out.length < 400) {
    const period = periodFor(from, frequency, anchor);
    out.push({ starts: from, ends: period.ends });
    from = addDays(period.ends, 1);
  }
  return out.slice(-max);
}

export const isDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && iso(toDate(value)) === value;
export const datesBetween = (from: string, to: string) => {
  const out: string[] = [];
  for (let day = from; day <= to && out.length < 400; day = addDays(day, 1)) out.push(day);
  return out;
};
