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
  const { rows: [identity] } = allowed ? await db.query(email ? `
    SELECT u.id, c.salt, c.password_hash FROM dashboard.users u
    JOIN dashboard.password_credentials c ON c.user_id=u.id
    WHERE u.issuer='local-password' AND u.subject=$1` : `
    SELECT u.id, c.salt, c.password_hash FROM dashboard.users u
    JOIN dashboard.demo_credentials c ON c.user_id=u.id
    WHERE u.issuer='local-synthetic' AND u.subject=$1`, [name]) : { rows: [] };
  const candidate = Buffer.from(await passwordHash(password, identity?.salt ?? 'unregistered-demo-user'), 'hex');
  const expected = Buffer.from(identity?.password_hash ?? '00'.repeat(64), 'hex');
  if (!timingSafeEqual(candidate, expected) || !identity) return reject(401, 'invalid_credentials');
  return createSession(db, identity.id);
}

export async function createSession(db: Client, user: string) {
  const session = token();
  await db.query("INSERT INTO dashboard.sessions VALUES ($1,$2,now() + interval '8 hours')", [hash(session), user]);
  return session;
}

export async function authenticate(db: Client, session: string) {
  const { rows: [actor] } = await db.query(`
    SELECT u.id, u.subject, ${displayName()} AS name FROM dashboard.sessions s JOIN dashboard.users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at > now()`, [hash(session)]);
  if (!actor) return reject(401, 'authentication_required');
  return actor as Actor;
}
