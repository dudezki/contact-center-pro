// Self-serve accounts (docs/23-self-serve-signup.md, phase 1): sign-up with email verification, a new workspace
// on a 14-day trial, and password reset. Everything here is off unless SELF_SERVE=1.
//
// Each step hashes passwords before its transaction and sends email after it commits, so no transaction waits on
// scrypt or on the email provider (the same rule as the assistant's provider calls).
//
// Answers never say whether an address has an account: sign-up and "forgot password" always reply { sent: true }.
import { createHmac, randomBytes } from 'node:crypto';
import { createSession, hash, passwordHash, token } from './auth.ts';
import { audit, reject, transaction, type Client } from './db.ts';
import { layout, sendEmail } from './email.ts';
import type { Input } from './control.ts';

export const selfServe = () => process.env.SELF_SERVE === '1';
const TRIAL_DAYS = 14;
const VERIFY_HOURS = 24;
const RESET_MINUTES = 60;
// Public plan keys (web/plans.ts) to database plans. Enterprise is sold by sales, never self-serve.
const plans: Record<string, string> = { basic: 'starter', pro: 'professional' };
const teamSizes = ['1–10', '11–50', '51–200', '201–1,000', '1,000+'];

// Rate-limit keys are keyed hashes, so the table never holds an IP address or an email. INTEGRATIONS_SECRET is the
// server's existing secret; without it each process uses its own key, which still limits within that process.
const limitKey = process.env.INTEGRATIONS_SECRET ?? randomBytes(32).toString('hex');
const keyed = (value: string) => createHmac('sha256', limitKey).update(value).digest('hex');

// Counts recent attempts in a bucket and records this one. The advisory lock makes concurrent requests for the
// same key count one after another. A refused attempt is rolled back with its transaction, so it does not count.
export async function limit(db: Client, bucket: string, value: string, max: number, minutes: number) {
  const key = keyed(value);
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [bucket + ':' + key]);
  const { rows: [row] } = await db.query(`SELECT count(*)::int AS n FROM dashboard.auth_attempts
    WHERE bucket=$1 AND key_hash=$2 AND at > now() - make_interval(mins => $3)`, [bucket, key, minutes]);
  if (row.n >= max) reject(429, 'too_many_attempts');
  await db.query('INSERT INTO dashboard.auth_attempts (bucket, key_hash) VALUES ($1, $2)', [bucket, key]);
  if (Math.random() < 0.02) await db.query("DELETE FROM dashboard.auth_attempts WHERE at < now() - interval '1 day'");
}

export const text = (value: unknown, max: number) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) return reject(400, 'invalid_input');
  return value.trim();
};
export const email = (value: unknown) => {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) reject(400, 'invalid_account_email');
  return address;
};
const password = (value: unknown) => {
  if (typeof value !== 'string' || value.length < 12 || value.length > 256) reject(400, 'weak_password');
  return value as string;
};
const linkToken = (value: unknown) => {
  if (typeof value !== 'string' || !/^[\w-]{43}$/.test(value)) reject(400, 'link_invalid');
  return value as string;
};
const salted = async (secret: string) => {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: await passwordHash(secret, salt) };
};

// Workspace address from the company name: "Acme Support, Inc." becomes acme-support-inc.
const slugFrom = (company: string) =>
  company.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'workspace';

const firstName = (name: string) => name.split(/\s+/)[0]!.slice(0, 40);

export async function requestSignup(body: Input, ip: string, origin: string) {
  const address = email(body.email);
  const name = text(body.name, 80);
  const company = text(body.company, 100);
  const plan = plans[String(body.plan)] ?? reject(400, 'invalid_plan');
  const size = teamSizes.includes(String(body.size)) ? String(body.size) : reject(400, 'invalid_input');
  const secret = password(body.password);
  if (body.terms !== true) reject(400, 'terms_required');
  // Hashed for both outcomes, so an existing address answers in about the same time as a new one.
  const credential = await salted(secret);
  const raw = token();
  const known = await transaction(async (db) => {
    await limit(db, 'signup_ip', ip, 5, 15);
    await limit(db, 'signup_email', address, 3, 60);
    const { rowCount } = await db.query(
      "SELECT 1 FROM dashboard.users WHERE issuer='local-password' AND subject=$1", [address]);
    if (rowCount) return true;
    await db.query(`INSERT INTO dashboard.signup_requests
      (email, full_name, company, team_size, plan_key, password_salt, password_hash, token_hash, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(hours => $9))`,
      [address, name, company, size, plan, credential.salt, credential.hash, hash(raw), VERIFY_HOURS]);
    return false;
  });
  if (known) {
    const link = `${origin}/forgot-password`;
    await sendEmail({ to: address, subject: 'You already have an account', link, ...layout('You already have an account',
      'Someone, probably you, tried to sign up with this email. You can sign in with it, or reset your password if you forgot it.',
      'Reset password', link) });
  } else {
    // The token travels in the fragment: browsers never send it to a server, so it stays out of logs and Referer.
    const link = `${origin}/verify#token=${raw}`;
    await sendEmail({ to: address, subject: 'Confirm your email to open your workspace', link, ...layout(`Welcome, ${firstName(name)}`,
      `Confirm your email to open the ${company} workspace and start your ${TRIAL_DAYS}-day trial. The link works once, for ${VERIFY_HOURS} hours.`,
      'Confirm email', link) });
  }
  return { sent: true };
}

// Verifying creates the account, the workspace and its trial in one transaction, then signs the person in.
export async function verifySignup(body: Input, correlation: string) {
  const digest = hash(linkToken(body.token));
  return transaction(async (db) => {
    const { rows: [request] } = await db.query(`SELECT id, email, full_name, company, plan_key, password_salt, password_hash,
      status = 'pending' AND expires_at > now() AS usable FROM dashboard.signup_requests WHERE token_hash=$1 FOR UPDATE`, [digest]);
    if (!request?.usable) return reject(400, 'link_invalid');
    // Two pending sign-ups for one address verify one after the other: the second finds the account.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['signup:' + request.email]);
    const { rowCount: exists } = await db.query(
      "SELECT 1 FROM dashboard.users WHERE issuer='local-password' AND subject=$1", [request.email]);
    if (exists) {
      await db.query("UPDATE dashboard.signup_requests SET status='expired' WHERE id=$1", [request.id]);
      return reject(409, 'account_exists');
    }
    const name = request.full_name as string;
    const first = firstName(name);
    const { rows: [person] } = await db.query(`INSERT INTO dashboard.persons (full_name, first_name, last_name, email)
      VALUES ($1,$2,$3,$4) RETURNING id`, [name, first, name.slice(first.length).trim().slice(0, 40) || null, request.email]);
    const { rows: [user] } = await db.query(`INSERT INTO dashboard.users (issuer, subject, person_id)
      VALUES ('local-password',$1,$2) RETURNING id`, [request.email, person.id]);
    await db.query(`INSERT INTO dashboard.password_credentials (user_id, salt, password_hash, email_verified_at)
      VALUES ($1,$2,$3,now())`, [user.id, request.password_salt, request.password_hash]);
    const base = slugFrom(request.company);
    let tenant: { id: string } | undefined;
    // The company name may already be taken as an address: retry with a short random suffix.
    for (let attempt = 0; !tenant && attempt < 6; attempt++) {
      const slug = attempt ? `${base}-${randomBytes(3).toString('hex')}` : base;
      ({ rows: [tenant] } = await db.query<{ id: string }>(`INSERT INTO dashboard.tenants (slug, display_name, status)
        VALUES ($1,$2,'operational') ON CONFLICT DO NOTHING RETURNING id`, [slug, request.company]));
    }
    if (!tenant) return reject(409, 'slug_taken');
    const { rows: [plan] } = await db.query(
      'SELECT version FROM dashboard.plans WHERE key=$1 ORDER BY version DESC LIMIT 1', [request.plan_key]);
    await db.query(`INSERT INTO dashboard.subscriptions (tenant_id, plan_key, plan_version, status, revision, trial_ends_at)
      VALUES ($1,$2,$3,'active',1, now() + make_interval(days => $4))`, [tenant.id, request.plan_key, plan.version, TRIAL_DAYS]);
    await db.query("INSERT INTO dashboard.memberships (tenant_id, user_id, role, active) VALUES ($1,$2,'admin',true)", [tenant.id, user.id]);
    await db.query(`UPDATE dashboard.signup_requests SET status = CASE WHEN id=$1 THEN 'verified' ELSE 'expired' END
      WHERE email=$2 AND status='pending'`, [request.id, request.email]);
    await audit(db, user.id, tenant.id, 'account.signup', correlation);
    return { session: await createSession(db, user.id), tenant: tenant.id };
  });
}

export async function forgotPassword(body: Input, ip: string, origin: string) {
  const address = email(body.email);
  const raw = token();
  const found = await transaction(async (db) => {
    await limit(db, 'reset_ip', ip, 5, 15);
    await limit(db, 'reset_email', address, 3, 60);
    const { rows: [user] } = await db.query(
      "SELECT id FROM dashboard.users WHERE issuer='local-password' AND subject=$1", [address]);
    if (!user) return false;
    await db.query(`INSERT INTO dashboard.password_resets (token_hash, user_id, expires_at)
      VALUES ($1,$2, now() + make_interval(mins => $3))`, [hash(raw), user.id, RESET_MINUTES]);
    return true;
  });
  // An unknown address gets no email: sending one would let anyone mail strangers through this form.
  if (found) {
    const link = `${origin}/reset-password#token=${raw}`;
    await sendEmail({ to: address, subject: 'Reset your password', link, ...layout('Reset your password',
      `Choose a new password for your account. The link works once, for ${RESET_MINUTES} minutes, and signs you out everywhere else.`,
      'Choose a new password', link) });
  }
  return { sent: true };
}

export async function resetPassword(body: Input, correlation: string) {
  const digest = hash(linkToken(body.token));
  const credential = await salted(password(body.password));
  return transaction(async (db) => {
    const { rows: [reset] } = await db.query(`SELECT user_id FROM dashboard.password_resets
      WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [digest]);
    if (!reset) return reject(400, 'link_invalid');
    const { rowCount } = await db.query(`UPDATE dashboard.password_credentials SET salt=$2, password_hash=$3, updated_at=now()
      WHERE user_id=$1`, [reset.user_id, credential.salt, credential.hash]);
    if (!rowCount) return reject(400, 'link_invalid');
    // Every link for this account stops working, and every session ends: a reset is often a lost or shared password.
    await db.query('UPDATE dashboard.password_resets SET used_at=now() WHERE user_id=$1 AND used_at IS NULL', [reset.user_id]);
    await db.query('DELETE FROM dashboard.sessions WHERE user_id=$1', [reset.user_id]);
    await audit(db, reset.user_id, null, 'account.password_reset', correlation);
    return { session: await createSession(db, reset.user_id) };
  });
}

// Failed email sign-ins are limited per address across every instance (the per-IP window in app.ts is per instance).
export async function checkSignIn(user: unknown) {
  if (!selfServe() || typeof user !== 'string' || !user.includes('@')) return;
  const address = user.trim().toLowerCase();
  await transaction(async (db) => {
    const { rows: [row] } = await db.query(`SELECT count(*)::int AS n FROM dashboard.auth_attempts
      WHERE bucket='signin_email' AND key_hash=$1 AND at > now() - interval '15 minutes'`, [keyed(address)]);
    if (row.n >= 10) reject(429, 'too_many_attempts');
  });
}

export async function recordSignInFailure(user: unknown) {
  if (!selfServe() || typeof user !== 'string' || !user.includes('@')) return;
  await transaction((db) => db.query('INSERT INTO dashboard.auth_attempts (bucket, key_hash) VALUES ($1,$2)',
    ['signin_email', keyed(user.trim().toLowerCase())])).catch(() => console.error('auth_attempt_not_recorded'));
}
