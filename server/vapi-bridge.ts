// Vapi assistants in LiveKit rooms (docs/19-vapi.md, "Vapi in LiveKit calls"). The workspace keeps LiveKit as its voice
// backend, so every call is a LiveKit room: browser tests, the simulator's Talk mode, phone calls through its SIP
// trunks, and barge. When the agent taking a call is linked to a Vapi assistant, that assistant does the talking:
//
// 1. Setup (admins, once): a Vapi SIP address on the workspace's own Vapi account, with no assistant of its own and this
//    workspace's webhook as its server, and an outbound trunk in the workspace's LiveKit project that dials it.
// 2. A call starts as usual: the worker is dispatched and asks the app for the session (server/voice.ts workerStart).
//    For a linked agent the app dials the SIP address into the room with a signed, short-lived bridge token in the
//    X-CC-Bridge header, waits for Vapi to answer, and tells the worker to leave. If the dial fails, the worker answers
//    with the voice profile instead, so a caller is never left in silence.
// 3. Vapi asks this app which assistant answers (assistant-request): the token names the session, so the reply is
//    that agent's assistant with the same per-call overrides as a Vapi phone call (server/vapi.ts).
// 4. Vapi's status updates and end-of-call report end the session with its transcript and cost, and close the room.
// 5. Barge: the manager's microphone track is taken out of the assistant's subscriptions, so the customer hears the
//    manager and the assistant does not answer them.
//
// SIP calls must carry the signed token for the exact workspace and session being dialed.
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { RoomServiceClient, SipClient } from 'livekit-server-sdk';
import { audit, enterControl, enterTenant, HttpError, reject, transaction, type Actor, type Client } from './db.ts';
import { context } from './policy.ts';
import { bargeView, publishFloor } from './callcenter.ts';
import { providerCredentials, providerWebhookUrl, type WebhookResponse } from './telephony.ts';
import { vapiBase, type Credentials } from './telephony-providers.ts';
import { liveKitApi, liveKitFor, type LiveKitAccess } from './voice-backends.ts';
import { settingsRow, signToken, useBridgeDialer, verifyToken, type BridgeCall } from './voice.ts';
import { mergeTurns, type HistoryTurn } from './voice-profile.ts';
import { callPlan, finish, json, linkedAgent, overridesFor, record, str, useBridgeMessages, vapi, vapiId, type Session } from './vapi.ts';

type Raw = Record<string, unknown>;
export const BRIDGE_HEADER = 'X-CC-Bridge';
const bridgeTtl = 2 * 60_000;
const tokenPattern = /^v1\.[\w-]+\.[\w-]{43}$/;

// Vapi's SIP host for the region of its API (an EU account cannot take calls on the US host).
export const sipHost = () => process.env.VAPI_SIP_HOST ?? (vapiBase().includes('api.eu.vapi.ai') ? 'sip.eu.vapi.ai' : 'sip.vapi.ai');
export const bridgeIdentity = (session: string) => `vapi-${session}`;
const userOf = (uri: string) => /^sip:([^@]+)@/.exec(uri)?.[1] ?? '';
const sip = (access: LiveKitAccess) => new SipClient(liveKitApi(access), access.apiKey, access.apiSecret);
const rooms = (access: LiveKitAccess) => new RoomServiceClient(liveKitApi(access), access.apiKey, access.apiSecret);

// ---- Setup ------------------------------------------------------------------------------------------------------
export async function bridgeStatus(db: Client, tenant: string) {
  const settings = await settingsRow(db, tenant);
  return { connected: !!(settings.vapiBridgeUri && settings.vapiBridgeTrunk && settings.vapiBridgeNumber) };
}

// POST: creates the SIP address in Vapi and the trunk in LiveKit (outside any transaction), then saves both. A second
// setup running at the same time loses and removes what it created.
export async function setupBridge(tenant: string, actor: Actor, origin: string, correlation: string) {
  const prepared = await transaction(async (db) => {
    await context(db, tenant, actor.id, 'ai_manage');
    await enterTenant(db, tenant);
    if ((await bridgeStatus(db, tenant)).connected) reject(409, 'vapi_bridge_exists');
    await enterControl(db);
    const creds = await providerCredentials(db, tenant, 'vapi');
    if (!creds?.apiKey || !creds.webhookSecret) reject(409, 'vapi_not_connected');
    const publicOrigin = URL.parse(process.env.VAPI_WEBHOOK_ORIGIN ?? origin);
    if (!publicOrigin || publicOrigin.protocol !== 'https:' || publicOrigin.href !== publicOrigin.origin + '/' ||
        !publicOrigin.hostname.includes('.') || isIP(publicOrigin.hostname) || publicOrigin.hostname.endsWith('.localhost')) {
      return reject(409, 'vapi_webhook_needs_public_origin');
    }
    const webhook = await providerWebhookUrl(db, tenant, 'vapi', publicOrigin.origin);
    if (!webhook) reject(409, 'vapi_not_connected');
    const access = await liveKitFor(db, tenant);
    if (!access) reject(409, 'livekit_not_connected');
    await audit(db, actor.id, tenant, 'voice.vapi_bridge', correlation, null);
    return { key: creds!.apiKey!, secret: creds!.webhookSecret!, webhook: webhook!, access: access! };
  });
  const uri = `sip:cc-${randomBytes(15).toString('base64url')}@${sipHost()}`;
  const number = record(await vapi(prepared.key, '/phone-number', { method: 'POST', body: JSON.stringify({
    provider: 'vapi', sipUri: uri, name: 'Contact Center (LiveKit calls)', server: { url: prepared.webhook, secret: prepared.secret },
  }) }));
  const numberId = vapiId(number.id);
  if (!numberId) return reject(502, 'vapi_failed');
  const removeNumber = () => vapi(prepared.key, `/phone-number/${encodeURIComponent(numberId)}`, { method: 'DELETE' }).catch(() => console.error('vapi_bridge_cleanup_failed'));
  let trunk: string;
  try {
    const created = await sip(prepared.access).createSipOutboundTrunk('cc-vapi-bridge', sipHost(), ['+10000000000']);
    trunk = vapiId(created.sipTrunkId) ?? '';
    if (!trunk) throw new Error('no trunk id');
  } catch (error) {
    console.error('vapi_bridge_trunk_failed', String((error as Error)?.message ?? '').slice(0, 200));
    await removeNumber();
    return reject(502, 'livekit_trunk_failed');
  }
  const saved = await transaction(async (db) => {
    await context(db, tenant, actor.id, 'ai_manage');
    await enterTenant(db, tenant);
    const settings = await settingsRow(db, tenant);
    const { rowCount } = await db.query(`INSERT INTO dashboard.voice_settings (tenant_id, backend, inbound_agent_id, outbound_trunk, vapi_bridge_number, vapi_bridge_uri, vapi_bridge_trunk, updated_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (tenant_id) DO UPDATE SET vapi_bridge_number = excluded.vapi_bridge_number, vapi_bridge_uri = excluded.vapi_bridge_uri,
        vapi_bridge_trunk = excluded.vapi_bridge_trunk, updated_by = excluded.updated_by, updated_at = now()
      WHERE dashboard.voice_settings.vapi_bridge_uri IS NULL`,
      [tenant, settings.backend, settings.inboundAgentId, settings.outboundTrunk, numberId, uri, trunk, actor.id]);
    return rowCount === 1;
  });
  if (!saved) {
    await removeNumber();
    await sip(prepared.access).deleteSipTrunk(trunk).catch(() => console.error('vapi_bridge_cleanup_failed'));
    return reject(409, 'vapi_bridge_exists');
  }
  return { connected: true };
}

// DELETE: forgets the bridge first (calls stop using it at once), then removes the address and trunk best-effort.
export async function removeBridge(tenant: string, actor: Actor, correlation: string) {
  const removed = await transaction(async (db) => {
    await context(db, tenant, actor.id, 'ai_manage');
    await enterTenant(db, tenant);
    const settings = await settingsRow(db, tenant);
    await db.query(`UPDATE dashboard.voice_settings SET vapi_bridge_number = NULL, vapi_bridge_uri = NULL, vapi_bridge_trunk = NULL,
      updated_by = $2, updated_at = now() WHERE tenant_id = $1`, [tenant, actor.id]);
    await enterControl(db);
    const creds = await providerCredentials(db, tenant, 'vapi');
    const access = await liveKitFor(db, tenant);
    await audit(db, actor.id, tenant, 'voice.vapi_bridge_remove', correlation, null);
    return { number: settings.vapiBridgeNumber, trunk: settings.vapiBridgeTrunk, key: creds?.apiKey, access };
  });
  if (removed.number && removed.key) {
    await vapi(removed.key, `/phone-number/${encodeURIComponent(removed.number)}`, { method: 'DELETE' }).catch(() => console.error('vapi_bridge_cleanup_failed'));
  }
  if (removed.trunk && removed.access) await sip(removed.access).deleteSipTrunk(removed.trunk).catch(() => console.error('vapi_bridge_cleanup_failed'));
  return { connected: false, uri: null };
}

// ---- Dialing the assistant into a room --------------------------------------------------------------------------
// Called by the worker route (server/voice.ts) for a session workerStart marked as bridged. True once Vapi answered.
async function dial(call: BridgeCall): Promise<boolean> {
  const prepared = await transaction(async (db) => {
    await enterTenant(db, call.tenant);
    const settings = await settingsRow(db, call.tenant);
    await enterControl(db);
    return { access: await liveKitFor(db, call.tenant), trunk: settings.vapiBridgeTrunk, uri: settings.vapiBridgeUri };
  });
  try {
    if (!prepared.access || !prepared.trunk || !prepared.uri) throw new Error('bridge_not_ready');
    const token = signToken({ kind: 'bridge', tenant: call.tenant, session: call.session, exp: Date.now() + bridgeTtl });
    await sip(prepared.access).createSipParticipant(prepared.trunk, userOf(prepared.uri), call.room, {
      participantIdentity: bridgeIdentity(call.session), participantName: 'Vapi assistant', headers: { [BRIDGE_HEADER]: token },
      ringingTimeout: 10, maxCallDuration: Math.min(Math.max(call.maxSeconds, 60), 3600), waitUntilAnswered: true, timeout: 15, hidePhoneNumber: true,
    });
    return true;
  } catch (error) {
    console.error('vapi_bridge_dial_failed', String((error as Error)?.message ?? '').slice(0, 200));
    // The worker answers instead. Should Vapi have joined after all, it is taken out so only one agent speaks.
    if (prepared.access) await rooms(prepared.access).removeParticipant(call.room, bridgeIdentity(call.session)).catch(() => undefined);
    await transaction(async (db) => {
      await enterTenant(db, call.tenant);
      await db.query(`UPDATE dashboard.voice_sessions SET brain = 'worker', bridge_state = 'failed' WHERE tenant_id = $1 AND id = $2`, [call.tenant, call.session]);
    }).catch(() => console.error('vapi_bridge_state_failed'));
    return false;
  }
}

// ---- Vapi's webhooks for bridged calls ----------------------------------------------------------------------------
// The bridge token, wherever Vapi put the X-CC-Bridge header (or the variable it fills). Bounded search; the token's
// signature is checked by the caller, so a lookalike value elsewhere cannot match.
export function findBridgeToken(value: unknown, depth = 0, seen = { nodes: 0 }): string | undefined {
  if (depth > 6 || ++seen.nodes > 500 || !value || typeof value !== 'object') return undefined;
  for (const [key, item] of Object.entries(value as Raw)) {
    if (typeof item === 'string' && /cc[-_]?bridge/i.test(key) && tokenPattern.test(item.trim())) return item.trim();
    const found = findBridgeToken(item, depth + 1, seen);
    if (found) return found;
  }
  return undefined;
}

type Bridged = Session & { room: string; bridge_state: string | null; history?: HistoryTurn[] };

async function bridgedByCall(db: Client, tenant: string, callId: string | null): Promise<Bridged | undefined> {
  if (!callId) return undefined;
  const { rows: [row] } = await db.query(`SELECT id, status, call_id, campaign_id, agent_id, direction, caller, room, bridge_state
    FROM dashboard.voice_sessions WHERE tenant_id = $1 AND backend = 'livekit' AND brain = 'vapi' AND provider_call_id = $2 FOR UPDATE`, [tenant, callId]);
  return row ? { ...row, queue: null } : undefined;
}

// Authenticate the SIP leg before selecting an assistant or passing call context to Vapi.
async function dialingSession(db: Client, tenant: string, message: Raw): Promise<Bridged | undefined> {
  const token = findBridgeToken(message);
  if (!token) return undefined;
  let claims;
  try { claims = verifyToken(token, 'bridge'); } catch { return undefined; }
  if (claims.tenant !== tenant) return undefined;
  const { rows: [row] } = await db.query(`SELECT id, status, call_id, campaign_id, agent_id, direction, caller, room, bridge_state, history
    FROM dashboard.voice_sessions WHERE tenant_id = $1 AND id = $2 AND brain = 'vapi' AND status = 'active' FOR UPDATE`,
    [tenant, claims.session]);
  return row ? { ...row, queue: null } : undefined;
}

async function bridgeAssistant(tenant: string, message: Raw, call: Raw, creds: Credentials): Promise<WebhookResponse> {
  const plan = await transaction(async (db) => {
    await enterTenant(db, tenant);
    const session = await dialingSession(db, tenant, message);
    if (!session || session.bridge_state !== 'dialing') return undefined;
    const { rows: [campaign] } = session.campaign_id ? await db.query('SELECT voice_agent_id FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2',
      [tenant, session.campaign_id]) : { rows: [] };
    const agent = await linkedAgent(db, tenant, session.direction, session.agent_id, campaign?.voice_agent_id ?? null);
    if (!agent) return undefined;
    await db.query(`UPDATE dashboard.voice_sessions SET bridge_state = 'answered', provider_call_id = $3 WHERE tenant_id = $1 AND id = $2`,
      [tenant, session.id, vapiId(call.id)]);
    return callPlan(db, tenant, agent, session.direction, session.campaign_id, mergeTurns(session.history ?? []));
  });
  if (!plan) return json({ error: 'This call is not expected.' });
  const overrides = await overridesFor(creds.apiKey, plan, 3000);
  return json({ assistantId: plan.assistant, assistantOverrides: overrides });
}

async function onBridgeMessage(tenant: string, message: Raw, creds: Credentials) {
  const call = record(message.call);
  const type = message.type;
  const callId = vapiId(call.id);
  const bridgeNumber = await transaction(async (db) => { await enterTenant(db, tenant); return (await settingsRow(db, tenant)).vapiBridgeNumber; });
  const onBridge = !!bridgeNumber && str(call.phoneNumberId, 100) === bridgeNumber;
  if (type === 'assistant-request') return onBridge ? { handled: true, response: await bridgeAssistant(tenant, message, call, creds) } : { handled: false };
  if (type !== 'status-update' && type !== 'end-of-call-report') return { handled: onBridge };
  const ended = await transaction(async (db) => {
    await enterTenant(db, tenant);
    const session = await bridgedByCall(db, tenant, callId);
    if (!session) return undefined;
    if ((type === 'status-update' && message.status === 'ended') || type === 'end-of-call-report') {
      await finish(db, tenant, session, message);
      await publishFloor(db, tenant);
      await enterControl(db);
      return { room: session.room, access: await liveKitFor(db, tenant) };
    }
    return undefined;
  });
  // The assistant hung up: close the room, as the worker does when its session closes, so a phone caller is not left
  // on an empty line.
  if (ended?.access) await rooms(ended.access).deleteRoom(ended.room).catch(() => undefined);
  return { handled: onBridge || !!ended };
}

// ---- Barge ----------------------------------------------------------------------------------------------------------
// POST { trackSid } after the barging manager first turns on their microphone: the assistant stops receiving that
// track. Calls answered by the worker need nothing (it only listens to the caller), so this is a no-op for them.
export async function bargeTrack(tenant: string, actor: Actor, id: string, body: Raw, correlation: string) {
  const trackSid = typeof body.trackSid === 'string' && /^TR_[\w-]{4,60}$/.test(body.trackSid) ? body.trackSid : reject(400, 'invalid_track');
  const prepared = await transaction(async (db) => {
    const view = await bargeView(db, tenant, actor, id);
    if (!view.call.live) reject(409, 'call_not_live');
    await enterTenant(db, tenant);
    const { rows: [session] } = await db.query(`SELECT id, room, brain FROM dashboard.voice_sessions
      WHERE tenant_id = $1 AND call_id = $2 AND status = 'active' ORDER BY created_at DESC LIMIT 1`, [tenant, id]);
    if (!session) reject(409, 'call_has_no_audio');
    if (session.brain !== 'vapi') return undefined;
    await enterControl(db);
    const access = await liveKitFor(db, tenant);
    if (!access) reject(409, 'livekit_not_connected');
    await audit(db, actor.id, tenant, 'call.barge.isolate', correlation, id);
    return { room: session.room as string, session: session.id as string, access: access! };
  });
  if (!prepared) return { isolated: false };
  const service = rooms(prepared.access);
  try {
    const participant = await service.getParticipant(prepared.room, `barge-${actor.id}`);
    if (!participant.tracks.some((track) => track.sid === trackSid)) return reject(403, 'invalid_track');
    await service.updateSubscriptions(prepared.room, bridgeIdentity(prepared.session), [trackSid!], false);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('vapi_bridge_isolate_failed', String((error as Error)?.message ?? '').slice(0, 200));
    return reject(502, 'barge_isolate_failed');
  }
  return { isolated: true };
}

useBridgeDialer(dial);
useBridgeMessages(onBridgeMessage);
