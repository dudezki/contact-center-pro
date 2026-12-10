// HR basics (docs/19-hr.md): who may read and change the directory, teams and schedule, and that changes stick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const origin = process.env.CHECK_URL ?? 'http://127.0.0.1:4173';
const credentials = JSON.parse(await readFile(process.env.TEST_CREDENTIALS!, 'utf8')) as { user: string; password: string }[];

async function call(path: string, cookie = '', method = 'GET', body = {}) {
  const res = await fetch(origin + '/api' + path, {
    method,
    headers: { cookie, ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin, 'x-dashboard-action': '1' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
// One session per account for the whole file: sign-in allows 20 attempts a minute per address, shared with the other
// test files running at the same time.
const sessions = new Map<string, string>();
async function signIn(user: string) {
  const known = sessions.get(user);
  if (known) return known;
  const account = credentials.find((item) => item.user === user);
  assert.ok(account, `no seeded account ${user}`);
  let result = await call('/sign-in', '', 'POST', account);
  if (result.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    result = await call('/sign-in', '', 'POST', account);
  }
  assert.equal(result.status, 200, JSON.stringify(result.data));
  sessions.set(user, result.cookie);
  return result.cookie;
}

test('HR: directory, signing, team signing and shifts, with server-side role checks', async () => {
  const hr = await signIn('ns-hr');
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const tenants = (await call('/me/tenants', hr)).data as { id: string; displayName: string }[];
  const ns = tenants.find((item) => item.displayName.startsWith('Northstar'));
  assert.ok(ns);
  const T = '/tenants/' + ns.id;

  const context = (await call(T + '/context', hr)).data;
  assert.equal(context.role, 'hr');
  assert.deepEqual([...context.permissions].sort(), ['approvals', 'attendance', 'attendance_approve', 'hr', 'hr_manage', 'overview', 'payroll', 'payroll_manage', 'timeclock']);

  // Read: HR and managers; agents are refused.
  const directory = (await call(T + '/hr-employees', hr)).data;
  assert.equal(directory.canManage, true);
  const ana = directory.employees.find((item: { subject: string }) => item.subject === 'ana.cruz');
  assert.equal(ana.status, 'onboarding');
  assert.equal(ana.signedAt, null);
  assert.equal((await call(T + '/hr-employees', manager)).data.canManage, false);
  assert.equal((await call(T + '/hr-employees', agent)).status, 403);
  assert.equal((await call(T + '/hr-employees/' + ana.id, manager, 'PATCH', { title: 'x' })).status, 403);

  // Signing ticks the agreement step; an onboarding step outside the list is refused.
  assert.equal((await call(T + '/hr-employees/' + ana.id, hr, 'PATCH', { onboarding: ['nope'] })).status, 400);
  assert.equal((await call(T + '/hr-employees/' + ana.id, hr, 'PATCH', { sign: true, title: 'Care agent' })).status, 200);
  const profile = (await call(T + '/hr-employees/' + ana.slug, hr)).data;
  assert.ok(profile.employee.signedAt);
  assert.ok(profile.employee.onboarding.includes('contract'));
  assert.equal(profile.employee.title, 'Care agent');

  // Person details (migration 026) and the field history and notes on the profile.
  assert.equal((await call(T + '/hr-employees/' + ana.id, hr, 'PATCH', { firstName: 'Ana', email: 'not-an-email' })).status, 400);
  const edited = await call(T + '/hr-employees/' + ana.id, hr, 'PATCH', { lastName: 'Cruz-Reyes', phone: '+63 917 555 0100', location: null });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.deepEqual([...edited.data.changed].sort(), ['last_name', 'location', 'phone']);
  const history = (await call(T + '/hr-history/' + ana.id, hr)).data.changes;
  assert.ok(history.some((change: { field: string; to: string }) => change.field === 'last_name' && change.to === 'Cruz-Reyes'));
  assert.ok(history.some((change: { field: string; to: string | null }) => change.field === 'location' && change.to === null));
  assert.equal((await call(T + '/hr-notes/' + ana.id, hr, 'POST', { body: 'Laptop ships Monday.' })).status, 200);
  assert.equal((await call(T + '/hr-notes/' + ana.id, manager, 'POST', { body: 'x' })).status, 403);
  const page = (await call(T + '/hr-employees/' + ana.slug, manager)).data;
  assert.equal(page.employee.lastName, 'Cruz-Reyes');
  assert.ok(page.activity.some((item: { kind: string; body?: string }) => item.kind === 'note' && item.body === 'Laptop ships Monday.'));
  assert.equal((await call(T + '/hr-history/' + ana.id, agent)).status, 403);
  const me = (await call('/me', hr)).data;
  assert.equal(me.firstName, 'Hana');

  // Team signing: sign Ana onto the night desk, then take her off again.
  const night = directory.teams.find((team: { name: string }) => team.name === 'Night desk');
  assert.ok(night);
  assert.equal((await call(T + '/hr-teams/' + night.id, hr, 'PUT', { memberIds: [ana.id] })).status, 200);
  let teams = (await call(T + '/hr-employees', hr)).data.teams;
  assert.deepEqual(teams.find((team: { id: string }) => team.id === night.id).memberIds, [ana.id]);
  assert.equal((await call(T + '/hr-teams/' + night.id, hr, 'PUT', { memberIds: [] })).status, 200);
  teams = (await call(T + '/hr-employees', hr)).data.teams;
  assert.deepEqual(teams.find((team: { id: string }) => team.id === night.id).memberIds, []);
  assert.equal((await call(T + '/hr-teams/' + night.id, agent, 'PUT', { memberIds: [] })).status, 403);

  // Schedule: seeded shifts this week, add one, overlaps are refused, then remove it.
  const today = new Date().toISOString().slice(0, 10);
  const week = (await call(T + '/hr-shifts/' + today, hr)).data;
  assert.equal(week.days.length, 7);
  assert.ok(week.people.some((person: { shifts: unknown[] }) => person.shifts.length));
  // Day cells open logins (GET dtr) only for people the caller may read: HR reads everyone, and the drawer's call works.
  assert.ok(week.people.every((person: { logins: boolean }) => person.logins === true));
  const cell = await call(T + '/dtr/' + week.people[0].id + '/' + today + '~' + today, hr);
  assert.equal(cell.status, 200);
  assert.equal(cell.data.days.length, 1);
  const managerWeek = (await call(T + '/hr-shifts/' + today, manager)).data;
  assert.ok(managerWeek.people.every((person: { logins: unknown }) => typeof person.logins === 'boolean'));
  for (const person of managerWeek.people.filter((item: { logins: boolean }) => !item.logins)) {
    assert.equal((await call(T + '/dtr/' + person.id + '/' + today + '~' + today, manager)).status, 404);
  }
  const sunday = week.days[6];
  const added = await call(T + '/hr-shifts', hr, 'POST', { userId: ana.id, day: sunday, starts: '08:00', ends: '12:00', kind: 'shift' });
  assert.equal(added.status, 200, JSON.stringify(added.data));
  assert.equal((await call(T + '/hr-shifts', hr, 'POST', { userId: ana.id, day: sunday, starts: '11:00', ends: '13:00' })).status, 409);
  assert.equal((await call(T + '/hr-shifts', hr, 'POST', { userId: ana.id, day: sunday, starts: '13:00', ends: '13:00' })).status, 400);
  assert.equal((await call(T + '/hr-shifts', manager, 'POST', { userId: ana.id, day: sunday, starts: '14:00', ends: '15:00' })).status, 403);
  assert.equal((await call(T + '/hr-shifts/' + added.data.id, hr, 'DELETE')).status, 200);
  assert.equal((await call(T + '/hr-shifts/' + added.data.id, hr, 'DELETE')).status, 404);
});

// Attendance and pay periods (docs/28-attendance-payroll.md): the clock, DTR access, corrections and their approval,
// overtime, leave, overnight shifts and rosters, HR rules, pay rates and locking pay periods.
test('Attendance: clock, DTR, approvals, overnight shifts, rosters and pay periods', async () => {
  const hr = await signIn('ns-hr');
  const manager = await signIn('ns-manager');
  const agent = await signIn('ns-agent');
  const finance = await signIn('ns-finance');
  const ns = ((await call('/me/tenants', hr)).data as { id: string; displayName: string }[]).find((item) => item.displayName.startsWith('Northstar'))!;
  const T = '/tenants/' + ns.id;
  const plus = (day: string, days: number) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
  const people = (await call(T + '/hr-employees', hr)).data.employees as { id: string; subject: string }[];
  const id = (subject: string) => people.find((item) => item.subject === subject)!.id;
  const [sam, maya, ana] = [id('ns-agent'), id('maya.reyes'), id('ana.cruz')];

  const agentContext = (await call(T + '/context', agent)).data;
  assert.ok(agentContext.permissions.includes('timeclock'));
  assert.ok(!agentContext.permissions.includes('attendance'));

  // The clock: in, break, back, out. Presence follows it.
  let me = (await call(T + '/time-clock', agent)).data;
  assert.equal(me.status, 'off');
  assert.equal(me.timezone, 'Asia/Manila');
  const today = me.today as string;
  assert.equal((await call(T + '/time-clock', agent, 'POST', { action: 'break_start' })).status, 409);
  assert.equal((await call(T + '/time-clock', agent, 'POST', { action: 'nap' })).status, 400);
  assert.equal((await call(T + '/time-clock', agent, 'POST', { action: 'in' })).status, 200);
  assert.equal((await call(T + '/time-clock', agent, 'POST', { action: 'in' })).status, 409);
  assert.equal((await call(T + '/time-clock', agent)).data.presence, 'available');
  assert.equal((await call(T + '/time-clock', agent, 'POST', { action: 'break_start' })).status, 200);
  assert.equal((await call(T + '/time-clock', agent)).data.status, 'break');
  assert.equal((await call(T + '/time-clock', agent)).data.presence, 'break');
  assert.equal((await call(T + '/time-clock', agent, 'POST', { action: 'break_end' })).status, 200);
  assert.equal((await call(T + '/time-clock', agent, 'POST', { action: 'out' })).status, 200);
  me = (await call(T + '/time-clock', agent)).data;
  assert.equal(me.status, 'off');
  assert.equal((await call(T + '/time-clock', agent)).data.presence, 'offline');
  const workDate = (await call(T + '/time-clock', agent)).data.days[0].date as string;
  assert.ok(me.days.some((day: { entries: { kind: string }[] }) => day.entries.some((entry) => entry.kind === 'break')));

  // DTR access: your own, your reports' (managers), everyone's (HR); never someone else's as an agent.
  const range = `${plus(today, -7)}~${today}`;
  assert.equal((await call(`${T}/dtr/${sam}/${range}`, agent)).status, 200);
  assert.equal((await call(`${T}/dtr/${maya}/${range}`, agent)).status, 403);
  assert.equal((await call(`${T}/dtr/${maya}/${range}`, manager)).status, 200);
  assert.equal((await call(`${T}/dtr/${ana}/${range}`, manager)).status, 404);
  assert.equal((await call(`${T}/dtr/${ana}/${range}`, hr)).data.canEdit, true);
  assert.equal((await call(`${T}/dtr/${ana}/${plus(today, -90)}~${today}`, hr)).status, 400);
  assert.equal((await call(T + '/attendance/' + today, agent)).status, 403);
  const board = (await call(T + '/attendance/' + today, hr)).data;
  assert.ok(board.rows.some((row: { id: string }) => row.id === sam));
  assert.ok(workDate);

  // Corrections: an hour the agent did not clock, outside any seeded shift, on a past day of the open pay period:
  // yesterday 21:30 to 22:30 Manila time (half of it in the night window), or, on a period's first day, 00:10 to 01:10
  // today (all of it in the night window).
  const usePast = plus(today, -1) >= me.period.starts;
  const day = usePast ? plus(today, -1) : today;
  const evening = usePast ? { startedAt: `${day}T13:30:00Z`, endedAt: `${day}T14:30:00Z` }
    : { startedAt: `${plus(day, -1)}T16:10:00Z`, endedAt: `${plus(day, -1)}T17:10:00Z` };
  const nightMinutes = usePast ? 30 : 60;
  assert.equal((await call(T + '/dtr-corrections', agent, 'POST', { workDate: day, action: 'add', ...evening })).status, 400);
  // Requests wait in the approvals inbox (docs/27-approvals.md): 202 with the request, decided there.
  const decide = (request: string, who: string, decision: 'approve' | 'reject', reason?: string) =>
    call(`${T}/approvals/${request}/decide`, who, 'POST', { decision, reason });
  const asked = await call(T + '/dtr-corrections', agent, 'POST', { workDate: day, action: 'add', reason: 'Covered the late queue.', ...evening });
  assert.equal(asked.status, 202, JSON.stringify(asked.data));
  assert.equal(asked.data.approval.entity, 'hr.dtr_correction');
  const askedId = asked.data.approval.id as string;
  assert.equal((await decide(askedId, agent, 'approve')).status, 403);
  // Someone else's request: an agent may not file it; HR may, and may not approve their own.
  assert.equal((await call(T + '/dtr-corrections', agent, 'POST', { userId: maya, workDate: day, action: 'add', reason: 'x', ...evening })).status, 403);
  const forAna = await call(T + '/dtr-corrections', hr, 'POST', { userId: ana, workDate: day, action: 'add', reason: 'Forgot to clock in.', ...evening });
  assert.equal(forAna.status, 202);
  // Ana does not report to the manager, so they are not asked to approve it.
  assert.equal((await decide(forAna.data.approval.id, manager, 'approve')).status, 404);
  const own = await call(T + '/dtr-corrections', hr, 'POST', { workDate: day, action: 'add', reason: 'Mine.', ...evening });
  assert.equal(own.status, 202);
  assert.equal((await decide(own.data.approval.id, hr, 'approve')).status, 403);
  assert.equal((await call(T + '/dtr-corrections', hr, 'POST', { workDate: day, action: 'add', reason: 'Mine.', apply: true, ...evening })).status, 403);
  // HR withdraws their own request; the correction reads as cancelled.
  assert.equal((await call(`${T}/approvals/${own.data.approval.id}/cancel`, hr, 'POST')).status, 200);
  // The manager approves their report's request from the inbox; the entry appears and the day has overtime waiting.
  const inbox = (await call(T + '/approvals?view=review', manager)).data;
  assert.ok(inbox.requests.some((item: { id: string }) => item.id === askedId));
  assert.ok(!inbox.requests.some((item: { id: string }) => item.id === forAna.data.approval.id));
  assert.equal((await call(T + '/attendance-approvals', manager)).status, 404);
  const mine = (await call(T + '/time-clock', agent)).data;
  assert.equal(mine.corrections.find((item: { approvalId: string | null }) => item.approvalId === askedId)?.status, 'pending');
  assert.equal((await decide(askedId, manager, 'approve', 'OK')).status, 200);
  assert.equal((await decide(askedId, manager, 'approve')).status, 409);
  const dtr = (await call(`${T}/dtr/${sam}/${day}~${day}`, manager)).data;
  assert.ok(dtr.days[0].entries.some((entry: { source: string }) => entry.source === 'correction'));
  assert.ok(dtr.days[0].otPendingMinutes >= 60);
  assert.equal(dtr.corrections.find((item: { reason: string }) => item.reason === 'Covered the late queue.')?.status, 'approved');
  // The agent sends the day's overtime for approval; only one request per day waits; the manager rejects it.
  assert.equal((await call(T + '/overtime', agent, 'POST', { userId: maya, workDate: day })).status, 403);
  const askOt = await call(T + '/overtime', agent, 'POST', { workDate: day });
  assert.equal(askOt.status, 202, JSON.stringify(askOt.data));
  assert.equal((await call(T + '/overtime', agent, 'POST', { workDate: day })).status, 409);
  assert.equal((await call(`${T}/dtr/${sam}/${day}~${day}`, agent)).data.days[0].otRequested, true);
  assert.equal((await decide(askOt.data.approval.id, manager, 'reject')).status, 400);
  assert.equal((await decide(askOt.data.approval.id, manager, 'reject', 'Not authorised in advance.')).status, 200);
  assert.equal((await call(`${T}/dtr/${sam}/${day}~${day}`, agent)).data.days[0].overtime.status, 'rejected');
  // Overtime and night differential, exactly: ns-finance has no schedule, so an hour HR enters for them is rest-day
  // work. They report to nobody, so HR approves it, and the part in the night window earns night differential.
  const fin = id('ns-finance');
  assert.equal((await call(T + '/dtr-corrections', hr, 'POST', { userId: fin, workDate: day, action: 'add', reason: 'Quarter-end close.', apply: true, ...evening })).status, 200);
  assert.equal((await call(`${T}/dtr/${fin}/${day}~${day}`, finance)).data.days[0].otPendingMinutes, 60);
  const finOt = await call(T + '/overtime', finance, 'POST', { workDate: day });
  assert.equal(finOt.status, 202, JSON.stringify(finOt.data));
  assert.equal((await decide(finOt.data.approval.id, manager, 'approve')).status, 404);
  const ot = await decide(finOt.data.approval.id, hr, 'approve');
  assert.equal(ot.status, 200, JSON.stringify(ot.data));
  const rest = (await call(`${T}/dtr/${fin}/${day}~${day}`, finance)).data.days[0];
  assert.deepEqual([rest.restDay, rest.otMinutes, rest.ndOtMinutes, rest.otPendingMinutes, rest.overtime.minutes], [true, 60, nightMinutes, 0, 60]);
  // HR fixes a DTR directly: applied at once, recorded as an approved correction.
  const fixed = await call(T + '/dtr-corrections', hr, 'POST', { userId: maya, workDate: day, action: 'add', reason: 'Entered from the paper log.', apply: true,
    startedAt: `${day}T01:00:00Z`, endedAt: `${day}T02:00:00Z` });
  assert.equal(fixed.data.status, 'approved');

  // Leave: request, overlap refused, allowance enforced, the manager approves, the schedule shows it. A request the
  // agent cancels frees its days.
  const leaveDay = plus(today, 20);
  assert.equal((await call(T + '/leave', agent, 'POST', { type: 'sick', starts: plus(today, 30), ends: plus(today, 35) })).status, 409);
  const leave = await call(T + '/leave', agent, 'POST', { type: 'vacation', starts: leaveDay, ends: leaveDay, reason: 'Clinic visit.' });
  assert.equal(leave.status, 202, JSON.stringify(leave.data));
  assert.equal((await call(T + '/leave', agent, 'POST', { type: 'unpaid', starts: leaveDay, ends: leaveDay })).status, 409);
  assert.equal((await decide(leave.data.approval.id, manager, 'approve')).status, 200);
  const leaveWeek = (await call(T + '/hr-shifts/' + leaveDay, hr)).data;
  assert.ok(leaveWeek.people.find((person: { id: string }) => person.id === sam).shifts.some((shift: { day: string; kind: string }) => shift.day === leaveDay && shift.kind === 'leave'));
  const later = await call(T + '/leave', agent, 'POST', { type: 'unpaid', starts: plus(leaveDay, 1), ends: plus(leaveDay, 1) });
  assert.equal(later.status, 202);
  assert.equal((await call(`${T}/approvals/${later.data.approval.id}/cancel`, agent, 'POST')).status, 200);
  const cancelled = (await call(T + '/time-clock', agent)).data.leave.find((item: { starts: string }) => item.starts === plus(leaveDay, 1));
  assert.deepEqual([cancelled.status, cancelled.approvalId], ['cancelled', null]);

  // Overnight shifts and their overlap across midnight.
  const sunday = plus((await call(T + '/hr-shifts/' + today, hr)).data.week, 13);
  const night = await call(T + '/hr-shifts', hr, 'POST', { userId: ana, day: sunday, starts: '22:00', ends: '06:00' });
  assert.equal(night.status, 200, JSON.stringify(night.data));
  assert.equal((await call(T + '/hr-shifts', hr, 'POST', { userId: ana, day: plus(sunday, 1), starts: '05:00', ends: '09:00' })).status, 409);
  const nightWeek = (await call(T + '/hr-shifts/' + sunday, hr)).data;
  const block = nightWeek.people.find((person: { id: string }) => person.id === ana).shifts.find((shift: { id: string }) => shift.id === night.data.id);
  assert.equal(block.overnight, true);
  assert.equal(block.breakMinutes, 60);
  assert.equal((await call(T + '/hr-shifts/' + night.data.id, hr, 'DELETE')).status, 200);

  // HR rules and shift templates: HR changes them, managers read them, agents do not see them.
  const rules = (await call(T + '/hr-rules', hr)).data;
  assert.equal(rules.rules.nightStart, '22:00');
  assert.equal((await call(T + '/hr-rules', manager)).data.canManage, false);
  assert.equal((await call(T + '/hr-rules', agent)).status, 403);
  assert.equal((await call(T + '/hr-rules', hr, 'PUT', { timezone: 'Mars/Olympus' })).status, 400);
  assert.equal((await call(T + '/hr-rules', hr, 'PUT', { graceMinutes: 61 })).status, 400);
  assert.equal((await call(T + '/hr-rules', hr, 'PUT', { nightStart: '06:00' })).status, 400);
  assert.equal((await call(T + '/hr-rules', manager, 'PUT', { graceMinutes: 10 })).status, 403);
  assert.equal((await call(T + '/hr-rules', hr, 'PUT', { graceMinutes: 10 })).data.rules.graceMinutes, 10);
  assert.equal((await call(T + '/hr-rules', hr, 'PUT', { graceMinutes: rules.rules.graceMinutes })).status, 200);
  assert.equal((await call(T + '/hr-templates', hr)).status, 404);
  assert.equal((await call(T + '/schedule-templates', hr, 'POST', { name: 'night', deptCode: 'OPS', starts: '22:00', ends: '07:00' })).status, 409);
  const swing = await call(T + '/schedule-templates', hr, 'POST', { name: 'Swing', deptCode: 'ops', variant: 2, starts: '16:00', ends: '01:00', breakMinutes: 30, weekdays: [1, 2, 3] });
  assert.equal(swing.status, 200, JSON.stringify(swing.data));
  // The code: sequence, department, start, end, next-day flag, variant.
  assert.match(swing.data.code, /^\d{3}-OPS160001001-02$/);
  assert.equal(swing.data.slug, swing.data.code.toLowerCase());
  // A roster: the swing template for Ana on two weekdays, three weeks out; again, every day clashes and is skipped.
  const rosterWeek = plus((await call(T + '/hr-shifts/' + today, hr)).data.week, 21);
  const roster = { userIds: [ana], templateId: swing.data.id, from: rosterWeek, to: plus(rosterWeek, 6), weekdays: [0, 1] };
  assert.deepEqual((await call(T + '/hr-shifts/roster', hr, 'POST', roster)).data, { added: 2, skipped: 0 });
  assert.deepEqual((await call(T + '/hr-shifts/roster', hr, 'POST', roster)).data, { added: 0, skipped: 2 });
  assert.equal((await call(T + '/hr-shifts/roster', manager, 'POST', roster)).status, 403);
  assert.equal((await call(T + '/schedule-templates/' + swing.data.id, hr, 'PATCH', { active: false })).status, 200);
  assert.equal((await call(T + '/hr-shifts/roster', hr, 'POST', roster)).status, 404);
  assert.equal((await call(T + '/schedule-templates/' + swing.data.id, hr, 'PATCH', { active: true })).status, 200);

  // Schedule templates: HR assigns them from a date; a day override changes one day; the profile shows who works it.
  assert.equal((await call(T + '/schedule-templates', agent)).status, 403);
  assert.equal((await call(T + '/schedule-templates', manager)).data.canManage, false);
  assert.equal((await call(T + '/schedule-templates', manager, 'POST', { name: 'Nope', deptCode: 'OPS', starts: '09:00', ends: '18:00' })).status, 403);
  for (const bad of [{ deptCode: 'x' }, { variant: 100 }, { weekdays: [] }, { weekdays: [8] }, { graceMinutes: 121 }, { absentAfterMinutes: 10 }, { breakMinutes: 600 }]) {
    assert.equal((await call(T + '/schedule-templates', hr, 'POST', { name: 'Bad', deptCode: 'OPS', starts: '09:00', ends: '18:00', ...bad })).status, 400, JSON.stringify(bad));
  }
  const onDay = (await call(T + '/schedule-templates', hr)).data.today as string;
  const desk = await call(T + '/schedule-templates', hr, 'POST', { name: 'Desk all week', deptCode: 'QA', starts: '00:00', ends: '23:59', breakMinutes: 0,
    weekdays: [1, 2, 3, 4, 5, 6, 7], graceMinutes: 0, absentAfterMinutes: 1440 });
  assert.equal(desk.status, 200, JSON.stringify(desk.data));
  const finn = id('ns-finance');
  assert.equal((await call(T + '/schedule-assignments', manager, 'POST', { templateId: desk.data.id, userIds: [finn], startsOn: onDay })).status, 403);
  assert.equal((await call(T + '/schedule-assignments', hr, 'POST', { templateId: desk.data.id, userIds: [], startsOn: onDay })).status, 400);
  assert.deepEqual((await call(T + '/schedule-assignments', hr, 'POST', { templateId: desk.data.id, userIds: [finn], startsOn: onDay })).data.assigned, 1);
  let profile = (await call(T + '/schedule-templates/' + desk.data.slug, hr)).data;
  assert.equal(profile.template.code, desk.data.code);
  assert.ok(profile.assigned.some((person: { id: string }) => person.id === finn));
  assert.ok(profile.updates.some((item: { summary: string }) => item.summary.startsWith('Assigned to')));
  // An old link by sequence number still finds it.
  assert.equal((await call(T + '/schedule-templates/' + desk.data.code.slice(0, 3) + '-old', hr)).data.template.id, desk.data.id);
  // A template that starts at midnight with no grace: with nothing clocked today Finn is late (absent late at night).
  const finnNow = (await call(T + '/time-clock/now', finance)).data;
  assert.equal(finnNow.shift?.template?.code, desk.data.code, JSON.stringify(finnNow));
  if (!finnNow.workedMinutes) assert.ok(['late', 'absent'].includes(finnNow.state), JSON.stringify(finnNow));
  // In use, so it cannot be made inactive.
  assert.equal((await call(T + '/schedule-templates/' + desk.data.id, hr, 'PATCH', { active: false })).status, 409);
  // A rest-day override for today takes the template off Finn's day.
  const restOverride = await call(T + '/schedule-overrides', hr, 'PUT', { userId: finn, day: onDay, kind: 'rest', reason: 'Swapped day' });
  assert.equal(restOverride.status, 200, JSON.stringify(restOverride.data));
  assert.equal((await call(T + '/time-clock/now', finance)).data.state, 'off');
  assert.equal((await call(T + '/schedule-overrides', hr, 'PUT', { userId: finn, day: onDay, kind: 'custom', starts: '09:00', ends: '09:00' })).status, 400);
  assert.equal((await call(T + '/schedule-overrides/' + restOverride.data.id, hr, 'DELETE')).status, 200);
  // An upcoming assignment can be withdrawn; one that started cannot.
  const laterDay = plus(onDay, 7);
  assert.equal((await call(T + '/schedule-assignments', hr, 'POST', { templateId: null, userIds: [finn], startsOn: laterDay })).status, 200);
  const list = (await call(T + '/schedule-templates', hr)).data;
  const upcoming = list.assignments.find((item: { startsOn: string; subject: { id: string } }) => item.startsOn === laterDay && item.subject.id === finn);
  const started = list.assignments.find((item: { startsOn: string; subject: { id: string } }) => item.startsOn === onDay && item.subject.id === finn);
  assert.equal((await call(T + '/schedule-assignments/' + started.id, hr, 'DELETE')).status, 409);
  assert.equal((await call(T + '/schedule-assignments/' + upcoming.id, hr, 'DELETE')).status, 200);
  // Finn goes back to no template from today, so the rest of the checks see the seeded schedule.
  assert.equal((await call(T + '/schedule-assignments', hr, 'POST', { templateId: null, userIds: [finn], startsOn: onDay })).status, 200);
  profile = (await call(T + '/schedule-templates/' + desk.data.slug, hr)).data;
  assert.ok(!profile.assigned.some((person: { id: string }) => person.id === finn));
  assert.equal((await call(T + '/schedule-templates/' + desk.data.id, hr, 'PATCH', { active: false })).status, 200);

  // Pay periods: HR and Finance read them; only HR locks, reopens and sets rates.
  assert.equal((await call(T + '/pay-periods', agent)).status, 403);
  assert.equal((await call(T + '/pay-periods', manager)).status, 403);
  const periods = (await call(T + '/pay-periods', finance)).data;
  assert.equal(periods.canManage, false);
  const locked = periods.periods.find((period: { status: string; reopenable?: boolean }) => period.status === 'locked' && period.reopenable);
  assert.ok(locked, 'the seed locks the previous pay period');
  const sheet = (await call(`${T}/pay-periods/${locked.key}`, finance)).data;
  assert.equal(sheet.status, 'locked');
  assert.ok(sheet.sheets.length > 0);
  assert.equal(sheet.payMode, 'amounts');
  assert.ok(sheet.sheets.some((row: { amounts: { total: number } | null }) => row.amounts && row.amounts.total > 0));
  const csv = await call(`${T}/pay-periods/${locked.key}/export`, finance);
  assert.equal(csv.status, 200);
  assert.ok(String(csv.data).startsWith('Employee,Role,'));
  assert.equal((await call(`${T}/pay-periods/${locked.key}/reopen`, finance, 'POST')).status, 403);
  assert.equal((await call(T + '/pay-rates/' + sam, manager, 'PUT', { hourlyRate: 99, effectiveFrom: today })).status, 403);
  assert.equal((await call(T + '/pay-rates/' + sam, hr, 'PUT', { hourlyRate: -1, effectiveFrom: today })).status, 400);
  assert.equal((await call(T + '/pay-rates/' + sam, hr, 'PUT', { hourlyRate: 99.5, effectiveFrom: today })).status, 200);
  // A locked day refuses corrections.
  assert.equal((await call(T + '/dtr-corrections', agent, 'POST', { workDate: locked.starts, action: 'add', reason: 'Late note.',
    startedAt: `${locked.starts}T01:00:00Z`, endedAt: `${locked.starts}T02:00:00Z` })).status, 409);
  // Reopen and lock again; the current period has not ended, so it cannot be locked.
  assert.equal((await call(`${T}/pay-periods/${locked.key}/reopen`, hr, 'POST')).status, 200);
  assert.equal((await call(`${T}/pay-periods/${locked.key}`, hr)).data.status, 'open');
  const relocked = await call(`${T}/pay-periods/${locked.key}/lock`, hr, 'POST');
  assert.equal(relocked.status, 200, JSON.stringify(relocked.data));
  assert.equal((await call(`${T}/pay-periods/${locked.key}`, hr)).data.status, 'locked');
  const current = (await call(T + '/pay-periods', hr)).data.periods.find((period: { status: string }) => period.status === 'open');
  assert.equal((await call(`${T}/pay-periods/${current.key}/lock`, hr, 'POST')).status, 409);
});

// The organisation chart (server/org.ts, docs/29). Test files run at the same time, so Northstar's sample chart stays
// unconfirmed (its reporting lines feed other tests) and this adds and removes a unit of its own; confirming is tested
// on Atlas, whose reporting lines no other test reads.
test('Organisation: chart, guards, placements and confirm', async () => {
  const hr = await signIn('ns-hr');
  const agent = await signIn('ns-agent');
  const tenants = (await call('/me/tenants', hr)).data as { id: string; displayName: string }[];
  const ns = tenants.find((item) => item.displayName.startsWith('Northstar'));
  assert.ok(ns);
  const O = '/tenants/' + ns.id + '/org';
  type Unit = { id: string; slug: string; name: string; levelId: string; parentId: string | null; defaultHome: boolean; head: { id: string } | null; standIn: { unit: string } | null };
  type Chart = { canManage: boolean; confirmed: boolean; today: string; levels: { id: string; position: number; name: string; nests: boolean; units: number }[]; units: Unit[]; people: { id: string; slug: string | null; unitId: string | null }[] };

  assert.equal((await call(O, agent)).status, 403, 'an agent cannot open the organisation');
  const chart = (await call(O, hr)).data as Chart;
  assert.equal(chart.canManage, true);
  assert.equal(chart.confirmed, false, 'the sample chart is left unconfirmed');
  const unit = (slug: string) => chart.units.find((item) => item.slug === slug)!;
  assert.ok(unit('manila-site') && unit('team-a') && unit('general').defaultHome, 'the sample chart is seeded');
  assert.equal(unit('operations').head, null);
  assert.equal(unit('operations').standIn?.unit, 'Manila site', 'a vacant post shows the head above as standing in');
  const team = chart.levels.find((level) => level.nests)!;
  const site = chart.levels.find((level) => level.position === 1)!;

  // A pod of its own under Team A, and the guards around it.
  const added = await call(O + '/units', hr, 'POST', { name: 'Test pod', code: 'TPOD', parentId: unit('team-a').id, expected: 4 });
  assert.equal(added.status, 200, JSON.stringify(added.data));
  const pod = added.data as { id: string; slug: string };
  assert.equal((await call(O + '/units', hr, 'POST', { name: 'Another', code: 'TPOD', parentId: unit('team-a').id })).data.code, 'org_unit_exists');
  assert.equal((await call(O + '/units/' + pod.id, hr, 'PATCH', { levelId: site.id })).data.code, 'org_level_order', 'a site cannot sit under a team');
  assert.equal((await call(O + '/units/' + unit('team-a').id, hr, 'PATCH', { parentId: pod.id })).data.code, 'org_cycle', 'a unit cannot move under its own branch');
  assert.equal((await call(O + '/levels/' + team.id, hr, 'DELETE')).status, 409, 'a level in use stays');
  assert.equal((await call(O + '/units/' + unit('ceo').id, hr, 'DELETE')).data.code, 'unit_required');

  // Its page, a placement, and removal once it is empty.
  const profile = await call(O + '/units/' + pod.slug, hr);
  assert.equal(profile.status, 200);
  assert.equal(profile.data.unit.parent.slug, 'team-a');
  assert.equal((await call(O + '/units/no-such-unit', hr)).status, 404);
  const quality = chart.people.find((person) => person.slug === 'ns-quality')!;
  assert.equal((await call(O + '/placements', hr, 'PUT', { userId: quality.id, unitId: pod.id, startsOn: chart.today })).status, 200);
  assert.equal(((await call(O + '/units/' + pod.slug, hr)).data.members as { id: string }[]).some((member) => member.id === quality.id), true);
  assert.equal((await call(O + '/units/' + pod.id, hr, 'DELETE')).data.code, 'unit_has_people');
  assert.equal((await call(O + '/placements', hr, 'PUT', { userId: quality.id, unitId: unit('manila-site').id, startsOn: chart.today })).status, 200);
  assert.equal((await call(O + '/units/' + pod.id, hr, 'DELETE')).status, 200);
  assert.equal(((await call(O, hr)).data as Chart).confirmed, false, 'editing never confirms');

  // Confirming on Atlas: reporting lines then follow the chart, and the layout is fixed.
  const admin = await signIn('atlas-admin');
  const atlas = ((await call('/me/tenants', admin)).data as { id: string; displayName: string }[]).find((item) => !item.displayName.startsWith('Northstar'));
  assert.ok(atlas);
  const A = '/tenants/' + atlas.id + '/org';
  const before = (await call(A, admin)).data as Chart;
  assert.equal(before.confirmed, false);
  assert.equal((await call(A + '/confirm', admin, 'POST', {})).status, 200);
  assert.equal((await call(A + '/confirm', admin, 'POST', {})).status, 409, 'confirming twice is refused');
  assert.equal(((await call(A, admin)).data as Chart).confirmed, true);
  assert.equal((await call(A + '/layout', admin, 'PUT', { layout: 'corporate' })).data.code, 'org_confirmed');
  assert.equal((await call('/tenants/' + atlas.id + '/org', agent)).status, 404, 'another workspace is out of reach');
});
