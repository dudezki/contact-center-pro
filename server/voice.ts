// Live voice agent: real calls to a campaign's AI agent through LiveKit (docs/15-voice-agent.md).
//
// The agent itself is a separate long-running worker (agent/), hosted by LiveKit Cloud, because Vercel functions
// cannot hold a call open. It has no database access and no workspace credentials. It talks to this module only:
//   POST /api/voice/worker/sessions                 start a session: returns the campaign's agent config
//   POST /api/voice/worker/sessions/:id/events      transcript lines and the end of the call
// Every worker request carries VOICE_AGENT_SECRET, and everything after the start also carries a session token
// signed here that names one workspace and one session. A browser test call is started by a person in the app,
// who gets a single-use start token that travels to the worker inside LiveKit's agent dispatch. A phone call is
// matched to a workspace by the number that was dialed. All writes run under the tenant role, so RLS keeps them
// in that one workspace.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { AccessToken, RoomAgentDispatch, RoomConfiguration } from 'livekit-server-sdk';
import { audit, enterControl, enterTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { editable, readSetup, type CampaignSetup } from './campaigns.ts';
import { publishBarges, publishFloor } from './callcenter.ts';

export const agentName = process.env.VOICE_AGENT_NAME || 'cc-voice-agent';
const startTtl = 10 * 60_000;
const sessionTtl = 2 * 60 * 60_000;
const maxLines = 500;

const secret = () => {
  const value = process.env.VOICE_AGENT_SECRET ?? '';
  return value.length >= 32 ? value : undefined;
};

// ---- Signed tokens --------------------------------------------------------------------------------------------
// v1.<base64url JSON claims>.<base64url HMAC-SHA256 over "v1.<claims>">. Short-lived, and each kind is only
// accepted where it belongs, so a start token cannot post events and a session token cannot start a call.
type Claims = { kind: 'start' | 'session'; tenant: string; session: string; exp: number };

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

// The worker's own credential, sent as a bearer token on every worker request.
export function workerAuthorized(header: unknown, key = secret()) {
  if (!key) return reject(503, 'voice_not_configured');
  const given = Buffer.from(typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(key);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) reject(401, 'invalid_worker_credential');
}

// ---- LiveKit access -------------------------------------------------------------------------------------------
export type LiveKitAccess = { url: string; apiKey: string; apiSecret: string };

// The workspace's own LiveKit connection (Settings → Integrations → Telephony), or the platform's LiveKit project
// from LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET when the workspace has none.
export async function liveKitFor(db: Client, tenant: string): Promise<LiveKitAccess | undefined> {
  const workspace = await workspaceLiveKit(db, tenant);
  // Browsers connect over WebSocket; a connection may store the https:// form of the same address.
  if (workspace) return { ...workspace, url: workspace.url.replace(/^http(s?):\/\//, 'ws$1://').replace(/\/$/, '') };
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret } = process.env;
  if (url && apiKey && apiSecret && /^wss?:\/\/[\w.-]+(?::\d+)?\/?$/.test(url)) return { url: url.replace(/\/$/, ''), apiKey, apiSecret };
  return undefined;
}

// Filled in by the telephony provider setup once it is installed (server/telephony.ts registers it).
let workspaceLiveKit: (db: Client, tenant: string) => Promise<LiveKitAccess | undefined> = async () => undefined;
export function useWorkspaceLiveKit(lookup: typeof workspaceLiveKit) { workspaceLiveKit = lookup; }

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

// The speech, language model and voice the worker uses, as LiveKit Inference names (provider/model). Changing a
// vendor is a setting, not a code change. Defaults suit an English demo.
export function voiceModels(language: string) {
  return {
    stt: model('VOICE_STT_MODEL', 'deepgram/nova-3'),
    llm: model('VOICE_LLM_MODEL', 'openai/gpt-4.1-mini'),
    tts: model('VOICE_TTS_MODEL', 'cartesia/sonic-3'),
    voice: /^[\w-]{1,80}$/.test(process.env.VOICE_TTS_VOICE ?? '') ? process.env.VOICE_TTS_VOICE! : '9626c31c-bec5-4cca-baa8-f8ba9e84c8bc',
    language: languages[language.trim().toLowerCase()] ?? 'multi',
  };
}

const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

// Turns a campaign's Setup tab into the agent's instructions. Sections the manager left empty are left out.
export function agentInstructions(setup: CampaignSetup, campaign: string, workspace: string) {
  const persona = setup.personaName || 'the assistant';
  const parts = [
    `You are ${persona}, a voice agent answering inbound phone calls for ${workspace}, campaign "${campaign}".`,
    `Speak ${setup.personaLanguage || 'English'} in a ${setup.personaTone} tone. This is a live phone call: keep each reply to one or two short sentences, ask one question at a time, and never use lists, markdown, emoji or read out links.`,
    setup.objective && `Goal of the call: ${setup.objective}`,
    setup.personaInstructions && `How to behave:\n${setup.personaInstructions}`,
    setup.script && `Call script (follow it in order, in your own words):\n${setup.script}`,
    setup.questions.length && `Qualifying questions to work in naturally:\n${list(setup.questions)}`,
    setup.objections.length && `Common objections and how to answer them:\n${setup.objections.map((pair) => `- "${pair.objection}": ${pair.response}`).join('\n')}`,
    setup.closing && `Closing and next step: ${setup.closing}`,
    (setup.industries.length || setup.jobTitles.length || setup.regions.length || setup.companySizes.length || setup.painPoints || setup.valueProposition) && [
      'Ideal customer profile:',
      setup.industries.length && `Industries: ${setup.industries.join(', ')}`,
      setup.companySizes.length && `Company sizes: ${setup.companySizes.join(', ')}`,
      setup.regions.length && `Regions: ${setup.regions.join(', ')}`,
      setup.jobTitles.length && `Job titles: ${setup.jobTitles.join(', ')}`,
      setup.painPoints && `Pain points: ${setup.painPoints}`,
      setup.valueProposition && `Value proposition: ${setup.valueProposition}`,
    ].filter(Boolean).join('\n'),
    setup.disqualifiers && `Disqualifiers (politely wrap up if one applies): ${setup.disqualifiers}`,
    setup.guardrails && `Guardrails, never break these:\n${setup.guardrails}`,
    `When to hand off to a person: ${setup.handoff || 'the caller asks for a person, is upset, or needs something you cannot do'}. You cannot transfer the call yet, so say a team member will follow up, confirm the best way to reach them, and end politely.`,
    'Never invent prices, policies, account details or promises that are not in these instructions. If you do not know, say so and offer a follow-up.',
  ];
  return parts.filter(Boolean).join('\n\n').slice(0, 24_000);
}

export function agentGreeting(setup: CampaignSetup, workspace: string) {
  const opening = setup.opening || `Thanks for calling ${workspace}. This is ${setup.personaName || 'your assistant'}. How can I help today?`;
  return [setup.disclosure, opening].filter(Boolean).join(' ').slice(0, 1200);
}

// ---- Browser test call ----------------------------------------------------------------------------------------
// A campaign's manager (or an admin) talks to its AI agent from the browser. Returns a LiveKit room token whose
// room configuration dispatches the agent with a single-use start token for this session.
export async function startTestCall(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  if (!secret()) reject(503, 'voice_not_configured');
  const access = await liveKitFor(db, tenant);
  if (!access) reject(409, 'livekit_not_connected');
  await enterTenant(db, tenant);
  await editable(db, tenant, actor, workspace.role, id);
  const { rows: [campaign] } = await db.query('SELECT agent_mode FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (campaign.agent_mode === 'human') reject(409, 'campaign_has_no_ai');
  // A stuck test (the agent never joined) frees up after ten minutes.
  await db.query(`UPDATE dashboard.voice_sessions SET status = 'ended', ended_at = now(), started_at = coalesce(started_at, now()),
      end_reason = 'expired'
    WHERE tenant_id = $1 AND status = 'pending' AND created_at < now() - interval '10 minutes'`, [tenant]);
  const { rows: [{ open }] } = await db.query(`SELECT count(*)::int AS open FROM dashboard.voice_sessions
    WHERE tenant_id = $1 AND started_by = $2 AND status <> 'ended' AND created_at > now() - interval '2 hours'`, [tenant, actor.id]);
  if (open >= 2) reject(429, 'too_many_test_calls');
  const { rows: [session] } = await db.query(`INSERT INTO dashboard.voice_sessions (tenant_id, campaign_id, channel, room, started_by, caller)
    VALUES ($1, $2, 'browser', 'cc-test-' || gen_random_uuid(), $3, 'Test call (browser)') RETURNING id, room`, [tenant, id, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'voice.test_call', correlation, session.id);
  const voiceToken = signToken({ kind: 'start', tenant, session: session.id, exp: Date.now() + startTtl });
  const token = new AccessToken(access!.apiKey, access!.apiSecret, { identity: `tester-${session.id}`, name: actor.subject, ttl: '15m' });
  token.addGrant({ roomJoin: true, room: session.room, canPublish: true, canSubscribe: true, canPublishData: true });
  token.roomConfig = new RoomConfiguration({ agents: [new RoomAgentDispatch({ agentName, metadata: JSON.stringify({ voiceToken }) })] });
  return { sessionId: session.id as string, room: session.room as string, url: access!.url, token: await token.toJwt() };
}

// ---- Worker endpoints -------------------------------------------------------------------------------------------
const text = (value: unknown, max: number, code: string) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return reject(400, code);
  return value.trim();
};
const maskNumber = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `•••-•••-${digits.slice(-4)}` : 'Unknown caller';
};

// Which workspace and campaign a dialed number belongs to: a number synced and assigned in the telephony setup
// first, then the number typed on an inbound campaign. Both answer only for a single, unambiguous match.
async function target(db: Client, dialed: string): Promise<{ tenant: string; campaign: string } | undefined> {
  await db.query('SAVEPOINT voice_target');
  try {
    const { rows: [row] } = await db.query('SELECT tenant_id, campaign_id FROM dashboard.telephony_number_target($1) WHERE campaign_id IS NOT NULL', [dialed]);
    await db.query('RELEASE SAVEPOINT voice_target');
    if (row) return { tenant: row.tenant_id, campaign: row.campaign_id };
  } catch (error) {
    // Before the telephony setup is installed the function does not exist yet.
    await db.query('ROLLBACK TO SAVEPOINT voice_target');
    if ((error as { code?: string }).code !== '42883') throw error;
  }
  const { rows: [row] } = await db.query('SELECT tenant_id, campaign_id FROM dashboard.voice_campaign_for_number($1)', [dialed]);
  return row ? { tenant: row.tenant_id, campaign: row.campaign_id } : undefined;
}

export async function workerStart(body: Record<string, unknown>) {
  return transaction(async (db) => {
    let tenant: string, session: string;
    if (body.voiceToken !== undefined) {
      const claims = verifyToken(body.voiceToken, 'start');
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
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query(`INSERT INTO dashboard.voice_sessions (tenant_id, campaign_id, channel, room, caller)
        VALUES ($1, $2, 'phone', $3, $4) ON CONFLICT (room) DO NOTHING RETURNING id`, [tenant, found!.campaign, room, maskNumber(caller)]);
      if (!row) reject(409, 'session_already_started');
      session = row.id;
    }
    const { rows: [campaign] } = await db.query(`SELECT c.id, c.name, c.queue_id, c.ai_agent_id, v.caller
      FROM dashboard.voice_sessions v JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (v.tenant_id, v.campaign_id)
      WHERE v.tenant_id = $1 AND v.id = $2`, [tenant, session]);
    // The call shows on the floor as one of the workspace's AI agents: the campaign's own, else the first active one.
    const { rows: [bot] } = await db.query(`SELECT id FROM dashboard.ai_agents WHERE tenant_id = $1 AND active
      ORDER BY id = $2 DESC, name LIMIT 1`, [tenant, campaign.ai_agent_id ?? '00000000-0000-0000-0000-000000000000']);
    const setup = await readSetup(db, tenant, campaign.id, new Map());
    let call: string | null = null;
    if (bot) {
      const { rows: [row] } = await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, ai_agent_id,
          customer, campaign_id, answered_at, voice)
        VALUES ($1, $2, 'inbound', 'active', 'ai', $3, $4, $5, now(), true) RETURNING id`,
        [tenant, campaign.queue_id, bot.id, campaign.caller, campaign.id]);
      call = row.id;
    }
    await db.query(`UPDATE dashboard.voice_sessions SET status = 'active', started_at = now(), call_id = $3 WHERE tenant_id = $1 AND id = $2`,
      [tenant, session, call]);
    await enterControl(db);
    const { rows: [workspace] } = await db.query('SELECT display_name FROM dashboard.tenants WHERE id = $1', [tenant]);
    await publishFloor(db, tenant);
    return {
      sessionId: session,
      sessionToken: signToken({ kind: 'session', tenant, session, exp: Date.now() + sessionTtl }),
      agent: {
        name: setup.personaName || 'AI agent',
        instructions: agentInstructions(setup, campaign.name, workspace.display_name),
        greeting: agentGreeting(setup, workspace.display_name),
        models: voiceModels(setup.personaLanguage),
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

export async function workerEvents(id: string, sessionToken: unknown, body: Record<string, unknown>) {
  const claims = verifyToken(sessionToken, 'session');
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

// Routes /api/voice/worker/*. These requests come from the worker, not a browser: no cookie and no origin.
export async function workerRequest(req: IncomingMessage, path: string, readBody: () => Promise<Record<string, unknown>>) {
  workerAuthorized(req.headers.authorization);
  if (req.method !== 'POST') return reject(404, 'route_not_found');
  if (path === '/api/voice/worker/sessions') return workerStart(await readBody());
  const events = /^\/api\/voice\/worker\/sessions\/([^/]+)\/events$/.exec(path);
  if (events) return workerEvents(events[1]!, req.headers['x-voice-session'], await readBody());
  return reject(404, 'route_not_found');
}
