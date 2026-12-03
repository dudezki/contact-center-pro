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
  // The tier reached sets the multiplier; below the threshold there is none.
  assert.equal(busiest.amount, Math.round(busiest.totalPoints * view.data.amountPerPoint * busiest.multiplier * 100) / 100);
  assert.equal(busiest.multiplier, busiest.tier?.multiplier ?? 1);
  assert.deepEqual(Object.keys(view.data.funnel).sort(), ['csat', 'mql', 'sql', 'uncredited', 'won']);
  assert.equal((await call(`${F}/points/2026-02-30~2026-03-01`, finance)).status, 400);

  const created = await call(F + '/quotes', finance, 'POST', { agentId: busiest.id, ...range });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const [{ id, number }] = created.data.quotes;
  const detail = await call(`${F}/quotes/inc-${number}`, finance);
  assert.equal(detail.data.quote.status, 'draft');
  assert.equal(detail.data.quote.totalPoints, busiest.totalPoints);
  assert.deepEqual([detail.data.quote.tier, detail.data.quote.multiplier], [busiest.tier?.name ?? null, busiest.multiplier]);
  // Generating again refreshes the same draft.
  const again = await call(F + '/quotes', finance, 'POST', { agentId: busiest.id, ...range });
  assert.deepEqual([again.data.quotes[0].number, again.data.quotes[0].refreshed], [number, true]);

  const approved = await call(`${F}/quotes/${id}`, finance, 'PATCH', { note: 'Payroll run', status: 'approved' });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.quote.status, 'approved');
  assert.equal(approved.data.quote.approvedByName, 'Felix Moreno', 'shown by name (scripts/seed-names.ts), not the ns-finance sign-in');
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
  // Tiers: saved with the rules, validated, and kept when a save leaves them out.
  const tiers = [{ name: 'Starter', minPoints: 10, multiplier: 1 }, { name: 'Star', minPoints: 200, multiplier: 2 }];
  assert.equal((await call(F + '/rules', finance, 'PUT', { ...rules, tiers: [{ name: 'A', minPoints: 50, multiplier: 2 }, { name: 'B', minPoints: 40, multiplier: 3 }] })).status, 400);
  assert.deepEqual((await call(F + '/rules', finance, 'PUT', { ...rules, tiers })).data.tiers, tiers);
  assert.deepEqual((await call(F + '/rules', finance, 'PUT', { currency: rules.currency, amountPerPoint: rules.amountPerPoint, minPoints: rules.minPoints, rules: rules.rules })).data.tiers, tiers);
  await call(F + '/rules', finance, 'PUT', { currency: rules.currency, amountPerPoint: rules.amountPerPoint, minPoints: rules.minPoints, rules: rules.rules, tiers: rules.tiers });
});

test('customer ratings and lead stages feed the points', async () => {
  const quality = await signIn('ns-quality');
  const agent = await signIn('ns-agent');
  const manager = await signIn('ns-manager');
  const finance = await signIn('ns-finance');
  const [northstar] = (await call('/me/tenants', quality)).data;
  const N = `/tenants/${northstar.id}`;

  // Quality records a rating for a conversation; the agent it belongs to sees it, other agents' ratings stay hidden.
  type Row = { id: string; assignedUserId: string | null };
  // An agent's list holds only their own conversations.
  const [own] = (await call(N + '/conversations', agent)).data as Row[];
  const other = ((await call(N + '/conversations', quality)).data as Row[]).find((item) => item.assignedUserId && item.assignedUserId !== own?.assignedUserId);
  assert.ok(own && other, 'the demo has conversations for ns-agent and for others');
  assert.equal((await call(N + '/ratings', quality, 'POST', { conversationId: own.id, score: 6 })).status, 400);
  assert.equal((await call(N + '/ratings', quality, 'POST', { conversationId: own.id, callId: own.id, score: 5 })).status, 400);
  assert.equal((await call(N + '/ratings', agent, 'POST', { conversationId: own.id, score: 5 })).status, 403);
  const rated = await call(N + '/ratings', quality, 'POST', { conversationId: own.id, score: 5, comment: 'Thanked the agent' });
  assert.equal(rated.status, 200, JSON.stringify(rated.data));
  const seen = (await call(`${N}/ratings/conversation/${own.id}`, agent)).data;
  assert.deepEqual([seen.rating.score, seen.canRate], [5, false]);
  assert.equal((await call(`${N}/ratings/conversation/${other.id}`, agent)).status, 404);
  assert.equal((await call(`${N}/ratings/conversation/${other.id}`, quality)).data.canRate, true);

  // A lead moved to MQL records the stage once.
  const people = (await call(N + '/contacts', manager)).data.people as { id: string; leadStatus: string | null }[];
  const person = people.find((item) => !item.leadStatus);
  assert.ok(person, 'a contact without a lead');
  const lead = (await call(N + '/leads', manager, 'POST', { personId: person.id })).data;
  assert.equal((await call(N + '/leads/' + lead.id, manager, 'PATCH', { status: 'mql' })).data.status, 'mql');
  const today = new Date().toISOString().slice(0, 10);
  const before = (await call(`${N}/finance/points/${today}~${today}`, finance)).data.funnel;
  assert.equal((await call(N + '/leads/' + lead.id, manager, 'PATCH', { status: 'contacted' })).status, 200);
  assert.equal((await call(N + '/leads/' + lead.id, manager, 'PATCH', { status: 'mql' })).status, 200);
  const after = (await call(`${N}/finance/points/${today}~${today}`, finance)).data.funnel;
  assert.equal(after.mql, before.mql, 'moving back and forth does not record MQL twice');
  assert.ok(after.mql >= 1);
  assert.ok(after.csat.ratings >= 1);
});
