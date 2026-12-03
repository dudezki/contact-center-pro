// Global dialer: people dial out from any page with a caller ID an admin assigned them, within the countries
// they may call and the credit they have. Admins allocate credit and set per-minute rates per country.
//
// Rules, enforced here and in db/migrations/019_dialer.sql rather than in the browser:
// - Everything is per workspace (row-level security on dashboard.tenant_id, composite foreign keys). A person
//   reads only their own dialer state; only admins (`members`) read or change other people's.
// - Calls need the plan's Call center module, an enabled dialer account, a caller ID assigned to that person (one
//   of the workspace's synced numbers) and, for another country, international dialing for that person, limited
//   to the countries an admin picked.
// - Credit is a ledger (append-only). A call starts only when the balance covers the hold (rate × hold minutes),
//   which is held at once. Ending the call releases the hold and charges each started minute. A call can never
//   run past what the balance covered when it started, so a balance never goes below zero.
// - Calls are simulated: no audio, no carrier. They appear on the Call dashboard as the person's outbound call.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context } from './policy.ts';
import { displayName } from './names.ts';
import { callingCode, countryFor, toE164 } from '../web/dialing.ts';

const MAX_CALL_SECONDS = 3600;
const amountPattern = /^\d{1,6}(\.\d{1,4})?$/;

async function scope(db: Client, tenant: string) {
  await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
}

async function member(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id);
  if (!workspace.planModules.includes('calls')) reject(403, 'dialer_not_in_plan');
  await scope(db, tenant);
  return workspace;
}

async function admin(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'members');
  if (!workspace.planModules.includes('calls')) reject(403, 'dialer_not_in_plan');
  await scope(db, tenant);
  return workspace;
}

async function settings(db: Client, tenant: string) {
  const { rows: [row] } = await db.query(`SELECT currency, default_rate::text AS "defaultRate", hold_minutes AS "holdMinutes"
    FROM dashboard.dialer_settings WHERE tenant_id = $1`, [tenant]);
  return (row ?? { currency: 'USD', defaultRate: '0.0200', holdMinutes: 5 }) as { currency: string; defaultRate: string; holdMinutes: number };
}

const balanceOf = async (db: Client, tenant: string, user: string) => (await db.query(
  'SELECT coalesce(sum(amount), 0)::numeric(12,4)::text AS balance FROM dashboard.dialer_ledger WHERE tenant_id = $1 AND user_id = $2', [tenant, user])).rows[0].balance as string;

// Ends a live call: releases its hold and charges each started minute, capped at what it was allowed to run.
async function settle(db: Client, tenant: string, call: { id: string; user_id: string; call_id: string | null }) {
  const { rows: [ended] } = await db.query(`UPDATE dashboard.dialer_calls SET status = 'ended', ended_at = now(),
      seconds = least(max_seconds, ceil(extract(epoch FROM now() - started_at))::int),
      charge = ceil(least(max_seconds, ceil(extract(epoch FROM now() - started_at))::int) / 60.0) * rate
    WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING charge::text`, [tenant, call.id]);
  if (!ended) return;
  const { rows: [held] } = await db.query(`SELECT coalesce(sum(amount), 0)::text AS amount FROM dashboard.dialer_ledger
    WHERE tenant_id = $1 AND dialer_call_id = $2 AND kind = 'hold'`, [tenant, call.id]);
  await db.query(`INSERT INTO dashboard.dialer_ledger (tenant_id, user_id, kind, amount, dialer_call_id)
    VALUES ($1, $2, 'release', -($3::numeric), $4), ($1, $2, 'charge', -($5::numeric), $4)`, [tenant, call.user_id, held.amount, call.id, ended.charge]);
  if (call.call_id) {
    await enterTenant(db, tenant);
    await db.query(`UPDATE dashboard.calls SET status = 'ended', ended_at = now() WHERE tenant_id = $1 AND id = $2 AND status <> 'ended'`, [tenant, call.call_id]);
    await enterControl(db);
  }
}

// Calls left open past what their credit covered end on the next read, as if the line had dropped.
async function sweep(db: Client, tenant: string, user?: string) {
  const { rows } = await db.query(`SELECT id, user_id, call_id FROM dashboard.dialer_calls WHERE tenant_id = $1 AND status = 'active'
    AND started_at + make_interval(secs => max_seconds) < now() ${user ? 'AND user_id = $2' : ''}`, user ? [tenant, user] : [tenant]);
  for (const call of rows) await settle(db, tenant, call);
}

// The monthly allowance tops the balance up to at least that amount, once a month, on first use.
async function allowance(db: Client, tenant: string, user: string) {
  const { rows: [account] } = await db.query(`SELECT monthly_allowance::text AS allowance FROM dashboard.dialer_accounts
    WHERE tenant_id = $1 AND user_id = $2 AND monthly_allowance > 0
      AND (allowance_month IS NULL OR allowance_month < date_trunc('month', now())::date) FOR UPDATE`, [tenant, user]);
  if (!account) return;
  await db.query(`INSERT INTO dashboard.dialer_ledger (tenant_id, user_id, kind, amount, note)
    SELECT $1, $2, 'allowance', $3::numeric - b.balance, 'Monthly allowance'
    FROM (SELECT coalesce(sum(amount), 0) AS balance FROM dashboard.dialer_ledger WHERE tenant_id = $1 AND user_id = $2) b
    WHERE b.balance < $3::numeric`, [tenant, user, account.allowance]);
  await db.query(`UPDATE dashboard.dialer_accounts SET allowance_month = date_trunc('month', now())::date WHERE tenant_id = $1 AND user_id = $2`, [tenant, user]);
}

// ---- The person's own dialer ---------------------------------------------------------------------------------

export async function dialer(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id);
  if (!workspace.planModules.includes('calls')) return { enabled: false, reason: 'plan' };
  await scope(db, tenant);
  const { rows: [account] } = await db.query(`SELECT enabled, international, countries, default_number_id AS "defaultNumberId"
    FROM dashboard.dialer_accounts WHERE tenant_id = $1 AND user_id = $2`, [tenant, actor.id]);
  if (!account?.enabled) return { enabled: false, reason: 'not_enabled' };
  await sweep(db, tenant, actor.id);
  await allowance(db, tenant, actor.id);
  const config = await settings(db, tenant);
  const { rows: callerIds } = await db.query(`SELECT n.id, n.e164, n.label FROM dashboard.dialer_caller_ids c
    JOIN dashboard.telephony_numbers n ON n.tenant_id = c.tenant_id AND n.id = c.number_id
    WHERE c.tenant_id = $1 AND c.user_id = $2 ORDER BY n.e164`, [tenant, actor.id]);
  const { rows: calls } = await db.query(`SELECT id, caller_id AS "callerId", destination, international, rate::text, status,
      started_at AS "startedAt", ended_at AS "endedAt", seconds, charge::text, max_seconds AS "maxSeconds"
    FROM dashboard.dialer_calls WHERE tenant_id = $1 AND user_id = $2 ORDER BY started_at DESC LIMIT 10`, [tenant, actor.id]);
  return {
    enabled: true, currency: config.currency, balance: await balanceOf(db, tenant, actor.id),
    international: account.international as boolean, countries: account.countries as string[],
    callerIds, defaultNumberId: callerIds.some((item) => item.id === account.defaultNumberId) ? account.defaultNumberId : callerIds[0]?.id ?? null,
    active: calls.find((call) => call.status === 'active') ?? null,
    recent: calls.filter((call) => call.status === 'ended'),
  };
}

// Body: { to, country, numberId }. `country` is the calling code picked in the dialpad, for national numbers.
export async function startCall(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await member(db, tenant, actor);
  const { rows: [account] } = await db.query(`SELECT enabled, international, countries FROM dashboard.dialer_accounts
    WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE`, [tenant, actor.id]);
  if (!account?.enabled) reject(403, 'dialer_not_enabled');
  await sweep(db, tenant, actor.id);
  await allowance(db, tenant, actor.id);
  if ((await db.query(`SELECT 1 FROM dashboard.dialer_calls WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`, [tenant, actor.id])).rowCount) reject(409, 'call_in_progress');

  const country = typeof body.country === 'string' && /^\d{1,4}$/.test(body.country) ? body.country : '1';
  const destination = typeof body.to === 'string' && body.to.length <= 40 ? toE164(body.to, country) : null;
  if (!destination) return reject(400, 'invalid_destination');
  const numberId = typeof body.numberId === 'string' && /^[0-9a-f-]{36}$/i.test(body.numberId) ? body.numberId : '';
  const { rows: [line] } = await db.query(`SELECT n.e164, n.queue_id, n.campaign_id FROM dashboard.dialer_caller_ids c
    JOIN dashboard.telephony_numbers n ON n.tenant_id = c.tenant_id AND n.id = c.number_id
    WHERE c.tenant_id = $1 AND c.user_id = $2 AND c.number_id = $3`, [tenant, actor.id, numberId || null]);
  if (!line) return reject(403, 'caller_id_not_assigned');
  if (destination === line.e164) reject(400, 'invalid_destination');

  const code = callingCode(destination);
  const international = code !== callingCode(line.e164);
  if (international) {
    if (!account.international) reject(403, 'international_not_allowed');
    const allowed = account.countries as string[];
    if (allowed.length && !allowed.some((prefix) => destination.slice(1).startsWith(prefix))) reject(403, 'country_not_allowed');
  }

  const config = await settings(db, tenant);
  const { rows: [specific] } = await db.query(`SELECT rate::text FROM dashboard.dialer_rates WHERE tenant_id = $1 AND $2 LIKE prefix || '%'
    ORDER BY length(prefix) DESC LIMIT 1`, [tenant, destination.slice(1)]);
  const rate = specific?.rate ?? config.defaultRate;
  const { rows: [money] } = await db.query(`SELECT $1::numeric * $2 AS hold, $3::numeric AS balance,
      CASE WHEN $1::numeric = 0 THEN $4::int ELSE least($4::int, floor($3::numeric / $1::numeric)::int * 60) END AS max_seconds`,
  [rate, config.holdMinutes, await balanceOf(db, tenant, actor.id), MAX_CALL_SECONDS]);
  if (Number(money.balance) < Number(money.hold) || Number(money.max_seconds) < 60) reject(402, 'insufficient_credit');

  // The call on the floor: the number's queue, its campaign's queue, or the workspace's first queue.
  await enterTenant(db, tenant);
  const { rows: [queue] } = await db.query(`SELECT coalesce($1::uuid, (SELECT queue_id FROM dashboard.campaigns WHERE id = $2::uuid),
      (SELECT id FROM dashboard.queues ORDER BY name LIMIT 1)) AS id`, [line.queue_id, line.campaign_id]);
  let callId: string | null = null;
  if (queue?.id) {
    const masked = `+${code} ••• ${destination.slice(-4)}`;
    callId = (await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, human_id, customer, answered_at, dialer)
      VALUES ($1, $2, 'outbound', 'active', 'human', $3, $4, now(), true) RETURNING id`, [tenant, queue.id, actor.id, masked])).rows[0].id;
  }
  await enterControl(db);
  const { rows: [call] } = await db.query(`INSERT INTO dashboard.dialer_calls (tenant_id, user_id, caller_id, destination, international, rate, max_seconds, call_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, [tenant, actor.id, line.e164, destination, international, rate, money.max_seconds, callId]);
  if (Number(money.hold) > 0) {
    await db.query(`INSERT INTO dashboard.dialer_ledger (tenant_id, user_id, kind, amount, dialer_call_id) VALUES ($1, $2, 'hold', -($3::numeric), $4)`,
      [tenant, actor.id, money.hold, call.id]);
  }
  await db.query('UPDATE dashboard.dialer_accounts SET default_number_id = $3 WHERE tenant_id = $1 AND user_id = $2', [tenant, actor.id, numberId]);
  await audit(db, actor.id, tenant, 'dialer.call', correlation, call.id);
  return dialer(db, tenant, actor);
}

export async function hangUp(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await member(db, tenant, actor);
  await db.query('SELECT 1 FROM dashboard.dialer_accounts WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE', [tenant, actor.id]);
  const { rows: [call] } = await db.query(`SELECT id, user_id, call_id, status FROM dashboard.dialer_calls
    WHERE tenant_id = $1 AND id = $2 AND user_id = $3`, [tenant, id, actor.id]);
  if (!call) reject(404, 'call_not_found');
  if (call.status === 'active') await settle(db, tenant, call);
  await audit(db, actor.id, tenant, 'dialer.hang_up', correlation, id);
  return dialer(db, tenant, actor);
}

// ---- Admins --------------------------------------------------------------------------------------------------

export async function dialerAdmin(db: Client, tenant: string, actor: Actor) {
  await admin(db, tenant, actor);
  await sweep(db, tenant);
  const config = await settings(db, tenant);
  const { rows: rates } = await db.query('SELECT prefix, label, rate::text FROM dashboard.dialer_rates WHERE tenant_id = $1 ORDER BY label', [tenant]);
  const { rows: people } = await db.query(`SELECT m.user_id AS id, u.subject, ${displayName()} AS name, m.role, coalesce(a.enabled, false) AS enabled,
      coalesce(a.international, false) AS international, coalesce(a.countries, '{}') AS countries,
      coalesce(a.monthly_allowance, 0)::text AS "monthlyAllowance", a.default_number_id AS "defaultNumberId",
      coalesce((SELECT sum(amount) FROM dashboard.dialer_ledger l WHERE l.tenant_id = m.tenant_id AND l.user_id = m.user_id), 0)::numeric(12,4)::text AS balance,
      coalesce((SELECT array_agg(c.number_id) FROM dashboard.dialer_caller_ids c WHERE c.tenant_id = m.tenant_id AND c.user_id = m.user_id), '{}') AS "numberIds",
      (SELECT count(*) FROM dashboard.dialer_calls d WHERE d.tenant_id = m.tenant_id AND d.user_id = m.user_id
         AND d.started_at > date_trunc('month', now()))::int AS "callsThisMonth"
    FROM dashboard.memberships m JOIN dashboard.users u ON u.id = m.user_id
    LEFT JOIN dashboard.dialer_accounts a ON a.tenant_id = m.tenant_id AND a.user_id = m.user_id
    WHERE m.tenant_id = $1 AND m.active ORDER BY 3`, [tenant]);
  const { rows: numbers } = await db.query(`SELECT id, e164, label, provider FROM dashboard.telephony_numbers
    WHERE tenant_id = $1 AND 'voice' = ANY(capabilities) ORDER BY e164`, [tenant]);
  return { ...config, rates, people, numbers };
}

function money(value: unknown, field: string) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !amountPattern.test(text)) return reject(400, `invalid_${field}`);
  return text;
}

// Body: { currency, defaultRate, holdMinutes, rates: [{ prefix, label, rate }] } (rates replace the list).
export async function saveDialerSettings(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await admin(db, tenant, actor);
  const currency = typeof body.currency === 'string' && /^[A-Z]{3}$/.test(body.currency) ? body.currency : reject(400, 'invalid_currency');
  const defaultRate = money(body.defaultRate, 'rate');
  const hold = Number(body.holdMinutes);
  if (!Number.isInteger(hold) || hold < 1 || hold > 60) reject(400, 'invalid_hold_minutes');
  const rates = Array.isArray(body.rates) ? body.rates : reject(400, 'invalid_rates');
  if (rates.length > 300) reject(400, 'too_many_rates');
  const clean = new Map<string, { label: string; rate: string }>();
  for (const item of rates as Record<string, unknown>[]) {
    const prefix = typeof item?.prefix === 'string' && /^[1-9]\d{0,6}$/.test(item.prefix) ? item.prefix : reject(400, 'invalid_prefix');
    const label = typeof item.label === 'string' && item.label.trim() && item.label.length <= 60 ? item.label.trim() : countryFor(prefix)?.name ?? `+${prefix}`;
    clean.set(prefix, { label, rate: money(item.rate, 'rate') });
  }
  if (Number(defaultRate) > 100 || [...clean.values()].some((item) => Number(item.rate) > 100)) reject(400, 'invalid_rate');
  await db.query(`INSERT INTO dashboard.dialer_settings (tenant_id, currency, default_rate, hold_minutes, updated_by) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (tenant_id) DO UPDATE SET currency = excluded.currency, default_rate = excluded.default_rate,
      hold_minutes = excluded.hold_minutes, updated_by = excluded.updated_by, updated_at = now()`, [tenant, currency, defaultRate, hold, actor.id]);
  await db.query('DELETE FROM dashboard.dialer_rates WHERE tenant_id = $1', [tenant]);
  for (const [prefix, item] of clean) {
    await db.query('INSERT INTO dashboard.dialer_rates (tenant_id, prefix, label, rate) VALUES ($1,$2,$3,$4)', [tenant, prefix, item.label, item.rate]);
  }
  await audit(db, actor.id, tenant, 'dialer.settings', correlation);
  return dialerAdmin(db, tenant, actor);
}

async function ensureAccount(db: Client, tenant: string, user: string, actor: Actor) {
  const { rowCount } = await db.query('SELECT 1 FROM dashboard.memberships WHERE tenant_id = $1 AND user_id = $2 AND active', [tenant, user]);
  if (!rowCount) reject(404, 'member_not_found');
  await db.query(`INSERT INTO dashboard.dialer_accounts (tenant_id, user_id, updated_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [tenant, user, actor.id]);
  await db.query('SELECT 1 FROM dashboard.dialer_accounts WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE', [tenant, user]);
}

// Body: { enabled, international, countries: string[], monthlyAllowance, numberIds: string[], defaultNumberId }.
export async function saveDialerAccount(db: Client, tenant: string, actor: Actor, user: string, body: Record<string, unknown>, correlation: string) {
  await admin(db, tenant, actor);
  await ensureAccount(db, tenant, user, actor);
  const countries = Array.isArray(body.countries) ? body.countries : [];
  if (countries.length > 60 || countries.some((code) => typeof code !== 'string' || !/^[1-9]\d{0,6}$/.test(code))) reject(400, 'invalid_countries');
  const numberIds = Array.isArray(body.numberIds) ? [...new Set(body.numberIds)] : [];
  if (numberIds.length > 50 || numberIds.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))) reject(400, 'invalid_caller_ids');
  if (numberIds.length) {
    const { rows: [found] } = await db.query(`SELECT count(*)::int AS n FROM dashboard.telephony_numbers
      WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND 'voice' = ANY(capabilities)`, [tenant, numberIds]);
    if (found.n !== numberIds.length) reject(400, 'invalid_caller_ids');
  }
  const preferred = typeof body.defaultNumberId === 'string' && numberIds.includes(body.defaultNumberId) ? body.defaultNumberId : numberIds[0] ?? null;
  await db.query(`UPDATE dashboard.dialer_accounts SET enabled = $3, international = $4, countries = $5, monthly_allowance = $6,
      default_number_id = $7, updated_by = $8, updated_at = now() WHERE tenant_id = $1 AND user_id = $2`,
  [tenant, user, body.enabled === true, body.international === true, [...new Set(countries as string[])],
    money(body.monthlyAllowance ?? '0', 'allowance'), preferred, actor.id]);
  await db.query('DELETE FROM dashboard.dialer_caller_ids WHERE tenant_id = $1 AND user_id = $2', [tenant, user]);
  for (const id of numberIds) await db.query('INSERT INTO dashboard.dialer_caller_ids (tenant_id, user_id, number_id) VALUES ($1,$2,$3)', [tenant, user, id]);
  await audit(db, actor.id, tenant, 'dialer.account', correlation, user);
  return dialerAdmin(db, tenant, actor);
}

// Body: { amount, note? }. A positive amount is a top-up, a negative one an adjustment that may not take the
// balance below zero.
export async function addCredit(db: Client, tenant: string, actor: Actor, user: string, body: Record<string, unknown>, correlation: string) {
  await admin(db, tenant, actor);
  await ensureAccount(db, tenant, user, actor);
  const raw = typeof body.amount === 'number' ? String(body.amount) : body.amount;
  if (typeof raw !== 'string' || !/^-?\d{1,6}(\.\d{1,4})?$/.test(raw) || Number(raw) === 0) reject(400, 'invalid_amount');
  const amount = raw as string;
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) || null : null;
  if (amount.startsWith('-') && Number(await balanceOf(db, tenant, user)) + Number(amount) < 0) reject(409, 'balance_below_zero');
  await db.query(`INSERT INTO dashboard.dialer_ledger (tenant_id, user_id, kind, amount, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
    [tenant, user, amount.startsWith('-') ? 'adjustment' : 'top_up', amount, note, actor.id]);
  await audit(db, actor.id, tenant, 'dialer.credit', correlation, user);
  return dialerAdmin(db, tenant, actor);
}
