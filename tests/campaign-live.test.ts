// Live and idle state of the Inbound and Outbound campaign lists (web/campaign-live.ts).
// Run with: node --test tests/campaign-live.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockText, filterCounts, isLive, liveChip, liveSummary, longestSeconds, matchesSearch, toggleAction, visibleRows, type LiveRow } from '../web/campaign-live.ts';

const now = Date.parse('2026-12-03T10:00:00Z');
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
const row = (over: Partial<LiveRow> = {}): LiveRow => ({ name: 'Billing hotline', direction: 'inbound', status: 'active', onCall: 0, onCallSince: null, pacing: null,
  number: '+1 (555) 010-2400', queue: 'Billing', manager: 'Maya Reyes', aiAgent: null, ...over });

test('a campaign is live with at least one ringing or connected call, idle otherwise', () => {
  assert.equal(isLive(row({ onCall: 1, onCallSince: ago(5) })), true);
  assert.equal(isLive(row({ onCall: 0 })), false);
});

test('the live chip counts calls and shows the longest as mm:ss, ticking with the clock', () => {
  const live = row({ onCall: 2, onCallSince: ago(83) });
  assert.equal(liveChip(live, now), '2 on call · 01:23');
  assert.equal(liveChip(live, now + 1000), '2 on call · 01:24');
  assert.equal(liveChip(row(), now), null);
});

test('clock text pads minutes, switches to hours, and never goes negative', () => {
  assert.equal(clockText(9), '00:09');
  assert.equal(clockText(3725), '1:02:05');
  assert.equal(clockText(-4), '00:00');
  // A start a little in the future (clock skew) reads as zero, not negative.
  assert.equal(longestSeconds(row({ onCall: 1, onCallSince: ago(-3) }), now), 0);
  assert.equal(longestSeconds(row({ onCall: 1, onCallSince: 'not a date' }), now), null);
});

test('segmented filter counts and search', () => {
  const rows = [
    row({ name: 'A', onCall: 1, onCallSince: ago(10) }), row({ name: 'B' }), row({ name: 'C', status: 'paused' }),
    row({ name: 'D', status: 'draft' }), row({ name: 'E', status: 'completed', number: '+1 800 555 0199' })
  ];
  assert.deepEqual(filterCounts(rows), { all: 5, live: 1, running: 2, paused: 2, completed: 1 });
  assert.deepEqual(visibleRows(rows, 'live', '').map((item) => item.name), ['A']);
  assert.deepEqual(visibleRows(rows, 'all', '8005550199').map((item) => item.name), ['E']);
  assert.equal(matchesSearch(row(), 'billing'), true);
  assert.equal(matchesSearch(row(), 'maya'), true);
  assert.equal(matchesSearch(row(), 'nothing'), false);
});

test('inbound stat caption: campaigns live and the longest call across them', () => {
  const rows = [row({ onCall: 2, onCallSince: ago(30) }), row({ onCall: 1, onCallSince: ago(125) }), row()];
  assert.deepEqual(liveSummary(rows, 'inbound', now), { calls: 3, live: 2, caption: '2 campaigns · longest 02:05' });
  assert.deepEqual(liveSummary([row()], 'inbound', now), { calls: 0, live: 0, caption: '0 campaigns' });
});

test('outbound stat caption: busy lines out of the running campaigns\' lines', () => {
  const rows = [
    row({ direction: 'outbound', pacing: 5, onCall: 3, onCallSince: ago(20) }),
    row({ direction: 'outbound', pacing: 3 }),
    // Paused mid-call: its busy line still counts, its pacing does not.
    row({ direction: 'outbound', status: 'paused', pacing: 4, onCall: 1, onCallSince: ago(40) })
  ];
  assert.equal(liveSummary(rows, 'outbound', now).caption, '4 of 9 lines busy');
});

test('row menu status action', () => {
  assert.deepEqual(toggleAction('draft'), { label: 'Start', to: 'active' });
  assert.deepEqual(toggleAction('active'), { label: 'Pause', to: 'paused' });
  assert.deepEqual(toggleAction('paused'), { label: 'Resume', to: 'active' });
  assert.equal(toggleAction('completed'), null);
});
