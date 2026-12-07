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
// - A workspace's Ollama connection can also run assistant chats (`useAs`: the default chat backend, or the
//   fallback when an agent's own provider fails). Migration 041; the choice is applied in server/chat-backends.ts.
// Data provider credentials for contact enrichment live in their own table, owned by the enrichment module.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { audit, HttpError, reject, type Actor, type Client } from './db.ts';
import { context } from './policy.ts';
import { loadProvider, loadProviders, validateDefinition, type Provider, type ProviderDefinition } from './providers.ts';
import { platform } from './policy.ts';
import { displayName } from './names.ts';

// A provider is any key in the platform's registry (server/providers.ts); its definition says whether it needs a
// key, a workspace endpoint, or one of a fixed list of models.
export type LlmProvider = string;

// The platform default, and the first choice for a workspace's own Anthropic key.
export const PLATFORM_MODEL = 'claude-opus-5-5';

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
export async function endpointUrl(value: unknown, keepPath = false, allowPrivate = process.env.ALLOW_PRIVATE_LLM_ENDPOINTS === '1') {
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
  // A workspace address is accepted with or without the OpenAI-compatible /v1 suffix (the provider's path adds it).
  // A registry base URL (keepPath) is used exactly as written.
  const path = url.pathname.replace(/\/+$/, '');
  return url.origin + (keepPath ? path : path.replace(/\/v1$/, ''));
}

// A fixed model list (such as Anthropic's, whose request shape depends on the model) or any name as the
// provider spells it.
export function modelName(definition: ProviderDefinition, value: unknown) {
  if (definition.models) {
    if (typeof value !== 'string' || !definition.models.includes(value)) return reject(400, 'invalid_model');
    return value;
  }
  if (typeof value !== 'string' || !/^[\w][\w.:/@-]{0,99}$/.test(value.trim())) return reject(400, 'invalid_model');
  return value.trim();
}

// Further models for a provider that takes any model name (an Ollama server keeps as many as the admin adds).
// The default model is not repeated; duplicates are dropped; at most MAX_EXTRA_MODELS (the database caps it too).
export const MAX_EXTRA_MODELS = 100;
export function extraModels(definition: ProviderDefinition, value: unknown, primary: string) {
  if (definition.models) return value === undefined || (Array.isArray(value) && !value.length) ? [] : reject(400, 'invalid_models');
  if (!Array.isArray(value) || value.length > MAX_EXTRA_MODELS) return reject(400, 'invalid_models');
  const names = value.map((item) => modelName(definition, item));
  return [...new Set(names)].filter((name) => name !== primary);
}

// The provider that can run assistant chats as a backend (server/ollama.ts), and how a workspace uses it.
export const AGENT_CHAT_PROVIDER = 'ollama';
export const agentChatRoles = ['default', 'fallback'] as const;
export type AgentChatRole = typeof agentChatRoles[number];

function useAs(provider: string, value: unknown): AgentChatRole | null {
  if (value === null || value === '') return null;
  if (provider !== AGENT_CHAT_PROVIDER || !(agentChatRoles as readonly unknown[]).includes(value)) return reject(400, 'invalid_use_as');
  return value as AgentChatRole;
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
  const { rows } = await db.query(`SELECT i.provider, i.model, i.extra_models, i.endpoint, i.key_hint, i.secret IS NOT NULL AS has_key,
      i.active, i.agent_chat, i.updated_at, ${displayName()} AS updated_by
    FROM dashboard.tenant_integrations i JOIN dashboard.users u ON u.id = i.updated_by
    WHERE i.tenant_id = $1`, [tenant]);
  const saved = new Map(rows.map((row) => [row.provider as string, row]));
  const key = secretKey();
  const anthropic = await loadProvider(db, 'anthropic');
  // Providers a platform admin turned off stay listed while this workspace still has them saved.
  const registry = (await loadProviders(db)).filter((item) => item.active || saved.has(item.key));
  return {
    secretStorage: Boolean(key),
    // Whether this server accepts http:// and local addresses (ALLOW_PRIVATE_LLM_ENDPOINTS, local development), so
    // the form can say so instead of asking for public HTTPS.
    localEndpoints: process.env.ALLOW_PRIVATE_LLM_ENDPOINTS === '1',
    active: (rows.find((row) => row.active)?.provider as LlmProvider | undefined) ?? 'platform',
    platform: { available: platformAvailable() && !!anthropic?.active, label: 'Anthropic', model: PLATFORM_MODEL },
    providers: registry.map(({ key: provider, label, active: enabled, definition }) => {
      const row = saved.get(provider);
      return {
        provider, label, keyRequired: definition.keyRequired, customEndpoint: definition.endpoint === 'tenant',
        models: definition.models, suggestedModel: definition.suggestedModel, available: enabled,
        configured: Boolean(row), model: row?.model ?? null, extraModels: (row?.extra_models as string[] | undefined) ?? [],
        // Whether this server can list the models it offers (Settings, Integrations, "Find models").
        canList: provider === AGENT_CHAT_PROVIDER, endpoint: row?.endpoint ?? null,
        hasKey: Boolean(row?.has_key), keyHint: row?.key_hint ?? null,
        active: Boolean(row?.active), updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null,
        // Whether this provider can run assistant chats, and how this workspace uses it there (null: not at all).
        agentChat: provider === AGENT_CHAT_PROVIDER, useAs: (row?.agent_chat as AgentChatRole | null | undefined) ?? null,
      };
    }),
  };
}

async function registryProvider(db: Client, provider: unknown, missing: string, activeOnly = true) {
  const found = typeof provider === 'string' ? await loadProvider(db, provider) : undefined;
  if (!found || (activeOnly && !found.active)) return reject(404, missing);
  return found;
}

// Body: { model, models? (further models, providers without a fixed list), endpoint? (providers with a workspace
// endpoint), apiKey?, useAs? }. An omitted models keeps the stored list. An omitted apiKey keeps the stored
// one and '' clears it. useAs ('default' | 'fallback' | null, Ollama only) says whether the connection runs Assistants
// agent chats; omitted keeps the stored choice.
export async function saveIntegration(db: Client, tenant: string, actor: Actor, provider: unknown, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  const { key: name, definition } = await registryProvider(db, provider, 'integration_not_found');
  const model = modelName(definition, body.model);
  const endpoint = definition.endpoint === 'tenant' ? await endpointUrl(body.endpoint) : null;
  const role = body.useAs === undefined ? undefined : useAs(name, body.useAs);
  await scope(db, tenant);
  const { rows: [existing] } = await db.query(
    'SELECT secret, key_hint, agent_chat, extra_models FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2 FOR UPDATE', [tenant, name]);
  const extra = body.models === undefined
    ? ((existing?.extra_models as string[] | undefined) ?? []).filter((item) => item !== model) : extraModels(definition, body.models, model);
  let secret: Buffer | null = existing?.secret ?? null;
  let hint: string | null = existing?.key_hint ?? null;
  if (body.apiKey !== undefined) {
    const value = apiKey(body.apiKey);
    secret = value ? seal(tenant, name, value) : null;
    hint = value ? value.slice(-4) : null;
  }
  if (definition.keyRequired && !secret) reject(400, 'api_key_required');
  await db.query(`INSERT INTO dashboard.tenant_integrations (tenant_id, provider, model, endpoint, secret, key_hint, agent_chat, updated_by, extra_models)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON CONFLICT (tenant_id, provider) DO UPDATE SET model=excluded.model, endpoint=excluded.endpoint, secret=excluded.secret,
      key_hint=excluded.key_hint, agent_chat=excluded.agent_chat, updated_by=excluded.updated_by, extra_models=excluded.extra_models, updated_at=now()`,
    [tenant, name, model, endpoint, secret, hint, role === undefined ? existing?.agent_chat ?? null : role, actor.id, extra]);
  await audit(db, actor.id, tenant, 'integration.save', correlation);
  return integrations(db, tenant, actor);
}

export async function removeIntegration(db: Client, tenant: string, actor: Actor, provider: unknown, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  const { key: name } = await registryProvider(db, provider, 'integration_not_found', false);
  await scope(db, tenant);
  const { rowCount } = await db.query('DELETE FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2', [tenant, name]);
  if (!rowCount) reject(404, 'integration_not_found');
  await audit(db, actor.id, tenant, 'integration.remove', correlation);
  return integrations(db, tenant, actor);
}

// Body: { provider: 'platform' | provider key }. Chooses which provider answers in the Command Center.
export async function chooseAssistant(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'settings');
  const provider = body.provider;
  if (provider !== 'platform') await registryProvider(db, provider, 'invalid_provider').catch(() => reject(400, 'invalid_provider'));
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
  // Set when the workspace's agent chat backend runs this config: its own adapter (server/ollama.ts) instead of
  // the registry definition's wire format. Unset for every other use, including the Command Center.
  adapter?: 'ollama';
  // The provider's current definition from the registry: how to call it (server/llm.ts).
  definition: ProviderDefinition;
};

type Row = { provider: string; model: string; endpoint: string | null; secret: Buffer | null };

// Ollama Cloud's own API (ollama.com) names its models without the ":cloud" or "-cloud" tag that a local Ollama
// server uses to route a model to the cloud ("glm-5.3-flash:cloud" locally is "glm-5.3-flash" there). Admins copy
// names from either place, so the tag is dropped when the saved server is Ollama Cloud, and the same name works
// against both. Every other server gets the name exactly as saved.
export function wireModel(provider: string, endpoint: string | null | undefined, model: string) {
  if (provider !== AGENT_CHAT_PROVIDER || !endpoint) return model;
  let host = '';
  try { host = new URL(endpoint).hostname.toLowerCase(); } catch { return model; }
  return host === 'ollama.com' || host.endsWith('.ollama.com') ? model.replace(/[:-]cloud$/i, '') : model;
}

function config(tenant: string, provider: Provider, row: Row, model = row.model): AssistantConfig {
  const key = row.secret ? open(tenant, row.provider, row.secret) : undefined;
  if (row.secret && key === undefined) {
    // The encryption secret changed since the key was saved: an admin has to enter it again.
    console.error('integration_key_unreadable', row.provider);
    reject(503, 'assistant_key_unreadable');
  }
  return { provider: row.provider, label: provider.label, model: wireModel(row.provider, row.endpoint, model), source: 'workspace', apiKey: key,
    endpoint: row.endpoint ?? undefined, definition: provider.definition };
}

function platformConfig(anthropic: Provider, withKey: boolean): AssistantConfig {
  return { provider: 'anthropic', label: 'Anthropic', model: PLATFORM_MODEL, source: 'platform',
    apiKey: withKey ? process.env.ANTHROPIC_API_KEY : undefined, definition: anthropic.definition };
}

// Which provider answers for a workspace, with its key decrypted, for server-side use only. The caller has already
// checked that the person may use the assistant in this workspace. Undefined when nothing is set up. A provider a
// platform admin turned off falls back to the platform default.
export async function assistantConfig(db: Client, tenant: string, withKey = true): Promise<AssistantConfig | undefined> {
  await scope(db, tenant);
  const { rows: [row] } = await db.query(`SELECT provider, model, endpoint, ${withKey ? 'secret' : 'NULL::bytea AS secret'}
    FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND active`, [tenant]);
  const providers = await loadProviders(db);
  const chosen = row && providers.find((item) => item.key === row.provider && item.active);
  if (chosen) return withKey ? config(tenant, chosen, row) : { provider: row.provider, label: chosen.label, model: row.model, source: 'workspace', definition: chosen.definition };
  const anthropic = providers.find((item) => item.key === 'anthropic' && item.active);
  if (platformAvailable() && anthropic) return platformConfig(anthropic, withKey);
  return undefined;
}

// The saved settings of one provider, for a connection test or a model listing by an admin.
export async function savedConfig(db: Client, tenant: string, actor: Actor, provider: unknown, correlation: string, action = 'integration.test') {
  await context(db, tenant, actor.id, 'settings');
  const found = await registryProvider(db, provider, 'integration_not_found');
  await scope(db, tenant);
  const { rows: [row] } = await db.query('SELECT provider, model, endpoint, secret FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2', [tenant, found.key]);
  if (!row) reject(404, 'integration_not_found');
  await audit(db, actor.id, tenant, action, correlation);
  try {
    return config(tenant, found, row);
  } catch (error) {
    if (error instanceof HttpError) return reject(409, 'integration_key_unreadable');
    throw error;
  }
}

// ---- Assistants ------------------------------------------------------------------------------------------------

// The providers this workspace has saved and the platform still offers, for the assistants' agent form and the
// Command Center's model picker. No keys. `models` is the provider's fixed list (null when it takes any name);
// `choices` is what a person may pick: that fixed list, or the default model and the further models an admin added.
export async function savedProviders(db: Client, tenant: string) {
  await scope(db, tenant);
  const { rows } = await db.query('SELECT provider, model, extra_models FROM dashboard.tenant_integrations WHERE tenant_id=$1', [tenant]);
  const registry = await loadProviders(db, true);
  return registry.flatMap((item) => {
    const row = rows.find((entry) => entry.provider === item.key);
    if (!row) return [];
    const choices = item.definition.models ?? [...new Set([row.model as string, ...(row.extra_models as string[] ?? [])])];
    return [{ provider: item.key, label: item.label, model: row.model as string, models: item.definition.models, choices }];
  });
}

// One entry of an agent's model list as a ready-to-call config: a saved, enabled provider of this workspace, with
// its key, and the agent's model or else the workspace's saved one. Undefined when it is no longer available.
export async function agentProvider(db: Client, tenant: string, provider: string, model?: string | null): Promise<AssistantConfig | undefined> {
  const found = await loadProvider(db, provider);
  if (!found?.active) return undefined;
  await scope(db, tenant);
  const { rows: [row] } = await db.query('SELECT provider, model, endpoint, secret FROM dashboard.tenant_integrations WHERE tenant_id=$1 AND provider=$2', [tenant, found.key]);
  return row ? config(tenant, found, row, model || row.model) : undefined;
}

// The workspace's agent chat backend (Settings, Integrations, "Use for assistant chat"), ready to call: the saved
// Ollama connection with its key, and whether it is the default or the fallback. Undefined when none is set, or a
// platform admin turned the provider off. A key that no longer decrypts counts as none (logged), so agent chat
// keeps working on the primary provider.
export async function agentChatBackend(db: Client, tenant: string): Promise<{ role: AgentChatRole; config: AssistantConfig } | undefined> {
  const found = await loadProvider(db, AGENT_CHAT_PROVIDER);
  if (!found?.active) return undefined;
  await scope(db, tenant);
  const { rows: [row] } = await db.query(`SELECT provider, model, endpoint, secret, agent_chat FROM dashboard.tenant_integrations
    WHERE tenant_id=$1 AND provider=$2 AND agent_chat IS NOT NULL`, [tenant, found.key]);
  if (!row) return undefined;
  try {
    return { role: row.agent_chat as AgentChatRole, config: { ...config(tenant, found, row), adapter: 'ollama' } };
  } catch (error) {
    if (error instanceof HttpError) return undefined;
    throw error;
  }
}

// A platform admin's test of a provider definition (saved or a draft) with a key, endpoint and model pasted for
// the test. None of them is stored. Body: { definition?, apiKey?, endpoint?, model }.
export async function draftConfig(db: Client, actor: Actor, key: string, body: Record<string, unknown>, correlation: string): Promise<AssistantConfig> {
  await platform(db, actor.id, 'platform_admin');
  const saved = await loadProvider(db, key);
  const definition = body.definition === undefined ? saved?.definition ?? reject(404, 'provider_not_found') : await validateDefinition(body.definition);
  const model = modelName(definition, body.model);
  const endpoint = definition.endpoint === 'tenant' ? await endpointUrl(body.endpoint) : undefined;
  const secret = body.apiKey === undefined || body.apiKey === '' ? undefined : apiKey(body.apiKey);
  if (definition.keyRequired && !secret) reject(400, 'api_key_required');
  await audit(db, actor.id, null, 'model_provider.test', correlation, null);
  return { provider: key, label: saved?.label ?? key, model, source: 'workspace', apiKey: secret, endpoint, definition };
}
