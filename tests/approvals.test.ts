import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Approvals end to end (server/approvals.ts, docs/27-approvals.md), through scripts/check-local.sh. Test files run at
// the same time, so this one gates only a field no other test edits (a contact's X page) on a contact it adds itself,
// and removes its rule, profile and group at the end.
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
  const send = () => fetch(origin + '/api/sign-in', { method: 'POST', headers: { 'content-type': 'application/json', origin, 'x-dashboard-action': '1' }, body: JSON.stringify(account) });
  let res = await send();
  if (res.status === 429) { await new Promise((resolve) => setTimeout(resolve, 61_000)); res = await send(); }
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie')!.split(';')[0];
}

test('approvals: a gated edit waits, locks its record, walks two steps and applies as the requester', async () => {
  const admin = await signIn('ns-admin');
  const manager = await signIn('ns-manager');
  const quality = await signIn('ns-quality');
  const outsider = await signIn('atlas-admin');
  const northstar = (await call('/me/tenants', admin)).data.find((item: { displayName: string }) => item.displayName.startsWith('Northstar'));
  assert.ok(northstar, 'Northstar workspace');
  const N = `/tenants/${northstar.id}`;
  const people = (await call(N + '/approval-settings', admin)).data.people as { id: string; name: string }[];
  const me = async (cookie: string) => {
    const id = (await call('/me', cookie)).data.id as string;
    return { id, name: people.find((person) => person.id === id)!.name };
  };
  const [adminMe, managerMe, qualityMe] = [await me(admin), await me(manager), await me(quality)];

  // Who may configure: admins only; everyone has an inbox.
  assert.equal((await call(N + '/approval-settings', admin)).status, 200);
  assert.equal((await call(N + '/approval-settings', manager)).status, 403);
  assert.equal((await call(N + '/approvals', quality)).status, 200);
  const settings = (await call(N + '/approval-settings', admin)).data;
  assert.ok(settings.catalog.some((item: { entity: string }) => item.entity === 'crm.contact'));

  // A contact of this test's own, edited freely while no rule covers it.
  const contact = (await call(N + '/contacts', manager, 'POST', { name: 'Approval Testcase', phone: '+1 (303) 555-0190' })).data;
  assert.ok(contact.id);
  const X = N + '/contacts/' + contact.id;
  assert.equal((await call(X, manager, 'PATCH', { xUrl: 'https://x.com/approvalbefore' })).status, 200);

  // A group (the quality analyst cannot read contacts, so only the admin approves for it), a two-step profile, a rule.
  const group = (await call(N + '/approval-groups', admin, 'POST', { name: 'E2E sign-off', memberIds: [adminMe.id, qualityMe.id] })).data;
  assert.ok(group.id);
  assert.equal((await call(N + '/approval-groups', admin, 'POST', { name: 'E2E sign-off', memberIds: [adminMe.id] })).status, 409);
  const flow = (await call(N + '/approval-flows', admin, 'POST', { name: 'E2E two step', isDefault: false, description: 'Test profile',
    steps: [{ name: 'Lead check', userId: adminMe.id, mode: 'any' }, { name: 'Sign-off', groupId: group.id, mode: 'all' }] })).data;
  assert.ok(flow.id);
  assert.equal((await call(N + '/approval-flows', admin, 'POST', { name: 'Bad', isDefault: false, steps: [{ name: 'x', userId: adminMe.id, groupId: group.id }] })).status, 400);
  const ruleBody = { entity: 'crm.contact', action: 'update', field: 'xUrl', flowId: flow.id, active: true };
  assert.equal((await call(N + '/approval-rules', manager, 'POST', ruleBody)).status, 403);
  assert.equal((await call(N + '/approval-rules', admin, 'POST', { ...ruleBody, field: 'notAField' })).status, 400);
  assert.equal((await call(N + '/approval-rules', admin, 'POST', { ...ruleBody, entity: 'crm.nothing' })).status, 400);
  const rule = (await call(N + '/approval-rules', admin, 'POST', ruleBody)).data;
  assert.ok(rule.id);
  assert.equal((await call(N + '/approval-rules', admin, 'POST', ruleBody)).status, 409);

  try {
    // Another field of the same record is not gated.
    assert.equal((await call(X, manager, 'PATCH', { title: 'Buyer' })).status, 200);
    // Setting the same value again is not a change, so it is not held either.
    assert.equal((await call(X, manager, 'PATCH', { xUrl: 'https://x.com/approvalbefore' })).status, 200);

    // The gated change is held: 202, nothing saved, the record locked.
    const held = await call(X, manager, 'PATCH', { xUrl: 'https://x.com/approvalafter', title: 'Head buyer' });
    assert.equal(held.status, 202, JSON.stringify(held.data));
    assert.equal(held.data.approval.steps, 2);
    assert.deepEqual(held.data.approval.fields.sort(), ['title', 'xUrl']);
    const request = held.data.approval.id as string;
    const history = async () => (await call(X + '/history', manager)).data.changes as { field: string; to: string | null; by: string | null }[];
    assert.ok(!(await history()).some((item) => item.to === 'https://x.com/approvalafter'), 'nothing applied yet');
    assert.equal((await call(X, manager, 'PATCH', { title: 'Someone else' })).status, 409, 'locked while it waits');
    assert.equal((await call(X, admin, 'PATCH', { phone: '+1 (303) 555-0191' })).status, 409, 'locked for admins too');
    const lock = (await call(`${N}/approvals/lock?kind=contact&id=${contact.id}`, manager)).data;
    assert.deepEqual([lock.locked, lock.mine, lock.requestId], [true, true, request]);

    // Who sees and decides it.
    assert.equal((await call(`${N}/approvals/${request}`, quality)).status, 404, 'not an approver: the analyst cannot read contacts');
    assert.equal((await call(`${N}/approvals/${request}`, outsider)).status, 404, 'other workspaces do not see it');
    assert.equal((await call(`${N}/approvals/${request}/decide`, manager, 'POST', { decision: 'approve' })).status, 403, 'no self-approval');
    const inbox = (await call(N + '/approvals?view=review', admin)).data;
    assert.ok(inbox.requests.some((item: { id: string }) => item.id === request));
    assert.ok((await call(N + '/approvals/summary', admin)).data.toReview >= 1);
    const detail = (await call(`${N}/approvals/${request}`, admin)).data;
    assert.equal(detail.canDecide, true);
    assert.deepEqual([detail.youAsked, detail.subject, detail.youAreSubject], [false, null, false]);
    assert.equal(detail.steps.length, detail.stepCount);
    assert.ok(detail.profiles.every((name: unknown) => typeof name === 'string'));
    // The admins' "All" list (it names no caller parameter).
    const all = await call(N + '/approvals?view=all&status=any', admin);
    assert.equal(all.status, 200, JSON.stringify(all.data));
    assert.ok(all.data.requests.some((item: { id: string }) => item.id === request));
    assert.equal((await call(N + '/approvals?view=all', manager)).status, 403, 'only admins list every request');
    assert.deepEqual(detail.steps.map((step: { approvers: { name: string }[] }) => step.approvers.map((person) => person.name)), [[adminMe.name], [adminMe.name]]);
    assert.ok(detail.changes.some((change: { field: string; before: string; proposed: string }) =>
      change.field === 'xUrl' && change.before === 'https://x.com/approvalbefore' && change.proposed === 'https://x.com/approvalafter'));
    assert.equal((await call(`${N}/approvals/${request}/decide`, admin, 'POST', { decision: 'reject' })).status, 400, 'a rejection needs a reason');

    // Step one approved: on to step two, still not applied.
    assert.deepEqual((await call(`${N}/approvals/${request}/decide`, admin, 'POST', { decision: 'approve' })).data, { id: request, status: 'pending', step: 2 });
    assert.ok(!(await history()).some((item) => item.to === 'https://x.com/approvalafter'));
    // The final step applies the change, recorded as the requester's.
    const done = await call(`${N}/approvals/${request}/decide`, admin, 'POST', { decision: 'approve' });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.equal(done.data.status, 'approved');
    const applied = (await history()).find((item) => item.to === 'https://x.com/approvalafter');
    assert.ok(applied, 'applied');
    assert.equal(applied!.by, managerMe.name);
    assert.ok((await history()).some((item) => item.to === 'Head buyer'), 'the whole change applied, not only the gated field');
    assert.equal((await call(`${N}/approvals/lock?kind=contact&id=${contact.id}`, manager)).data.locked, false);

    // A rejection discards the change and tells the requester why.
    const second = await call(X, manager, 'PATCH', { xUrl: 'https://x.com/approvalno' });
    assert.equal(second.status, 202);
    await call(`${N}/approvals/${second.data.approval.id}/decide`, admin, 'POST', { decision: 'reject', reason: 'Not this account' });
    const mine = (await call(N + '/approvals?view=mine', manager)).data.requests.find((item: { id: string }) => item.id === second.data.approval.id);
    assert.equal(mine.status, 'rejected');
    assert.equal((await call(`${N}/approvals/${second.data.approval.id}`, manager)).data.reason, 'Not this account');
    assert.ok(!(await history()).some((item) => item.to === 'https://x.com/approvalno'));
    const notes = (await call(N + '/notifications', manager)).data;
    assert.ok(JSON.stringify(notes).includes('Not this account'), 'the requester is told');

    // The requester can cancel, which unlocks the record.
    const third = await call(X, manager, 'PATCH', { xUrl: 'https://x.com/approvalcancel' });
    assert.equal(third.status, 202);
    assert.equal((await call(`${N}/approvals/${third.data.approval.id}/cancel`, quality, 'POST')).status, 404);
    assert.equal((await call(`${N}/approvals/${third.data.approval.id}/cancel`, manager, 'POST')).status, 200);
    assert.equal((await call(X, manager, 'PATCH', { title: 'Buyer' })).status, 200);

    // A profile a rule uses cannot be deleted; its page shows its requests and history.
    assert.equal((await call(`${N}/approval-flows/${flow.id}`, admin, 'DELETE')).status, 409);
    const profile = (await call(`${N}/approval-flows/${flow.id}`, admin)).data;
    assert.equal(profile.summary.approved, 1);
    assert.equal(profile.summary.rejected, 1);
    assert.ok(profile.updates.some((item: { summary: string }) => item.summary === 'Created this profile'));
    assert.equal((await call(`${N}/approval-flows/${flow.id}`, manager)).status, 403);
  } finally {
    await call(`${N}/approval-rules/${rule.id}`, admin, 'DELETE');
    await call(`${N}/approval-flows/${flow.id}`, admin, 'DELETE');
    await call(`${N}/approval-groups/${group.id}`, admin, 'DELETE');
  }
  // With the rule gone, the field saves at once again.
  assert.equal((await call(X, manager, 'PATCH', { xUrl: 'https://x.com/approvalfree' })).status, 200);
});
