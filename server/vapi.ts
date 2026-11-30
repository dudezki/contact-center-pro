// Vapi as a voice backend (docs/19-vapi.md): a workspace brings its own Vapi assistants, already built in Vapi
// (persona, prompt, voice, tools), and this app links to them.
//
// - Linking: an AI Layer agent links one assistant from the workspace's own Vapi account and chooses how its voice
//   profile applies per call (`vapi_override`): none, append (default) or replace. Tools, model and voice always stay
//   as the tenant built them; only the system prompt, first message and call length can change.
// - Outbound: "Call my phone" on an outbound campaign places the call with POST /call from the campaign's Vapi number
//   (or the workspace default). Live carrier dialing for campaigns stays simulated, as with LiveKit.
// - Inbound: a Vapi number with no assistant asks this app (assistant-request) and gets the campaign's or the
//   Gatekeeper's linked assistant. A number with its own assistant in Vapi still reports its calls here.
// - Webhooks arrive on the workspace's telephony webhook URL, already checked against its X-Vapi-Secret
//   (server/telephony.ts). status-update and end-of-call-report become voice sessions, calls and transcript lines,
//   keyed by the Vapi call id so repeats are harmless; the Call dashboard, Call records and Quality then show them.
// - Never sent: a `server` override (Vapi withholds org credentials from request-supplied server URLs), customer
//   numbers in variables, or anything to a browser. Browser test calls and barge on Vapi calls are phase 2.
import { audit, enterControl, enterTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { editable, readSetup } from './campaigns.ts';
import { agentEvent } from './agents.ts';
import { publishFloor } from './callcenter.ts';
import { providerCredentials, useCallHandler, type WebhookResponse } from './telephony.ts';
import { vapiBase, type Credentials } from './telephony-providers.ts';
import { compileAddendum, compileProfile, readProfile, type CallDirection, type VoiceProfile } from './voice-profile.ts';
import { maskNumber, phoneTestLimits, resolveAgent, settingsRow, startPhoneTest } from './voice.ts';

export type OverrideMode = 'none' | 'append' | 'replace';
export const overrideModes: OverrideMode[] = ['none', 'append', 'replace'];
export type VapiAssistant = { id: string; name: string; firstMessage: string | null; model: string | null; voice: string | null; updatedAt: string | null };
type Raw = Record<string, unknown>;

const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Raw;
const str = (value: unknown, max = 200) => typeof value === 'string' && value ? value.slice(0, max) : null;
// Vapi ids (assistants, calls): letters, digits, - and _ only, so they are safe in URLs and logs.
const vapiId = (value: unknown) => typeof value === 'string' && /^[\w-]{1,100}$/.test(value) ? value : null;

// ---- Vapi API ------------------------------------------------------------------------------------------------
async function vapi(key: string, path: string, init: RequestInit = {}, timeout = 8000): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(vapiBase() + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } });
  } catch { return reject(502, 'vapi_unreachable'); }
  if (response.status === 401 || response.status === 403) return reject(409, 'vapi_auth_failed');
  if (response.status === 404) return reject(404, 'vapi_assistant_not_found');
  if (!response.ok) {
    console.error('vapi_failed', response.status, (await response.text().catch(() => '')).slice(0, 200));
    return reject(502, 'vapi_failed');
  }
  return response.json().catch(() => reject(502, 'vapi_failed'));
}

export function summarize(item: Raw): VapiAssistant | null {
  const id = vapiId(item.id);
  if (!id) return null;
  const model = record(item.model), voice = record(item.voice);
  return {
    id, name: str(item.name, 120) ?? 'Unnamed assistant', firstMessage: str(item.firstMessage, 400),
    model: [str(model.provider, 40), str(model.model, 80)].filter(Boolean).join(' · ') || null,
    voice: [str(voice.provider, 40), str(voice.voiceId, 80)].filter(Boolean).join(' · ') || null,
    updatedAt: str(item.updatedAt, 40),
  };
}

async function listAssistants(key: string) {
  const data = await vapi(key, '/assistant?limit=100');
  return (Array.isArray(data) ? data : []).flatMap((item) => summarize(record(item)) ?? []);
}

// The workspace's Vapi private key, read under the control role (telephony credentials are sealed per workspace).
async function vapiKey(db: Client, tenant: string) {
  await enterControl(db);
  const creds = await providerCredentials(db, tenant, 'vapi');
  await enterTenant(db, tenant);
  return creds?.apiKey;
}

// ---- Per-call overrides ----------------------------------------------------------------------------------------
// Variables the tenant's prompt can use as {{name}}. No customer numbers or other personal data.
export function variables(values: { workspace: string; agent: string; direction: CallDirection; campaign?: string | null; goal?: string | null }) {
  return {
    workspace_name: values.workspace, agent_name: values.agent, call_direction: values.direction,
    campaign_name: values.campaign ?? '', campaign_goal: values.goal ?? '',
  };
}

// assistantOverrides for one call. `assistant` is the live assistant from Vapi (for its model, tools and prompt);
// without it (Vapi slow or unreachable) the call goes ahead as the assistant was built, with the variables only.
export function buildOverrides(mode: OverrideMode, assistant: Raw | undefined, compiled: { instructions: string; greeting: string; maxCallSeconds: number },
  addendum: string, vars: Record<string, string>) {
  const overrides: Raw = { variableValues: vars };
  if (mode === 'none' || !assistant) return overrides;
  const model = record(assistant.model);
  if (!model.provider || !model.model) return overrides;
  const messages = Array.isArray(model.messages) ? model.messages.map(record) : [];
  const own = messages.filter((message) => message.role === 'system').map((message) => String(message.content ?? '')).join('\n\n');
  const system = mode === 'replace' ? compiled.instructions : [own, addendum].filter(Boolean).join('\n\n');
  // The whole model object goes back with only the system message changed, so its tools, knowledge and settings stay.
  overrides.model = { ...model, messages: [{ role: 'system', content: system.slice(0, 30_000) }, ...messages.filter((message) => message.role !== 'system')] };
  overrides.firstMessage = compiled.greeting;
  overrides.maxDurationSeconds = compiled.maxCallSeconds;
  return overrides;
}

type Linked = { id: string; name: string; profile: VoiceProfile; assistant: string; mode: OverrideMode };

async function linkedAgent(db: Client, tenant: string, direction: CallDirection, sessionAgent: string | null, campaignAgent: string | null): Promise<Linked | undefined> {
  const agent = await resolveAgent(db, tenant, direction, sessionAgent, campaignAgent);
  if (!agent) return undefined;
  const { rows: [row] } = await db.query(`SELECT vapi_assistant_id, vapi_override FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2`, [tenant, agent.id]);
  if (!row?.vapi_assistant_id) return undefined;
  return { id: agent.id, name: agent.name, profile: readProfile(agent.profile, agent.name), assistant: row.vapi_assistant_id, mode: row.vapi_override };
}

// Everything the overrides need, worked out inside a transaction; the live assistant is fetched after it.
async function callPlan(db: Client, tenant: string, agent: Linked, direction: CallDirection, campaignId: string | null) {
  await enterControl(db);
  const { rows: [workspace] } = await db.query('SELECT display_name FROM dashboard.tenants WHERE id = $1', [tenant]);
  await enterTenant(db, tenant);
  const { rows: [campaign] } = campaignId ? await db.query('SELECT name FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, campaignId]) : { rows: [] };
  const setup = campaignId ? await readSetup(db, tenant, campaignId, new Map()) : undefined;
  const context = setup && campaign ? { name: campaign.name as string, setup } : undefined;
  return {
    mode: agent.mode, assistant: agent.assistant,
    compiled: compileProfile(agent.profile, direction, workspace.display_name, context),
    addendum: compileAddendum(agent.profile, direction, workspace.display_name, context),
    vars: variables({ workspace: workspace.display_name, agent: agent.profile.identity.name, direction, campaign: campaign?.name ?? null, goal: agent.profile.goal || null }),
  };
}

async function overridesFor(key: string, plan: Awaited<ReturnType<typeof callPlan>>, timeout: number) {
  const live = plan.mode === 'none' ? undefined
    : await vapi(key, `/assistant/${encodeURIComponent(plan.assistant)}`, {}, timeout).then(record, () => undefined);
  return buildOverrides(plan.mode, live, plan.compiled, plan.addendum, plan.vars);
}

// ---- Settings: readiness and the default number -----------------------------------------------------------------
export async function vapiStatus(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id, 'ai_manage');
  await enterControl(db);
  await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
  const { rows: [connection] } = await db.query(`SELECT status, tested_at FROM dashboard.telephony_connections WHERE tenant_id = $1 AND provider = 'vapi'`, [tenant]);
  const { rows: lines } = await db.query(`SELECT id, e164, label, campaign_id FROM dashboard.telephony_numbers
    WHERE tenant_id = $1 AND provider = 'vapi' ORDER BY e164`, [tenant]);
  const { rows: [heard] } = await db.query(`SELECT max(received_at) AS at FROM dashboard.telephony_events
    WHERE tenant_id = $1 AND provider = 'vapi' AND outcome = 'accepted'`, [tenant]);
  await enterTenant(db, tenant);
  // Campaign names are tenant data, so they are read after leaving the control role (which has no grant on campaigns).
  const ids = lines.map((line) => line.campaign_id).filter(Boolean);
  const { rows: named } = ids.length ? await db.query('SELECT id, name FROM dashboard.campaigns WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenant, ids]) : { rows: [] };
  const names = new Map(named.map((row) => [row.id as string, row.name as string]));
  const numbers = lines.map(({ campaign_id, ...line }) => ({ ...line, campaign: names.get(campaign_id) ?? null }));
  const settings = await settingsRow(db, tenant);
  const { rows: [linked] } = await db.query(`SELECT count(*)::int AS n FROM dashboard.ai_layer_agents
    WHERE tenant_id = $1 AND vapi_assistant_id IS NOT NULL AND active`, [tenant]);
  return {
    connected: connection?.status === 'connected', connection: connection?.status ?? null,
    numbers, defaultNumberId: settings.vapiNumberId, linkedAgents: linked.n as number, webhookSeenAt: heard?.at ?? null,
    selected: settings.backend === 'vapi',
  };
}

export async function saveVapiNumber(db: Client, tenant: string, actor: Actor, body: Raw, correlation: string) {
  await context(db, tenant, actor.id, 'ai_manage');
  const number = body.numberId === null || body.numberId === '' ? null : uuid(body.numberId);
  if (number) {
    await enterControl(db);
    await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
    const { rowCount } = await db.query(`SELECT 1 FROM dashboard.telephony_numbers WHERE tenant_id = $1 AND id = $2 AND provider = 'vapi'`, [tenant, number]);
    if (!rowCount) reject(400, 'invalid_vapi_number');
  }
  await enterTenant(db, tenant);
  const settings = await settingsRow(db, tenant);
  await db.query(`INSERT INTO dashboard.voice_settings (tenant_id, backend, inbound_agent_id, outbound_trunk, vapi_number_id, updated_by)
    VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id) DO UPDATE SET vapi_number_id = excluded.vapi_number_id,
      updated_by = excluded.updated_by, updated_at = now()`, [tenant, settings.backend, settings.inboundAgentId, settings.outboundTrunk, number, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'voice.vapi_number', correlation, null);
  return vapiStatus(db, tenant, actor);
}

// ---- An AI Layer agent's linked assistant -------------------------------------------------------------------------
// GET: the link and the workspace's assistants to pick from (fetched from Vapi outside any transaction).
export async function agentVapi(tenant: string, actor: Actor, id: string) {
  const prepared = await transaction(async (db) => {
    await context(db, tenant, actor.id, 'ai_manage');
    await enterTenant(db, tenant);
    const { rows: [agent] } = await db.query(`SELECT vapi_assistant_id AS "assistantId", vapi_assistant_name AS "assistantName", vapi_override AS override
      FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
    if (!agent) reject(404, 'agent_not_found');
    return { agent, key: await vapiKey(db, tenant) };
  });
  let assistants: VapiAssistant[] = [];
  let problem: string | null = prepared.key ? null : 'vapi_not_connected';
  if (prepared.key) {
    try { assistants = await listAssistants(prepared.key); } catch (error) { problem = (error as { code?: string }).code ?? 'vapi_failed'; }
  }
  return { ...prepared.agent, assistants, problem, modes: overrideModes };
}

// PUT { assistantId | null, override }: the assistant must exist in the workspace's own Vapi account.
export async function saveAgentVapi(tenant: string, actor: Actor, id: string, body: Raw, correlation: string) {
  const wanted = body.assistantId === null || body.assistantId === '' ? null : vapiId(body.assistantId) ?? reject(400, 'invalid_vapi_assistant');
  const mode = body.override ?? 'append';
  if (!overrideModes.includes(mode as OverrideMode)) reject(400, 'invalid_vapi_override');
  // The agent is checked first, so an id from another workspace is a 404 before anything about Vapi is said or called.
  const key = await transaction(async (db) => {
    await context(db, tenant, actor.id, 'ai_manage');
    await enterTenant(db, tenant);
    const { rows: [agent] } = await db.query('SELECT 1 FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    if (!agent) reject(404, 'agent_not_found');
    return vapiKey(db, tenant);
  });
  let name: string | null = null;
  if (wanted) {
    if (!key) reject(409, 'vapi_not_connected');
    const found = (await listAssistants(key!)).find((item) => item.id === wanted);
    if (!found) reject(404, 'vapi_assistant_not_found');
    name = found!.name;
  }
  await transaction(async (db) => {
    await context(db, tenant, actor.id, 'ai_manage');
    await enterTenant(db, tenant);
    const { rows: [row] } = await db.query(`UPDATE dashboard.ai_layer_agents SET vapi_assistant_id = $3, vapi_assistant_name = $4, vapi_override = $5,
        updated_by = $6, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING id`, [tenant, id, wanted, name, mode, actor.id]);
    if (!row) reject(404, 'agent_not_found');
    await agentEvent(db, tenant, id, 'voice', actor.id, wanted ? `Linked the Vapi assistant ${name}` : 'Unlinked its Vapi assistant', { override: mode as string });
    await enterControl(db);
    await audit(db, actor.id, tenant, 'ai_agent.vapi', correlation, id);
  });
  return agentVapi(tenant, actor, id);
}

// ---- Outbound: "Call my phone" -----------------------------------------------------------------------------------
const e164 = /^\+[1-9]\d{7,14}$/;

// On the Vapi backend the test call goes through Vapi; otherwise it is the LiveKit one (server/voice.ts).
export async function phoneTest(tenant: string, actor: Actor, id: string, body: Raw, correlation: string) {
  const backend = await transaction(async (db) => { await enterTenant(db, tenant); return (await settingsRow(db, tenant)).backend; });
  if (backend !== 'vapi') return startPhoneTest(tenant, actor, id, body, correlation);
  const number = typeof body.phone === 'string' ? body.phone.replace(/[\s().-]/g, '') : '';
  if (!e164.test(number)) reject(400, 'invalid_test_phone');
  const prepared = await transaction(async (db) => {
    const workspace = await context(db, tenant, actor.id, 'settings');
    await enterTenant(db, tenant);
    await editable(db, tenant, actor, workspace.role, id);
    const { rows: [campaign] } = await db.query('SELECT agent_mode, direction, voice_agent_id FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2', [tenant, id]);
    if (campaign.direction !== 'outbound') reject(409, 'campaign_not_outbound');
    if (campaign.agent_mode === 'human') reject(409, 'campaign_has_no_ai');
    const agent = await linkedAgent(db, tenant, 'outbound', null, campaign.voice_agent_id);
    if (!agent) reject(409, 'vapi_assistant_missing');
    const settings = await settingsRow(db, tenant);
    await enterControl(db);
    await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
    const { rows: [line] } = await db.query(`SELECT provider_ref FROM dashboard.telephony_numbers WHERE tenant_id = $1 AND provider = 'vapi'
      AND (campaign_id = $2 OR id = $3) ORDER BY campaign_id = $2 DESC NULLS LAST LIMIT 1`, [tenant, id, settings.vapiNumberId]);
    if (!line) reject(409, 'vapi_number_missing');
    await enterTenant(db, tenant);
    await phoneTestLimits(db, tenant, actor, number);
    const plan = await callPlan(db, tenant, agent!, 'outbound', id);
    const { rows: [session] } = await db.query(`INSERT INTO dashboard.voice_sessions (tenant_id, campaign_id, agent_id, direction, channel, room, started_by, caller, backend)
      VALUES ($1, $2, $3, 'outbound', 'phone_out', 'vapi-' || gen_random_uuid(), $4, $5, 'vapi') RETURNING id`, [tenant, id, agent!.id, actor.id, maskNumber(number)]);
    const key = await vapiKey(db, tenant);
    if (!key) reject(409, 'vapi_not_connected');
    await enterControl(db);
    await audit(db, actor.id, tenant, 'voice.phone_test', correlation, session.id);
    return { session: session.id as string, plan, key: key!, phoneNumberId: line.provider_ref as string };
  });
  try {
    const overrides = await overridesFor(prepared.key, prepared.plan, 4000);
    const created = record(await vapi(prepared.key, '/call', { method: 'POST', body: JSON.stringify({
      assistantId: prepared.plan.assistant, phoneNumberId: prepared.phoneNumberId, customer: { number }, assistantOverrides: overrides,
    }) }));
    const callId = vapiId(created.id);
    await transaction(async (db) => {
      await enterTenant(db, tenant);
      await db.query(`UPDATE dashboard.voice_sessions SET provider_call_id = $3, room = 'vapi-' || coalesce($3, id::text) WHERE tenant_id = $1 AND id = $2`,
        [tenant, prepared.session, callId]);
    });
    return { sessionId: prepared.session, status: 'ringing' };
  } catch (error) {
    await transaction(async (db) => {
      await enterTenant(db, tenant);
      await db.query(`UPDATE dashboard.voice_sessions SET status = 'ended', started_at = coalesce(started_at, now()), ended_at = now(), end_reason = 'dial_failed'
        WHERE tenant_id = $1 AND id = $2 AND status = 'pending'`, [tenant, prepared.session]);
    }).catch(() => console.error('voice_session_close_failed', correlation));
    throw error;
  }
}

// ---- Webhooks ------------------------------------------------------------------------------------------------------
const json = (value: unknown): WebhookResponse => ({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(value) });

// Vapi's message roles to transcript speakers. System, tool and function messages are not part of the conversation.
export function transcriptLines(artifact: Raw) {
  const messages = Array.isArray(artifact.messages) ? artifact.messages.map(record) : [];
  return messages.flatMap((message) => {
    const speaker = message.role === 'user' ? 'caller' : message.role === 'bot' || message.role === 'assistant' ? 'agent' : null;
    const text = str(message.message ?? message.content, 2000)?.trim();
    return speaker && text ? [{ speaker, text } as const] : [];
  }).slice(0, 500);
}

// The session for a Vapi call: found by its call id, or created for an inbound call on one of the workspace's numbers.
type Session = { id: string; status: string; call_id: string | null; campaign_id: string | null; agent_id: string | null;
  direction: CallDirection; caller: string; queue: string | null };

async function sessionFor(db: Client, tenant: string, call: Raw, create: boolean): Promise<Session | undefined> {
  const callId = vapiId(call.id);
  if (!callId) return undefined;
  // The workspace number the call came in on (inbound): its campaign or queue.
  let line: { campaign_id: string | null; queue_id: string | null } | undefined;
  if (call.type === 'inboundPhoneCall') {
    await enterControl(db);
    await db.query("SELECT set_config('dashboard.tenant_id', $1, true)", [tenant]);
    const { rows: [row] } = await db.query(`SELECT campaign_id, queue_id FROM dashboard.telephony_numbers WHERE tenant_id = $1 AND provider = 'vapi' AND provider_ref = $2`,
      [tenant, str(call.phoneNumberId, 200)]);
    line = row as typeof line;
  }
  await enterTenant(db, tenant);
  const { rows: [found] } = await db.query(`SELECT id, status, call_id, campaign_id, agent_id, direction, caller FROM dashboard.voice_sessions
    WHERE tenant_id = $1 AND backend = 'vapi' AND provider_call_id = $2 FOR UPDATE`, [tenant, callId]);
  if (found) return { ...found, queue: line?.queue_id ?? null };
  if (!create || call.type !== 'inboundPhoneCall') return undefined;
  const caller = maskNumber(str(record(call.customer).number, 32) ?? '');
  // Who answered: the agent linked to the assistant Vapi used, else the campaign's agent, else the Gatekeeper.
  const { rows: [byAssistant] } = call.assistantId ? await db.query(`SELECT id FROM dashboard.ai_layer_agents WHERE tenant_id = $1 AND vapi_assistant_id = $2 LIMIT 1`,
    [tenant, str(call.assistantId, 100)]) : { rows: [] };
  const { rows: [created] } = await db.query(`INSERT INTO dashboard.voice_sessions (tenant_id, campaign_id, agent_id, direction, channel, room, caller, backend, provider_call_id)
    VALUES ($1, $2, $3, 'inbound', 'phone', 'vapi-' || $4, $5, 'vapi', $4) ON CONFLICT DO NOTHING
    RETURNING id, status, call_id, campaign_id, agent_id, direction, caller`, [tenant, line?.campaign_id ?? null, byAssistant?.id ?? null, callId, caller]);
  return created ? { ...created, queue: line?.queue_id ?? null } : sessionFor(db, tenant, call, false);
}

// Puts the call on the floor as one of the workspace's AI agents once it is answered, as the LiveKit worker does.
async function activate(db: Client, tenant: string, session: Session) {
  if (session.status !== 'pending') return;
  const { rows: [campaign] } = session.campaign_id ? await db.query('SELECT queue_id, ai_agent_id FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2',
    [tenant, session.campaign_id]) : { rows: [] };
  const queue = campaign?.queue_id ?? session.queue;
  let call: string | null = null;
  const { rows: [bot] } = queue ? await db.query(`SELECT id FROM dashboard.ai_agents WHERE tenant_id = $1 AND active ORDER BY id = $2 DESC, name LIMIT 1`,
    [tenant, campaign?.ai_agent_id ?? '00000000-0000-0000-0000-000000000000']) : { rows: [] };
  if (bot) {
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.calls (tenant_id, queue_id, direction, status, agent_kind, ai_agent_id, customer, campaign_id, answered_at, voice)
      VALUES ($1, $2, $3, 'active', 'ai', $4, $5, $6, now(), true) RETURNING id`, [tenant, queue, session.direction, bot.id, session.caller, session.campaign_id]);
    call = row.id;
  }
  await db.query(`UPDATE dashboard.voice_sessions SET status = 'active', started_at = now(), call_id = $3 WHERE tenant_id = $1 AND id = $2`, [tenant, session.id, call]);
  session.status = 'active';
  session.call_id = call;
}

async function finish(db: Client, tenant: string, session: Session, message: Raw) {
  const artifact = record(message.artifact);
  const reason = (str(message.endedReason, 40) ?? 'ended').replace(/[^a-z_-]/gi, '_').toLowerCase();
  const cost = typeof message.cost === 'number' && message.cost >= 0 && message.cost < 1e6 ? message.cost : null;
  const { rows: [{ lines }] } = await db.query(`SELECT count(*)::int AS lines FROM dashboard.voice_transcript_lines WHERE tenant_id = $1 AND session_id = $2`, [tenant, session.id]);
  if (!lines) {
    for (const [index, line] of transcriptLines(artifact).entries()) {
      await db.query(`INSERT INTO dashboard.voice_transcript_lines (tenant_id, session_id, seq, speaker, text) VALUES ($1, $2, $3, $4, $5)`,
        [tenant, session.id, index + 1, line.speaker, line.text]);
    }
  }
  await db.query(`UPDATE dashboard.voice_sessions SET status = 'ended', started_at = coalesce(started_at, now()), ended_at = coalesce(ended_at, now()),
      end_reason = coalesce(end_reason, $3), cost = coalesce($4, cost) WHERE tenant_id = $1 AND id = $2`, [tenant, session.id, reason, cost]);
  if (session.call_id) await db.query(`UPDATE dashboard.calls SET status = 'ended', ended_at = coalesce(ended_at, now()) WHERE tenant_id = $1 AND id = $2`, [tenant, session.call_id]);
}

async function onMessage(tenant: string, message: Raw, creds: Credentials): Promise<WebhookResponse | undefined> {
  const type = message.type;
  const call = record(message.call);
  if (type === 'assistant-request') return assistantRequest(tenant, call, creds);
  if (type !== 'status-update' && type !== 'end-of-call-report') return undefined;
  await transaction(async (db) => {
    const session = await sessionFor(db, tenant, call, true);
    if (!session) return;
    if (type === 'status-update' && message.status === 'in-progress') await activate(db, tenant, session);
    if ((type === 'status-update' && message.status === 'ended') || type === 'end-of-call-report') await finish(db, tenant, session, message);
    await enterControl(db);
    await publishFloor(db, tenant);
  });
  return undefined;
}

// A Vapi number with no assistant of its own: answer with the campaign's or the Gatekeeper's linked assistant.
// Vapi waits 7.5 seconds at most, so the live assistant gets 3 of them; without it the assistant runs as built.
async function assistantRequest(tenant: string, call: Raw, creds: Credentials): Promise<WebhookResponse> {
  const plan = await transaction(async (db) => {
    const session = await sessionFor(db, tenant, call, true);
    if (!session) return undefined;
    const { rows: [campaign] } = session.campaign_id ? await db.query('SELECT voice_agent_id FROM dashboard.campaigns WHERE tenant_id = $1 AND id = $2',
      [tenant, session.campaign_id]) : { rows: [] };
    const agent = await linkedAgent(db, tenant, 'inbound', null, campaign?.voice_agent_id ?? null);
    if (!agent) return undefined;
    if (!session.agent_id) await db.query('UPDATE dashboard.voice_sessions SET agent_id = $3 WHERE tenant_id = $1 AND id = $2', [tenant, session.id, agent.id]);
    return callPlan(db, tenant, agent, 'inbound', session.campaign_id ?? null);
  });
  if (!plan) return json({ error: 'This number is not connected to an assistant yet.' });
  const overrides = creds.apiKey ? await overridesFor(creds.apiKey, plan, 3000).catch(() => buildOverrides('none', undefined, plan.compiled, plan.addendum, plan.vars))
    : buildOverrides('none', undefined, plan.compiled, plan.addendum, plan.vars);
  return json({ assistantId: plan.assistant, assistantOverrides: overrides });
}

useCallHandler('vapi', onMessage);
