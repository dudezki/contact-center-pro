import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { reject, type Client } from './db.ts';

const scrypt = promisify(derive);
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');

export async function passwordHash(password: string, salt: string) {
  return (await scrypt(password, salt, 64) as Buffer).toString('hex');
}

export async function signIn(db: Client, user: unknown, password: unknown) {
  if (process.env.DEMO_AUTH !== '1') return reject(503, 'sign_in_unavailable');
  if (typeof user !== 'string' || typeof password !== 'string' || user.length > 100 || password.length > 256) {
    return reject(401, 'invalid_credentials');
  }
  const { rows: [identity] } = await db.query(`
    SELECT u.id, c.salt, c.password_hash FROM dashboard.users u
    JOIN dashboard.demo_credentials c ON c.user_id=u.id
    WHERE u.issuer='local-synthetic' AND u.subject=$1`, [user.trim().toLowerCase()]);
  const candidate = Buffer.from(await passwordHash(password, identity?.salt ?? 'unregistered-demo-user'), 'hex');
  const expected = Buffer.from(identity?.password_hash ?? '00'.repeat(64), 'hex');
  if (!timingSafeEqual(candidate, expected) || !identity) return reject(401, 'invalid_credentials');
  const session = token();
  await db.query("INSERT INTO dashboard.sessions VALUES ($1,$2,now() + interval '8 hours')", [hash(session), identity.id]);
  return session;
}

export async function authenticate(db: Client, session: string) {
  const { rows: [actor] } = await db.query(`
    SELECT u.id, u.subject FROM dashboard.sessions s JOIN dashboard.users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at > now()`, [hash(session)]);
  if (!actor) return reject(401, 'authentication_required');
  return actor as { id: string; subject: string };
}
