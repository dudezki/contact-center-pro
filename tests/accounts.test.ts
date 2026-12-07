import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

// Self-serve accounts (server/accounts.ts, docs/23-self-serve-signup.md): sign-up, email verification, the trial
// workspace, email sign-in, password reset and the end of a trial. Emails go to the Resend stand-in in
// tests/mock-anthropic.ts, and the trial end is moved with the owner login of the check's throwaway database.
const origin = process.env.CHECK_URL ?? 'http://127.0.0.1:4173';
const mock = process.env.MOCK_ANTHROPIC_URL ?? 'http://127.0.0.1:4181';
if (!process.env.TEST_CREDENTIALS) throw new Error('Use scripts/check-local.sh to create disposable demo credentials');
const credentials = JSON.parse(await readFile(process.env.TEST_CREDENTIALS, 'utf8')) as { user: string; password: string }[];

async function call(path: string, cookie = '', method = 'GET', body = {}): Promise<{ status: number; cookie: string; data: any }> {
  // The other API tests sign in at the same time, and sign-in allows 20 tries a minute per address.
  if (path === '/sign-in') {
    const first = await send(path, cookie, method, body);
    if (first.status !== 429) return first;
    await new Promise((resolve) => setTimeout(resolve, 61_000));
  }
  return send(path, cookie, method, body);
}
async function send(path: string, cookie: string, method: string, body: object) {
  const res = await fetch(origin + '/api' + path, {
    method, headers: { cookie, ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin, 'x-dashboard-action': '1' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
  });
  const cookieHeader = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  return { status: res.status, cookie: cookieHeader, data: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
}
type Sent = { to: string[]; subject: string; text: string };
const mail = async (to: string) => ((await (await fetch(mock + '/email-log')).json()) as Sent[]).filter((item) => item.to.includes(to));
const linkIn = (item: Sent | undefined, path: string) => new RegExp(`${path}#token=([\\w-]{43})`).exec(item?.text ?? '')?.[1];

test('self-serve: sign up, verify, trial workspace, sign in, reset password, trial end', async () => {
  assert.deepEqual((await call('/config')).data, { selfServe: true, demoSite: false });

  const email = `owner.${Date.now()}@example.test`;
  const form = { plan: 'pro', name: 'Robin Okafor', email, company: 'Harbor Support Co', size: '11–50', password: 'correct horse battery', terms: true };
  // Checked before anything is stored or sent.
  assert.equal((await call('/signup', '', 'POST', { ...form, password: 'short' })).data.code, 'weak_password');
  assert.equal((await call('/signup', '', 'POST', { ...form, terms: false })).data.code, 'terms_required');
  assert.equal((await call('/signup', '', 'POST', { ...form, plan: 'enterprise' })).data.code, 'invalid_plan');
  assert.equal((await call('/signup', '', 'POST', { ...form, email: 'not-an-email' })).data.code, 'invalid_account_email');
  // Writes still need the app's origin and action header.
  const forged = await fetch(origin + '/api/signup', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify(form) });
  assert.equal(forged.status, 403);
  assert.equal((await mail(email)).length, 0);

  const signup = await call('/signup', '', 'POST', form);
  assert.equal(signup.status, 200, JSON.stringify(signup.data));
  assert.deepEqual(signup.data, { sent: true });
  const [welcome] = await mail(email);
  const verifyToken = linkIn(welcome, '/verify');
  assert.ok(verifyToken, 'the email carries a verification link');
  assert.ok(welcome!.text.startsWith('Welcome, Robin'));

  // Before verifying there is no account to sign in to.
  assert.equal((await call('/sign-in', '', 'POST', { user: email, password: form.password })).status, 401);

  const verified = await call('/signup/verify', '', 'POST', { token: verifyToken });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  const tenant = verified.data.tenant as string;
  const owner = verified.cookie;
  assert.match(owner, /^cc_session=/);
  assert.equal((await call('/signup/verify', '', 'POST', { token: verifyToken })).data.code, 'link_invalid');

  const me = (await call('/me', owner)).data;
  assert.equal(me.subject, email);
  assert.equal(me.name, 'Robin Okafor');
  assert.equal(me.firstName, 'Robin');
  const [workspace] = (await call('/me/tenants', owner)).data;
  assert.deepEqual({ id: workspace.id, name: workspace.displayName, role: workspace.role, available: workspace.available },
    { id: tenant, name: 'Harbor Support Co', role: 'admin', available: true });
  const context = (await call(`/tenants/${tenant}/context`, owner)).data;
  assert.equal(context.plan, 'professional');
  assert.equal(context.seats, 50);
  assert.ok(context.modules.includes('campaigns') && !context.modules.includes('exports'), context.modules.join());
  const days = (Date.parse(context.trialEndsAt) - Date.now()) / 86_400_000;
  assert.ok(days > 13.9 && days <= 14, `trial ends in ${days} days`);

  // Another account cannot see the new workspace.
  const jordan = credentials.find((item) => item.user === 'jordan')!;
  const other = (await call('/sign-in', '', 'POST', jordan)).cookie;
  assert.equal((await call(`/tenants/${tenant}/context`, other)).status, 404);

  // Signing up again answers the same, and the email says an account exists instead of opening another workspace.
  assert.deepEqual((await call('/signup', '', 'POST', form)).data, { sent: true });
  const again = (await mail(email)).at(-1)!;
  assert.equal(again.subject, 'You already have an account');
  assert.equal(linkIn(again, '/verify'), undefined);

  // Email sign-in, case-insensitive; a wrong password is the same answer as an unknown account.
  assert.equal((await call('/sign-in', '', 'POST', { user: email.toUpperCase(), password: form.password })).status, 200);
  assert.equal((await call('/sign-in', '', 'POST', { user: email, password: 'wrong password here' })).data.code, 'invalid_credentials');
  assert.equal((await call('/sign-in', '', 'POST', { user: 'nobody@example.test', password: form.password })).data.code, 'invalid_credentials');

  // Forgot password: an unknown address answers the same and gets no email.
  assert.deepEqual((await call('/password/forgot', '', 'POST', { email: 'nobody@example.test' })).data, { sent: true });
  assert.equal((await mail('nobody@example.test')).length, 0);
  assert.deepEqual((await call('/password/forgot', '', 'POST', { email })).data, { sent: true });
  const resetToken = linkIn((await mail(email)).at(-1), '/reset-password');
  assert.ok(resetToken, 'the email carries a reset link');
  assert.equal((await call('/password/reset', '', 'POST', { token: resetToken, password: 'short' })).data.code, 'weak_password');
  const reset = await call('/password/reset', '', 'POST', { token: resetToken, password: 'a brand new passphrase' });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  assert.equal((await call('/me', owner)).status, 401, 'a reset ends the older sessions');
  assert.equal((await call('/me', reset.cookie)).status, 200, 'and signs in on this one');
  assert.equal((await call('/password/reset', '', 'POST', { token: resetToken, password: 'another passphrase!' })).data.code, 'link_invalid');
  assert.equal((await call('/sign-in', '', 'POST', { user: email, password: form.password })).status, 401);
  const fresh = (await call('/sign-in', '', 'POST', { user: email, password: 'a brand new passphrase' })).cookie;

  const db = new pg.Client({ database: process.env.PGDATABASE ?? 'contact_center' });
  await db.connect();
  try {
    // The member page address is the person's name, never the email.
    const { rows: [member] } = await db.query('SELECT slug FROM dashboard.memberships WHERE tenant_id=$1', [tenant]);
    assert.equal(member.slug, 'robin-okafor');
    // Nothing secret is stored in the clear.
    const { rows: [stored] } = await db.query('SELECT count(*)::int AS n FROM dashboard.signup_requests WHERE token_hash=$1 OR password_hash=$2', [verifyToken, form.password]);
    assert.equal(stored.n, 0);

    await db.query("UPDATE dashboard.subscriptions SET trial_ends_at = now() - interval '1 minute' WHERE tenant_id=$1", [tenant]);
    const ended = await call(`/tenants/${tenant}/context`, fresh);
    assert.equal(ended.status, 403);
    assert.equal(ended.data.code, 'trial_ended');
    const [listed] = (await call('/me/tenants', fresh)).data;
    assert.equal(listed.available, false);
    assert.equal(listed.trialEnded, true);
    assert.equal((await call(`/tenants/${tenant}/overview`, fresh)).status, 403);
  } finally {
    await db.end();
  }
});
