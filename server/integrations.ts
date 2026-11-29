// Tenant integrations: the language model that answers in the Command Center, chosen per workspace.
//
// Rules, enforced here and in db/migrations/011_tenant_integrations.sql rather than in the browser:
// - Only a workspace admin (the `settings` action) can read or change a workspace's integrations.
// - API keys are encrypted with AES-256-GCM before they reach the database, bound to the workspace and provider
//   (the additional authenticated data), so a stored key cannot be moved to another workspace or provider.
//   They are write-only: no response ever carries a key, only its last four characters.
// - The table is reachable only by the control role, and its row-level security policy shows a transaction only
//   the rows of the workspace it has named (dashboard.tenant_id). The tenant role has no access at all.
// - A workspace without its own provider uses the platform's Anthropic key (ANTHROPIC_API_KEY), if one is set.
// Data provider credentials for contact enrichment live in their own table, owned by the enrichment module.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { audit, HttpError, reject, type Actor, type Client } from './db.ts';
import { context } from './policy.ts';

export type LlmProvider = 'anthropic' | 'openai' | 'google' | 'ollama';
type Spec = { label: string; keyRequired: boolean; endpoint: boolean; models?: string[]; suggestedModel: string };

// The platform default, and the first choice for a workspace's own Anthropic key.
export const PLATFORM_MODEL = 'claude-opus-5-5';

// Anthropic models are a fixed list, so the request shape (adaptive thinking, effort, refusal fallback) is known
// to be valid. The other providers take a model name as the provider spells it.
export const llmProviders: Record<LlmProvider, Spec> = {
  anthropic: { label: 'Anthropic', keyRequired: true, endpoint: false, models: [PLATFORM_MODEL, 'claude-sonnet-5-5', 'claude-haiku-5-5'], suggestedModel: PLATFORM_MODEL },
  openai: { label: 'OpenAI', keyRequired: true, endpoint: false, suggestedModel: 'gpt-5' },
  google: { label: 'Google AI', keyRequired: true, endpoint: false, suggestedModel: 'gemini-2.5-flash' },
  ollama: { label: 'Ollama', keyRequired: false, endpoint: true, suggestedModel: 'llama3.1' },
};
export const isProvider = (value: unknown): value is LlmProvider => typeof value === 'string' && Object.hasOwn(llmProviders, value);

// ---- Secret storage ------------------------------------------------------------------------------------------

// INTEGRATIONS_SECRET when set. On Vercel without it, a key derived from the database owner password, the same
// way the demo password is derived (server/db.ts), so a hosted demo works without another secret. Changing either
// makes stored keys unreadable; admins then enter them again.
export function secretKey(env: NodeJS.ProcessEnv = process.env): Buffer | undefined {
  if (env.INTEGRATIONS_SECRET) return createHash('sha256').update(env.INTEGRATIONS_SECRET).digest();
  if (!env.VERCEL) return undefined;
  const url = env.DATABASE_URL ?? env.POSTGRES_URL;
  if (!url) return undefined;
  const parsed = new URL(url);
  if (parsed.username === 'dashboard_runtime') return undefined;
  return createHash('sha256').update(`integrations:${decodeURIComponent(parsed.password)}`).digest();
}

const VERSION = 1;
const binding = (tenant: string, provider: string) => Buffer.from(`${tenant}:llm:${provider}`);

export function seal(tenant: string, provider: string, plain: string, key = secretKey()) {
  if (!key) return reject(503, 'secret_storage_unavailable');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(binding(tenant, provider));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
}

export function open(tenant: string, provider: string, sealed: Buffer, key = secretKey()) {
  if (!key || sealed.length < 30 || sealed[0] !== VERSION) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13));
    decipher.setAAD(binding(tenant, provider));
    decipher.setAuthTag(sealed.subarray(13, 29));
    return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

// ---- Validation ----------------------------------------------------------------------------------------------

const privateRanges = new BlockList();
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) {
  privateRanges.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  privateRanges.addSubnet(network, prefix, 'ipv6');
}
function privateAddress(address: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return privateRanges.check(mapped, 'ipv4');
  return privateRanges.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

// A self-hosted Ollama endpoint. The server calls it, so it must be a public HTTPS address: never a loopback,
// private or link-local one (checked again before every request, against what the name resolves to then).
// ALLOW_PRIVATE_LLM_ENDPOINTS=1 lifts that for local development and the check script.
export async function endpointUrl(value: unknown, allowPrivate = process.env.ALLOW_PRIVATE_LLM_ENDPOINTS === '1') {
  if (typeof value !== 'string' || !value.trim() || value.length > 300) return reject(400, 'invalid_endpoint');
  let url: URL;
  try { url = new URL(value.trim()); } catch { return reject(400, 'invalid_endpoint'); }
  if (url.username || url.password || url.search || url.hash) reject(400, 'invalid_endpoint');
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) reject(400, 'endpoint_https_required');
  if (!allowPrivate) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host) ? [host]
      : (await lookup(host, { all: true }).catch(() => reject(400, 'endpoint_unresolvable'))).map((item) => item.address);
    if (!addresses.length || addresses.some(privateAddress)) reject(400, 'endpoint_not_public');
  }
  // Accept the address with or without the OpenAI-compatible /v1 suffix.
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function modelName(provider: LlmProvider, value: unknown) {
  const spec = llmProviders[provider];
  if (spec.models) {
    if (typeof value !== 'string' || !spec.models.includes(value)) return reject(400, 'invalid_model');
    return value;
  }
  if (typeof value !== 'string' || !/^[\w][\w.:/@-]{0,99}$/.test(value.trim())) return reject(400, 'invalid_model');
  return value.trim();
}

function apiKey(value: unknown) {
  if (typeof value !== 'string' || value.length > 500 || /[\s\x00-\x1f]/.test(value)) return reject(400, 'invalid_api_key');
  return value;
}

// ---- Settings API (admins only) ------------------------------------------------------------------------------

// Every query in this module runs as the control role with the workspace named for row-level security.
async function scope(db: Client, tenant: string) {
  await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
}

const platformAvailable = () => Boolean(process.env.ANTHROPIC_API_KEY);

export async function integrations(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id, 'settings');
  await scope(db, tenant);
  const { rows } = await db.query(`SELECT i.provider, i.model, i.endpoint, i.key_hint, i.secret IS NOT NULL AS has_key,
      i.active, i.updated_at, u.subject AS updated_by
    FROM dashboard.tenant_integrations i JOIN dashboard.users u ON u.id = i.updated_by
    WHERE i.tenant_id = $1`, [tenant]);
  const saved = new Map(rows.map((row) => [row.provider as string, row]));
  const key = secretKey();
  return {
    secretStorage: Boolean(key),
    active: (rows.find((row) => row.active)?.provider as LlmProvider | undefined) ?? 'platform',
    platform: { available: platformAvailable(), label: 'Anthropic', model: PLATFORM_MODEL },
    providers: (Object.entries(llmProviders) as [LlmProvider, Spec][]).map(([provider, spec]) => {
      const row = saved.get(provider);
      return {
        provider, label: spec.label, keyRequired: spec.keyRequired, customEndpoint: spec.endpoint,
        models: spec.models ?? null, suggestedModel: spec.suggestedModel,
        configured: Boolean(row), model: row?.model ?? null, endpoint: row?.endpoint ?? null,
        hasKey: Boolean(row?.has_key), keyHint: row?.key_hint ?? null,
        active: Boolean(row?.active), updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null,
      };
    }),
  };
}

// Body: { model, endpoint? (Ollama), apiKey? }. An omitted apiKey keeps the stored one and '' clears it.
export async function saveIntegration(db: Client, tenant: string, actor: Actor, provider: unknown, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  if (!isProvider(provider)) return reject(404, 'integration_not_found');
  const spec = llmProviders[provider];
  const model = modelName(provider, body.model);
  const endpoint = spec.endpoint ? await endpointUrl(body.endpoint) : null;
  await scope(db, tenant);
  const { rows: [existing] } = await db.query(
    'SELECT secret, key_hint FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2 FOR UPDATE', [tenant, provider]);
  let secret: Buffer | null = existing?.secret ?? null;
  let hint: string | null = existing?.key_hint ?? null;
  if (body.apiKey !== undefined) {
    const value = apiKey(body.apiKey);
    secret = value ? seal(tenant, provider, value) : null;
    hint = value ? value.slice(-4) : null;
  }
  if (spec.keyRequired && !secret) reject(400, 'api_key_required');
  await db.query(`INSERT INTO dashboard.tenant_integrations (tenant_id, provider, model, endpoint, secret, key_hint, updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (tenant_id, provider) DO UPDATE SET model=excluded.model, endpoint=excluded.endpoint, secret=excluded.secret,
      key_hint=excluded.key_hint, updated_by=excluded.updated_by, updated_at=now()`,
    [tenant, provider, model, endpoint, secret, hint, actor.id]);
  await audit(db, actor.id, tenant, 'integration.save', correlation);
  return integrations(db, tenant, actor);
}

export async function removeIntegration(db: Client, tenant: string, actor: Actor, provider: unknown, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  if (!isProvider(provider)) return reject(404, 'integration_not_found');
  await scope(db, tenant);
  const { rowCount } = await db.query('DELETE FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2', [tenant, provider]);
  if (!rowCount) reject(404, 'integration_not_found');
  await audit(db, actor.id, tenant, 'integration.remove', correlation);
  return integrations(db, tenant, actor);
}

// Body: { provider: 'platform' | LlmProvider }. Chooses which provider answers in the Command Center.
export async function chooseAssistant(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  const provider = body.provider;
  if (provider !== 'platform' && !isProvider(provider)) return reject(400, 'invalid_provider');
  await scope(db, tenant);
  await db.query('UPDATE dashboard.tenant_integrations SET active=false WHERE tenant_id=$1 AND active', [tenant]);
  if (provider !== 'platform') {
    const { rowCount } = await db.query('UPDATE dashboard.tenant_integrations SET active=true WHERE tenant_id=$1 AND provider=$2', [tenant, provider]);
    if (!rowCount) reject(409, 'integration_not_configured');
  }
  await audit(db, actor.id, tenant, 'integration.activate', correlation);
  return integrations(db, tenant, actor);
}

// ---- Runtime -------------------------------------------------------------------------------------------------

export type AssistantConfig = {
  provider: LlmProvider; label: string; model: string; source: 'workspace' | 'platform';
  apiKey?: string; endpoint?: string;
};

function config(tenant: string, row: { provider: LlmProvider; model: string; endpoint: string | null; secret: Buffer | null }): AssistantConfig {
  const key = row.secret ? open(tenant, row.provider, row.secret) : undefined;
  if (row.secret && key === undefined) {
    // The encryption secret changed since the key was saved: an admin has to enter it again.
    console.error('integration_key_unreadable', row.provider);
    reject(503, 'assistant_key_unreadable');
  }
  return { provider: row.provider, label: llmProviders[row.provider].label, model: row.model, source: 'workspace',
    apiKey: key, endpoint: row.endpoint ?? undefined };
}

// Which provider answers for a workspace, with its key decrypted, for server-side use only. The caller has already
// checked that the person may use the assistant in this workspace. Undefined when nothing is set up.
export async function assistantConfig(db: Client, tenant: string, withKey = true): Promise<AssistantConfig | undefined> {
  await scope(db, tenant);
  const { rows: [row] } = await db.query(`SELECT provider, model, endpoint, ${withKey ? 'secret' : 'NULL::bytea AS secret'}
    FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND active`, [tenant]);
  if (row) return withKey ? config(tenant, row) : { provider: row.provider, label: llmProviders[row.provider as LlmProvider].label, model: row.model, source: 'workspace' };
  if (platformAvailable()) {
    return { provider: 'anthropic', label: 'Anthropic', model: PLATFORM_MODEL, source: 'platform', apiKey: withKey ? process.env.ANTHROPIC_API_KEY : undefined };
  }
  return undefined;
}

// The saved settings of one provider, for a connection test by an admin.
export async function savedConfig(db: Client, tenant: string, actor: Actor, provider: unknown, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  if (!isProvider(provider)) return reject(404, 'integration_not_found');
  await scope(db, tenant);
  const { rows: [row] } = await db.query('SELECT provider, model, endpoint, secret FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2', [tenant, provider]);
  if (!row) reject(404, 'integration_not_found');
  await audit(db, actor.id, tenant, 'integration.test', correlation);
  try {
    return config(tenant, row);
  } catch (error) {
    if (error instanceof HttpError) return reject(409, 'integration_key_unreadable');
    throw error;
  }
}

// ---- AI Layer ------------------------------------------------------------------------------------------------

// The providers this workspace has saved, for the AI Layer's agent form. No keys or endpoints.
export async function savedProviders(db: Client, tenant: string) {
  await scope(db, tenant);
  const { rows } = await db.query('SELECT provider, model FROM dashboard.tenant_integrations WHERE tenant_id=$1 ORDER BY provider', [tenant]);
  return rows.map((row) => ({ provider: row.provider as LlmProvider, label: llmProviders[row.provider as LlmProvider].label, model: row.model as string }));
}

// The provider an agent runs on: one of the workspace's saved providers, with its key, for server-side use only.
// Undefined when that provider is no longer set up, so the agent falls back to the Command Center's provider.
export async function agentProvider(db: Client, tenant: string, provider: string): Promise<AssistantConfig | undefined> {
  if (!isProvider(provider)) return undefined;
  await scope(db, tenant);
  const { rows: [row] } = await db.query('SELECT provider, model, endpoint, secret FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2', [tenant, provider]);
  return row ? config(tenant, row) : undefined;
}
