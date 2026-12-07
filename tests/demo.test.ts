import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

// Requested demos (server/demo.ts, docs/26-demo-requests.md) against a second server that scripts/check-local.sh
// starts with DEMO_SITE_MODE=demo on the same database. Logins arrive at the Resend stand-in in
// tests/mock-anthropic.ts; expiry is forced with the owner login of the check's throwaway database.
const demo = process.env.DEMO_CHECK_URL;
const dev = process.env.CHECK_URL ?? 'http://127.0.0.1:4173';
const mock = process.env.MOCK_ANTHROPIC_URL ?? 'http://127.0.0.1:4181';
if (!process.env.TEST_CREDENTIALS || !demo) throw new Error('Use scripts/check-local.sh: it starts the demo-mode server this test needs');
const credentials = JSON.parse(await readFile(process.env.TEST_CREDENTIALS, 'utf8')) as { user: string; password: string }[];

async function call(origin: string, path: string, cookie = '', method = 'GET', body = {}): Promise<{ status: number; cookie: string; data: any }> {
  const res = await fetch(origin + '/api' + path, {
    method, headers: { cookie, ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin, 'x-dashboard-action': '1' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
  });
  const cookieHeader = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  return { status: res.status, cookie: cookieHeader, data: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
}
type Sent = { to: string[]; subject: string; text: string };
const mail = async (to: string) => ((await (await fetch(mock + '/email-log')).json()) as Sent[]).filter((item) => item.to.includes(to));

test('demo site: request a demo, sign in to a private Northstar copy, logins end after their time', async () => {
  // Only the demo site takes requests, and it says so; neither shares a password.
  assert.deepEqual((await call(demo, '/config')).data, { selfServe: false, demoSite: true });
  assert.equal((await call(dev, '/demo-requests', '', 'POST', { name: 'A', email: 'a@example.test', reason: 'x' })).status, 404);
  assert.equal((await call(demo, '/demo-password')).status, 404);

  // The seeded accounts do not sign in on the demo site, even with their real password.
  const seeded = credentials.find((item) => item.user === 'ns-admin')!;
  assert.equal((await call(demo, '/sign-in', '', 'POST', seeded)).status, 401);
  const devSession = await call(dev, '/sign-in', '', 'POST', seeded);
  assert.equal(devSession.status, 200, 'the same account still signs in on a dev site');
  assert.equal((await call(demo, '/me', devSession.cookie)).status, 401, 'and a session it already holds does not work on the demo site');

  const email = `visitor.${Date.now()}@example.test`;
  assert.equal((await call(demo, '/demo-requests', '', 'POST', { name: 'Avery Quinn', email, reason: '' })).status, 400, 'a reason is required');
  assert.equal((await call(demo, '/demo-requests', '', 'POST', { name: 'Avery Quinn', email: 'not-an-email', reason: 'Barge' })).status, 400);
  const asked = await call(demo, '/demo-requests', '', 'POST', { name: 'Avery Quinn', email, reason: 'See how supervisors barge in.' });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  const expires = Date.parse(asked.data.expiresAt);
  assert.ok(Math.abs(expires - Date.now() - 2 * 3600_000) < 120_000, 'logins last two hours');

  // Self-serve: the logins come back in the answer, and a copy is emailed when email is set up (the check's mock is).
  const password = asked.data.password as string;
  const users = (asked.data.logins as { user: string; role: string }[]).map((login) => [login.role, login.user]);
  assert.ok(password && password.length >= 16, 'one strong password for the set');
  assert.deepEqual(users.map(([role]) => role), ['Administrator', 'Manager', 'Quality analyst', 'Call agent', 'Finance', 'HR']);
  const admin = users[0]![1]!;
  assert.match(admin, /^ns-admin-[a-z0-9]{4}$/);
  assert.ok(password !== seeded.password, 'never the seeded password');
  assert.equal(asked.data.emailed, true);
  const [letter] = await mail(email);
  assert.ok(letter, 'a copy was emailed');
  assert.ok(letter.text.includes(`Administrator: ${admin}`) && letter.text.includes(`Password: ${password}`), letter.text);

  // Each login opens only the copy, which carries Northstar's records.
  const signedIn = await call(demo, '/sign-in', '', 'POST', { user: admin, password });
  assert.equal(signedIn.status, 200);
  const mine = await call(demo, '/me/tenants', signedIn.cookie);
  assert.deepEqual(mine.data.map((item: { displayName: string; role: string }) => [item.displayName, item.role]), [['Demo Company', 'admin']]);
  const tenant = mine.data[0].id as string;
  const campaigns = await call(demo, `/tenants/${tenant}/campaigns`, signedIn.cookie);
  assert.equal(campaigns.status, 200);
  assert.ok(JSON.stringify(campaigns.data).includes('RCBC credit card collections'), 'Northstar campaigns were copied');
  const agent = users.find(([role]) => role === 'Call agent')![1]!;
  assert.equal((await call(demo, '/sign-in', '', 'POST', { user: agent, password })).status, 200);

  const owner = new pg.Client({ database: process.env.PGDATABASE ?? 'contact_center' });
  await owner.connect();
  try {
    // Nothing secret came along: no provider keys, telephony credentials or private chats in the copy.
    const { rows: [copied] } = await owner.query(`SELECT
        (SELECT count(*) FROM dashboard.tenant_integrations WHERE tenant_id = $1)::int AS integrations,
        (SELECT count(*) FROM dashboard.telephony_connections WHERE tenant_id = $1)::int AS telephony,
        (SELECT count(*) FROM dashboard.assistant_chats WHERE tenant_id = $1)::int AS chats,
        (SELECT count(*) FROM dashboard.persons p JOIN dashboard.users u ON u.person_id = p.id
           JOIN dashboard.demo_accounts d ON d.user_id = u.id WHERE p.email IS NOT NULL)::int AS emails`, [tenant]);
    assert.deepEqual(copied, { integrations: 0, telephony: 0, chats: 0, emails: 0 });

    // Time is up: the logins stop at once, and the next request (or the background tick) removes the copy.
    await owner.query(`UPDATE dashboard.demo_accounts SET expires_at = now() - interval '1 second'
      WHERE request_id = (SELECT id FROM dashboard.demo_requests WHERE email = $1)`, [email]);
    await owner.query(`UPDATE dashboard.demo_requests SET expires_at = now() - interval '1 second' WHERE email = $1`, [email]);
    await owner.query(`UPDATE dashboard.sessions SET expires_at = now() - interval '1 second'
      WHERE user_id IN (SELECT d.user_id FROM dashboard.demo_accounts d JOIN dashboard.demo_requests r ON r.id = d.request_id WHERE r.email = $1)`, [email]);
    assert.equal((await call(demo, '/sign-in', '', 'POST', { user: admin, password })).status, 401);
    assert.equal((await call(demo, '/me', signedIn.cookie)).status, 401);

    const next = `visitor.next.${Date.now()}@example.test`;
    assert.equal((await call(demo, '/demo-requests', '', 'POST', { name: 'Sam Lee', email: next, reason: 'Campaigns' })).status, 200);
    const { rows: [after] } = await owner.query(`SELECT r.status, r.tenant_id,
        (SELECT count(*) FROM dashboard.tenants WHERE id = $2)::int AS tenants,
        (SELECT count(*) FROM dashboard.calls WHERE tenant_id = $2)::int AS calls,
        (SELECT count(*) FROM dashboard.users WHERE subject = $3)::int AS users
      FROM dashboard.demo_requests r WHERE r.email = $1`, [email, tenant, admin]);
    assert.deepEqual({ ...after, tenant_id: undefined }, { status: 'ended', tenant_id: undefined, tenants: 0, calls: 0, users: 0 });
    const { rows: [northstar] } = await owner.query(`SELECT count(*)::int AS n FROM dashboard.campaigns c
      JOIN dashboard.tenants t ON t.id = c.tenant_id WHERE t.slug = 'northstar'`);
    assert.ok(northstar.n > 0, 'Northstar itself is untouched');

    // An address gets two demos a day.
    assert.equal((await call(demo, '/demo-requests', '', 'POST', { name: 'Sam Lee', email: next, reason: 'Again' })).status, 200);
    assert.equal((await call(demo, '/demo-requests', '', 'POST', { name: 'Sam Lee', email: next, reason: 'Once more' })).status, 429);

    // Leave nothing behind for the other tests: end the demos this test started.
    const { rows } = await owner.query("SELECT id FROM dashboard.demo_requests WHERE email = $1 AND status <> 'ended'", [next]);
    for (const { id } of rows) await owner.query('SELECT dashboard.end_demo($1)', [id]);
  } finally {
    await owner.end();
  }
});
