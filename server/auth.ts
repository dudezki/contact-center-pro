import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { reject, type Actor, type Client } from './db.ts';
import { displayName } from './names.ts';

const scrypt = promisify(derive);
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');

export async function passwordHash(password: string, salt: string) {
  return (await scrypt(password, salt, 64) as Buffer).toString('hex');
}

// Two kinds of account share one form: a demo user name (DEMO_AUTH=1, demo_credentials) and, with SELF_SERVE=1,
// a verified email (password_credentials, server/accounts.ts). A name the current settings do not allow is
// treated like an unknown one, and every path runs the same hash so the timing does not tell them apart.
export async function signIn(db: Client, user: unknown, password: unknown) {
  const demo = process.env.DEMO_AUTH === '1';
  const selfServe = process.env.SELF_SERVE === '1';
  if (!demo && !selfServe) return reject(503, 'sign_in_unavailable');
  if (typeof user !== 'string' || typeof password !== 'string' || user.length > 254 || password.length > 256) {
    return reject(401, 'invalid_credentials');
  }
  const name = user.trim().toLowerCase();
  const email = name.includes('@');
  const allowed = email ? selfServe : demo;
  // On the public demo site (DEMO_SITE_MODE=demo, server/demo.ts) a synthetic user signs in only while a requested
  // demo holds it, so the seeded accounts and their shared password stop working there.
  const requested = process.env.DEMO_SITE_MODE === 'demo';
  const { rows: [identity] } = allowed ? await db.query(email ? `
    SELECT u.id, c.salt, c.password_hash, NULL::timestamptz AS ends FROM dashboard.users u
    JOIN dashboard.password_credentials c ON c.user_id=u.id
    WHERE u.issuer='local-password' AND u.subject=$1` : `
    SELECT u.id, c.salt, c.password_hash, d.expires_at AS ends FROM dashboard.users u
    JOIN dashboard.demo_credentials c ON c.user_id=u.id
    ${requested ? 'JOIN' : 'LEFT JOIN'} dashboard.demo_accounts d ON d.user_id=u.id AND d.expires_at > now()
    WHERE u.issuer='local-synthetic' AND u.subject=$1`, [name]) : { rows: [] };
  const candidate = Buffer.from(await passwordHash(password, identity?.salt ?? 'unregistered-demo-user'), 'hex');
  const expected = Buffer.from(identity?.password_hash ?? '00'.repeat(64), 'hex');
  if (!timingSafeEqual(candidate, expected) || !identity) return reject(401, 'invalid_credentials');
  return createSession(db, identity.id, identity.ends ?? undefined);
}

// Sessions last eight hours, or until `ends` when that is sooner (a requested demo's logins).
export async function createSession(db: Client, user: string, ends?: Date) {
  const session = token();
  await db.query("INSERT INTO dashboard.sessions VALUES ($1,$2,least(now() + interval '8 hours', coalesce($3::timestamptz, 'infinity')))",
    [hash(session), user, ends ?? null]);
  return session;
}

export async function authenticate(db: Client, session: string) {
  // On the public demo site a seeded account's older session stops working too, not only its sign-in.
  const requested = process.env.DEMO_SITE_MODE === 'demo';
  const { rows: [actor] } = await db.query(`
    SELECT u.id, u.subject, ${displayName()} AS name FROM dashboard.sessions s JOIN dashboard.users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at > now()${requested ? ` AND (u.issuer <> 'local-synthetic'
      OR EXISTS (SELECT FROM dashboard.demo_accounts d WHERE d.user_id = u.id AND d.expires_at > now()))` : ''}`, [hash(session)]);
  if (!actor) return reject(401, 'authentication_required');
  return actor as Actor;
}
