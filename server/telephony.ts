// Telephony providers per workspace: Settings, Integrations, Telephony.
//
// Rules, enforced here and in db/migrations/017_telephony.sql rather than in the browser:
// - Only a workspace's own admins (the `settings` action) see or change its telephony setup. Another workspace's
//   admin gets 404, like every other workspace route.
// - Every query runs as the control role with the workspace named for row-level security, so it can only reach
//   that workspace's connections, numbers and events. Numbers can only be assigned to that workspace's own
//   queues and campaigns (checked here and by composite foreign keys).
// - Secret credential fields are sealed with AES-256-GCM, bound to workspace and provider, and are write-only:
//   responses carry only their last four characters.
// - Each connection has its own webhook URL with a random 256-bit token. The server finds the workspace by the
//   token's hash, checks the provider's signature with that workspace's own credentials, and writes the event
//   only to that workspace's log.
// - Configuration only: no call is routed, answered or dialled from here. Calls in the app stay simulated.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { audit, enterControl, enterTenant, HttpError, reject, transaction, type Actor, type Client } from './db.ts';
import { endpointUrl } from './integrations.ts';
import { context } from './policy.ts';
import { displayName } from './names.ts';
import { useWorkspaceLiveKit } from './voice.ts';
import { open, seal, secretStorage } from './secrets.ts';
import {
  adapters, defaultHttp, isTelephonyProvider, liveKitBase, specOf, telephonyProviders, TelephonyProblem,
  type CallEvent, type Credentials, type Http, type TelephonyProvider,
} from './telephony-providers.ts';

const credentialContext = (tenant: string, provider: string) => `${tenant}:telephony:${provider}`;
const tokenContext = (tenant: string, provider: string) => `${tenant}:telephony-webhook:${provider}`;
const tokenHash = (token: string) => createHash('sha256').update(token).digest();
export const webhookPath = (token: string) => `/api/webhooks/telephony/${token}`;
const EVENTS_KEPT = 500;

async function scope(db: Client, tenant: string) {
  await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
}

async function admin(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'settings');
  await scope(db, tenant);
  return workspace;
}

function provider(value: unknown): TelephonyProvider {
  if (!isTelephonyProvider(value)) return reject(404, 'telephony_provider_not_found');
  return value;
}

// ---- Settings view -------------------------------------------------------------------------------------------

export async function telephony(db: Client, tenant: string, actor: Actor, origin: string) {
  const workspace = await admin(db, tenant, actor);
  const { rows: connections } = await db.query(`SELECT c.provider, c.config, c.key_hints, c.webhook_token, c.status, c.problem,
      c.tested_at, c.synced_at, c.updated_at, ${displayName()} AS updated_by
    FROM dashboard.telephony_connections c JOIN dashboard.users u ON u.id = c.updated_by WHERE c.tenant_id = $1`, [tenant]);
  const saved = new Map(connections.map((row) => [row.provider as string, row]));
  const { rows: numbers } = await db.query(`SELECT id, provider, e164, label, capabilities, queue_id AS "queueId", campaign_id AS "campaignId",
      synced_at AS "syncedAt" FROM dashboard.telephony_numbers WHERE tenant_id = $1 ORDER BY e164, provider`, [tenant]);
  const { rows: events } = await db.query(`SELECT id, provider, received_at AS "receivedAt", outcome, reason, event_type AS "type",
      call_ref AS "callRef", direction, from_number AS "from", to_number AS "to", status
    FROM dashboard.telephony_events WHERE tenant_id = $1 ORDER BY received_at DESC LIMIT 50`, [tenant]);

  // Where numbers can go: this workspace's queues, and its campaigns when the plan has them.
  await enterTenant(db, tenant);
  const queues = (await db.query('SELECT id, name FROM dashboard.queues ORDER BY name')).rows;
  const campaigns = workspace.planModules.includes('campaigns')
    ? (await db.query('SELECT id, name, direction, status FROM dashboard.campaigns ORDER BY name')).rows : [];
  await enterControl(db);

  const storage = secretStorage();
  return {
    secretStorage: storage,
    providers: (Object.keys(telephonyProviders) as TelephonyProvider[]).map((key) => {
      const spec = specOf(key);
      const row = saved.get(key);
      let webhookUrl: string | null = null;
      if (row && storage) {
        try { webhookUrl = origin + webhookPath(open(row.webhook_token, tokenContext(tenant, key))); } catch { webhookUrl = null; }
      }
      return {
        provider: key, label: spec.label, kind: spec.kind, summary: spec.summary, capabilities: spec.capabilities,
        fields: spec.fields.map(({ key: field, label, secret, required, placeholder, hint }) => ({
          key: field, label, secret, required, placeholder: placeholder ?? null, hint: hint ?? null,
          value: !secret && row ? (row.config[field] as string | undefined) ?? null : null,
          hint4: secret && row ? (row.key_hints[field] as string | undefined) ?? null : null,
        })),
        webhook: spec.webhook,
        configured: Boolean(row), status: row?.status ?? null, problem: row?.problem ?? null,
        testedAt: row?.tested_at ?? null, syncedAt: row?.synced_at ?? null,
        updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null, webhookUrl,
        numbers: numbers.filter((item) => item.provider === key).length,
      };
    }),
    numbers, events, targets: { queues, campaigns },
  };
}

// ---- Save and remove -----------------------------------------------------------------------------------------

// Body: { fields: { [key]: string } }. A secret field left out (or empty) keeps the stored value.
export async function saveTelephony(db: Client, tenant: string, actor: Actor, key: unknown, body: Record<string, unknown>, correlation: string, origin: string) {
  await admin(db, tenant, actor);
  const name = provider(key);
  const spec = specOf(name);
  const input = (body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? body.fields : {}) as Record<string, unknown>;
  const { rows: [existing] } = await db.query(
    'SELECT config, secret, key_hints FROM dashboard.telephony_connections WHERE tenant_id=$1 AND provider=$2 FOR UPDATE', [tenant, name]);
  const previous: Credentials = existing?.secret ? JSON.parse(openSecret(tenant, name, existing.secret)) : {};
  const config: Credentials = {};
  const secrets: Credentials = {};
  const hints: Record<string, string> = {};
  for (const field of spec.fields) {
    const raw = input[field.key];
    let value = typeof raw === 'string' ? raw.trim() : '';
    if (raw !== undefined && typeof raw !== 'string') reject(400, `invalid_${field.key}`);
    if (field.secret && !value) value = previous[field.key] ?? '';
    if (name === 'vapi' && field.key === 'webhookSecret' && !value) value = randomBytes(32).toString('hex');
    if (!value) { if (field.required) reject(400, `${field.key}_required`); continue; }
    if (value.length > (field.max ?? 200) || /[\s\x00-\x1f]/.test(value) || (field.pattern && !field.pattern.test(value))) reject(400, `invalid_${field.key}`);
    if (name === 'livekit' && field.key === 'url') value = await endpointUrl(liveKitBase(value));
    if (field.secret) { secrets[field.key] = value; hints[field.key] = value.slice(-4); } else config[field.key] = value;
  }
  const sealed = Object.keys(secrets).length ? seal(JSON.stringify(secrets), credentialContext(tenant, name)) : null;
  if (existing) {
    // New credentials mean the last test no longer says anything about them.
    await db.query(`UPDATE dashboard.telephony_connections SET config=$3, secret=$4, key_hints=$5, status='untested', problem=NULL,
        tested_at=NULL, updated_by=$6, updated_at=now() WHERE tenant_id=$1 AND provider=$2`,
      [tenant, name, config, sealed, hints, actor.id]);
  } else {
    if (!secretStorage()) reject(503, 'secret_storage_unavailable');
    const token = randomBytes(32).toString('base64url');
    await db.query(`INSERT INTO dashboard.telephony_connections (tenant_id, provider, config, secret, key_hints, webhook_hash, webhook_token, updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [tenant, name, config, sealed, hints, tokenHash(token), seal(token, tokenContext(tenant, name)), actor.id]);
  }
  await audit(db, actor.id, tenant, 'telephony.save', correlation);
  return telephony(db, tenant, actor, origin);
}

export async function removeTelephony(db: Client, tenant: string, actor: Actor, key: unknown, correlation: string, origin: string) {
  await admin(db, tenant, actor);
  const name = provider(key);
  // Numbers and events go with the connection. An inbound campaign keeps the number it shows.
  const { rowCount } = await db.query('DELETE FROM dashboard.telephony_connections WHERE tenant_id=$1 AND provider=$2', [tenant, name]);
  if (!rowCount) reject(404, 'telephony_provider_not_found');
  await audit(db, actor.id, tenant, 'telephony.remove', correlation);
  return telephony(db, tenant, actor, origin);
}

function openSecret(tenant: string, name: string, sealed: Buffer) {
  try { return open(sealed, credentialContext(tenant, name)); } catch (error) {
    // The encryption secret changed since this was saved: an admin has to enter the credentials again.
    if (error instanceof HttpError) reject(409, 'telephony_credentials_unreadable');
    throw error;
  }
}

async function credentials(db: Client, tenant: string, name: TelephonyProvider): Promise<Credentials | undefined> {
  await scope(db, tenant);
  const { rows: [row] } = await db.query('SELECT config, secret FROM dashboard.telephony_connections WHERE tenant_id=$1 AND provider=$2', [tenant, name]);
  if (!row) return undefined;
  return { ...row.config, ...(row.secret ? JSON.parse(openSecret(tenant, name, row.secret)) : {}) };
}

// A workspace's decrypted credentials for one provider, for server-side use only (for example a voice agent
// service minting LiveKit tokens). The caller has already decided this workspace may use them.
export async function providerCredentials(db: Client, tenant: string, key: string) {
  return isTelephonyProvider(key) ? credentials(db, tenant, key) : undefined;
}

// The workspace's webhook URL for one provider, as the settings view shows it. Runs under the control role.
export async function providerWebhookUrl(db: Client, tenant: string, key: TelephonyProvider, origin: string) {
  const { rows: [row] } = await db.query('SELECT webhook_token FROM dashboard.telephony_connections WHERE tenant_id = $1 AND provider = $2', [tenant, key]);
  if (!row || !secretStorage()) return undefined;
  try { return origin + webhookPath(open(row.webhook_token, tokenContext(tenant, key))); } catch { return undefined; }
}

// ---- Connection test and number sync (these call the provider, so no transaction is held while waiting) ----

async function guardedHttp(name: TelephonyProvider, creds: Credentials): Promise<Http> {
  // A self-hosted LiveKit server is the one provider at an address the admin chose: check it is still public.
  if (name === 'livekit') await endpointUrl(creds.url).catch(() => { throw new TelephonyProblem('config'); });
  return defaultHttp;
}

async function loadForCall(tenant: string, actor: Actor, key: unknown, action: string, correlation: string) {
  return transaction(async (db) => {
    await admin(db, tenant, actor);
    const name = provider(key);
    const creds = await credentials(db, tenant, name) ?? reject(404, 'telephony_provider_not_found');
    await audit(db, actor.id, tenant, action, correlation);
    return { name, creds };
  });
}

export async function testTelephony(tenant: string, actor: Actor, key: unknown, correlation: string, origin: string, http?: Http) {
  const { name, creds } = await loadForCall(tenant, actor, key, 'telephony.test', correlation);
  let problem: string | null = null;
  try { await adapters[name].test(creds, http ?? await guardedHttp(name, creds)); } catch (error) {
    if (!(error instanceof TelephonyProblem)) throw error;
    problem = error.kind;
  }
  return transaction(async (db) => {
    await admin(db, tenant, actor);
    await db.query(`UPDATE dashboard.telephony_connections SET status=$3, problem=$4, tested_at=now() WHERE tenant_id=$1 AND provider=$2`,
      [tenant, name, problem ? 'failed' : 'connected', problem]);
    return { ok: !problem, problem, view: await telephony(db, tenant, actor, origin) };
  });
}

export async function syncNumbers(tenant: string, actor: Actor, key: unknown, correlation: string, origin: string, http?: Http) {
  const { name, creds } = await loadForCall(tenant, actor, key, 'telephony.sync', correlation);
  let list;
  try { list = await adapters[name].numbers(creds, http ?? await guardedHttp(name, creds)); } catch (error) {
    if (!(error instanceof TelephonyProblem)) throw error;
    return transaction(async (db) => {
      await admin(db, tenant, actor);
      await db.query(`UPDATE dashboard.telephony_connections SET status='failed', problem=$3, tested_at=now() WHERE tenant_id=$1 AND provider=$2`, [tenant, name, error.kind]);
      return { ok: false, problem: error.kind, view: await telephony(db, tenant, actor, origin) };
    });
  }
  const unique = [...new Map(list.slice(0, 1000).map((item) => [item.ref.slice(0, 200), item])).values()];
  return transaction(async (db) => {
    await admin(db, tenant, actor);
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.telephony_connections WHERE tenant_id=$1 AND provider=$2 FOR UPDATE', [tenant, name]);
    if (!rowCount) reject(404, 'telephony_provider_not_found');
    // Numbers the provider no longer lists are removed, with their assignment; the rest keep theirs.
    await db.query('DELETE FROM dashboard.telephony_numbers WHERE tenant_id=$1 AND provider=$2 AND NOT (provider_ref = ANY($3::text[]))',
      [tenant, name, unique.map((item) => item.ref.slice(0, 200))]);
    for (const item of unique) {
      await db.query(`INSERT INTO dashboard.telephony_numbers (tenant_id, provider, provider_ref, e164, label, capabilities)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, provider, provider_ref)
        DO UPDATE SET e164=excluded.e164, label=excluded.label, capabilities=excluded.capabilities, synced_at=now()`,
      [tenant, name, item.ref.slice(0, 200), item.e164, item.label?.slice(0, 120) ?? null, item.capabilities]);
    }
    await db.query(`UPDATE dashboard.telephony_connections SET status='connected', problem=NULL, tested_at=now(), synced_at=now()
      WHERE tenant_id=$1 AND provider=$2`, [tenant, name]);
    return { ok: true, problem: null, synced: unique.length, view: await telephony(db, tenant, actor, origin) };
  });
}

// ---- Number assignment ---------------------------------------------------------------------------------------

// Body: { queueId } or { campaignId } or neither (unassigned). Only this workspace's queues and campaigns.
export async function assignNumber(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, origin: string) {
  const workspace = await admin(db, tenant, actor);
  const queueId = typeof body.queueId === 'string' && body.queueId ? body.queueId : null;
  const campaignId = typeof body.campaignId === 'string' && body.campaignId ? body.campaignId : null;
  if (queueId && campaignId) reject(400, 'one_target_only');
  const { rows: [number] } = await db.query('SELECT e164 FROM dashboard.telephony_numbers WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenant, id]);
  if (!number) reject(404, 'telephony_number_not_found');
  await enterTenant(db, tenant);
  const uuidLike = (value: string) => /^[0-9a-f-]{36}$/i.test(value);
  if (queueId && (!uuidLike(queueId) || !(await db.query('SELECT 1 FROM dashboard.queues WHERE id=$1', [queueId])).rowCount)) reject(400, 'invalid_queue');
  if (campaignId) {
    if (!workspace.planModules.includes('campaigns') || !uuidLike(campaignId)) reject(400, 'invalid_campaign');
    const { rows: [campaign] } = await db.query('SELECT direction FROM dashboard.campaigns WHERE id=$1', [campaignId]);
    if (!campaign) reject(400, 'invalid_campaign');
    // An inbound campaign shows the number callers dial, so it takes the assigned number.
    if (campaign.direction === 'inbound') await db.query('UPDATE dashboard.campaigns SET number=$2, updated_at=now() WHERE id=$1', [campaignId, number.e164]);
  }
  await enterControl(db);
  await db.query('UPDATE dashboard.telephony_numbers SET queue_id=$3, campaign_id=$4 WHERE tenant_id=$1 AND id=$2', [tenant, id, queueId, campaignId]);
  await audit(db, actor.id, tenant, 'telephony.assign', correlation, id);
  return telephony(db, tenant, actor, origin);
}

// ---- Webhooks ------------------------------------------------------------------------------------------------

export type WebhookResponse = { status: number; contentType: string; body: string };
const ok = (body = '{"ok":true}'): WebhookResponse => ({ status: 200, contentType: 'application/json; charset=utf-8', body });

// One webhook request from a provider. `url` is the full URL the provider called (Twilio signs it).
// Unknown tokens get 404 and leave no trace. A known token with a bad signature is logged as rejected (with no
// body details) for the workspace's admins and gets 401.
// A provider whose webhooks also drive calls registers here (Vapi: server/vapi.ts). It runs after the event is logged,
// outside that transaction, and its answer (if any) is the webhook's response, for example the assistant to use.
type CallHandler = (tenant: string, payload: Record<string, unknown>, creds: Credentials) => Promise<WebhookResponse | undefined>;
const callHandlers = new Map<TelephonyProvider, CallHandler>();
export function useCallHandler(name: TelephonyProvider, handler: CallHandler) { callHandlers.set(name, handler); }

export async function receiveWebhook(token: string, url: string, headers: Record<string, string | undefined>, raw: Buffer): Promise<WebhookResponse> {
  let follow: { tenant: string; name: TelephonyProvider; payload: Record<string, unknown>; creds: Credentials } | undefined;
  const response = await transaction(async (db): Promise<WebhookResponse> => {
    const { rows: [target] } = await db.query('SELECT tenant_id, provider FROM dashboard.telephony_webhook_target($1)', [tokenHash(token)]);
    if (!target || !isTelephonyProvider(target.provider)) return { status: 404, contentType: 'application/json; charset=utf-8', body: '{"code":"route_not_found"}' };
    const tenant = target.tenant_id as string;
    const name = target.provider as TelephonyProvider;
    let creds: Credentials | undefined;
    try { creds = await credentials(db, tenant, name); } catch { creds = undefined; }
    const verdict = creds ? adapters[name].verify({ url, headers, raw, token }, creds) : { ok: false as const, reason: 'credentials_unreadable' };
    if (!verdict.ok) {
      await record(db, tenant, name, null, verdict.reason);
      return { status: 401, contentType: 'application/json; charset=utf-8', body: '{"code":"invalid_signature"}' };
    }
    for (const event of verdict.events.slice(0, 10)) await record(db, tenant, name, event, null);
    if (verdict.payload && callHandlers.has(name)) follow = { tenant, name, payload: verdict.payload, creds: creds! };
    return verdict.reply ? { status: 200, ...verdict.reply } : ok();
  });
  if (!follow) return response;
  return await callHandlers.get(follow.name)!(follow.tenant, follow.payload, follow.creds) ?? response;
}

async function record(db: Client, tenant: string, name: string, event: CallEvent | null, reason: string | null) {
  await db.query(`INSERT INTO dashboard.telephony_events (tenant_id, provider, outcome, reason, event_type, call_ref, direction, from_number, to_number, status)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [tenant, name, event ? 'accepted' : 'rejected', reason, event?.type ?? null, event?.callRef ?? null, event?.direction ?? null,
    event?.from ?? null, event?.to ?? null, event?.status ?? null]);
  await db.query(`DELETE FROM dashboard.telephony_events WHERE tenant_id=$1 AND provider=$2 AND id IN (
      SELECT id FROM dashboard.telephony_events WHERE tenant_id=$1 AND provider=$2 ORDER BY received_at DESC OFFSET $3)`, [tenant, name, EVENTS_KEPT]);
}

// Sandbox only: posts a signed sample event through the same webhook path a provider would use.
export async function sandboxEvent(tenant: string, actor: Actor, correlation: string, origin: string) {
  const token = await transaction(async (db) => {
    await admin(db, tenant, actor);
    const { rows: [row] } = await db.query("SELECT webhook_token FROM dashboard.telephony_connections WHERE tenant_id=$1 AND provider='sandbox'", [tenant]);
    if (!row) reject(404, 'telephony_provider_not_found');
    await audit(db, actor.id, tenant, 'telephony.test_event', correlation);
    return open(row.webhook_token, tokenContext(tenant, 'sandbox'));
  });
  const { rows } = await transaction(async (db) => {
    await scope(db, tenant);
    return db.query("SELECT e164 FROM dashboard.telephony_numbers WHERE tenant_id=$1 AND provider='sandbox' ORDER BY e164 LIMIT 1", [tenant]);
  });
  const raw = Buffer.from(JSON.stringify({ type: 'call.ringing', callId: 'SB' + randomBytes(8).toString('hex'), direction: 'inbound',
    from: '+15550109999', to: rows[0]?.e164 ?? '+15550100201', status: 'ringing' }));
  const signature = 'sha256=' + createHmac('sha256', token).update(raw).digest('hex');
  const result = await receiveWebhook(token, origin + webhookPath(token), { 'content-type': 'application/json', 'x-sandbox-signature': signature }, raw);
  return transaction(async (db) => ({ ok: result.status === 200, view: await telephony(db, tenant, actor, origin) }));
}

// The voice agent (server/voice.ts) mints LiveKit tokens with the workspace's own LiveKit connection when it has one.
useWorkspaceLiveKit(async (db, tenant) => {
  const creds = await providerCredentials(db, tenant, 'livekit');
  return creds?.url && creds.apiKey && creds.apiSecret ? { url: liveKitBase(creds.url), apiKey: creds.apiKey, apiSecret: creds.apiSecret } : undefined;
});
