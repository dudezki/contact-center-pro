// Finance demo (docs/19-finance-incentives.md): the ns-finance account in Northstar and a few incentive quotes priced
// from the seeded call floor. Safe to run on every deploy (scripts/vercel-db.ts): the account is added once, and
// quotes only to a workspace that has never had one (no quotes and no incentive audit entries).
import type pg from 'pg';
import { randomBytes } from 'node:crypto';
import { passwordHash } from '../server/auth.ts';
import { agentCounts, defaultPeriod, defaultTiers, metrics, price } from '../server/finance.ts';

export async function seedFinance(db: pg.Client | pg.PoolClient) {
  const credentials: { user: string; password: string }[] = [];
  const { rows: [tenant] } = await db.query("SELECT id FROM dashboard.tenants WHERE slug = 'northstar'");
  if (!tenant) return credentials;
  const ns = tenant.id as string;
  let { rows: [user] } = await db.query("SELECT id FROM dashboard.users WHERE issuer = 'local-synthetic' AND subject = 'ns-finance'");
  if (!user) {
    ({ rows: [user] } = await db.query("INSERT INTO dashboard.users (issuer, subject) VALUES ('local-synthetic', 'ns-finance') RETURNING id"));
    const password = randomBytes(12).toString('base64url');
    const salt = randomBytes(16).toString('hex');
    await db.query('INSERT INTO dashboard.demo_credentials VALUES ($1,$2,$3) ON CONFLICT (user_id) DO NOTHING', [user.id, salt, await passwordHash(password, salt)]);
    credentials.push({ user: 'ns-finance', password });
  }
  await db.query("INSERT INTO dashboard.memberships VALUES ($1,$2,'finance',true) ON CONFLICT DO NOTHING", [ns, user.id]);
  const { rows: [state] } = await db.query(`SELECT
      EXISTS (SELECT 1 FROM dashboard.incentive_quotes WHERE tenant_id = $1) AS present,
      EXISTS (SELECT 1 FROM dashboard.audit WHERE tenant_id = $1 AND action LIKE 'incentive.%') AS touched`, [ns]);
  if (state.present || state.touched) return credentials;
  const rules = { currency: 'USD', amountPerPoint: 0.75, minPoints: 25, tiers: defaultTiers, rules: metrics.map((item) => ({ metric: item.key, points: item.points, active: true })) };
  await db.query(`INSERT INTO dashboard.finance_settings (tenant_id, currency, amount_per_point, min_points, updated_by)
    VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [ns, rules.currency, rules.amountPerPoint, rules.minPoints, user.id]);
  const range = defaultPeriod();
  const counts = await agentCounts(db as never, ns, range);
  const { rows: agents } = await db.query(`SELECT m.user_id AS id FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
    WHERE m.tenant_id = $1 AND m.active AND m.role = 'agent' ORDER BY u.subject`, [ns]);
  let number = 1000;
  for (const agent of agents) {
    const own = counts.get(agent.id);
    if (!own) continue;
    const priced = price(own, rules);
    if (!priced.qualifies && number > 1000) continue;
    number++;
    // The first quote is approved, so the list shows both states.
    const approved = number === 1001;
    await db.query(`INSERT INTO dashboard.incentive_quotes (tenant_id, number, agent_id, period_start, period_end, lines, total_points,
        amount_per_point, amount, currency, status, note, created_by, approved_by, approved_at, tier, multiplier)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [ns, number, agent.id, range.from, range.to, JSON.stringify(priced.lines), priced.totalPoints, rules.amountPerPoint, priced.amount,
        rules.currency, approved ? 'approved' : 'draft', approved ? 'Approved for the end-of-month payroll run.' : '', user.id,
        approved ? user.id : null, approved ? new Date() : null, priced.tier?.name ?? null, priced.multiplier]);
  }
  return credentials;
}
