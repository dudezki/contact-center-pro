// The step planner (server/planner.ts): every question gets a plan, steps tick it off, and what never ran is
// skipped rather than reported as done.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanTracker, planFor, type PlanItem } from '../server/planner.ts';

const tools = [{ name: 'call_floor', label: 'Call dashboard' }, { name: 'list_campaigns', label: 'Campaigns' }];
const step = (id: string, kind: string, label: string, status: 'running' | 'done' | 'error' = 'running', parent?: string) => ({ id, kind, label, status, parent, ...(parent ? { agent: 'Billing Bot' } : {}) });

test('plans from the question: page, files, matched sources, then the answer', () => {
  const plan = planFor({ question: 'How are the queues doing?', files: [{ name: 'shot.png' }], page: { title: 'Analytics' }, tools, model: true });
  assert.deepEqual(plan.map((item) => item.label), ['Understand the question', 'Read the page you’re on: Analytics', 'Look at shot.png', 'Read Call dashboard', 'Write the answer']);
  assert.equal(plan[0]!.status, 'running');
});

test('with a model and no keyword match, keeps an open slot for reads', () => {
  const plan = planFor({ question: 'anything odd?', files: [], page: null, tools, model: true });
  assert.ok(plan.some((item) => item.expects === '*'));
  assert.ok(!planFor({ question: 'anything odd?', files: [], page: null, tools, model: false }).some((item) => item.expects === '*'));
});

test('steps tick the plan off; unforeseen reads and agents are added; unused items are skipped', () => {
  let last: PlanItem[] = [];
  const tracker = createPlanTracker((plan) => { last = plan; });
  tracker.start(planFor({ question: 'campaigns and calls', files: [], page: null, tools, model: true }));
  tracker.step(step('a', 'read', 'Reading Campaigns'));
  assert.equal(last.find((item) => item.label === 'Read Campaigns')!.status, 'running');
  assert.equal(last[0]!.status, 'done');
  tracker.step(step('a', 'read', 'Reading Campaigns', 'done'));
  tracker.step(step('b', 'read', 'Reading Leads', 'done'));
  tracker.step(step('c', 'agent', 'Asking Billing Bot'));
  tracker.step(step('d', 'read', 'Reading Quality', 'done', 'c'));
  assert.ok(last.find((item) => item.label === 'Read Leads')!.added);
  assert.equal(last.find((item) => item.kind === 'agent')!.label, 'Assigned to Billing Bot');
  assert.ok(!last.some((item) => item.label === 'Read Quality'), 'an agent’s own steps nest, they are not plan items');
  tracker.writing(true);
  assert.equal(last.at(-1)!.status, 'running');
  tracker.step(step('e', 'read', 'Reading Call dashboard', 'done', 'c'));
  assert.equal(last.find((item) => item.label === 'Read Call dashboard')!.via, 'Billing Bot', 'a planned read an agent did is credited to it');
  tracker.credit(['Campaigns', 'Quality'], 'Cara');
  assert.equal(last.find((item) => item.label === 'Read Campaigns')!.via, undefined, 'credit leaves items the assistant already read');
  const unused = createPlanTracker(() => {});
  unused.start(planFor({ question: 'campaigns', files: [], page: null, tools, model: true }));
  unused.credit(['Campaigns'], 'Cara');
  const credited = unused.finish(true).find((item) => item.label === 'Read Campaigns')!;
  assert.deepEqual([credited.status, credited.via], ['done', 'Cara']);
  const idle = createPlanTracker(() => {});
  idle.start(planFor({ question: 'campaigns', files: [], page: null, tools, model: true }));
  assert.equal(idle.finish(true).find((item) => item.label === 'Read Campaigns')!.status, 'skipped');
  const final = tracker.finish(true);
  assert.equal(final.find((item) => item.label === 'Read Call dashboard')!.status, 'done');
  assert.equal(final.find((item) => item.kind === 'agent')!.status, 'done');
  assert.equal(final.at(-1)!.status, 'done');
});
