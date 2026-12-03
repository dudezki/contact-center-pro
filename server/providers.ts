// Model providers: the platform's registry of language model platforms (db/migrations/016_model_providers.sql,
// docs/14-model-providers.md). A provider is a declarative definition, never code:
// - `format` picks one of the two wire protocols the server speaks (Anthropic Messages, OpenAI Chat Completions).
//   Message, tool and file translation for each format lives in server/llm.ts.
// - Everything a platform changes on its side is data here: base URL, path, query parameters, how the key is
//   sent, static headers, extra body parameters, where the model name goes, and where token usage is reported.
// Platform admins (the platform_admin grant) edit definitions; each save is a new version and rollback points the
// provider at an older one. Workspaces choose a provider and add their own key in Settings, Integrations.
//
// Guardrails: definitions are validated here before they are stored. The base URL must be public HTTPS (checked
// again before every request, against what the name resolves to then), static headers and body parameters cannot
// carry credentials or override what the server sets (model, messages, tools), and a definition is capped in size.
import { audit, reject, type Actor, type Client } from './db.ts';
import { platform } from './policy.ts';
import { endpointUrl } from './integrations.ts';
import { displayName } from './names.ts';

export type ProviderDefinition = {
  format: 'anthropic-messages' | 'openai-chat';
  // fixed: everyone calls baseUrl. tenant: each workspace enters its own server or resource address.
  endpoint: 'fixed' | 'tenant';
  baseUrl: string | null;
  // Appended to the base URL. `{model}` is replaced with the model (URL-encoded), for providers such as Azure
  // OpenAI that put the deployment in the path. Not used by the Anthropic format, whose SDK sets its own path.
  path: string;
  query: Record<string, string>;
  auth: { type: 'bearer' | 'header' | 'none'; header?: string };
  headers: Record<string, string>;
  body: Record<string, unknown>;
  modelInBody: boolean;
  keyRequired: boolean;
  // A fixed list of models workspaces choose from, or null for any name the provider accepts.
  models: string[] | null;
  suggestedModel: string;
  // Whether PDF attachments are sent to the model (as an input file) or described as unreadable.
  pdfInput: boolean;
  // Dot paths into the response for token counts, when the provider reports them somewhere unusual.
  usage: { input?: string; output?: string };
};

export type Provider = { key: string; label: string; active: boolean; version: number; definition: ProviderDefinition };

const RESERVED_BODY = new Set(['model', 'messages', 'tools', 'tool_choice', 'system', 'stream', 'max_tokens', 'thinking', 'output_config']);
const FORBIDDEN_HEADERS = /^(authorization|proxy-authorization|cookie|set-cookie|host|content-length|content-type|connection|transfer-encoding|x-api-key|api-key)$/i;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (field: string): never => reject(400, `invalid_definition_${field}`);

function strings(value: unknown, field: string, max: number, key: RegExp, val: RegExp) {
  if (value === undefined) return {};
  if (!isRecord(value) || Object.keys(value).length > max) return fail(field);
  for (const [name, item] of Object.entries(value)) if (!key.test(name) || typeof item !== 'string' || !val.test(item)) fail(field);
  return value as Record<string, string>;
}

// Checks and normalizes a definition. The base URL is checked for being public HTTPS.
export async function validateDefinition(input: unknown): Promise<ProviderDefinition> {
  if (!isRecord(input)) return fail('object');
  if (JSON.stringify(input).length > 12_000) fail('size');
  const format = input.format;
  if (format !== 'anthropic-messages' && format !== 'openai-chat') fail('format');
  const endpoint = input.endpoint;
  if (endpoint !== 'fixed' && endpoint !== 'tenant') fail('endpoint');
  let baseUrl: string | null = null;
  if (endpoint === 'fixed') {
    if (typeof input.baseUrl !== 'string') fail('base_url');
    baseUrl = await endpointUrl(input.baseUrl, true).catch(() => fail('base_url'));
  }
  const path = input.path ?? '';
  if (typeof path !== 'string' || path.length > 200 || (path && !/^\/[A-Za-z0-9._~\-/{}]*$/.test(path))
    || (path.match(/\{[^}]*\}/g) ?? []).some((part) => part !== '{model}')) fail('path');
  const query = strings(input.query, 'query', 8, /^[A-Za-z0-9._-]{1,40}$/, /^[A-Za-z0-9._:-]{0,100}$/);
  const auth = (isRecord(input.auth) ? input.auth : fail('auth')) as { type?: unknown; header?: unknown };
  if (!['bearer', 'header', 'none'].includes(auth.type as string)) fail('auth');
  if (auth.type === 'header' && (typeof auth.header !== 'string' || !/^[A-Za-z0-9-]{1,40}$/.test(auth.header))) fail('auth');
  const headers = strings(input.headers, 'headers', 10, /^[A-Za-z0-9-]{1,40}$/, /^[\x20-\x7e]{0,200}$/);
  if (Object.keys(headers).some((name) => FORBIDDEN_HEADERS.test(name))) fail('headers');
  const body = input.body ?? {};
  if (!isRecord(body) || Object.keys(body).length > 20 || Object.keys(body).some((name) => RESERVED_BODY.has(name))) fail('body');
  const models = input.models ?? null;
  if (models !== null && (!Array.isArray(models) || !models.length || models.length > 30
    || !models.every((model) => typeof model === 'string' && /^[\w][\w.:/@-]{0,99}$/.test(model)))) fail('models');
  if (typeof input.suggestedModel !== 'string' || !/^[\w][\w.:/@-]{0,99}$/.test(input.suggestedModel)) fail('suggested_model');
  const usage = input.usage ?? {};
  if (!isRecord(usage) || !Object.entries(usage).every(([name, item]) => ['input', 'output'].includes(name) && typeof item === 'string' && /^[A-Za-z0-9_.]{1,80}$/.test(item))) fail('usage');
  for (const flag of ['modelInBody', 'keyRequired', 'pdfInput'] as const) if (typeof input[flag] !== 'boolean') fail(flag.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()));
  return {
    format: format as ProviderDefinition['format'], endpoint: endpoint as ProviderDefinition['endpoint'], baseUrl, path: path as string, query,
    auth: { type: auth.type as ProviderDefinition['auth']['type'], ...(auth.type === 'header' ? { header: auth.header as string } : {}) },
    headers, body: body as Record<string, unknown>, modelInBody: input.modelInBody as boolean, keyRequired: input.keyRequired as boolean,
    models: models as string[] | null, suggestedModel: input.suggestedModel as string, pdfInput: input.pdfInput as boolean,
    usage: usage as ProviderDefinition['usage'],
  };
}

// Reads a number at a dot path such as "usage.prompt_tokens" or "meta.0.tokens".
export function pathNumber(value: unknown, path: string | undefined) {
  if (!path) return undefined;
  let node: unknown = value;
  for (const part of path.split('.')) node = isRecord(node) || Array.isArray(node) ? (node as Record<string, unknown>)[part] : undefined;
  return typeof node === 'number' && Number.isFinite(node) ? node : undefined;
}

// ---- Runtime lookups -------------------------------------------------------------------------------------------

// Every provider at its current version. The table is tiny and read-only for workspaces.
export async function loadProviders(db: Client, activeOnly = false): Promise<Provider[]> {
  const { rows } = await db.query(`SELECT p.key, p.label, p.active, p.current_version AS version, v.definition
    FROM dashboard.model_providers p JOIN dashboard.model_provider_versions v ON v.provider = p.key AND v.version = p.current_version
    ${activeOnly ? 'WHERE p.active' : ''} ORDER BY CASE p.key WHEN 'anthropic' THEN 0 WHEN 'openai' THEN 1 WHEN 'google' THEN 2 WHEN 'azure-openai' THEN 3 WHEN 'ollama' THEN 4 ELSE 5 END, p.label`);
  return rows as Provider[];
}

export async function loadProvider(db: Client, key: string): Promise<Provider | undefined> {
  if (typeof key !== 'string' || !/^[a-z0-9-]{1,40}$/.test(key)) return undefined;
  return (await loadProviders(db)).find((item) => item.key === key);
}

// ---- Platform console API (platform_admin) -----------------------------------------------------------------------

const keyPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export async function listProviders(db: Client, actor: Actor) {
  await platform(db, actor.id, 'platform_admin');
  const providers = await loadProviders(db);
  const { rows } = await db.query(`SELECT provider, count(*)::int AS versions FROM dashboard.model_provider_versions GROUP BY provider`);
  const { rows: usage } = await db.query(`SELECT provider, count(*)::int AS workspaces FROM dashboard.tenant_integrations GROUP BY provider`)
    .catch(() => ({ rows: [] as { provider: string; workspaces: number }[] }));
  return providers.map((item) => ({ ...item,
    versions: rows.find((row) => row.provider === item.key)?.versions ?? 1,
    workspaces: usage.find((row) => row.provider === item.key)?.workspaces ?? 0 }));
}

export async function providerVersions(db: Client, actor: Actor, key: string) {
  await platform(db, actor.id, 'platform_admin');
  const provider = await loadProvider(db, key) ?? reject(404, 'provider_not_found');
  const { rows } = await db.query(`SELECT v.version, v.definition, v.note, v.created_at AS "createdAt", ${displayName()} AS "createdBy"
    FROM dashboard.model_provider_versions v LEFT JOIN dashboard.users u ON u.id = v.created_by
    WHERE v.provider = $1 ORDER BY v.version DESC LIMIT 50`, [key]);
  return { provider, versions: rows };
}

// Body: { label, definition, note?, active? }. Creates the provider when the key is new; otherwise adds a version
// and makes it current. `expectedVersion` guards against two admins editing at once.
export async function saveProvider(db: Client, actor: Actor, key: string, body: Record<string, unknown>, correlation: string) {
  await platform(db, actor.id, 'platform_admin');
  if (typeof key !== 'string' || key.length > 40 || !keyPattern.test(key)) reject(400, 'invalid_provider_key');
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > 60) reject(400, 'invalid_label');
  const note = body.note === undefined ? '' : typeof body.note === 'string' && body.note.length <= 300 ? body.note.trim() : reject(400, 'invalid_note');
  if (body.active !== undefined && typeof body.active !== 'boolean') reject(400, 'invalid_active');
  const definition = await validateDefinition(body.definition);
  const { rows: [existing] } = await db.query('SELECT current_version, (SELECT max(version) FROM dashboard.model_provider_versions WHERE provider=$1) AS latest FROM dashboard.model_providers WHERE key=$1 FOR UPDATE', [key]);
  if (existing && body.expectedVersion !== undefined && body.expectedVersion !== existing.current_version) reject(409, 'provider_changed');
  const version = existing ? existing.latest + 1 : 1;
  await db.query('INSERT INTO dashboard.model_provider_versions (provider, version, definition, note, created_by) VALUES ($1,$2,$3,$4,$5)',
    [key, version, JSON.stringify(definition), note, actor.id]);
  if (existing) await db.query('UPDATE dashboard.model_providers SET label=$2, current_version=$3, active=coalesce($4, active), updated_at=now() WHERE key=$1', [key, label, version, body.active ?? null]);
  else await db.query('INSERT INTO dashboard.model_providers (key, label, current_version, active) VALUES ($1,$2,$3,$4)', [key, label, version, body.active ?? true]);
  await audit(db, actor.id, null, existing ? 'model_provider.update' : 'model_provider.create', correlation, null);
  return providerVersions(db, actor, key);
}

// Body: { version }. Points the provider back at one of its earlier versions.
export async function rollbackProvider(db: Client, actor: Actor, key: string, body: Record<string, unknown>, correlation: string) {
  await platform(db, actor.id, 'platform_admin');
  if (!Number.isInteger(body.version)) reject(400, 'invalid_version');
  const { rowCount } = await db.query(`UPDATE dashboard.model_providers SET current_version=$2, updated_at=now() WHERE key=$1
    AND EXISTS (SELECT 1 FROM dashboard.model_provider_versions WHERE provider=$1 AND version=$2)`, [key, body.version]);
  if (!rowCount) reject(404, 'version_not_found');
  await audit(db, actor.id, null, 'model_provider.rollback', correlation, null);
  return providerVersions(db, actor, key);
}

// Body: { active }. Turns a provider on or off for every workspace.
export async function setProviderActive(db: Client, actor: Actor, key: string, body: Record<string, unknown>, correlation: string) {
  await platform(db, actor.id, 'platform_admin');
  if (typeof body.active !== 'boolean') reject(400, 'invalid_active');
  const { rowCount } = await db.query('UPDATE dashboard.model_providers SET active=$2, updated_at=now() WHERE key=$1', [key, body.active]);
  if (!rowCount) reject(404, 'provider_not_found');
  await audit(db, actor.id, null, body.active ? 'model_provider.enable' : 'model_provider.disable', correlation, null);
  return providerVersions(db, actor, key);
}

// Platform-wide language model usage for the last 30 days, for platform admins: totals by workspace, by
// provider and model, and by day. Token counts only; no questions, answers or people's names.
export async function platformUsage(db: Client, actor: Actor) {
  await platform(db, actor.id, 'platform_admin');
  const window = `FROM dashboard.ai_layer_usage u WHERE u.day > current_date - 30`;
  const [workspaces, models, days] = await Promise.all([
    db.query(`SELECT u.tenant_id AS "tenantId", t.display_name AS workspace, sum(u.runs)::int AS runs,
        sum(u.input_tokens)::bigint AS input, sum(u.output_tokens)::bigint AS output
      FROM dashboard.ai_layer_usage u JOIN dashboard.tenants t ON t.id = u.tenant_id
      WHERE u.day > current_date - 30 GROUP BY u.tenant_id, t.display_name ORDER BY sum(u.input_tokens + u.output_tokens) DESC LIMIT 200`),
    db.query(`SELECT u.provider, u.model, sum(u.runs)::int AS runs, sum(u.input_tokens)::bigint AS input, sum(u.output_tokens)::bigint AS output,
        count(DISTINCT u.tenant_id)::int AS workspaces ${window} GROUP BY u.provider, u.model ORDER BY sum(u.input_tokens + u.output_tokens) DESC LIMIT 200`),
    db.query(`SELECT u.day::text AS day, sum(u.runs)::int AS runs, sum(u.input_tokens + u.output_tokens)::bigint AS tokens
      ${window} GROUP BY u.day ORDER BY u.day`),
  ]);
  const numbers = <T extends Record<string, unknown>>(rows: T[]) => rows.map((row) => Object.fromEntries(Object.entries(row)
    .map(([name, value]) => [name, typeof value === 'string' && ['input', 'output', 'tokens'].includes(name) ? Number(value) : value])));
  return { workspaces: numbers(workspaces.rows), models: numbers(models.rows), days: numbers(days.rows) };
}
