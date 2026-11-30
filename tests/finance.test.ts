import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Finance (server/finance.ts): only finance users and admins see points and quotes; quotes go draft, then approved.
const origin = process.env.CHECK_URL ?? 'http://127.0.0.1:4173';
if (!process.env.TEST_CREDENTIALS) throw new Error('Use scripts/check-local.sh to create disposable demo credentials');
const credentials = JSON.parse(await readFile(process.env.TEST_CREDENTIALS, 'utf8')) as { user: string; password: string }[];

async function call(path: string, cookie = '', method = 'GET', body = {}) {
  const res = await fetch(origin + '/api' + path, {
    method, headers: { cookie, ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin, 'x-dashboard-action': '1' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
  });
  return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
}
async function signIn(user: string) {
  const account = credentials.find((item) => item.user === user);
  assert.ok(account, user);
  let res = await fetch(origin + '/api/sign-in', { method: 'POST', headers: { 'content-type': 'application/json', origin, 'x-dashboard-action': '1' }, body: JSON.stringify(account) });
  if (res.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    res = await fetch(origin + '/api/sign-in', { method: 'POST', headers: { 'content-type': 'application/json', origin, 'x-dashboard-action': '1' }, body: JSON.stringify(account) });
  }
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie')!.split(';')[0];
}

test('finance: points, quotes and rules, limited to finance users and admins', async () => {
  const finance = await signIn('ns-finance');
  const agent = await signIn('ns-agent');
  const manager = await signIn('ns-manager');
  const [northstar] = (await call('/me/tenants', finance)).data;
  const F = `/tenants/${northstar.id}/finance`;
  const context = (await call(`/tenants/${northstar.id}/context`, finance)).data;
  assert.equal(context.role, 'finance');
  assert.ok(context.permissions.includes('finance_manage'));

  for (const cookie of [agent, manager]) {
    assert.equal((await call(F + '/points', cookie)).status, 403);
    assert.equal((await call(F + '/quotes', cookie)).status, 403);
    assert.equal((await call(F + '/quotes', cookie, 'POST', { all: true, from: '2026-01-01', to: '2026-01-31' })).status, 403);
  }

  const seeded = await call(F + '/quotes', finance);
  assert.equal(seeded.status, 200);
  assert.ok(seeded.data.quotes.some((quote: { status: string }) => quote.status === 'approved'), 'the demo has an approved quote');

  const today = new Date().toISOString().slice(0, 10);
  const range = { from: new Date(Date.now() - 300 * 86_400_000).toISOString().slice(0, 10), to: today };
  const view = await call(`${F}/points/${range.from}~${range.to}`, finance);
  assert.equal(view.status, 200, JSON.stringify(view.data));
  const busiest = [...view.data.agents].sort((a, b) => b.totalPoints - a.totalPoints)[0];
  assert.ok(busiest.totalPoints > 0);
  assert.equal(busiest.amount, Math.round(busiest.totalPoints * view.data.amountPerPoint * 100) / 100);
  assert.equal((await call(`${F}/points/2026-02-30~2026-03-01`, finance)).status, 400);

  const created = await call(F + '/quotes', finance, 'POST', { agentId: busiest.id, ...range });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const [{ id, number }] = created.data.quotes;
  const detail = await call(`${F}/quotes/inc-${number}`, finance);
  assert.equal(detail.data.quote.status, 'draft');
  assert.equal(detail.data.quote.totalPoints, busiest.totalPoints);
  // Generating again refreshes the same draft.
  const again = await call(F + '/quotes', finance, 'POST', { agentId: busiest.id, ...range });
  assert.deepEqual([again.data.quotes[0].number, again.data.quotes[0].refreshed], [number, true]);

  const approved = await call(`${F}/quotes/${id}`, finance, 'PATCH', { note: 'Payroll run', status: 'approved' });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.quote.status, 'approved');
  assert.equal(approved.data.quote.approvedByName, 'ns-finance');
  assert.equal((await call(F + '/quotes', finance, 'POST', { agentId: busiest.id, ...range })).status, 409);
  assert.equal((await call(`${F}/quotes/${id}`, finance, 'PATCH', { note: 'Changed' })).status, 409);
  assert.equal((await call(`${F}/quotes/${id}`, finance, 'DELETE')).status, 404);

  // Rule changes apply to new quotes only.
  const rules = (await call(F + '/rules', finance)).data;
  const doubled = await call(F + '/rules', finance, 'PUT', { currency: 'EUR', amountPerPoint: rules.amountPerPoint * 2, minPoints: rules.minPoints, rules: rules.rules });
  assert.equal(doubled.status, 200, JSON.stringify(doubled.data));
  assert.equal((await call(`${F}/quotes/inc-${number}`, finance)).data.quote.currency, 'USD');
  assert.equal((await call(F + '/rules', finance, 'PUT', { ...rules, currency: 'euro' })).status, 400);
  assert.equal((await call(F + '/rules', manager, 'PUT', rules)).status, 403);
  await call(F + '/rules', finance, 'PUT', { currency: rules.currency, amountPerPoint: rules.amountPerPoint, minPoints: rules.minPoints, rules: rules.rules });
});
