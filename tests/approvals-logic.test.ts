import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFields, eligibleApprovers, flowsFor, matchRules, norm, stepComplete, type Rule } from '../server/approval-logic.ts';
import { entry, register, registered, removed } from '../server/approval-registry.ts';

// The pure parts of approvals (server/approval-logic.ts, docs/27-approvals.md).
const rule = (id: string, action: Rule['action'], field: string | null = null, flowId: string | null = null): Rule => ({ id, action, field, flowId });

test('norm: empty is null, objects compare whatever their key order', () => {
  assert.equal(norm(''), null);
  assert.equal(norm(undefined), null);
  assert.equal(norm(false), 'false');
  assert.equal(norm(3), '3');
  assert.equal(norm({ b: 1, a: [2, { d: 1, c: 2 }] }), norm({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test('changedFields: only real changes count, and a key the record does not know counts as changed', () => {
  const current = { name: 'Ana', doNotCall: 'false', email: null };
  assert.deepEqual(changedFields({ name: 'Ana', doNotCall: true }, current), ['doNotCall']);
  assert.deepEqual(changedFields({ email: '' }, current), []);
  // Fails closed: a field the module forgot to report is treated as changed, so a whole-record rule still holds it.
  assert.deepEqual(changedFields({ brandNew: 'x' }, current), ['brandNew']);
});

test('matchRules: field rules match only their field; whole-record rules match any real change', () => {
  const rules = [rule('dnc', 'update', 'doNotCall', 'f1'), rule('any', 'update'), rule('del', 'delete')];
  assert.deepEqual(matchRules(rules, 'update', ['name']).map((r) => r.id), ['any']);
  assert.deepEqual(matchRules(rules, 'update', ['doNotCall']).map((r) => r.id), ['any', 'dnc']);
  assert.deepEqual(matchRules(rules, 'update', []), []);
  assert.deepEqual(matchRules(rules, 'delete', []).map((r) => r.id), ['del']);
  assert.deepEqual(matchRules(rules, 'create', []), []);
  assert.deepEqual(matchRules([rule('odd', 'create', 'name')], 'create', []), []);
});

test('flowsFor: each flow once, in rule order; no flow means the default, and no default the built-in step', () => {
  const matched = [rule('a', 'update', null, null), rule('b', 'update', 'x', 'f2'), rule('c', 'update', 'y', 'f2'), rule('d', 'update', 'z', 'def')];
  assert.deepEqual(flowsFor(matched, 'def'), ['def', 'f2']);
  assert.deepEqual(flowsFor(matched.slice(0, 1), null), [null]);
});

test('stepComplete: any needs one of its approvers, all needs every one', () => {
  assert.equal(stepComplete('any', ['u1', 'u2'], ['u2']), true);
  assert.equal(stepComplete('any', ['u1', 'u2'], ['someone-else']), false);
  assert.equal(stepComplete('all', ['u1', 'u2'], ['u1']), false);
  assert.equal(stepComplete('all', ['u1', 'u2'], ['u2', 'u1', 'u1']), true);
  assert.equal(stepComplete('all', [], []), false);
});

test('eligibleApprovers: never the requester; admins stand in when nobody else is eligible', () => {
  const eligible = new Set(['lead', 'admin', 'me']);
  assert.deepEqual(eligibleApprovers(['lead', 'me', 'lead', 'viewer'], eligible, ['admin'], 'me'), ['lead']);
  assert.deepEqual(eligibleApprovers(['me'], eligible, ['admin', 'me'], 'me'), ['admin']);
  assert.deepEqual(eligibleApprovers(['viewer'], eligible, ['me'], 'me'), []);
});

test('registry: modules register their own records, checked when they load', async () => {
  // Loading a module registers its records (server/crm.ts and others do this at the end of the file).
  await import('../server/crm.ts');
  assert.equal(entry('crm.contact')?.module, 'CRM');
  assert.ok(entry('crm.contact')!.fields.some((field) => field.key === 'doNotCall'));
  const base = { module: 'Test', label: 'Thing', actions: ['update' as const], fields: [{ key: 'a', label: 'A' }], readAction: 'crm' as const, lock: 'thing',
    current: async () => null, apply: async () => ({}) };
  assert.throws(() => register({ ...base, entity: 'crm.contact', version: 1 }), /registered_twice/);
  assert.throws(() => register({ ...base, entity: 'Bad Entity', version: 1 }));
  assert.throws(() => register({ ...base, entity: 'test.thing', version: 0 }));
  assert.throws(() => register({ ...base, entity: 'test.dupe', version: 1, fields: [{ key: 'a', label: 'A' }, { key: 'a', label: 'Again' }] }));
  assert.equal(registered().some((item) => item.entity === 'test.thing'), false);
  // A record no module offers any more still has a label for old requests.
  assert.equal(removed('gone.thing').label, 'gone.thing');
});
