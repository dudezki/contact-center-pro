import assert from 'node:assert/strict';
import test from 'node:test';
import { formatters, help, topicsFor } from '../server/basic.ts';

const all = new Set(['workload_overview', 'call_floor', 'list_campaigns', 'list_leads', 'quality_scorecards', 'team_performance', 'list_prospect_lists', 'list_contacts']);
const agent = new Set(['workload_overview', 'call_floor', 'list_campaigns', 'quality_scorecards']);

test('basic mode picks topics the caller can see', () => {
  assert.deepEqual(topicsFor('Which queue needs attention right now?', all), ['calls']);
  assert.deepEqual(topicsFor('Summarize how the active campaigns are doing.', all), ['campaigns']);
  assert.deepEqual(topicsFor('Who are the top performers this week, and who needs coaching?', all), ['performance']);
  assert.deepEqual(topicsFor('Which open leads should we follow up first?', all), ['leads']);
  assert.deepEqual(topicsFor('Give me a quick briefing on the workspace.', all), ['briefing']);
  // An agent never gets a topic their role cannot open, even when they ask for it.
  assert.deepEqual(topicsFor('Who needs coaching?', agent), []);
  assert.deepEqual(topicsFor('Tell me a joke', all), []);
  assert.match(help(agent), /calls/);
  assert.doesNotMatch(help(agent), /leads|team performance/);
});

test('basic mode summarizes tool results without ids or contact details', () => {
  const floor = { calls: [{ status: 'queued' }, { status: 'active' }, { status: 'active' }],
    queues: [{ name: 'Sales line', waiting: 0, longestWait: 0 }, { name: 'Tech support line', waiting: 2, longestWait: 61 }],
    totals: { inbound: 10, outbound: 4, abandoned: 1, inboundAnswered: 8, withinTarget: 6 } };
  const calls = formatters.calls(floor, false);
  assert.match(calls, /2 live calls, 1 waiting, longest wait 1:01/);
  assert.match(calls, /Tech support line\*\* has 2 callers waiting/);
  assert.match(calls, /75% answered within target/);
  const leads = formatters.leads({ leads: [
    { id: 'x', name: 'Ana Cruz', company: 'Acme', phone: '+1 555 0100', status: 'qualified', updatedAt: '2026-11-01' },
    { name: 'Ben Ong', status: 'new', updatedAt: '2026-10-01' }, { name: 'Cy Lee', status: 'lost' }] }, false);
  assert.match(leads, /2 open \(1 new, 0 contacted, 1 qualified\)/);
  assert.match(leads, /- Ana Cruz, Acme \(qualified\)\n- Ben Ong \(new\)/);
  assert.doesNotMatch(leads, /555|x\b/);
  assert.match(formatters.quality({ evaluations: [{ score: 80, greeting: 5, accuracy: 3, compliance: 5, empathy: 4, resolution: 4 }], pending: [] }, true), /your average is 80%[\s\S]*Lowest area: \*\*accuracy/);
  assert.match(formatters.performance([{ subject: 'ana', handled: 5, score: 91 }, { subject: 'leo', handled: 9, score: 70 }], false), /Most handled: \*\*leo[\s\S]*Top quality: \*\*ana[\s\S]*coaching: \*\*leo/);
  assert.match(formatters.campaigns({ campaigns: [{ name: 'Spring | promo', status: 'active', live: 1, calls: 4, connected: 2, pending: 7 }] }, false), /\| Spring   promo \| 1 \| 4 \| 2 \| 7 \|/);
  assert.equal(formatters.conversations({ counts: [{ status: 'open', count: 2 }], queues: [] }, true), '**Conversations assigned to you:** 2 open, 0 pending, 0 closed.');
});
