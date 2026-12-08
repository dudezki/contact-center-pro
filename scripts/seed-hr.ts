// HR demo data for Northstar (docs/19-hr.md): the ns-hr sign-in, an HR record for each member, a night team,
// and shifts for this week and next. Safe on every deploy (scripts/vercel-db.ts): the account, records and team
// are added once, and shifts are added only for a week that has none, so the schedule never looks empty in a demo.
// Needs the 'hr' role in the membership role check (migration 024); without it the account is skipped.
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { passwordHash } from '../server/auth.ts';
import { weekStart } from '../server/hr.ts';

const people: [subject: string, name: string, title: string, status: string, steps: string[], days: number][] = [
  ['ns-admin', 'Lucky John Faderon', 'Contact center director', 'active', ['contract', 'identity', 'equipment', 'systems', 'training', 'team'], 900],
  ['ns-manager', 'Nate Mercer', 'Floor manager', 'active', ['contract', 'identity', 'equipment', 'systems', 'training', 'team'], 620],
  ['ns-quality', 'Quinn Alvarez', 'Quality analyst', 'active', ['contract', 'identity', 'equipment', 'systems', 'training'], 410],
  ['ns-hr', 'Hana Ruiz', 'HR generalist', 'active', ['contract', 'identity', 'equipment', 'systems', 'training'], 300],
  ['ns-agent', 'Sam Okafor', 'Customer care agent', 'active', ['contract', 'identity', 'equipment', 'systems', 'training', 'team'], 180],
  ['maya.reyes', 'Maya Reyes', 'Senior care agent', 'active', ['contract', 'identity', 'equipment', 'systems', 'training', 'team'], 240],
  ['leo.tan', 'Leo Tan', 'Billing specialist', 'on_leave', ['contract', 'identity', 'equipment', 'systems', 'training', 'team'], 150],
  ['ana.cruz', 'Ana Cruz', 'Care agent (new hire)', 'onboarding', ['identity', 'equipment'], 3]
];
// Monday to Sunday templates: a [start, end] per day, or null for a day off. A shift of six hours or more includes
// an unpaid hour (break_minutes, migration 048), so nine-hour shifts are eight paid hours. The night pattern ends
// the next morning.
export const patterns: Record<string, ([string, string] | null)[]> = {
  early: [['06:00', '15:00'], ['06:00', '15:00'], ['06:00', '15:00'], ['06:00', '15:00'], ['06:00', '15:00'], null, null],
  middle: [['10:00', '19:00'], ['10:00', '19:00'], null, ['10:00', '19:00'], ['10:00', '19:00'], ['09:00', '13:00'], null],
  late: [null, ['14:00', '23:00'], ['14:00', '23:00'], ['14:00', '23:00'], ['14:00', '23:00'], ['12:00', '21:00'], null],
  office: [['09:00', '18:00'], ['09:00', '18:00'], ['09:00', '18:00'], ['09:00', '18:00'], ['09:00', '18:00'], null, null],
  night: [['22:00', '07:00'], ['22:00', '07:00'], ['22:00', '07:00'], ['22:00', '07:00'], null, null, ['22:00', '07:00']]
};
export const assigned: Record<string, keyof typeof patterns> = {
  'ns-agent': 'early', 'maya.reyes': 'night', 'ana.cruz': 'late', 'ns-manager': 'office', 'ns-quality': 'office', 'ns-hr': 'office'
};
export const breakFor = ([starts, ends]: [string, string]) => {
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  return (minutes(ends) - minutes(starts) + 1440) % 1440 >= 360 ? 60 : 0;
};

// Real addresses for demo accounts that have one (migration 034); the others get a made-up work address.
const emails: Record<string, string> = { 'ns-admin': 'lfaderon@gmail.com' };

export async function seedHr(db: pg.Client | pg.PoolClient) {
  const { rows: [tenant] } = await db.query("SELECT id FROM dashboard.tenants WHERE slug = 'northstar'");
  if (!tenant) return { credentials: [], shifts: 0 };
  const ns = tenant.id as string;
  const credentials: { user: string; password: string }[] = [];
  const { rows: [check] } = await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conname = 'memberships_role_check' AND conrelid = 'dashboard.memberships'::regclass`);
  if (check && String(check.def).includes("'hr'")) {
    const { rows: [account] } = await db.query(`INSERT INTO dashboard.users (issuer, subject) VALUES ('local-synthetic', 'ns-hr')
      ON CONFLICT (issuer, subject) DO UPDATE SET subject = excluded.subject RETURNING id`);
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.demo_credentials WHERE user_id = $1', [account.id]);
    if (!rowCount) {
      const password = randomBytes(12).toString('base64url');
      const salt = randomBytes(16).toString('hex');
      await db.query('INSERT INTO dashboard.demo_credentials VALUES ($1, $2, $3)', [account.id, salt, await passwordHash(password, salt)]);
      credentials.push({ user: 'ns-hr', password });
    }
    await db.query("INSERT INTO dashboard.memberships VALUES ($1, $2, 'hr', true) ON CONFLICT DO NOTHING", [ns, account.id]);
  } else {
    console.warn('seed-hr: the hr role is not in memberships_role_check yet (migration 024), so ns-hr was not added.');
  }
  const { rows: members } = await db.query(`SELECT m.user_id AS id, u.subject FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.active`, [ns]);
  const ids = new Map(members.map((row) => [row.subject as string, row.id as string]));
  // Person records (migration 026): demo names and work emails, only while the person still has the name the
  // sign-in trigger gave it, so names HR changed are kept.
  const hasPersons = (await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'dashboard' AND table_name = 'users' AND column_name = 'person_id'")).rowCount;
  for (const [subject, name, title, status, steps, days] of people) {
    const id = ids.get(subject);
    if (!id) continue;
    if (hasPersons) {
      const [first, ...rest] = name.split(' ');
      await db.query(`UPDATE dashboard.persons p SET full_name = $2, first_name = $3, last_name = $4, email = coalesce(p.email, $5), updated_at = now()
        FROM dashboard.users u WHERE u.id = $1 AND p.id = u.person_id AND p.full_name = dashboard.name_from_subject(u.subject)`,
        [id, name, first, rest.at(-1) ?? null, emails[subject] ?? `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@northstar.example`]);
    }
    await db.query(`INSERT INTO dashboard.hr_employees (tenant_id, user_id, full_name, title, department, employment, status, location, start_date, onboarding, signed_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'Manila hub', current_date - $8::int, $9, CASE WHEN 'contract' = ANY($9) THEN now() - make_interval(days => $8::int) END)
      ON CONFLICT DO NOTHING`,
      [ns, id, name, title, subject.startsWith('ns-') && subject !== 'ns-agent' ? 'Operations leadership' : 'Customer care',
       subject === 'ana.cruz' ? 'part_time' : 'full_time', status, days, steps]);
  }
  if (hasPersons) {
    await db.query(`UPDATE dashboard.hr_employees e SET person_id = u.person_id FROM dashboard.users u
      WHERE u.id = e.user_id AND e.tenant_id = $1 AND e.person_id IS NULL`, [ns]);
  }
  // A third team with nobody signed yet, so HR has something to do in the demo.
  await db.query(`INSERT INTO dashboard.teams (tenant_id, name) SELECT $1, 'Night desk'
    WHERE NOT EXISTS (SELECT 1 FROM dashboard.teams WHERE tenant_id = $1 AND lower(name) = 'night desk')`, [ns]);
  let shifts = 0;
  const monday = weekStart(new Date().toISOString().slice(0, 10));
  for (const offset of [0, 7]) {
    const start = new Date(monday + 'T00:00:00Z');
    start.setUTCDate(start.getUTCDate() + offset);
    const week = start.toISOString().slice(0, 10);
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.hr_shifts WHERE tenant_id = $1 AND day BETWEEN $2::date AND $2::date + 6 LIMIT 1', [ns, week]);
    if (rowCount) continue;
    for (const [subject, pattern] of Object.entries(assigned)) {
      const id = ids.get(subject);
      if (!id) continue;
      for (const [day, slot] of patterns[pattern].entries()) {
        if (!slot) continue;
        // The new hire trains on Tuesday of the first week.
        const kind = subject === 'ana.cruz' && offset === 0 && day === 1 ? 'training' : 'shift';
        await db.query(`INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, kind, break_minutes) VALUES ($1, $2, $3::date + $4::int, $5, $6, $7, $8)`,
          [ns, id, week, day, slot[0], slot[1], kind, breakFor(slot)]);
        shifts++;
      }
    }
    // Leo is on leave this week.
    const leo = ids.get('leo.tan');
    if (leo && offset === 0) {
      for (let day = 0; day < 5; day++) {
        await db.query(`INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, kind) VALUES ($1, $2, $3::date + $4::int, '09:00', '17:00', 'leave')`, [ns, leo, week, day]);
        shifts++;
      }
    }
  }
  return { credentials, shifts };
}
