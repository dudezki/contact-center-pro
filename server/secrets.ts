// Encryption for third-party API keys a tenant stores (enrichment sources). Keys are sealed with AES-256-GCM
// before they reach the database and opened only on the server when a provider is called; they are never sent
// to the browser. The associated data binds a sealed key to its tenant and purpose, so a ciphertext copied to
// another row or tenant does not open.
//
// The encryption key comes from INTEGRATIONS_SECRET. On Vercel, when it is not set, it is derived from the
// database owner password (like the demo password in db.ts) so a hosted demo works without another secret.
// Without either, storing a key is refused.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { reject } from './db.ts';

function masterKey(env: NodeJS.ProcessEnv = process.env): Buffer | undefined {
  if (env.INTEGRATIONS_SECRET) return createHash('sha256').update(env.INTEGRATIONS_SECRET).digest();
  const url = env.DATABASE_URL ?? env.POSTGRES_URL;
  if (!env.VERCEL || !url) return undefined;
  const parsed = new URL(url);
  if (parsed.username === 'dashboard_runtime') return undefined;
  return createHash('sha256').update(`integrations:${decodeURIComponent(parsed.password)}`).digest();
}

export const secretStorage = () => Boolean(masterKey());

export function seal(plain: string, context: string): Buffer {
  const key = masterKey() ?? reject(503, 'secret_storage_unavailable');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

export function open(sealed: Buffer, context: string): string {
  const key = masterKey() ?? reject(503, 'secret_storage_unavailable');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    // The secret changed since the key was stored: the admin has to enter the key again.
    return reject(409, 'source_key_unreadable');
  }
}
