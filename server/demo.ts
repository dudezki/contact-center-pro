// Requested demos on the hosted site (DEMO_SITE_MODE=demo, docs/26-demo-requests.md).
//
// DEMO_SITE_MODE picks how the synthetic accounts are used:
// - dev (the default, and what a local copy uses): the sign-in page lists the seeded accounts and, on a public
//   demo, fills in their shared password, as before;
// - demo (the public site): the list and the shared password are gone and the seeded accounts no longer sign in.
//   A visitor asks for a demo instead. They get a private copy of Northstar ("Demo Company") with a login for
//   every Northstar role, emailed to them (never shown on the page), that works for two hours; then the copy
//   and its logins are removed.
//
// The copy and the clean-up are database functions (migration 047), because they read one tenant and write
// another. The request is rate limited per address and per IP, and only a few demos run at once, because each
// copy is a full workspace that the call simulator also keeps busy.
import { randomBytes } from 'node:crypto';
import { passwordHash } from './auth.ts';
import { email, limit, text } from './accounts.ts';
import { reject, transaction } from './db.ts';
import { emailConfigured, layout, sendEmail } from './email.ts';
import type { Input } from './control.ts';

export const demoSite = () => process.env.DEMO_SITE_MODE === 'demo';
export const DEMO_HOURS = 2;
const maxActive = () => Math.max(1, Number(process.env.DEMO_MAX_ACTIVE) || 10);

const roles: Record<string, [order: number, label: string]> = {
  admin: [0, 'Administrator'], manager: [1, 'Manager'], quality: [2, 'Quality analyst'], agent: [3, 'Call agent'],
  finance: [4, 'Finance'], hr: [5, 'HR'], supervisor: [6, 'Supervisor'], viewer: [7, 'Viewer'],
};
// Sign-in names end in this, so it stays short and easy to type: four lowercase letters and digits.
const suffix = () => [...randomBytes(4)].map((byte) => 'abcdefghjkmnpqrstuvwxyz23456789'[byte % 31]).join('');
const when = (at: Date) => at.toLocaleString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' }) + ' UTC';

type Login = { user: string; role: string };

export async function requestDemo(body: Input, ip: string, origin: string) {
  if (!demoSite()) return reject(404, 'route_not_found');
  const address = email(body.email);
  const name = text(body.name, 80);
  const reason = text(body.reason, 500);
  // Without email the logins could reach no one: refuse before building a copy that would only be thrown away.
  if (process.env.VERCEL && !emailConfigured()) {
    console.error('email_unavailable demo request refused: set SMTP_USER/SMTP_PASS, or RESEND_API_KEY and EMAIL_FROM');
    reject(503, 'email_unavailable');
  }
  // One password for the set, hashed before the transaction (scrypt is slow on purpose).
  const password = randomBytes(12).toString('base64url');
  const salt = randomBytes(16).toString('hex');
  const hashed = await passwordHash(password, salt);
  await endExpiredDemos();

  const request = await transaction(async (db) => {
    await limit(db, 'demo_ip', ip, 5, 24 * 60);
    await limit(db, 'demo_email', address, 2, 24 * 60);
    // Requests for the capacity check take turns, so two at once cannot both take the last place.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('demo:capacity', 0))");
    const { rows: [{ live }] } = await db.query(`SELECT count(*)::int AS live FROM dashboard.demo_requests
      WHERE status IN ('pending','active') AND expires_at > now()`);
    if (live >= maxActive()) reject(503, 'demo_capacity');
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.demo_requests (full_name, email, reason, suffix, expires_at)
      VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5)) RETURNING id, expires_at`, [name, address, reason, suffix(), DEMO_HOURS]);
    return { id: row.id as string, expires: new Date(row.expires_at) };
  });
  // The copy reads Northstar while its call simulator keeps writing, so it runs on one snapshot: otherwise a call
  // made between copying calls and copying campaign contacts leaves a contact pointing at a call that is not there.
  // The pending request already holds its place; if the copy fails, the request is ended.
  const created = await transaction(async (db) => {
    const { rows: [{ copy }] } = await db.query('SELECT dashboard.create_demo_tenant($1,$2,$3) AS copy', [request.id, salt, hashed]);
    return { ...request, logins: (copy.logins ?? []) as Login[] };
  }, { snapshot: true }).catch(async (error) => {
    await transaction((db) => db.query('SELECT dashboard.end_demo($1)', [request.id])).catch(() => console.error('demo_cleanup_failed'));
    throw error;
  });

  const logins = created.logins.sort((a, b) => (roles[a.role]?.[0] ?? 9) - (roles[b.role]?.[0] ?? 9));
  // The logins go only to the address given, never back to the page: whoever asks must own the inbox, so a made-up
  // address gets nothing and cannot be used to farm workspaces.
  const link = `${origin}/login`;
  try {
    await sendEmail({ to: address, subject: 'Your Contact Center Pro demo logins', link, ...layout(`Your demo is ready, ${name.split(/\s+/)[0]}`,
      `Here is a private copy of the Northstar demo workspace, with a sign-in for each role. Every login uses the same password and works until ${when(created.expires)} (${DEMO_HOURS} hours); then the workspace and its data are deleted. All data is synthetic.`,
      'Sign in', link,
      [...logins.map((login): [string, string] => [roles[login.role]?.[1] ?? login.role, login.user]), ['Password', password]]) });
  } catch (error) {
    // Logins nobody received are of no use, and they hold one of the few places: remove the copy now.
    await transaction((db) => db.query('SELECT dashboard.end_demo($1)', [created.id])).catch(() => console.error('demo_cleanup_failed'));
    throw error;
  }
  return { sent: true, expiresAt: created.expires.toISOString() };
}

// Removes demos whose time is up, a few at a time so a request never waits long on it. Called before each new
// request and from the background tick (server/index.ts locally, catchUp() in server/app.ts on Vercel).
export async function endExpiredDemos(max = 3) {
  const { rows } = await transaction((db) => db.query(`SELECT id FROM dashboard.demo_requests
    WHERE status <> 'ended' AND expires_at <= now() ORDER BY expires_at LIMIT $1`, [max]));
  for (const { id } of rows) {
    await transaction((db) => db.query('SELECT dashboard.end_demo($1)', [id]))
      .catch((error) => console.error('demo_cleanup_failed', (error as { code?: string }).code ?? 'internal'));
  }
  return rows.length;
}
