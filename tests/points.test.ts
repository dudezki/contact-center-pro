import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTiers, metrics, price, readTiers } from '../server/finance.ts';

// Incentive pricing (server/finance.ts, migration 035): points per track, tiers and their multiplier.
const counts = (values: Partial<Record<string, number>>) =>
  Object.fromEntries(metrics.map((item) => [item.key, values[item.key] ?? 0])) as Parameters<typeof price>[0];
const rules = { currency: 'USD', amountPerPoint: 0.5, minPoints: 25, tiers: defaultTiers,
  rules: metrics.map((item) => ({ metric: item.key, points: item.points, active: true })) };

test('below the threshold: no tier, no multiplier, the first tier is next', () => {
  const priced = price(counts({ calls_answered: 10 }), rules);
  assert.equal(priced.totalPoints, 10);
  assert.equal(priced.qualifies, false);
  assert.equal(priced.tier, null);
  assert.equal(priced.multiplier, 1);
  assert.deepEqual(priced.nextTier, { name: 'Bronze', minPoints: 25, multiplier: 1, needed: 15 });
  assert.equal(priced.amount, 5);
});

test('the highest tier reached sets the multiplier on the amount', () => {
  // 20 calls (20) + 4 SQL (32) + 2 won (30) + 3 CSAT (12) = 94 points: Silver (60), Gold next at 120.
  const priced = price(counts({ calls_answered: 20, leads_sql: 4, leads_won: 2, csat_positive: 3 }), rules);
  assert.equal(priced.totalPoints, 94);
  assert.equal(priced.tier?.name, 'Silver');
  assert.equal(priced.multiplier, 1.1);
  assert.equal(priced.amount, Math.round(94 * 0.5 * 1.1 * 100) / 100);
  assert.deepEqual(priced.trackPoints, { all: 20, inbound: 12, outbound: 62 });
  assert.equal(priced.nextTier?.name, 'Gold');
  assert.equal(priced.nextTier?.needed, 26);
});

test('inactive metrics earn nothing and the top tier has no next tier', () => {
  const off = { ...rules, rules: rules.rules.map((rule) => ({ ...rule, active: rule.metric !== 'leads_won' })) };
  const priced = price(counts({ leads_won: 10, calls_answered: 130 }), off);
  assert.equal(priced.totalPoints, 130);
  assert.ok(!priced.lines.some((line) => line.metric === 'leads_won'));
  assert.equal(priced.tier?.name, 'Gold');
  assert.equal(priced.nextTier, null);
});

test('tiers are validated: 1 to 5, rising points, multipliers 1 to 5 and not falling, unique names', () => {
  assert.deepEqual(readTiers([{ name: ' Base ', minPoints: 0, multiplier: 1 }, { name: 'Top', minPoints: 50, multiplier: 1.555 }]),
    [{ name: 'Base', minPoints: 0, multiplier: 1 }, { name: 'Top', minPoints: 50, multiplier: 1.56 }]);
  const bad = [
    [],
    Array.from({ length: 6 }, (_, index) => ({ name: 'T' + index, minPoints: index * 10, multiplier: 1 })),
    [{ name: 'A', minPoints: 10, multiplier: 1 }, { name: 'B', minPoints: 10, multiplier: 1.2 }],
    [{ name: 'A', minPoints: 10, multiplier: 1.5 }, { name: 'B', minPoints: 20, multiplier: 1.2 }],
    [{ name: 'A', minPoints: 10, multiplier: 1 }, { name: 'a', minPoints: 20, multiplier: 1.2 }],
    [{ name: 'A', minPoints: 10, multiplier: 0.5 }],
    [{ name: '', minPoints: 10, multiplier: 1 }],
    [{ name: 'A', minPoints: 1.5, multiplier: 1 }],
    'Gold'
  ];
  for (const value of bad) assert.throws(() => readTiers(value), /invalid_tiers/, JSON.stringify(value));
});
