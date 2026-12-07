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
async function signIn(user: string) {
  const account = credentials.find((item) => item.user === user);
  assert.ok(account, `no seeded account ${user}`);
  let result = await call('/sign-in', '', 'POST', account);
  if (result.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    result = await call('/sign-in', '', 'POST', account);
  }
  assert.equal(result.status, 200, JSON.stringify(result.data));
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
  assert.deepEqual([...context.permissions].sort(), ['attendance', 'attendance_approve', 'hr', 'hr_manage', 'overview', 'payroll', 'payroll_manage', 'timeclock']);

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
  const sunday = week.days[6];
  const added = await call(T + '/hr-shifts', hr, 'POST', { userId: ana.id, day: sunday, starts: '08:00', ends: '12:00', kind: 'shift' });
  assert.equal(added.status, 200, JSON.stringify(added.data));
  assert.equal((await call(T + '/hr-shifts', hr, 'POST', { userId: ana.id, day: sunday, starts: '11:00', ends: '13:00' })).status, 409);
  assert.equal((await call(T + '/hr-shifts', hr, 'POST', { userId: ana.id, day: sunday, starts: '13:00', ends: '12:00' })).status, 400);
  assert.equal((await call(T + '/hr-shifts', manager, 'POST', { userId: ana.id, day: sunday, starts: '14:00', ends: '15:00' })).status, 403);
  assert.equal((await call(T + '/hr-shifts/' + added.data.id, hr, 'DELETE')).status, 200);
  assert.equal((await call(T + '/hr-shifts/' + added.data.id, hr, 'DELETE')).status, 404);
});
