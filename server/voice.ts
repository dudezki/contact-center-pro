// Live voice agents: real and test calls to a voice assistant or a campaign's AI persona (docs/15-voice-agent.md).
// Who speaks comes from the standard voice profile (server/voice-profile.ts); how the call is connected comes from
// the workspace's voice backend adapter (server/voice-backends.ts).
//
// The agent itself is a separate long-running worker (agent/), hosted by LiveKit Cloud, because Vercel functions
// cannot hold a call open. It has no database access and no workspace credentials. It talks to this module only:
//   POST /api/voice/worker/sessions                 start a session: returns the agent's compiled profile
//   POST /api/voice/worker/sessions/:id/events      transcript lines and the end of the call
// Every worker request carries VOICE_AGENT_SECRET, and everything after the start also carries a session token
// signed here that names one workspace and one session. A browser test call is started by a person in the app,
// who gets a single-use start token that travels to the worker inside LiveKit's agent dispatch. A phone call is
// matched to a workspace by the number that was dialed. All writes run under the tenant role, so RLS keeps them
// in that one workspace.
import { avatarUrl } from './agent-avatars.ts';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { audit, enterControl, enterTenant, HttpError, reject, transaction, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { editable, readSetup, type CampaignSetup } from './campaigns.ts';
import { bargeView, publishBarges, publishFloor } from './callcenter.ts';
import { agentEvent, MAX_AGENTS, todayUsage, type AgentModel } from './agents.ts';
import { agentChatBackend, agentProvider, assistantConfig, type AssistantConfig } from './integrations.ts';
import { ProviderError, type Turn } from './llm.ts';
import { backendOrder, firstAvailable, startBackendChat } from './chat-backends.ts';
import { createActivity } from './activity.ts';
import { agentName, backendAccess, backends, bargeGrant, browserGrant, DEFAULT_WORKER_NAME, dialOut, liveKitFor, supportedBackend, workerImage } from './voice-backends.ts';
import { compileProfile, continueConversation, covers, defaultProfile, directions, HISTORY_TURNS, mergeTurns, parseProfile, readProfile, tones, voicemailModes,
  type HistoryTurn,
  type CallDirection, type VoiceDirection, type VoiceProfile } from './voice-profile.ts';

export { agentName, liveKitFor, useWorkspaceLiveKit, type LiveKitAccess } from './voice-backends.ts';

const startTtl = 10 * 60_000;
const sessionTtl = 2 * 60 * 60_000;
const maxLines = 500;

const secret = () => {
  const value = process.env.VOICE_AGENT_SECRET ?? '';
  return value.length >= 32 ? value : undefined;
};

// ---- Signed tokens --------------------------------------------------------------------------------------------
// v1.<base64url JSON claims>.<base64url HMAC-SHA256 over "v1.<claims>">. Short-lived, and each kind is only
// accepted where it belongs, so a start token cannot post events and a session token cannot start a call. A bridge
// token travels to Vapi in a SIP header when a Vapi assistant is dialed into a LiveKit room (server/vapi-bridge.ts).
type Claims = { kind: 'start' | 'session' | 'bridge'; tenant: string; session: string; exp: number };

export function signToken(claims: Claims, key = secret()) {
  if (!key) return reject(503, 'voice_not_configured');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const mac = createHmac('sha256', key).update(`v1.${body}`).digest('base64url');
  return `v1.${body}.${mac}`;
}

export function verifyToken(token: unknown, kind: Claims['kind'], key = secret(), now = Date.now()): Claims {
  if (!key) return reject(503, 'voice_not_configured');
  const match = typeof token === 'string' && token.length < 1024 ? /^v1\.([\w-]+)\.([\w-]{43})$/.exec(token) : null;
  if (!match) return reject(401, 'invalid_voice_token');
  const expected = createHmac('sha256', key).update(`v1.${match[1]}`).digest();
  const given = Buffer.from(match[2]!, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) reject(401, 'invalid_voice_token');
  let claims: Claims;
  try { claims = JSON.parse(Buffer.from(match[1]!, 'base64url').toString()); } catch { return reject(401, 'invalid_voice_token'); }
  if (claims?.kind !== kind || typeof claims.exp !== 'number' || claims.exp < now) reject(401, 'invalid_voice_token');
  return { kind, tenant: uuid(claims.tenant), session: uuid(claims.session), exp: claims.exp };
}

// The worker's own credential, sent as a bearer token on every worker request: the platform's VOICE_AGENT_SECRET,
// or, for a worker a workspace deployed in its own LiveKit project, that workspace's generated credential together
// with an X-Voice-Workspace header. Returns the workspace such a worker is limited to, or null for the platform's.
export function workerAuthorized(header: unknown, key = secret()) {
  if (!key) return reject(503, 'voice_not_configured');
  const given = Buffer.from(typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(key);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) reject(401, 'invalid_worker_credential');
}

const bearer = (header: unknown) => typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
const digest = (value: string) => createHash('sha256').update(value).digest();

async function workerScope(req: IncomingMessage): Promise<string | null> {
  if (!secret()) return reject(503, 'voice_not_configured');
  const named = req.headers['x-voice-workspace'];
  if (named === undefined) { workerAuthorized(req.headers.authorization); return null; }
  const workspace = uuid(named);
  const given = bearer(req.headers.authorization);
  if (given.length < 32 || given.length > 128) reject(401, 'invalid_worker_credential');
  const stored = await transaction(async (db) => {
    const { rows: [row] } = await db.query('SELECT dashboard.voice_worker_secret($1) AS hash', [workspace]);
    return row?.hash as Buffer | null;
  });
  if (!stored || !timingSafeEqual(digest(given), stored)) reject(401, 'invalid_worker_credential');
  return workspace;
}

// ---- Vapi in LiveKit rooms -------------------------------------------------------------------------------------
// server/vapi-bridge.ts registers the dialer, so this module does not import it (it imports this one).
export type BridgeCall = { tenant: string; session: string; room: string; maxSeconds: number };
let bridgeDialer: ((call: BridgeCall) => Promise<boolean>) | undefined;
export function useBridgeDialer(dial: typeof bridgeDialer) { bridgeDialer = dial; }

// ---- What the agent says ----------------------------------------------------------------------------------------
const languages: Record<string, string> = {
  english: 'en', spanish: 'es', french: 'fr', german: 'de', portuguese: 'pt', italian: 'it', dutch: 'nl',
  japanese: 'ja', hindi: 'hi', korean: 'ko', chinese: 'zh', filipino: 'tl', tagalog: 'tl',
};
const modelPattern = /^[a-z0-9-]{1,40}\/[\w.:-]{1,80}$/;
const model = (name: string, fallback: string) => {
  const value = process.env[name] ?? '';
  return modelPattern.test(value) ? value : fallback;
};

// The speech, language model and voice the worker uses, as LiveKit Inference names (provider/model). A profile
// may name its own; otherwise the deployment's defaults apply. Defaults suit an English demo.
export function voiceModels(language: string, own: Partial<VoiceProfile['models']> = {}) {
  return {
    stt: own.stt || model('VOICE_STT_MODEL', 'deepgram/nova-3'),
    llm: own.llm || model('VOICE_LLM_MODEL', 'openai/gpt-4.1-mini'),
    tts: own.tts || model('VOICE_TTS_MODEL', 'cartesia/sonic-3'),
    voice: own.voice || (/^[\w-]{1,80}$/.test(process.env.VOICE_TTS_VOICE ?? '') ? process.env.VOICE_TTS_VOICE! : '9626c31c-bec5-4cca-baa8-f8ba9e84c8bc'),
    language: languages[language.trim().toLowerCase()] ?? 'multi',
  };
}

// ---- Who takes a call -------------------------------------------------------------------------------------------
type VoiceAgentRow = { id: string; name: string; slug: string; direction: VoiceDirection | null; profile: unknown; active: boolean; instructions: string };

export async function voiceAgent(db: Client, tenant: string, id: string | null | undefined): Promise<VoiceAgentRow | undefined> {
  if (!id) return undefined;
  const { rows: [row] } = await db.query(`SELECT id, name, slug, voice_direction AS direction, voice_profile AS profile, active, instructions
    FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
  return row;
}

export async function settingsRow(db: Client, tenant: string) {
  const { rows: [row] } = await db.query(`SELECT backend, inbound_agent_id AS "inboundAgentId", outbound_trunk AS "outboundTrunk",
      agent_name AS "agentName", worker_secret_hint AS "workerHint", worker_seen_at AS "workerSeenAt", vapi_number_id AS "vapiNumberId",
      vapi_bridge_number AS "vapiBridgeNumber", vapi_bridge_uri AS "vapiBridgeUri", vapi_bridge_trunk AS "vapiBridgeTrunk"
    FROM dashboard.voice_settings WHERE tenant_id = $1`, [tenant]);
  return (row ?? { backend: 'livekit', inboundAgentId: null, outboundTrunk: null, agentName: null, workerHint: null, workerSeenAt: null, vapiNumberId: null,
    vapiBridgeNumber: null, vapiBridgeUri: null, vapiBridgeTrunk: null }) as {
    backend: string; inboundAgentId: string | null; outboundTrunk: string | null; agentName: string | null; workerHint: string | null; workerSeenAt: string | null;
    vapiNumberId: string | null; vapiBridgeNumber: string | null; vapiBridgeUri: string | null; vapiBridgeTrunk: string | null };
}

// The agent for a call: the one the session names (an Assistants test), else the campaign's own, else the
// Gatekeeper for inbound calls. Outbound calls never fall back to a workspace default: they belong to a campaign.
// Undefined means no agent can take the call (refused: campaigns have no persona of their own). Only an active agent
// whose profile covers the direction counts.
export async function resolveAgent(db: Client, tenant: string, direction: CallDirection, sessionAgent: string | null, campaignAgent: string | null) {
  const usable = (row?: VoiceAgentRow) => row && row.active && covers(row.direction, direction) ? row : undefined;
  const own = usable(await voiceAgent(db, tenant, sessionAgent ?? campaignAgent));
  if (own || sessionAgent || direction === 'outbound') return own;
  return usable(await voiceAgent(db, tenant, (await settingsRow(db, tenant)).inboundAgentId));
}

const pendingExpiry = `UPDATE dashboard.voice_sessions SET status = 'ended', ended_at = now(), started_at = coalesce(started_at, now()),
    end_reason = 'expired'
  WHERE tenant_id = $1 AND status = 'pending' AND created_at < now() - interval '10 minutes'`;

// At most two open tests per person, and (for phone tests) at most ten a day.
async function checkOpenTests(db: Client, tenant: string, actor: string) {
  await db.query(pendingExpiry, [tenant]);
  const { rows: [{ open }] } = await db.query(`SELECT count(*)::int AS open FROM dashboard.voice_sessions
    WHERE tenant_id = $1 AND started_by = $2 AND status <> 'ended' AND created_at > now() - interval '2 hours'`, [tenant, actor]);
  if (open >= 2) reject(429, 'too_many_test_calls');
}

// The conversation so far that a browser call continues (chat and voice are one conversation): what the simulator
// sends as `history`, oldest first. Nothing sent is a fresh call.
export function parseHistory(value: unknown): HistoryTurn[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > HISTORY_TURNS || !value.every((turn) => turn && typeof turn === 'object'
    && (turn.role === 'user' || turn.role === 'assistant') && typeof turn.content === 'string' && turn.content.trim() && turn.content.length <= 2000)) reject(400, 'invalid_turns');
  return mergeTurns(value as HistoryTurn[]);
}

async function openBrowserSession(db: Client, tenant: string, actor: Actor, values: { campaign: string | null; agent: string | null; direction: CallDirection; history?: HistoryTurn[] },
  audited: string, correlation: string, settings: Awaited<ReturnType<typeof settingsRow>>) {
  // Connections are read under the control role (server/telephony.ts), the session under the tenant role.
  await enterControl(db);
  const access = await backendAccess(db, tenant, settings.backend, settings.agentName);
  await enterTenant(db, tenant);
  await checkOpenTests(db, tenant, actor.id);
  const { rows: [session] } = await db.query(`INSERT INTO dashboard.voice_sessions (tenant_id, campaign_id, agent_id, direction, channel, room, started_by, caller, history)
    VALUES ($1, $2, $3, $4, 'browser', 'cc-test-' || gen_random_uuid(), $5, 'Test call (browser)', $6) RETURNING id, room`,
    [tenant, values.campaign, values.agent, values.direction, actor.id, JSON.stringify(values.history ?? [])]);
  await enterControl(db);
  await audit(db, actor.id, tenant, audited, correlation, session.id);
  const voiceToken = signToken({ kind: 'start', tenant, session: session.id, exp: Date.now() + startTtl });
  const grant = await browserGrant(access, session.room, `tester-${session.id}`, actor.name, voiceToken);
  return { sessionId: session.id as string, room: session.room as string, ...grant };
}

// ---- Browser test call from a campaign --------------------------------------------------------------------------
// A campaign's manager (or an admin) talks to the agent that takes this campaign's calls, in the campaign's direction.
export async function startTestCall(db: Client, tenant: string, actor: Actor, id: string, correlation: string, forceLiveKit = false, history: HistoryTurn[] = []) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  if (!secret()) reject(503, 'voice_not_configured');
  await enterTenant(db, tenant);
  const settings = await settingsRow(db, tenant);
  await editable(db, tenant, actor, workspace.role, id);
  const { rows: [campaign] } = await db.query('SELECT agent_mode, direction, voice_agent_id FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (campaign.agent_mode === 'human') reject(409, 'campaign_has_no_ai');
  // Campaigns have no persona of their own: an assistant (picked, or the Gatekeeper inbound) must speak.
  if (!await resolveAgent(db, tenant, campaign.direction, null, campaign.voice_agent_id)) reject(409, 'voice_agent_required');
  return openBrowserSession(db, tenant, actor, { campaign: id, agent: null, direction: campaign.direction, history }, 'voice.test_call', correlation, forceLiveKit ? { ...settings, backend: 'livekit' } : settings);
}

// ---- Barge audio ------------------------------------------------------------------------------------------------
// The manager who barged into a live voice-agent call gets a room token to hear it and to talk while they hold
// Speak in the barge panel. bargeView repeats the barge checks (reporting line or ownership, and that this person
// is the one on the call). Simulated calls have no room, so they have no audio (409 call_has_no_audio).
export async function bargeAudio(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  const view = await bargeView(db, tenant, actor, id);
  if (!view.call.live) reject(409, 'call_not_live');
  if (!view.call.voice) reject(409, 'call_has_no_audio');
  await enterTenant(db, tenant);
  const settings = await settingsRow(db, tenant);
  const { rows: [session] } = await db.query(`SELECT id, room, brain FROM dashboard.voice_sessions
    WHERE tenant_id = $1 AND call_id = $2 AND status = 'active' ORDER BY created_at DESC LIMIT 1`, [tenant, id]);
  if (!session) reject(409, 'call_has_no_audio');
  await enterControl(db);
  const access = await backendAccess(db, tenant, settings.backend, settings.agentName);
  await audit(db, actor.id, tenant, 'call.barge.audio', correlation, id);
  return { ...await bargeGrant(access, session.room, `barge-${actor.id}`, actor.name), isolateMic: session.brain === 'vapi' };
}

// ---- Outbound test call to a phone ------------------------------------------------------------------------------
// An admin has an outbound campaign's agent ring their own phone through the workspace's SIP outbound trunk. The
// session is created in one transaction, the phone rings outside it, and a failure ends the session.
const e164 = /^\+[1-9]\d{7,14}$/;

// Rules every "Call my phone" test follows, on any backend. Runs as the tenant role.
export async function phoneTestLimits(db: Client, tenant: string, actor: Actor, number: string) {
  // The same do-not-call rule as the dialer: a number marked do-not-call in the CRM is never rung.
  const { rowCount: blocked } = await db.query(`SELECT 1 FROM dashboard.people WHERE tenant_id = $1 AND do_not_call
    AND regexp_replace(phone, '\\D', '', 'g') = $2`, [tenant, number.slice(1)]);
  if (blocked) reject(409, 'number_do_not_call');
  await checkOpenTests(db, tenant, actor.id);
  const { rows: [{ today }] } = await db.query(`SELECT count(*)::int AS today FROM dashboard.voice_sessions
    WHERE tenant_id = $1 AND started_by = $2 AND channel = 'phone_out' AND created_at > now() - interval '1 day'`, [tenant, actor.id]);
  if (today >= 10) reject(429, 'too_many_phone_tests');
}

export async function startPhoneTest(tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  const number = typeof body.phone === 'string' ? body.phone.replace(/[\s().-]/g, '') : '';
  if (!e164.test(number)) reject(400, 'invalid_test_phone');
  const prepared = await transaction(async (db) => {
    const workspace = await context(db, tenant, actor.id, 'settings');
    if (!secret()) reject(503, 'voice_not_configured');
    await enterTenant(db, tenant);
    const settings = await settingsRow(db, tenant);
    if (!settings.outboundTrunk) reject(409, 'outbound_trunk_missing');
    await enterControl(db);
    const access = await backendAccess(db, tenant, settings.backend, settings.agentName);
    await enterTenant(db, tenant);
    await editable(db, tenant, actor, workspace.role, id);
    const { rows: [campaign] } = await db.query('SELECT agent_mode, direction, voice_agent_id FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    if (campaign.direction !== 'outbound') reject(409, 'campaign_not_outbound');
    if (campaign.agent_mode === 'human') reject(409, 'campaign_has_no_ai');
    await phoneTestLimits(db, tenant, actor, number);
    const agent = await resolveAgent(db, tenant, 'outbound', null, campaign.voice_agent_id);
    if (!agent) reject(409, 'voice_agent_required');
    const minutes = readProfile(agent!.profile, agent!.name).limits.maxCallMinutes;
    const { rows: [session] } = await db.query(`INSERT INTO dashboard.voice_sessions (tenant_id, campaign_id, direction, channel, room, started_by, caller)
      VALUES ($1, $2, 'outbound', 'phone_out', 'cc-dial-' || gen_random_uuid(), $3, $4) RETURNING id, room`, [tenant, id, actor.id, maskNumber(number)]);
    await enterControl(db);
    await audit(db, actor.id, tenant, 'voice.phone_test', correlation, session.id);
    return { session: session.id as string, room: session.room as string, trunk: settings.outboundTrunk!, access, maxSeconds: minutes * 60 };
  });
  const voiceToken = signToken({ kind: 'start', tenant, session: prepared.session, exp: Date.now() + startTtl });
  try {
    await dialOut(prepared.access, { room: prepared.room, trunk: prepared.trunk, number, voiceToken, maxSeconds: prepared.maxSeconds });
  } catch (error) {
    const reason = error instanceof HttpError && error.code === 'phone_not_answered' ? 'not_answered' : 'dial_failed';
    await transaction(async (db) => {
      await enterTenant(db, tenant);
      await db.query(`UPDATE dashboard.voice_sessions SET status = 'ended', started_at = coalesce(started_at, now()), ended_at = now(), end_reason = $3
        WHERE tenant_id = $1 AND id = $2 AND status = 'pending'`, [tenant, prepared.session, reason]);
    }).catch(() => console.error('voice_session_close_failed', correlation));
    throw error;
  }
  return { sessionId: prepared.session, status: 'answered' };
}

// ---- Workspace voice settings (Assistants: Gatekeeper; Telephony: backend, trunk, own worker) -----------------------------------------------
const agentList = async (db: Client, tenant: string) => (await db.query(`SELECT id, slug, name, voice_direction AS direction, active
  FROM dashboard.ai_layer_agents WHERE tenant_id = $1 ORDER BY name`, [tenant])).rows as { id: string; slug: string; name: string; direction: VoiceDirection | null; active: boolean }[];

// Workspace voice settings (admins). Assistants shows the Gatekeeper; Settings → Integrations → Telephony shows the
// backend, the SIP outbound trunk and the workspace's own worker when it brings its own LiveKit project. The worker
// credential itself is never returned, only its hint.
export async function voiceSettings(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id, 'ai_manage');
  const access = await liveKitFor(db, tenant);
  await enterTenant(db, tenant);
  const { workerHint, workerSeenAt, agentName: ownAgent, vapiBridgeNumber, vapiBridgeTrunk, vapiBridgeUri, ...settings } = await settingsRow(db, tenant);
  return {
    ...settings, backends, liveKit: !!access, liveKitSource: access?.source ?? null, ready: !!secret(),
    agentName: access?.source === 'workspace' ? ownAgent || DEFAULT_WORKER_NAME : agentName,
    // Vapi assistants answer inside LiveKit rooms (server/vapi-bridge.ts) once this is set up.
    vapiBridge: !!(vapiBridgeUri && vapiBridgeTrunk && vapiBridgeNumber),
    worker: { agentName: ownAgent, credential: !!workerHint, hint: workerHint, seenAt: workerSeenAt, workspaceId: tenant, image: workerImage },
    agents: await agentList(db, tenant),
  };
}

// Generates the credential for a worker the workspace runs in its own LiveKit project. Shown once; only its
// SHA-256 is stored. Generating again replaces it, so the old worker stops being accepted.
export async function rotateWorkerSecret(db: Client, tenant: string, actor: Actor, correlation: string) {
  await context(db, tenant, actor.id, 'ai_manage');
  const value = randomBytes(32).toString('base64url');
  await enterTenant(db, tenant);
  const settings = await settingsRow(db, tenant);
  await db.query(`INSERT INTO dashboard.voice_settings (tenant_id, backend, inbound_agent_id, outbound_trunk, agent_name, worker_secret_hash, worker_secret_hint, updated_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (tenant_id) DO UPDATE SET worker_secret_hash = excluded.worker_secret_hash, worker_secret_hint = excluded.worker_secret_hint,
      worker_seen_at = NULL, updated_by = excluded.updated_by, updated_at = now()`,
    [tenant, settings.backend, settings.inboundAgentId, settings.outboundTrunk, settings.agentName, digest(value), value.slice(-4), actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'voice.worker_secret', correlation, null);
  return { ...(await voiceSettings(db, tenant, actor)), secret: value };
}

export async function revokeWorkerSecret(db: Client, tenant: string, actor: Actor, correlation: string) {
  await context(db, tenant, actor.id, 'ai_manage');
  await enterTenant(db, tenant);
  await db.query(`UPDATE dashboard.voice_settings SET worker_secret_hash = NULL, worker_secret_hint = NULL, worker_seen_at = NULL,
      updated_by = $2, updated_at = now() WHERE tenant_id = $1`, [tenant, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'voice.worker_secret_revoke', correlation, null);
  return voiceSettings(db, tenant, actor);
}

// Partial: only the fields in the body change. Assistants saves the Gatekeeper; Telephony saves the backend, the
// SIP outbound trunk and the workspace's own agent name.
export async function saveVoiceSettings(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'ai_manage');
  const has = (key: string) => Object.hasOwn(body, key);
  const blank = (value: unknown) => value === null || value === undefined || value === '';
  await enterTenant(db, tenant);
  const current = await settingsRow(db, tenant);
  const backend = has('backend') ? body.backend : current.backend;
  if (typeof backend !== 'string' || !backends.some((item) => item.key === backend)) reject(400, 'invalid_voice_backend');
  if (!supportedBackend(backend as string)) reject(409, 'voice_backend_unsupported');
  const trunk = has('outboundTrunk') ? (blank(body.outboundTrunk) ? null : body.outboundTrunk) : current.outboundTrunk;
  if (trunk !== null && (typeof trunk !== 'string' || !/^[\w-]{1,80}$/.test(trunk))) reject(400, 'invalid_outbound_trunk');
  const ownAgent = has('agentName') ? (blank(body.agentName) ? null : body.agentName) : current.agentName;
  if (ownAgent !== null && (typeof ownAgent !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(ownAgent))) reject(400, 'invalid_agent_name');
  const inbound = has('inboundAgentId') ? (blank(body.inboundAgentId) ? null : uuid(body.inboundAgentId)) : current.inboundAgentId;
  if (inbound && inbound !== current.inboundAgentId) {
    const agent = await voiceAgent(db, tenant, inbound);
    if (!agent) reject(400, 'invalid_voice_agent');
    if (!covers(agent!.direction, 'inbound')) reject(409, 'voice_agent_wrong_direction');
  }
  await db.query(`INSERT INTO dashboard.voice_settings (tenant_id, backend, inbound_agent_id, outbound_trunk, agent_name, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (tenant_id) DO UPDATE SET backend = excluded.backend, inbound_agent_id = excluded.inbound_agent_id,
      outbound_trunk = excluded.outbound_trunk, agent_name = excluded.agent_name, updated_by = excluded.updated_by, updated_at = now()`,
    [tenant, backend, inbound, trunk, ownAgent, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'voice.settings', correlation, null);
  return voiceSettings(db, tenant, actor);
}

// One click from Assistants → Voice agents: an assistant named "Inbound Agent (Gatekeeper)" with the standard
// profile, set as the workspace's default inbound agent. Admins then shape it on its assistant page.
export async function createGatekeeper(db: Client, tenant: string, actor: Actor, correlation: string) {
  await context(db, tenant, actor.id, 'ai_manage');
  await enterTenant(db, tenant);
  const settings = await settingsRow(db, tenant);
  if (settings.inboundAgentId) reject(409, 'gatekeeper_exists');
  const { rows: [count] } = await db.query('SELECT count(*)::int AS n FROM dashboard.ai_layer_agents WHERE tenant_id = $1', [tenant]);
  if (count.n >= MAX_AGENTS) reject(409, 'agent_limit_reached');
  const profile = defaultProfile('Ava');
  const { rows: [agent] } = await db.query(`INSERT INTO dashboard.ai_layer_agents (tenant_id, name, purpose, instructions, voice_direction, voice_profile, voice_version, created_by, updated_by)
    VALUES ($1, 'Inbound Agent (Gatekeeper)', 'Answers every inbound call first: finds out what the caller needs, then helps, routes or hands off.', '', 'inbound', $2, 1, $3, $3)
    RETURNING id, slug`, [tenant, JSON.stringify(profile), actor.id]);
  await db.query(`INSERT INTO dashboard.voice_settings (tenant_id, backend, inbound_agent_id, outbound_trunk, updated_by) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (tenant_id) DO UPDATE SET inbound_agent_id = excluded.inbound_agent_id, updated_by = excluded.updated_by, updated_at = now()`,
    [tenant, settings.backend, agent.id, settings.outboundTrunk, actor.id]);
  await agentEvent(db, tenant, agent.id, 'created', actor.id, 'Created as the workspace Gatekeeper', { version: 1 });
  await enterControl(db);
  await audit(db, actor.id, tenant, 'ai_agent.create', correlation, agent.id);
  return { ...(await voiceSettings(db, tenant, actor)), created: { id: agent.id as string, slug: agent.slug as string } };
}

// ---- An assistant's voice profile -----------------------------------------------------------------------------
export async function agentVoice(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'ai_manage');
  await enterTenant(db, tenant);
  const agent = await voiceAgent(db, tenant, id);
  if (!agent) reject(404, 'agent_not_found');
  const { rows: [row] } = await db.query('SELECT voice_version AS version FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  const settings = await settingsRow(db, tenant);
  const { rows: campaigns } = await db.query(`SELECT id, slug, name, direction FROM dashboard.campaigns WHERE tenant_id = $1 AND voice_agent_id = $2 ORDER BY name`, [tenant, id]);
  const profile = agent!.profile ? readProfile(agent!.profile, agent!.name) : defaultProfile(agent!.name.replace(/\s*\(.*\)$/, '').slice(0, 60) || 'Ava', '');
  const compiled = (direction: CallDirection) => compileProfile(profile, agent!.instructions, direction, workspace.displayName);
  await enterControl(db);
  let adapters: { vapi: boolean; livekit: 'workspace' | 'platform' | null };
  try {
    const livekit = await liveKitFor(db, tenant);
    const { rows: [vapi] } = await db.query(`SELECT 1 FROM dashboard.telephony_connections
      WHERE tenant_id = $1 AND provider = 'vapi' AND secret IS NOT NULL`, [tenant]);
    adapters = { vapi: !!vapi, livekit: livekit?.source ?? null };
  } finally {
    await enterTenant(db, tenant);
  }

  return {
    direction: agent!.direction, profile, adapters, version: row.version as number, gatekeeper: settings.inboundAgentId === id, campaigns,
    preview: { inbound: compiled('inbound'), outbound: compiled('outbound') }, defaults: voiceModels(profile.language),
    options: { tones, voicemail: voicemailModes, directions }, ready: !!secret(), backend: settings.backend,
    vapiBridge: Boolean(settings.vapiBridgeUri && settings.vapiBridgeTrunk && settings.vapiBridgeNumber),
  };
}

export async function saveAgentVoice(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'ai_manage');
  const direction = body.direction === null ? null : body.direction;
  if (direction !== null && !(directions as readonly unknown[]).includes(direction)) reject(400, 'invalid_voice_direction');
  if (!Number.isInteger(body.version)) reject(400, 'invalid_version');
  const profile = parseProfile(body.profile);
  await enterTenant(db, tenant);
  const settings = await settingsRow(db, tenant);
  if (settings.inboundAgentId === id && !covers(direction as VoiceDirection | null, 'inbound')) reject(409, 'gatekeeper_needs_inbound');
  // A campaign that relies on this agent keeps working: its direction must stay covered.
  const { rows: used } = await db.query('SELECT DISTINCT direction FROM dashboard.campaigns WHERE tenant_id = $1 AND voice_agent_id = $2', [tenant, id]);
  if (used.some((row) => !covers(direction as VoiceDirection | null, row.direction))) reject(409, 'voice_agent_in_use');
  const { rows: [row] } = await db.query(`UPDATE dashboard.ai_layer_agents SET voice_direction = $3, voice_profile = $4, voice_version = voice_version + 1,
      updated_by = $5, updated_at = now() WHERE tenant_id = $1 AND id = $2 AND voice_version = $6 RETURNING id`,
    [tenant, id, direction, JSON.stringify(profile), actor.id, body.version]);
  if (!row) {
    const { rowCount } = await db.query('SELECT 1 FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    return reject(rowCount ? 409 : 404, rowCount ? 'agent_changed' : 'agent_not_found');
  }
  await agentEvent(db, tenant, id, 'voice', actor.id, direction ? `Saved the voice profile (${direction === 'both' ? 'inbound and outbound' : direction})` : 'Turned voice off', { voiceVersion: body.version as number + 1 });
  await enterControl(db);
  await audit(db, actor.id, tenant, 'ai_agent.voice', correlation, id);
  return agentVoice(db, tenant, actor, id);
}

const callDirection = (value: unknown): CallDirection => value === 'inbound' || value === 'outbound' ? value : reject(400, 'invalid_voice_direction');

async function testableAgent(db: Client, tenant: string, id: string, direction: CallDirection) {
  const agent = await voiceAgent(db, tenant, id);
  if (!agent) reject(404, 'agent_not_found');
  if (!agent!.profile || !covers(agent!.direction, direction)) reject(409, 'voice_agent_wrong_direction');
  return agent!;
}

// The simulator's voice mode: an admin talks to the agent from the browser, as a caller (inbound) or as the person
// the agent rings (outbound). No campaign: the agent speaks from its own profile only.
export async function startAgentTest(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, forceLiveKit = false) {
  await context(db, tenant, actor.id, 'ai_manage');
  if (!secret()) reject(503, 'voice_not_configured');
  const direction = callDirection(body.direction);
  const history = parseHistory(body.history);
  await enterTenant(db, tenant);
  await testableAgent(db, tenant, id, direction);
  const settings = await settingsRow(db, tenant);
  return openBrowserSession(db, tenant, actor, { campaign: null, agent: id, direction, history }, 'voice.agent_test', correlation, forceLiveKit ? { ...settings, backend: 'livekit' } : settings);
}

// The simulator's text mode: the same compiled instructions, answered by the agent's own model (Assistants) instead
// of the voice pipeline. An assistant is channel-agnostic: with `channel: 'chat'` it is tried as a text chat and needs
// no voice profile or direction (a chat-only assistant has none); otherwise it is a typed rehearsal of a phone call in
// one of its saved directions. Campaigns are calls, so a campaign simulation is always the voice channel. Cheap to run and needs no LiveKit. Usage counts toward the workspace's daily AI budget.
// The model follows the workspace's agent chat backend (server/chat-backends.ts): the Ollama backend first when it
// is the default, or after the agent's own models fail when it is the fallback. The browser sends the whole
// conversation each turn, so the transcript and the compiled campaign context carry across turns.
const SIM_TURNS = 40;
type SimulationStreamEvent = { type: 'text'; text: string } | { type: 'discard' };
export async function simulateAgent(tenant: string, actor: Actor, id: string, body: Record<string, unknown>,
  onStream?: (event: SimulationStreamEvent) => void) {
  const channel = body.channel === undefined || body.channel === 'voice' ? 'voice' : body.channel === 'chat' ? 'chat' : reject(400, 'invalid_channel');
  const campaignId = body.campaignId === undefined ? undefined : uuid(body.campaignId);
  if (channel === 'chat' && campaignId) reject(400, 'invalid_channel');
  // A chat has no call direction; the compiled chat prompt treats the person as the one who reached out.
  const direction: CallDirection = channel === 'chat' ? 'inbound' : callDirection(body.direction);
  // preview: return the compiled prompt (exactly what a call or simulation gets) without asking a model.
  const preview = body.preview === true;
  const turns = (body.turns ?? []) as Turn[];
  if (!Array.isArray(turns) || turns.length > SIM_TURNS || !turns.every((turn) => turn && typeof turn === 'object' && (turn.role === 'user' || turn.role === 'assistant')
    && typeof turn.content === 'string' && turn.content.trim() && turn.content.length <= 2000)) reject(400, 'invalid_turns');
  const prepared = await transaction(async (db) => {
    const workspace = await context(db, tenant, actor.id, campaignId ? 'campaign_manage' : 'ai_manage');
    await enterTenant(db, tenant);
    let campaign: { name: string; setup: CampaignSetup } | undefined;
    if (campaignId) {
      await editable(db, tenant, actor, workspace.role, campaignId);
      const { rows: [campaignRow] } = await db.query(`SELECT name, direction, agent_mode AS "agentMode", voice_agent_id AS "agentId"
        FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2`, [tenant, campaignId]);
      if (!campaignRow) reject(404, 'campaign_not_found');
      if (campaignRow.agentMode === 'human') reject(409, 'campaign_has_no_ai');
      const campaignDirection = callDirection(campaignRow.direction);
      if (direction !== campaignDirection) reject(409, 'campaign_direction_mismatch');
      const selected = campaignRow.agentId ? await voiceAgent(db, tenant, campaignRow.agentId) : undefined;
      const usable = (candidate?: VoiceAgentRow) => candidate?.active && covers(candidate.direction, campaignDirection) ? candidate : undefined;
      let effectiveAgent = usable(selected);
      if (!effectiveAgent && campaignDirection === 'inbound') {
        effectiveAgent = usable(await voiceAgent(db, tenant, (await settingsRow(db, tenant)).inboundAgentId));
      }
      if (effectiveAgent?.id !== id) reject(409, 'voice_agent_not_selected');
      campaign = { name: campaignRow.name, setup: await readSetup(db, tenant, campaignId, new Map(), true) };
    }
    const agent = channel === 'chat' ? await voiceAgent(db, tenant, id) ?? reject(404, 'agent_not_found') : await testableAgent(db, tenant, id, direction);
    const { rows: [row] } = await db.query('SELECT models FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    const limits = await todayUsage(db, tenant);
    if (!preview && limits.used >= limits.cap) reject(429, 'ai_budget_exhausted');
    const compiled = compileProfile(readProfile(agent.profile, agent.name), agent.instructions, direction, workspace.displayName, campaign, channel);
    const models = (row.models ?? []) as AgentModel[];
    await enterControl(db);
    const primary: AssistantConfig[] = [];
    for (const item of models) {
      const found = await agentProvider(db, tenant, item.provider, item.model).catch(() => undefined);
      if (found) primary.push(found);
    }
    if (!primary.length) { const fallback = await assistantConfig(db, tenant); if (fallback) primary.push(fallback); }
    const configs = backendOrder(primary, await agentChatBackend(db, tenant));
    return { compiled, configs };
  });
  const { compiled, configs } = prepared;
  // A chat has no opening line: the person writes first.
  const greeting = channel === 'chat' ? '' : compiled.greeting;
  if (preview) return { instructions: compiled.instructions, greeting, characters: compiled.instructions.length };
  // The agent speaks first on every call; the opening line is the first turn.
  if (!turns.length) {
    if (channel === 'chat') reject(400, 'invalid_turns');
    onStream?.({ type: 'text', text: compiled.greeting });
    return { reply: compiled.greeting, tokens: 0 };
  }
  if (!configs.length) reject(503, 'assistant_unavailable');
  // Typed turns and the lines of any call in between, as one conversation: a caller's several spoken lines join up.
  const history: Turn[] = mergeTurns(turns as HistoryTurn[], SIM_TURNS);
  // Providers want the conversation to start with the other person, so the opening line moves into the prompt.
  while (history[0]?.role === 'assistant') history.shift();
  if (!history.length || history[history.length - 1]!.role !== 'user') reject(400, 'invalid_turns');
  const prompt = channel === 'chat'
    ? { stable: compiled.instructions, person: 'The person is writing to you in a text chat.' }
    : {
      stable: `${compiled.instructions}\n\nThis is a typed simulation of the phone call: reply exactly as you would speak, in plain sentences.`,
      person: `You opened the call by saying: "${compiled.greeting}"`,
    };
  const activity = onStream ? createActivity((event) => {
    if (event.type === 'text' || event.type === 'discard') onStream(event);
  }) : undefined;
  let answered;
  try {
    answered = await firstAvailable(configs, async (candidate) => {
      const chat = startBackendChat(candidate, prompt, [], history, activity);
      return { chat, step: await chat.next(true) };
    }, (failed, error) => {
      // Anything streamed from the failed model is withdrawn before the next one answers.
      onStream?.({ type: 'discard' });
      console.error('voice_simulation_fallback', failed.provider, error.kind, error.status ?? '');
    });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.kind === 'rate') reject(429, 'assistant_busy');
    if (error.kind === 'auth') reject(503, 'assistant_misconfigured');
    if (error.kind === 'model') reject(503, 'assistant_model_unavailable');
    return reject(502, 'assistant_failed');
  }
  const { config, result: { chat, step } } = answered;
  const used = chat.usage.input + chat.usage.output;
  if (used) {
    await transaction(async (db) => {
      await enterTenant(db, tenant);
      await db.query(`INSERT INTO dashboard.ai_layer_usage (tenant_id, agent, provider, model, user_id, runs, input_tokens, output_tokens)
        VALUES ($1, $2, $3, $4, $5, 1, $6, $7)
        ON CONFLICT (tenant_id, day, agent, provider, model, user_id) DO UPDATE SET runs = ai_layer_usage.runs + 1,
          input_tokens = ai_layer_usage.input_tokens + excluded.input_tokens, output_tokens = ai_layer_usage.output_tokens + excluded.output_tokens`,
        [tenant, id, config.provider, config.model.slice(0, 100), actor.id, chat.usage.input, chat.usage.output]);
    }).catch(() => console.error('voice_simulation_usage_failed'));
  }
  const reply = step.kind === 'answer' ? step.text.slice(0, 2000) || '…' : `Sorry, I can’t help with that ${channel === 'chat' ? 'here' : 'on this call'}.`;
  // Which model answered, so the simulator (and the check) can tell a fallback from the primary.
  return { reply, tokens: used, model: `${config.label} · ${config.model}` };
}

// ---- A campaign's voice agent ------------------------------------------------------------------------------------
// The campaign detail's voice block: which agent takes its calls and which agents it may pick.
export async function campaignVoice(db: Client, tenant: string, campaign: { id: string; direction: CallDirection }, role: string) {
  const { rows: [row] } = await db.query('SELECT voice_agent_id AS id FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, campaign.id]);
  const settings = await settingsRow(db, tenant);
  const agents = (await agentList(db, tenant)).filter((agent) => covers(agent.direction, campaign.direction));
  const gatekeeper = campaign.direction === 'inbound' ? agents.find((agent) => agent.id === settings.inboundAgentId && agent.active) ?? null : null;
  const selected = row?.id ? await voiceAgent(db, tenant, row.id) : undefined;
  const effective = selected?.active && covers(selected.direction, campaign.direction)
    ? selected
    : gatekeeper ? await voiceAgent(db, tenant, gatekeeper.id) : undefined;
  // For the picker's cards: each agent's persona name, the voice adapter that runs its calls and the model it speaks with
  // (its linked Vapi assistant on Vapi, else its LiveKit language model).
  const { rows: cards } = await db.query(`SELECT id, voice_profile AS profile, vapi_assistant_name AS assistant, avatar_hash, nickname FROM dashboard.ai_layer_agents
    WHERE tenant_id = $1`, [tenant]);
  const card = (id: string, name: string) => {
    const row = cards.find((item) => item.id === id);
    const profile = readProfile(row?.profile ?? {}, name);
    const adapter: 'livekit' | 'vapi' = profile.talkProvider === 'vapi' || (profile.talkProvider === 'workspace' && settings.backend === 'vapi') ? 'vapi' : 'livekit';
    return { persona: profile.identity.name, adapter, model: adapter === 'vapi' ? (row?.assistant as string | null) ?? null : voiceModels(profile.language, profile.models).llm,
      avatar: avatarUrl(tenant, id, (row?.avatar_hash as string | null) ?? null), nickname: (row?.nickname as string | null) ?? null };
  };
  const talkProvider = effective ? readProfile(effective.profile, effective.name).talkProvider : 'workspace';
  const simulationProvider = talkProvider === 'vapi' || (talkProvider === 'workspace' && settings.backend === 'vapi') ? 'vapi' : 'livekit';
  return {
    agentId: row?.id ?? null, gatekeeper: gatekeeper && { id: gatekeeper.id, name: gatekeeper.name, slug: gatekeeper.slug },
    options: agents.map(({ id, name, slug, active }) => ({ id, name, slug, active, ...card(id, name) })),
    // `trunk`: a phone can be rung. On Vapi the campaign's (or the default) Vapi number places it, so no SIP trunk is needed.
    phoneTest: campaign.direction === 'outbound' && role === 'admin', trunk: settings.backend === 'vapi' || !!settings.outboundTrunk,
    backend: settings.backend, simulationProvider,
  };
}

export async function setCampaignVoiceAgent(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  const agentId = body.agentId === null || body.agentId === '' ? null : uuid(body.agentId);
  await enterTenant(db, tenant);
  const campaign = await editable(db, tenant, actor, workspace.role, id);
  if (agentId) {
    const agent = await voiceAgent(db, tenant, agentId);
    if (!agent) reject(400, 'invalid_voice_agent');
    if (!covers(agent!.direction, campaign.direction as CallDirection)) reject(409, 'voice_agent_wrong_direction');
  }
  const { rows: [previous] } = await db.query('SELECT voice_agent_id, name, slug FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  await db.query('UPDATE dashboard.campaigns SET voice_agent_id = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenant, id, agentId]);
  if (previous?.voice_agent_id !== agentId) {
    const campaignDetail = { campaign: previous?.slug ?? null };
    if (previous?.voice_agent_id) await agentEvent(db, tenant, previous.voice_agent_id, 'campaign', actor.id, `Removed from ${previous.name}`, campaignDetail);
    if (agentId) await agentEvent(db, tenant, agentId, 'campaign', actor.id, `Assigned to ${previous?.name ?? 'a campaign'}`, campaignDetail);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.voice_agent', correlation, id);
  await enterTenant(db, tenant);
  return campaignVoice(db, tenant, { id, direction: campaign.direction as CallDirection }, workspace.role);
}

// ---- Worker endpoints -------------------------------------------------------------------------------------------
const text = (value: unknown, max: number, code: string) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return reject(400, code);
  return value.trim();
};
export const maskNumber = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `•••-•••-${digits.slice(-4)}` : 'Unknown caller';
};

type Target = { tenant: string; campaign: string | null; queue: string | null };

// Which workspace (and campaign or queue) a dialed number belongs to: a number synced in the telephony setup first,
// then the number typed on an inbound campaign. Both answer only for a single, unambiguous match. A synced number
// routed to a queue rather than a campaign is answered by the workspace's Gatekeeper.
async function target(db: Client, dialed: string): Promise<Target | undefined> {
  await db.query('SAVEPOINT voice_target');
  try {
    const { rows: [row] } = await db.query(`SELECT tenant_id, campaign_id, queue_id FROM dashboard.telephony_number_target($1)
      WHERE campaign_id IS NOT NULL OR queue_id IS NOT NULL`, [dialed]);
    await db.query('RELEASE SAVEPOINT voice_target');
    if (row) return { tenant: row.tenant_id, campaign: row.campaign_id, queue: row.queue_id };
  } catch (error) {
    // Before the telephony setup is installed the function does not exist yet.
    await db.query('ROLLBACK TO SAVEPOINT voice_target');
    if ((error as { code?: string }).code !== '42883') throw error;
  }
  const { rows: [row] } = await db.query('SELECT tenant_id, campaign_id FROM dashboard.voice_campaign_for_number($1)', [dialed]);
  return row ? { tenant: row.tenant_id, campaign: row.campaign_id, queue: null } : undefined;
}

export async function workerStart(body: Record<string, unknown>, scope: string | null = null) {
  return transaction(async (db) => {
    let tenant: string, session: string, numberQueue: string | null = null;
    if (body.voiceToken !== undefined) {
      const claims = verifyToken(body.voiceToken, 'start');
      // A workspace's own worker only answers that workspace's sessions.
      if (scope && claims.tenant !== scope) reject(403, 'workspace_mismatch');
      tenant = claims.tenant;
      session = claims.session;
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query(`SELECT status, room FROM dashboard.voice_sessions WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, session]);
      if (!row) reject(404, 'session_not_found');
      if (row.status !== 'pending') reject(409, 'session_already_started');
      if (body.room !== row.room) reject(400, 'room_mismatch');
    } else {
      const dialed = text(body.dialedNumber, 32, 'invalid_dialed_number');
      const room = text(body.room, 128, 'invalid_room');
      const caller = typeof body.callerNumber === 'string' && body.callerNumber.length <= 32 ? body.callerNumber : '';
      const found = await target(db, dialed);
      if (!found) reject(404, 'number_not_assigned');
      tenant = found!.tenant;
      if (scope && tenant !== scope) reject(404, 'number_not_assigned');
      await enterTenant(db, tenant);
      // The campaign's status decides: only a running campaign takes real calls. Paused, draft and completed ones
      // are refused (the provider ends the call), so nothing answers for a campaign someone stopped.
      if (found!.campaign) {
        const { rows: [campaign] } = await db.query('SELECT status FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, found!.campaign]);
        if (campaign?.status !== 'active') reject(409, 'campaign_not_running');
      }
      // A number with no campaign needs a Gatekeeper to answer it.
      const gatekeeper = found!.campaign ? null : await resolveAgent(db, tenant, 'inbound', null, null);
      if (!found!.campaign && !gatekeeper) reject(404, 'number_not_assigned');
      const { rows: [row] } = await db.query(`INSERT INTO dashboard.voice_sessions (tenant_id, campaign_id, agent_id, direction, channel, room, caller)
        VALUES ($1, $2, $3, 'inbound', 'phone', $4, $5) ON CONFLICT (room) DO NOTHING RETURNING id`,
        [tenant, found!.campaign, gatekeeper?.id ?? null, room, maskNumber(caller)]);
      if (!row) reject(409, 'session_already_started');
      session = row.id;
      numberQueue = found!.queue;
    }
    const { rows: [info] } = await db.query(`SELECT v.agent_id, v.direction, v.caller, v.history, c.id AS campaign_id, c.name AS campaign_name,
        c.queue_id, c.ai_agent_id, c.voice_agent_id
      FROM dashboard.voice_sessions v LEFT JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (v.tenant_id, v.campaign_id)
      WHERE v.tenant_id = $1 AND v.id = $2`, [tenant, session]);
    const direction = info.direction as CallDirection;
    const agent = await resolveAgent(db, tenant, direction, info.agent_id, info.voice_agent_id);
    // Every AI call is taken by an assistant; campaigns no longer have a persona to fall back to.
    if (!agent) reject(409, 'voice_agent_unavailable');
    const setup = info.campaign_id ? await readSetup(db, tenant, info.campaign_id, new Map(), true) : undefined;
    const campaign = setup ? { name: info.campaign_name as string, setup } : undefined;
    const profile = readProfile(agent!.profile, agent!.name);
    const instructions = agent!.instructions;
    // The queue the call shows under: the campaign's, else the number's (a Gatekeeper call).
    const queue = (info.queue_id ?? numberQueue) as string | null;
    // A real or campaign test call shows on the floor as one of the workspace's AI agents: the campaign's own, else
    // the first active one. A test of an assistant on its own has no queue and stays off the floor.
    let call: string | null = null;
    const { rows: [bot] } = queue ? await db.query(`SELECT id FROM dashboard.ai_agents WHERE tenant_id = $1 AND active
      ORDER BY id = $2 DESC, name LIMIT 1`, [tenant, info.ai_agent_id ?? '00000000-0000-0000-0000-000000000000']) : { rows: [] };
    if (bot) {
      const { rows: [row] } = await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, ai_agent_id,
          customer, campaign_id, answered_at, voice)
        VALUES ($1, $2, $3, 'active', 'ai', $4, $5, $6, now(), true) RETURNING id`,
        [tenant, queue, direction, bot.id, info.caller, info.campaign_id]);
      call = row.id;
    }
    await db.query(`UPDATE dashboard.voice_sessions SET status = 'active', started_at = now(), call_id = $3, agent_id = coalesce(agent_id, $4)
      WHERE tenant_id = $1 AND id = $2`, [tenant, session, call, agent?.id ?? null]);
    // An agent linked to a Vapi assistant, in a workspace that set up the bridge: the assistant is dialed into this
    // room instead (server/vapi-bridge.ts). The worker's answer below still goes back if the dial fails.
    const settings = await settingsRow(db, tenant);
    let bridge: BridgeCall | undefined;
    if (agent && profile.talkProvider !== 'livekit' && settings.backend === 'livekit' && settings.vapiBridgeUri && settings.vapiBridgeTrunk && bridgeDialer) {
      const { rowCount: linked } = await db.query(`SELECT 1 FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2 AND vapi_assistant_id IS NOT NULL`, [tenant, agent.id]);
      if (linked) {
        const { rows: [opened] } = await db.query(`UPDATE dashboard.voice_sessions SET brain = 'vapi', bridge_state = 'dialing' WHERE tenant_id = $1 AND id = $2 RETURNING room`, [tenant, session]);
        bridge = { tenant, session, room: opened.room, maxSeconds: readProfile(agent.profile, agent.name).limits.maxCallMinutes * 60 };
      }
    }
    await enterControl(db);
    const { rows: [workspace] } = await db.query('SELECT display_name FROM dashboard.tenants WHERE id = $1', [tenant]);
    if (call) await publishFloor(db, tenant);
    // A call that continues a conversation (typed first in the simulator) picks up from it.
    const compiled = continueConversation(compileProfile(profile, instructions, direction, workspace.display_name, campaign), mergeTurns(info.history ?? []));
    return {
      bridge,
      sessionId: session,
      sessionToken: signToken({ kind: 'session', tenant, session, exp: Date.now() + sessionTtl }),
      agent: {
        name: compiled.name,
        instructions: compiled.instructions,
        greeting: compiled.greeting,
        speaksFirst: compiled.speaksFirst,
        maxCallSeconds: compiled.maxCallSeconds,
        direction,
        models: voiceModels(profile.language, profile.models),
      },
    };
  });
}

type WorkerEvent = { type: 'line'; speaker: 'caller' | 'agent'; text: string } | { type: 'end'; reason: string };

function parseEvents(body: Record<string, unknown>): WorkerEvent[] {
  const events = body.events;
  if (!Array.isArray(events) || events.length < 1 || events.length > 20) return reject(400, 'invalid_events');
  return events.map((event: unknown) => {
    const item = (event ?? {}) as Record<string, unknown>;
    if (item.type === 'line' && (item.speaker === 'caller' || item.speaker === 'agent')) {
      return { type: 'line', speaker: item.speaker, text: text(item.text, 2000, 'invalid_events') };
    }
    if (item.type === 'end') {
      return { type: 'end', reason: typeof item.reason === 'string' && /^[a-z_]{1,40}$/.test(item.reason) ? item.reason : 'ended' };
    }
    return reject(400, 'invalid_events');
  });
}

export async function workerEvents(id: string, sessionToken: unknown, body: Record<string, unknown>, scope: string | null = null) {
  const claims = verifyToken(sessionToken, 'session');
  if (scope && claims.tenant !== scope) reject(403, 'workspace_mismatch');
  if (claims.session !== uuid(id)) reject(403, 'session_mismatch');
  const events = parseEvents(body);
  return transaction(async (db) => {
    const { tenant, session } = claims;
    await enterTenant(db, tenant);
    const { rows: [row] } = await db.query(`SELECT status, call_id FROM dashboard.voice_sessions WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, session]);
    if (!row) reject(404, 'session_not_found');
    if (row.status === 'ended') return { accepted: 0, ended: true };
    const { rows: [{ last }] } = await db.query(`SELECT coalesce(max(seq), 0)::int AS last FROM dashboard.voice_transcript_lines
      WHERE tenant_id = $1 AND session_id = $2`, [tenant, session]);
    let seq = last as number;
    let ended = false;
    for (const event of events) {
      if (event.type === 'line' && seq < maxLines) {
        await db.query(`INSERT INTO dashboard.voice_transcript_lines (tenant_id, session_id, seq, speaker, text) VALUES ($1, $2, $3, $4, $5)`,
          [tenant, session, ++seq, event.speaker, event.text]);
      } else if (event.type === 'end' && !ended) {
        ended = true;
        await db.query(`UPDATE dashboard.voice_sessions SET status = 'ended', ended_at = now(), end_reason = $3 WHERE tenant_id = $1 AND id = $2`,
          [tenant, session, event.reason]);
        if (row.call_id) {
          await db.query(`UPDATE dashboard.calls SET status = 'ended', ended_at = now() WHERE tenant_id = $1 AND id = $2 AND status <> 'ended'`,
            [tenant, row.call_id]);
        }
      }
    }
    if (ended) await publishFloor(db, tenant);
    if (row.call_id) await publishBarges(db, tenant);
    return { accepted: events.length, ended };
  });
}

// A workspace's own worker checks in when it starts (and on every call), so Assistants can show it is deployed.
async function workerPing(scope: string | null) {
  if (!scope) return { ok: true, workspace: null };
  await transaction(async (db) => {
    await enterTenant(db, scope);
    await db.query('UPDATE dashboard.voice_settings SET worker_seen_at = now() WHERE tenant_id = $1', [scope]);
  });
  return { ok: true, workspace: scope };
}

// Routes /api/voice/worker/*. These requests come from the worker, not a browser: no cookie and no origin.
export async function workerRequest(req: IncomingMessage, path: string, readBody: () => Promise<Record<string, unknown>>) {
  const scope = await workerScope(req);
  if (req.method !== 'POST') return reject(404, 'route_not_found');
  if (path === '/api/voice/worker/ping') return workerPing(scope);
  if (path === '/api/voice/worker/sessions') {
    const { bridge, ...started } = await workerStart(await readBody(), scope);
    if (scope) await workerPing(scope);
    // Handed to a Vapi assistant: the worker leaves the room without speaking and without ending the session, which
    // Vapi's own reports finish. If the dial fails the session is back on the worker and it answers as usual.
    if (bridge && bridgeDialer && await bridgeDialer(bridge)) return { sessionId: started.sessionId, handoff: 'vapi' };
    return started;
  }
  const events = /^\/api\/voice\/worker\/sessions\/([^/]+)\/events$/.exec(path);
  if (events) return workerEvents(events[1]!, req.headers['x-voice-session'], await readBody(), scope);
  return reject(404, 'route_not_found');
}
