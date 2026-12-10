import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { authenticate, hash, signIn } from './auth.ts';
import { checkSignIn, forgotPassword, recordSignInFailure, requestSignup, resetPassword, selfServe, verifySignup } from './accounts.ts';
import { demoSite, endExpiredDemos, requestDemo } from './demo.ts';
import { accept, cancelBootstrap, invite, membership, platformGrants, provision, subscribe, updateSettings, type Input } from './control.ts';
import { audit, demoPassword, HttpError, reject, transaction, verifyRuntime } from './db.ts';
import { context, platform, slug, uuid } from './policy.ts';
import { addContactNote, agentDetail, callDetail, companyProfile, contactProfile, conversationDetail, leadProfile, listDetail, memberProfile } from './details.ts';
import { barge, bargeView, calls, evaluate, performance, publishFloor, quality, qualityEvidence, setState } from './callcenter.ts';
import { markRead, notifications } from './notifications.ts';
import { inbox, send, thread, typing } from './messages.ts';
import { emit } from './outbox.ts';
import { background, channels, realtimeAccess, realtimeEnabled, revokeTokens } from './realtime.ts';
import { addCampaignContacts, archiveCampaign, assignCampaign, campaignDetail, campaigns, createCampaign, createTeam, duplicateCampaign, saveCampaignSetup, updateCampaign } from './campaigns.ts';
import { createIndustry } from './industries.ts';
import { companies, companyHistory, createCompany, linkContact, unlinkContact, updateCompany } from './companies.ts';
import { campaignMatches, createIcpProfile, deleteIcpProfile, icpProfiles, updateIcpProfile } from './icp.ts';
import { contactHistory, contacts, createContact, createLead, createList, generateLeads, leads, prospecting, updateContact, updateLead } from './crm.ts';
import { simulateCalls } from './simulator.ts';
import { ask, assistantStatus, deleteChat, listChats, readChat, tools as dataTools } from './assistant.ts';
import { agentProfile, createAgent, deleteAgent, listAgents, saveAiSettings, updateAgent } from './agents.ts';
import { createActivity, type ActivityEvent } from './activity.ts';
import { deleteFile, serveFile, uploadFile } from './files.ts';
import { EVALUATION_BODY_BYTES, serveClip } from './clips.ts';
import { styleSrc, vapiConnectSrc, vapiScriptSrc } from './csp.ts';
import { callRecords, exportCallRecords } from './records.ts';
import { agentVapi, browserTest, createAgentVapi, phoneTest, saveAgentVapi, saveVapiNumber, vapiStatus } from './vapi.ts';
import { bargeTrack, removeBridge, setupBridge } from './vapi-bridge.ts';
import { systemLogs, traceDetail } from './traces.ts';
import { transcribe } from './dictation.ts';
import { downloadDocument, removeDocument, uploadDocument } from './campaign-docs.ts';
import { removeAvatar, serveAvatar, uploadAvatar } from './agent-avatars.ts';
import { removePhoto, servePhoto, uploadPhoto } from './record-photos.ts';
import { AGENT_CHAT_PROVIDER, chooseAssistant, draftConfig, integrations, removeIntegration, saveIntegration, savedConfig } from './integrations.ts';
import { listModels } from './ollama.ts';
import { listProviders, platformUsage, providerVersions, rollbackProvider, saveProvider, setProviderActive } from './providers.ts';
import { probe, ProviderError } from './llm.ts';
import { addCredit, dialer, dialerAdmin, hangUp, saveDialerAccount, saveDialerSettings, startCall } from './dialer.ts';
import { assignNumber, receiveWebhook, removeTelephony, sandboxEvent, saveTelephony, syncNumbers, telephony, testTelephony } from './telephony.ts';
import { apply as applyEnrichment, configureSource, preview as previewEnrichment, sources as enrichmentSources } from './enrichment.ts';
import { agentVoice, createGatekeeper, revokeWorkerSecret, rotateWorkerSecret, saveAgentVoice, saveVoiceSettings, setCampaignVoiceAgent, simulateAgent,
  bargeAudio, voiceSettings, workerRequest } from './voice.ts';
import { rateCustomer, ratingFor } from './ratings.ts';
import { createQuotes, defaultPeriod, deleteQuote, periodSegment, points, quoteDetail, quotes, rules as financeRules, saveRules, updateQuote } from './finance.ts';
import { hrRoute } from './hr.ts';
import { attendanceRoute } from './attendance.ts';
import { scheduleRoute } from './schedules.ts';
import { orgRoute } from './org.ts';
import { displayName } from './names.ts';
import { conversations, download, exportsFor, overview, processExports, queueExport, updateConversation } from './workspace.ts';
import { analytics } from './analytics.ts';
import { approvalDetail, approvalProfile, approvals, approvalSettings, approvalSummary, cancel as cancelApproval, decide as decideApproval,
  deleteFlow, deleteGroup, deleteRule, Held, lockState, saveFlow, saveGroup, saveRule } from './approvals.ts';

// Runs the same request handler locally (server/index.ts) and as a Vercel function (server/vercel.ts).
const serverless = Boolean(process.env.VERCEL);
export const port = Number(process.env.PORT ?? 4173);
export const host = process.env.HOST ?? '127.0.0.1';
const vercelOrigins = ['VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_BRANCH_URL', 'VERCEL_URL']
  .map((name) => process.env[name]).filter(Boolean).map((domain) => `https://${domain}`);
export const origin = process.env.APP_ORIGIN ?? vercelOrigins[0] ?? `http://${host}:${port}`;
// Writes must come from the app's own origin. On Vercel this includes the deployment's preview URLs.
const origins = new Set([origin, ...(serverless ? vercelOrigins : [])]);
const secure = origin.startsWith('https://');
const loopback = !serverless && host === '127.0.0.1' && origin === `http://${host}:${port}`;
if (process.env.DEMO_AUTH === '1' && !loopback && process.env.DEMO_AUTH_PUBLIC !== '1') {
  throw new Error('Synthetic sign-in requires loopback binding and origin, or DEMO_AUTH_PUBLIC=1 for a hosted demo');
}
const sessions = new Map<string, { count: number; expires: number }>();
const cookieAttributes = `Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;

async function input(req: IncomingMessage, limit = 16_384): Promise<Input> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reject(415, 'json_required');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { req.resume(); return reject(413, 'request_too_large'); }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Return the same response for malformed JSON. */ }
  return reject(400, 'invalid_json');
}

async function api(req: IncomingMessage, res: ServerResponse, path: string, correlation: string) {
  const method = req.method;
  const session = /(?:^|;\s*)cc_session=([\w-]{43})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
  const write = method !== 'GET';
  if (write && (!origins.has(req.headers.origin ?? '') || req.headers['x-dashboard-action'] !== '1')) reject(403, 'invalid_origin');
  const assistantPath = /^\/api\/tenants\/([^/]+)\/assistant$/.exec(path);
  // An attachment is the raw request body (not JSON), so it is read before the JSON parser below.
  // An agent's avatar picture is the raw body too (server/agent-avatars.ts).
  const avatarUpload = /^\/api\/tenants\/([^/]+)\/ai-agents\/([^/]+)\/avatar$/.exec(path);
  if (avatarUpload && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    return uploadAvatar(req, uuid(avatarUpload[1]), actor, uuid(avatarUpload[2]), correlation);
  }
  // So is a company's or contact's photo (server/record-photos.ts).
  const photoUpload = /^\/api\/tenants\/([^/]+)\/(companies|contacts)\/([^/]+)\/photo$/.exec(path);
  if (photoUpload && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    return uploadPhoto(req, uuid(photoUpload[1]), actor, photoUpload[2] as 'companies' | 'contacts', uuid(photoUpload[3]), correlation);
  }
  // A campaign knowledge document is the raw body too (server/campaign-docs.ts).
  const documentUpload = /^\/api\/tenants\/([^/]+)\/campaigns\/([^/]+)\/documents$/.exec(path);
  if (documentUpload && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    return uploadDocument(req, uuid(documentUpload[1]), actor, uuid(documentUpload[2]), correlation);
  }
  // Dictation: the recording is the raw body too (server/dictation.ts).
  const dictationPath = /^\/api\/tenants\/([^/]+)\/assistant\/transcribe$/.exec(path);
  if (dictationPath && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    return transcribe(req, uuid(dictationPath[1]), actor, correlation);
  }
  const uploadPath = /^\/api\/tenants\/([^/]+)\/assistant\/files$/.exec(path);
  if (uploadPath && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    return uploadFile(req, uuid(uploadPath[1]), actor, correlation).catch(async (error) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      throw error;
    });
  }
  // A chat carries its history, a campaign setup a full call script, an enrichment apply its field choices and an
  // AI agent its instructions, so they may be larger than other requests.
  const large = assistantPath || /^\/api\/tenants\/[^/]+\/campaigns\/[^/]+\/setup$/.test(path)
    || /^\/api\/tenants\/[^/]+\/enrichment\/runs\/[^/]+\/apply$/.test(path)
    || /^\/api\/tenants\/[^/]+\/ai-agents(?:\/[^/]+)?(?:\/voice(?:\/simulate)?)?$/.test(path)
    || /^\/api\/tenants\/[^/]+\/dialer\/settings$/.test(path);
  // A scorecard carries its audio clips (server/clips.ts).
  const scorecard = method === 'POST' && /^\/api\/tenants\/[^/]+\/quality$/.test(path);
  const body = write ? await input(req, scorecard ? EVALUATION_BODY_BYTES : large ? 98_304 : 16_384) : {};
  const forwarded = serverless ? req.headers['x-real-ip'] : undefined;
  const ip = (typeof forwarded === 'string' ? forwarded : req.socket.remoteAddress) ?? 'local';
  const startSession = (value: string) => res.setHeader('Set-Cookie', `cc_session=${value}; ${cookieAttributes}; Max-Age=28800`);
  if (method === 'POST' && path === '/api/sign-in') {
    const now = Date.now();
    for (const [key, value] of sessions) if (value.expires <= now) sessions.delete(key);
    const attempt = sessions.get(ip) ?? { count: 0, expires: now + 60_000 };
    if (++attempt.count > 20) reject(429, 'too_many_attempts');
    sessions.set(ip, attempt);
    await checkSignIn(body.user);
    const value = await transaction((db) => signIn(db, body.user, body.password)).catch(async (error) => {
      if (error instanceof HttpError && error.status === 401) await recordSignInFailure(body.user);
      throw error;
    });
    startSession(value);
    return { signedIn: true };
  }
  // Self-serve accounts (server/accounts.ts): no session yet, so these come before authentication.
  if (method === 'POST' && ['/api/signup', '/api/signup/verify', '/api/password/forgot', '/api/password/reset'].includes(path)) {
    if (!selfServe()) reject(404, 'route_not_found');
    if (path === '/api/signup') return requestSignup(body, ip, origin);
    if (path === '/api/password/forgot') return forgotPassword(body, ip, origin);
    if (path === '/api/signup/verify') {
      const { session: value, tenant } = await verifySignup(body, correlation);
      startSession(value);
      return { tenant };
    }
    startSession((await resetPassword(body, correlation)).session);
    return { reset: true };
  }

  // A requested demo (DEMO_SITE_MODE=demo): no session yet. The answer comes after the copy is made and the
  // logins are emailed, so a failure is reported to the person who asked.
  if (method === 'POST' && path === '/api/demo-requests') return requestDemo(body, ip, origin);

  if (assistantPath && method === 'POST') {
    // The assistant holds no transaction while Claude works: each tool call opens its own, as the caller.
    const actor = await transaction((db) => authenticate(db, session));
    // With Accept: application/x-ndjson the answer streams as it is worked out: steps, reasoning, answer text,
    // then a final `done` event. The response starts with the first event, so a request that fails its checks
    // still gets an ordinary JSON error. Without that header the reply is one JSON object, as before.
    const streaming = /application\/x-ndjson/.test(req.headers.accept ?? '');
    const line = (event: ActivityEvent | Record<string, unknown>) => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      res.write(JSON.stringify(event) + '\n');
    };
    try {
      const result = await ask(uuid(assistantPath[1]), actor, body, correlation, createActivity(streaming ? line : undefined));
      if (!streaming) return result;
      line({ type: 'done', ...result });
      res.end();
      return null;
    } catch (error) {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      if (!res.headersSent) throw error;
      // Part of the answer was already sent: finish the stream with the error instead of a status code.
      if (!(error instanceof HttpError)) console.error('request_failed', correlation, (error as { code?: string }).code ?? 'internal');
      line({ type: 'error', code: error instanceof HttpError ? error.code : 'internal_error', correlation });
      res.end();
      return null;
    }
  }

  // Enrichment previews may call an external provider, so they run outside the request transaction too.
  const previewPath = /^\/api\/tenants\/([^/]+)\/enrichment\/runs$/.exec(path);
  if (previewPath && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    return previewEnrichment(uuid(previewPath[1]), actor, body, correlation).catch(async (error) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      throw error;
    });
  }

  const testPath = /^\/api\/tenants\/([^/]+)\/integrations\/([a-z0-9-]+)\/test$/.exec(path);
  if (testPath && method === 'POST') {
    // A connection test calls the provider, so like the assistant it holds no transaction while it waits.
    const actor = await transaction((db) => authenticate(db, session));
    const tenant = uuid(testPath[1]);
    const config = await transaction((db) => savedConfig(db, tenant, actor, testPath[2], correlation)).catch(async (error) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      throw error;
    });
    try {
      return { ok: await probe(config), problem: null };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      return { ok: false, problem: error.kind };
    }
  }

  // The models a saved Ollama server offers, for an admin adding them in Settings, Integrations. Like the test, it calls
  // the server outside any transaction. Nothing is saved: the admin picks which ones to keep.
  const modelsPath = /^\/api\/tenants\/([^/]+)\/integrations\/([a-z0-9-]+)\/models$/.exec(path);
  if (modelsPath && method === 'GET') {
    const actor = await transaction((db) => authenticate(db, session));
    const tenant = uuid(modelsPath[1]);
    if (modelsPath[2] !== AGENT_CHAT_PROVIDER) reject(404, 'integration_not_found');
    const config = await transaction((db) => savedConfig(db, tenant, actor, modelsPath[2], correlation, 'integration.list_models')).catch(async (error) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      throw error;
    });
    try {
      return { models: await listModels(config), problem: null };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      return { models: [], problem: error.kind };
    }
  }

  const providerTest = /^\/api\/platform\/model-providers\/([a-z0-9-]{1,40})\/test$/.exec(path);
  if (providerTest && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    const config = await transaction((db) => draftConfig(db, actor, providerTest[1], body, correlation));
    try {
      return { ok: await probe(config), problem: null };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      return { ok: false, problem: error.kind };
    }
  }

  const webTest = /^\/api\/tenants\/([^/]+)\/(?:campaigns\/([^/]+)\/test-call|ai-agents\/([^/]+)\/voice\/test)$/.exec(path);
  if (webTest && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    const [, id, campaign, agent] = webTest;
    return browserTest(uuid(id), actor, campaign ? { campaign: uuid(campaign) } : { agent: uuid(agent) }, body, correlation, req.headers.origin ?? origin);
  }

  // A phone test rings a real phone and waits for an answer, and a simulator turn waits for a model, so neither holds
  // a transaction while it waits.
  const voiceCall = /^\/api\/tenants\/([^/]+)\/(?:campaigns\/([^/]+)\/phone-test|ai-agents\/([^/]+)\/voice\/simulate)$/.exec(path);
  if (voiceCall && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    const [, id, campaign, agent] = voiceCall;
    // On the Vapi backend the phone test goes through Vapi (server/vapi.ts), otherwise through LiveKit.
    const auditDenied = async (error: unknown) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
    };
    if (campaign) return phoneTest(uuid(id), actor, uuid(campaign), body, correlation).catch(async (error) => {
      await auditDenied(error);
      throw error;
    });

    const streaming = /application\/x-ndjson/.test(req.headers.accept ?? '');
    if (!streaming) return simulateAgent(uuid(id), actor, uuid(agent), body).catch(async (error) => {
      await auditDenied(error);
      throw error;
    });
    const line = (event: object) => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      res.write(JSON.stringify(event) + '\n');
    };
    try {
      const result = await simulateAgent(uuid(id), actor, uuid(agent), body, line);
      line({ type: 'done', result });
      res.end();
      return null;
    } catch (error) {
      await auditDenied(error);
      if (!res.headersSent) throw error;
      if (!(error instanceof HttpError)) console.error('request_failed', correlation, (error as { code?: string }).code ?? 'internal');
      line({ type: 'error', code: error instanceof HttpError ? error.code : 'internal_error', status: error instanceof HttpError ? error.status : 500, correlation });
      res.end();
      return null;
    }
  }

  // The Vapi bridge (server/vapi-bridge.ts): setting it up calls Vapi and LiveKit, and isolating a barging manager's
  // microphone calls LiveKit, so neither holds a transaction while it waits.
  const bridgeCall = /^\/api\/tenants\/([^/]+)\/(?:voice\/vapi-bridge|calls\/([^/]+)\/barge-track)$/.exec(path);
  if (bridgeCall && (method === 'POST' || (method === 'DELETE' && !bridgeCall[2]))) {
    const actor = await transaction((db) => authenticate(db, session));
    const [, id, callId] = bridgeCall;
    const run = callId ? bargeTrack(uuid(id), actor, uuid(callId), body, correlation)
      : method === 'POST' ? setupBridge(uuid(id), actor, origin, correlation) : removeBridge(uuid(id), actor, correlation);
    return run.catch(async (error) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      throw error;
    });
  }

  // An assistant's linked Vapi assistant: listing and checking assistants calls Vapi, so no transaction waits on it.
  const agentVapiPath = /^\/api\/tenants\/([^/]+)\/ai-agents\/([^/]+)\/voice\/vapi$/.exec(path);
  if (agentVapiPath && (method === 'GET' || method === 'PUT' || method === 'POST')) {
    const actor = await transaction((db) => authenticate(db, session));
    const [, id, agent] = agentVapiPath;
    // POST creates a new assistant in the workspace's Vapi account for this agent and links it.
    const run = method === 'GET' ? agentVapi(uuid(id), actor, uuid(agent))
      : method === 'PUT' ? saveAgentVapi(uuid(id), actor, uuid(agent), body, correlation) : createAgentVapi(uuid(id), actor, uuid(agent), body, correlation);
    return run.catch(async (error) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      throw error;
    });
  }

  // Telephony connection tests, number syncs and sandbox events call the provider (or the webhook path), so like
  // the assistant they hold no transaction while they wait.
  const telephonyCall = /^\/api\/tenants\/([^/]+)\/telephony\/([a-z0-9-]{1,40})\/(test|sync|event)$/.exec(path);
  if (telephonyCall && method === 'POST') {
    const actor = await transaction((db) => authenticate(db, session));
    const [, id, key, action] = telephonyCall;
    const run = action === 'test' ? testTelephony(uuid(id), actor, key, correlation, origin)
      : action === 'sync' ? syncNumbers(uuid(id), actor, key, correlation, origin)
      : key === 'sandbox' ? sandboxEvent(uuid(id), actor, correlation, origin) : reject(404, 'route_not_found');
    return run.catch(async (error) => {
      if (error instanceof HttpError && [403, 404].includes(error.status)) {
        await transaction((db) => audit(db, actor.id, null, error.code, correlation, null, 'denied'))
          .catch(() => console.error('audit_failed', correlation));
      }
      throw error;
    });
  }

  let actorId: string | undefined;
  const result = await transaction(async (db) => {
    const actor = await authenticate(db, session);
    actorId = actor.id;
    if (method === 'POST' && path === '/api/sign-out') {
      await db.query('DELETE FROM dashboard.sessions WHERE token_hash=$1', [hash(session)]);
      return { signedOut: true };
    }
    if (method === 'GET' && path === '/api/me') {
      const grants = await db.query('SELECT role FROM dashboard.platform_grants WHERE user_id=$1 AND active', [actor.id]);
      // The person behind the sign-in (db/migrations/026_persons.sql): the sidebar greets people by first name.
      const { rows: [person] } = await db.query(`SELECT p.full_name AS "fullName", p.first_name AS "firstName", p.avatar_url AS "avatarUrl"
        FROM dashboard.users u JOIN dashboard.persons p ON p.id = u.person_id WHERE u.id = $1`, [actor.id]);
      return { ...actor, fullName: person?.fullName ?? null, firstName: person?.firstName ?? null, avatarUrl: person?.avatarUrl ?? null, platform: grants.rows.map(({ role }) => role as string) };
    }
    if (method === 'GET' && path === '/api/me/tenants') {
      const { rows } = await db.query(`SELECT t.id,t.display_name AS "displayName",m.role,
        coalesce(t.status='operational' AND s.status='active' AND (s.trial_ends_at IS NULL OR s.trial_ends_at > now()),false) AS available,
        coalesce(s.trial_ends_at <= now(),false) AS "trialEnded"
        FROM dashboard.memberships m JOIN dashboard.tenants t ON t.id=m.tenant_id
        LEFT JOIN dashboard.subscriptions s ON s.tenant_id=t.id
        WHERE m.user_id=$1 AND m.active ORDER BY t.display_name`, [actor.id]);
      return rows;
    }
    if (path === '/api/platform/grants' && (method === 'GET' || method === 'PUT')) {
      return platformGrants(db, actor, method === 'GET' ? null : body, correlation);
    }
    if (method === 'POST' && path === '/api/platform/tenants') return provision(db, actor, body, correlation);
    if (method === 'GET' && path === '/api/platform/tenants') {
      await platform(db, actor.id, 'subscription_admin');
      return (await db.query(`SELECT t.id,t.display_name AS "displayName",s.plan_key AS plan,s.status,
        coalesce(s.revision,0) AS revision FROM dashboard.tenants t
        LEFT JOIN dashboard.subscriptions s ON s.tenant_id=t.id ORDER BY t.display_name`)).rows;
    }
    if (method === 'GET' && path === '/api/platform/model-providers') return listProviders(db, actor);
    if (method === 'GET' && path === '/api/platform/ai-usage') return platformUsage(db, actor);
    const providerPath = /^\/api\/platform\/model-providers\/([a-z0-9-]{1,40})(?:\/(rollback|active))?$/.exec(path);
    if (providerPath) {
      const [, key, action] = providerPath;
      if (method === 'GET' && !action) return providerVersions(db, actor, key);
      if (method === 'PUT' && !action) return saveProvider(db, actor, key, body, correlation);
      if (method === 'POST' && action === 'rollback') return rollbackProvider(db, actor, key, body, correlation);
      if (method === 'PUT' && action === 'active') return setProviderActive(db, actor, key, body, correlation);
    }
    if (method === 'POST' && path === '/api/invitations/accept') return accept(db, actor, body, correlation);

    const platformPath = /^\/api\/platform\/tenants\/([^/]+)\/(subscription|bootstrap-invitations)(?:\/([^/]+))?$/.exec(path);
    if (platformPath) {
      const [, id, action, child] = platformPath;
      if (method === 'PUT' && action === 'subscription' && !child) return subscribe(db, actor, uuid(id), body, correlation);
      if (method === 'POST' && action === 'bootstrap-invitations' && !child) return invite(db, actor, uuid(id), body, true, correlation);
      if (method === 'DELETE' && action === 'bootstrap-invitations' && child) return cancelBootstrap(db, actor, uuid(id), uuid(child), correlation);
    }

    const enrichment = /^\/api\/tenants\/([^/]+)\/enrichment\/(sources|runs)(?:\/([^/]+))?(?:\/(apply))?$/.exec(path);
    if (enrichment) {
      const [, id, kind, child, suffix] = enrichment;
      const tenant = uuid(id);
      if (kind === 'sources' && method === 'GET' && !child && !suffix) return enrichmentSources(db, tenant, actor);
      if (kind === 'sources' && method === 'PUT' && child && !suffix) return configureSource(db, tenant, actor, child, body, correlation);
      if (kind === 'runs' && method === 'POST' && child && suffix) return applyEnrichment(db, tenant, actor, uuid(child), body, correlation);
    }

    const avatarPath = /^\/api\/tenants\/([^/]+)\/ai-agents\/([^/]+)\/avatar$/.exec(path);
    if (avatarPath) {
      if (method === 'GET') return serveAvatar(db, res, uuid(avatarPath[1]), actor, uuid(avatarPath[2]));
      if (method === 'DELETE') return removeAvatar(db, uuid(avatarPath[1]), actor, uuid(avatarPath[2]), correlation);
    }
    const photoPath = /^\/api\/tenants\/([^/]+)\/(companies|contacts)\/([^/]+)\/photo$/.exec(path);
    if (photoPath) {
      const kind = photoPath[2] as 'companies' | 'contacts';
      if (method === 'GET') return servePhoto(db, res, uuid(photoPath[1]), actor, kind, uuid(photoPath[3]));
      if (method === 'DELETE') return removePhoto(db, uuid(photoPath[1]), actor, kind, uuid(photoPath[3]), correlation);
    }
    const documentPath = /^\/api\/tenants\/([^/]+)\/campaigns\/([^/]+)\/documents\/([^/]+)$/.exec(path);
    if (documentPath) {
      const [, id, campaign, document] = documentPath;
      if (method === 'GET') return downloadDocument(db, res, uuid(id), actor, uuid(campaign), uuid(document));
      if (method === 'DELETE') return removeDocument(db, uuid(id), actor, uuid(campaign), uuid(document), correlation);
    }
    const filePath = /^\/api\/tenants\/([^/]+)\/assistant\/files\/([^/]+)$/.exec(path);
    if (filePath) {
      const [, id, file] = filePath;
      if (method === 'GET') return serveFile(db, res, uuid(id), actor, uuid(file));
      if (method === 'DELETE') return deleteFile(db, uuid(id), actor, uuid(file));
    }

    const chatPath = /^\/api\/tenants\/([^/]+)\/assistant\/chats(?:\/([^/]+))?$/.exec(path);
    if (chatPath) {
      const [, id, chat] = chatPath;
      if (method === 'GET' && !chat) return listChats(db, uuid(id), actor);
      if (method === 'GET' && chat) return readChat(db, uuid(id), actor, uuid(chat));
      if (method === 'DELETE' && chat) return deleteChat(db, uuid(id), actor, uuid(chat));
    }

    const dialerPath = /^\/api\/tenants\/([^/]+)\/dialer(?:\/(calls|admin|settings|accounts)(?:\/([^/]+))?(?:\/(hangup|credit))?)?$/.exec(path);
    if (dialerPath) {
      const [, id, part, child, action] = dialerPath;
      const tenant = uuid(id);
      if (method === 'GET' && !part) return dialer(db, tenant, actor);
      if (method === 'POST' && part === 'calls' && !child) return startCall(db, tenant, actor, body, correlation);
      if (method === 'POST' && part === 'calls' && child && action === 'hangup') return hangUp(db, tenant, actor, uuid(child), correlation);
      if (method === 'GET' && part === 'admin' && !child) return dialerAdmin(db, tenant, actor);
      if (method === 'PUT' && part === 'settings' && !child) return saveDialerSettings(db, tenant, actor, body, correlation);
      if (method === 'PUT' && part === 'accounts' && child && !action) return saveDialerAccount(db, tenant, actor, uuid(child), body, correlation);
      if (method === 'POST' && part === 'accounts' && child && action === 'credit') return addCredit(db, tenant, actor, uuid(child), body, correlation);
    }

    const telephonyPath = /^\/api\/tenants\/([^/]+)\/telephony(?:\/([a-z0-9-]{1,40}))?(?:\/([^/]+))?$/.exec(path);
    if (telephonyPath) {
      const [, id, key, child] = telephonyPath;
      const tenant = uuid(id);
      if (method === 'GET' && !key) return telephony(db, tenant, actor, origin);
      if (method === 'PUT' && key === 'numbers' && child) return assignNumber(db, tenant, actor, uuid(child), body, correlation, origin);
      if (method === 'PUT' && key && !child) return saveTelephony(db, tenant, actor, key, body, correlation, origin);
      if (method === 'DELETE' && key && !child) return removeTelephony(db, tenant, actor, key, correlation, origin);
    }

    const voicePath = /^\/api\/tenants\/([^/]+)\/voice\/(settings|gatekeeper|worker-secret|vapi)$/.exec(path);
    if (voicePath) {
      const tenant = uuid(voicePath[1]);
      if (voicePath[2] === 'vapi' && method === 'GET') return vapiStatus(db, tenant, actor);
      if (voicePath[2] === 'vapi' && method === 'PUT') return saveVapiNumber(db, tenant, actor, body, correlation);
      if (voicePath[2] === 'settings' && method === 'GET') return voiceSettings(db, tenant, actor);
      if (voicePath[2] === 'settings' && method === 'PUT') return saveVoiceSettings(db, tenant, actor, body, correlation);
      if (voicePath[2] === 'gatekeeper' && method === 'POST') return createGatekeeper(db, tenant, actor, correlation);
      if (voicePath[2] === 'worker-secret' && method === 'POST') return rotateWorkerSecret(db, tenant, actor, correlation);
      if (voicePath[2] === 'worker-secret' && method === 'DELETE') return revokeWorkerSecret(db, tenant, actor, correlation);
    }
    const agentVoicePath = /^\/api\/tenants\/([^/]+)\/ai-agents\/([^/]+)\/voice$/.exec(path);
    if (agentVoicePath) {
      const [, id, agent] = agentVoicePath;
      if (method === 'GET') return agentVoice(db, uuid(id), actor, uuid(agent));
      if (method === 'PUT') return saveAgentVoice(db, uuid(id), actor, uuid(agent), body, correlation);
    }

    const clipPath = /^\/api\/tenants\/([^/]+)\/quality\/clips\/([^/]+)$/.exec(path);
    if (clipPath && method === 'GET') return serveClip(db, res, uuid(clipPath[1]), actor, uuid(clipPath[2]));
    const evidencePath = /^\/api\/tenants\/([^/]+)\/quality\/([^/]+)\/evidence$/.exec(path);
    if (evidencePath && method === 'GET') return qualityEvidence(db, uuid(evidencePath[1]), actor, uuid(evidencePath[2]));

    // Finance (server/finance.ts): agent points for a period (2026-11-01~2026-11-30), incentive quotes and point rules.
    const financePath = /^\/api\/tenants\/([^/]+)\/finance\/(points|quotes|rules)(?:\/([^/]+))?$/.exec(path);
    if (financePath) {
      const [, id, page, child] = financePath;
      const tenant = uuid(id);
      if (page === 'points' && method === 'GET') return points(db, tenant, actor, child ? periodSegment(child) : defaultPeriod());
      if (page === 'quotes' && method === 'GET') return child ? quoteDetail(db, tenant, actor, child) : quotes(db, tenant, actor);
      if (page === 'quotes' && method === 'POST' && !child) return createQuotes(db, tenant, actor, body, correlation);
      if (page === 'quotes' && method === 'PATCH' && child) return updateQuote(db, tenant, actor, uuid(child), body, correlation);
      if (page === 'quotes' && method === 'DELETE' && child) return deleteQuote(db, tenant, actor, uuid(child), correlation);
      if (page === 'rules' && method === 'GET' && !child) return financeRules(db, tenant, actor);
      if (page === 'rules' && method === 'PUT' && !child) return saveRules(db, tenant, actor, body, correlation);
    }

    // Approvals (server/approvals.ts, docs/27-approvals.md): the inbox (approvals, approvals/:id, its decide and cancel),
    // the sidebar count (approvals/summary), a record's lock (approvals/lock?kind=&id=), and the workspace's setup
    // (approval-settings, approval-groups, approval-flows, which are the approval profiles, and approval-rules).
    const approvalPath = /^\/api\/tenants\/([^/]+)\/(approvals|approval-settings|approval-groups|approval-flows|approval-rules)(?:\/([^/]+))?(?:\/(decide|cancel))?$/.exec(path);
    if (approvalPath) {
      const [, id, page, child, verb] = approvalPath;
      const tenant = uuid(id);
      const query = new URL(req.url ?? '/', origin).searchParams;
      if (page === 'approvals' && !verb) {
        if (method === 'GET' && !child) return approvals(db, tenant, actor, query);
        if (method === 'GET' && child === 'summary') return approvalSummary(db, tenant, actor);
        if (method === 'GET' && child === 'lock') return lockState(db, tenant, actor, query);
        if (method === 'GET' && child) return approvalDetail(db, tenant, actor, uuid(child));
      }
      if (page === 'approvals' && child && method === 'POST' && verb === 'decide') return decideApproval(db, tenant, actor, uuid(child), body, correlation);
      if (page === 'approvals' && child && method === 'POST' && verb === 'cancel') return cancelApproval(db, tenant, actor, uuid(child), correlation);
      if (page === 'approval-settings' && method === 'GET' && !child && !verb) return approvalSettings(db, tenant, actor);
      if (!verb) {
        const save = { 'approval-groups': saveGroup, 'approval-flows': saveFlow, 'approval-rules': saveRule }[page];
        const remove = { 'approval-groups': deleteGroup, 'approval-flows': deleteFlow, 'approval-rules': deleteRule }[page];
        if (page === 'approval-flows' && method === 'GET' && child) return approvalProfile(db, tenant, actor, uuid(child));
        if (save && method === 'POST' && !child) return save(db, tenant, actor, null, body, correlation);
        if (save && method === 'PATCH' && child) return save(db, tenant, actor, uuid(child), body, correlation);
        if (remove && method === 'DELETE' && child) return remove(db, tenant, actor, uuid(child), correlation);
      }
    }

    // Customer ratings (server/ratings.ts): POST /ratings, GET /ratings/call/:id or /ratings/conversation/:id.
    const ratingPath = /^\/api\/tenants\/([^/]+)\/ratings(?:\/(call|conversation)\/([^/]+))?$/.exec(path);
    if (ratingPath) {
      const [, id, kind, target] = ratingPath;
      if (method === 'POST' && !kind) return rateCustomer(db, uuid(id), actor, body, correlation);
      if (method === 'GET' && kind) return ratingFor(db, uuid(id), actor, kind, uuid(target));
    }

    // Attendance and pay periods (server/attendance.ts): the time clock, DTR and its corrections, overtime and leave
    // requests (decided in the approvals inbox), HR rules, pay rates and pay periods (2026-12-01~2026-12-15).
    const attendancePath = /^\/api\/tenants\/([^/]+)\/(time-clock|attendance|dtr|dtr-corrections|overtime|leave|hr-rules|pay-rates|pay-periods)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path);
    if (attendancePath) {
      const [, id, module, child, suffix] = attendancePath;
      const handled = await attendanceRoute(db, uuid(id), actor, method!, module!, child, suffix, body, correlation);
      if (handled !== undefined) return handled;
    }

    // The organisation chart (server/org.ts): layout, levels, units with their heads, placements and confirmation.
    const orgPath = /^\/api\/tenants\/([^/]+)\/org(?:\/(layout|levels|units|placements|confirm))?(?:\/([^/]+))?$/.exec(path);
    if (orgPath) {
      const [, id, part, child] = orgPath;
      const handled = await orgRoute(db, uuid(id), actor, method!, part, child, body, correlation);
      if (handled !== undefined) return handled;
    }

    // Schedule templates, their assignments and day overrides (server/schedules.ts).
    const schedulePath = /^\/api\/tenants\/([^/]+)\/(schedule-templates|schedule-assignments|schedule-overrides)(?:\/([^/]+))?$/.exec(path);
    if (schedulePath) {
      const [, id, module, child] = schedulePath;
      const handled = await scheduleRoute(db, uuid(id), actor, method!, module!, child, body, correlation);
      if (handled !== undefined) return handled;
    }

    const workspace = /^\/api\/tenants\/([^/]+)\/([^/]+)(?:\/([^/]+))?(?:\/(download|barge|barge-audio|leads|team|contacts|notes|history|setup|test-call|voice-agent|typing|duplicate|archive|matches))?$/.exec(path);
    if (workspace) {
      const [, id, module, child, suffix] = workspace;
      const tenant = uuid(id);
      if (method === 'GET' && module === 'context' && !child) return context(db, tenant, actor.id);
      if (method === 'GET' && module === 'realtime' && !child) return realtimeAccess(db, tenant, actor);
      if (method === 'GET' && module === 'notifications' && !child) return notifications(db, tenant, actor);
      if (method === 'POST' && module === 'notifications' && child === 'read') return markRead(db, tenant, actor, body);
      if (module === 'messages' && !suffix) {
        if (method === 'GET' && !child) return inbox(db, tenant, actor);
        if (method === 'GET' && child) return thread(db, tenant, actor, slug(child));
        if (method === 'POST' && child) return send(db, tenant, actor, slug(child), body);
      }
      if (module === 'messages' && child && suffix === 'typing' && method === 'POST') return typing(db, tenant, actor, slug(child), body);
      // Demo only: one open Call dashboard per workspace calls this to keep the simulator moving (see web/realtime.ts).
      if (method === 'GET' && module === 'pulse' && !child) return { ok: !!(await context(db, tenant, actor.id, 'calls')) };
      if (method === 'GET' && module === 'assistant' && !child) return assistantStatus(db, tenant, actor);
      if (method === 'GET' && !child && module === 'overview') return overview(db, tenant, actor);
      if (method === 'GET' && !child && module === 'analytics') return analytics(db, tenant, actor, new URL(req.url ?? '/', origin).searchParams);
      if (module === 'conversations' && !suffix) {
        if (method === 'GET') return child ? conversationDetail(db, tenant, actor, uuid(child)) : conversations(db, tenant, actor);
        if (method === 'PATCH' && child) return updateConversation(db, tenant, actor, uuid(child), body, correlation);
      }
      if (module === 'exports') {
        if (method === 'GET' && !child) return exportsFor(db, tenant, actor);
        if (method === 'POST' && !child) return queueExport(db, tenant, actor, body.requestKey, correlation);
        if (method === 'GET' && child && suffix === 'download') return download(db, tenant, actor, uuid(child), correlation);
      }
      if (module === 'calls' && child && suffix === 'barge' && method === 'GET') return bargeView(db, tenant, actor, uuid(child));
      if (module === 'calls' && child && suffix === 'barge-audio' && method === 'POST') return bargeAudio(db, tenant, actor, uuid(child), correlation);
      if (module === 'calls' && child && suffix === 'barge' && (method === 'POST' || method === 'DELETE')) {
        return barge(db, tenant, actor, uuid(child), method === 'POST', correlation);
      }
      if (module === 'calls' && !suffix) {
        if (method === 'GET' && !child) return calls(db, tenant, actor);
        if (method === 'GET' && child) return callDetail(db, tenant, actor, uuid(child));
        if (method === 'PUT' && child === 'state') return setState(db, tenant, actor, body, correlation);
      }
      if (module === 'contacts' && !suffix) {
        if (method === 'GET' && !child) return contacts(db, tenant, actor);
        if (method === 'GET' && child) return contactProfile(db, tenant, actor, slug(child));
        if (method === 'POST' && !child) return createContact(db, tenant, actor, body, correlation);
        if (method === 'PATCH' && child) return updateContact(db, tenant, actor, uuid(child), body, correlation);
      }
      if (module === 'contacts' && child && suffix === 'notes' && method === 'POST') return addContactNote(db, tenant, actor, uuid(child), body, correlation);
      if (module === 'contacts' && child && suffix === 'history' && method === 'GET') return contactHistory(db, tenant, actor, uuid(child));
      if (module === 'industries' && !child && !suffix && method === 'POST') return createIndustry(db, tenant, actor, body, correlation);
      if (module === 'companies' && !suffix) {
        if (method === 'GET' && !child) return companies(db, tenant, actor, new URL(req.url ?? '/', origin).searchParams.get('fit'));
        if (method === 'GET' && child) return companyProfile(db, tenant, actor, slug(child));
        if (method === 'POST' && !child) return createCompany(db, tenant, actor, body, correlation);
        if (method === 'PATCH' && child) return updateCompany(db, tenant, actor, uuid(child), body, correlation);
      }
      if (module === 'companies' && child && suffix === 'history' && method === 'GET') return companyHistory(db, tenant, actor, uuid(child));
      if (module === 'companies' && child && suffix === 'contacts' && method === 'POST') return linkContact(db, tenant, actor, uuid(child), body, correlation);
      if (module === 'companies' && child && suffix === 'contacts' && method === 'DELETE') return unlinkContact(db, tenant, actor, uuid(child), body, correlation);
      if (module === 'icp-profiles' && !suffix) {
        if (method === 'GET' && !child) return icpProfiles(db, tenant, actor);
        if (method === 'POST' && !child) return createIcpProfile(db, tenant, actor, body, correlation);
        if (method === 'PUT' && child) return updateIcpProfile(db, tenant, actor, uuid(child), body, correlation);
        if (method === 'DELETE' && child) return deleteIcpProfile(db, tenant, actor, uuid(child), correlation);
      }
      if (module === 'prospecting') {
        if (method === 'GET' && !child && !suffix) return prospecting(db, tenant, actor);
        if (method === 'GET' && child && !suffix) return listDetail(db, tenant, actor, uuid(child));
        if (method === 'POST' && !child && !suffix) return createList(db, tenant, actor, body, correlation);
        if (method === 'POST' && child && suffix === 'leads') return generateLeads(db, tenant, actor, uuid(child), correlation);
      }
      if (module === 'leads' && !suffix) {
        if (method === 'GET' && !child) return leads(db, tenant, actor);
        if (method === 'GET' && child) return leadProfile(db, tenant, actor, slug(child));
        if (method === 'POST' && !child) return createLead(db, tenant, actor, body, correlation);
        if (method === 'PATCH' && child) return updateLead(db, tenant, actor, uuid(child), body, correlation);
      }
      if (module === 'campaigns' && child && suffix === 'team' && method === 'PUT') return assignCampaign(db, tenant, actor, uuid(child), body, correlation);
      if (module === 'campaigns' && child && suffix === 'setup' && method === 'PUT') return saveCampaignSetup(db, tenant, actor, uuid(child), body, correlation);
      if (module === 'campaigns' && child && suffix === 'voice-agent' && method === 'PUT') return setCampaignVoiceAgent(db, tenant, actor, uuid(child), body, correlation);
      if (module === 'campaigns' && child && suffix === 'contacts' && method === 'POST') return addCampaignContacts(db, tenant, actor, uuid(child), body, correlation);
      if (module === 'campaigns' && child && suffix === 'matches' && method === 'GET') return campaignMatches(db, tenant, actor, uuid(child));
      if (module === 'campaigns' && child && suffix === 'duplicate' && method === 'POST') return duplicateCampaign(db, tenant, actor, uuid(child), correlation);
      if (module === 'campaigns' && child && suffix === 'archive' && method === 'POST') return archiveCampaign(db, tenant, actor, uuid(child), correlation);
      if (module === 'teams' && method === 'POST' && !child) return createTeam(db, tenant, actor, body, correlation);
      if (module === 'campaigns' && !suffix) {
        if (method === 'GET' && child) return campaignDetail(db, tenant, actor, slug(child));
        if (method === 'GET' && !child) return campaigns(db, tenant, actor, new URL(req.url ?? '/', origin).searchParams.get('direction'));
        if (method === 'POST' && !child) return createCampaign(db, tenant, actor, body, correlation);
        if (method === 'PATCH' && child) return updateCampaign(db, tenant, actor, uuid(child), body, correlation);
      }
      if (module === 'call-records' && method === 'GET' && !suffix) {
        const query = new URL(req.url ?? '/', origin).searchParams;
        if (!child) return callRecords(db, tenant, actor, query);
        if (child === 'export') return exportCallRecords(db, res, tenant, actor, query, correlation);
      }
      if (module === 'quality' && !child) {
        if (method === 'GET') return quality(db, tenant, actor);
        if (method === 'POST') return evaluate(db, tenant, actor, body, correlation);
      }
      if (module === 'performance' && method === 'GET' && !suffix) return child ? agentDetail(db, tenant, actor, uuid(child)) : performance(db, tenant, actor);
      // The unified AI and platform log: Settings, System Logs, and one trace's runs (server/traces.ts).
      if (module === 'logs' && method === 'GET' && !suffix) {
        return child ? traceDetail(db, tenant, actor, uuid(child)) : systemLogs(db, tenant, actor, new URL(req.url ?? '/', origin).searchParams);
      }
      if (module === 'ai-agents' && !suffix) {
        if (method === 'GET' && !child) return listAgents(db, tenant, actor, dataTools);
        if (method === 'GET' && child) return agentProfile(db, tenant, actor, slug(child), dataTools);
        if (method === 'POST' && !child) return createAgent(db, tenant, actor, body, dataTools, correlation);
        if (method === 'PUT' && child === 'settings') return saveAiSettings(db, tenant, actor, body, correlation);
        if (method === 'PATCH' && child) return updateAgent(db, tenant, actor, uuid(child), body, dataTools, correlation);
        if (method === 'DELETE' && child) return deleteAgent(db, tenant, actor, uuid(child), correlation);
      }
      if (module === 'integrations' && !suffix) {
        if (method === 'GET' && !child) return integrations(db, tenant, actor);
        if (method === 'PUT' && child === 'assistant') return chooseAssistant(db, tenant, actor, body, correlation);
        if (method === 'PUT' && child) return saveIntegration(db, tenant, actor, child, body, correlation);
        if (method === 'DELETE' && child) return removeIntegration(db, tenant, actor, child, correlation);
      }
      if (module === 'settings' && method === 'PATCH' && !child) return updateSettings(db, actor, tenant, body, correlation);
      if (module === 'members' && !suffix) {
        if (method === 'GET' && !child) {
          // Admins manage the roster; managers read it to assign conversations.
          const workspace = await context(db, tenant, actor.id);
          if (!workspace.permissions.includes('members') && !workspace.permissions.includes('assign')) reject(403, 'forbidden');
          // subject is the sign-in name (the Members page shows it as such); name is what people are called.
          return (await db.query(`SELECT m.user_id AS id,u.subject,${displayName()} AS name,m.slug,m.role,m.active FROM dashboard.memberships m
            JOIN dashboard.users u ON u.id=m.user_id WHERE m.tenant_id=$1 ORDER BY 3`, [tenant])).rows;
        }
        if (method === 'GET' && child) return memberProfile(db, tenant, actor, slug(child));
        if (method === 'PATCH' && child) return membership(db, actor, tenant, uuid(child), body, correlation);
      }
      // HR basics (server/hr.ts): directory, team signing and shift schedules.
      if (module.startsWith('hr-') && !suffix) {
        const handled = await hrRoute(db, tenant, actor, method!, module, child, body, correlation);
        if (handled !== undefined) return handled;
      }
      if (module === 'invitations' && method === 'POST' && !child) return invite(db, actor, tenant, body, false, correlation);
    }
    return reject(404, 'route_not_found');
  }).catch(async (error) => {
    if (actorId && error instanceof HttpError && [403,404].includes(error.status) && error.code !== 'route_not_found') {
      await transaction((db) => audit(db, actorId!, null, error.code, correlation, null, 'denied'))
        .catch(() => console.error('audit_failed', correlation));
    }
    throw error;
  });
  if (write) announce(path, method!);
  if (path === '/api/sign-out') res.setHeader('Set-Cookie', `cc_session=; ${cookieAttributes}; Max-Age=0`);
  if (typeof result === 'string') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    // Pay-period timesheets name their period; the key was validated as two dates before any CSV was made.
    const period = /\/pay-periods\/(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})\/export$/.exec(path);
    res.setHeader('Content-Disposition', `attachment; filename="${period ? `timesheets-${period[1]}-to-${period[2]}` : 'contact-center-report'}.csv"`);
    res.end(result);
    return;
  }
  return result;
}

// After a write commits: tell the browsers that show what changed (server/realtime.ts), and start queued work.
function announce(path: string, method: string) {
  // A dialer call starting or ending changes the Call dashboard.
  const dialed = /^\/api\/tenants\/([0-9a-f-]{36})\/dialer\/calls(?:\/[0-9a-f-]{36}\/hangup)?$/.exec(path);
  if (dialed && realtimeEnabled) background(transaction((db) => publishFloor(db, dialed[1]!)));
  const match = /^\/api\/(?:platform\/)?tenants\/([0-9a-f-]{36})\/([a-z-]+)(?:\/([^/]+))?(?:\/([a-z]+))?$/.exec(path);
  if (!match) return;
  const [, tenant, module, child, suffix] = match;
  // A report is generated right away instead of waiting for the next request (on Vercel) or worker pass (locally).
  if (module === 'exports' && method === 'POST' && !child) background(processExports());
  if (!realtimeEnabled) return;
  if (module === 'campaigns' || module === 'teams' || module === 'hr-teams') emit(channels.all(tenant), 'campaigns');
  if (module === 'conversations') emit(channels.all(tenant), 'conversations');
  // A decision, a cancel or a setup change moves requests between inboxes and changes record locks.
  if (module === 'approvals' || module.startsWith('approval-')) emit(channels.all(tenant), 'approvals');
  if (module === 'calls' && (child === 'state' || suffix === 'barge')) background(transaction((db) => publishFloor(db, tenant)));
  // Membership, plan and settings changes make every open browser re-read what it may see.
  if (['members', 'settings', 'subscription', 'invitations'].includes(module)) emit(channels.all(tenant), 'context');
  if (module === 'members' && child) background(revokeTokens(child));
}

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
};

// The browser test call connects to LiveKit (signalling over WebSocket, then WebRTC). LiveKit Cloud is allowed by
// default; a self-hosted LiveKit server's origin can be added with LIVEKIT_CSP_ORIGINS (space-separated).
const liveKitOrigins = ['wss://*.livekit.cloud', 'https://*.livekit.cloud',
  ...(process.env.LIVEKIT_CSP_ORIGINS ?? '').split(/\s+/).filter((item) => /^(?:https|wss):\/\/[\w.*-]+(?::\d+)?$/.test(item))].join(' ');

const staticTypes: Record<string, string> = {
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8', mp3: 'audio/mpeg', png: 'image/png'
};

let verified: Promise<void> | undefined;
let lastExports = 0;
let lastSimulation = 0;
let lastDemoCleanup = 0;
let running: Promise<void> | undefined;

// Serverless functions cannot keep timers alive between requests, so on Vercel the export worker and the
// demo simulator run at most once per interval, alongside API requests. They never delay the response: the
// work is handed to Vercel's waitUntil, which keeps the function alive until it finishes. With a database in
// another region, one simulator pass can take several seconds. With live updates on, browsers stop polling, so
// one open Call dashboard per workspace sends a light pulse request to keep the demo moving (web/realtime.ts).

async function catchUp() {
  const now = Date.now();
  const exportsDue = now - lastExports >= 1000;
  const simulationDue = process.env.DEMO_SIMULATION === '1' && now - lastSimulation >= 4000;
  const demosDue = demoSite() && now - lastDemoCleanup >= 60_000;
  if (!exportsDue && !simulationDue && !demosDue) return;
  if (exportsDue) lastExports = now;
  if (simulationDue) lastSimulation = now;
  if (demosDue) lastDemoCleanup = now;
  running ??= (async () => {
    if (exportsDue) await processExports().catch((error) => console.error('export_worker_failed', error?.code ?? 'internal'));
    if (demosDue) await endExpiredDemos().catch((error) => console.error('demo_cleanup_failed', error?.code ?? 'internal'));
    if (simulationDue) await simulateCalls().catch((error) => console.error('call_simulator_failed', error?.code ?? 'internal'));
  })().finally(() => { running = undefined; });
  await running;
}

// A short, non-sensitive label for why the runtime database check failed, for /api/health and the logs.
function databaseProblem(error: unknown) {
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL && serverless) return 'not_configured';
  const code = (error as { code?: string }).code ?? '';
  if (['28P01', '28000'].includes(code)) return 'login_failed';
  if (code === '3D000') return 'database_not_found';
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNRESET'].includes(code)) return 'unreachable';
  if ((error as Error).message?.startsWith('Connect with a restricted')) return 'not_migrated_or_not_runtime_login';
  return 'unavailable';
}

export async function handle(req: IncomingMessage, res: ServerResponse) {
  const correlation = randomUUID();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' ${vapiScriptSrc}; worker-src 'self' blob:; style-src ${styleSrc}; media-src 'self' blob:; connect-src 'self' https://*.ably.net wss://*.ably.net https://*.ably-realtime.com wss://*.ably-realtime.com ${liveKitOrigins} ${vapiConnectSrc}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
  try {
    const path = new URL(req.url ?? '/', origin).pathname;
    if (path === '/api/demo-password' && req.method === 'GET') {
      // Public hosted demo only: lets the sign-in picker fill the shared synthetic password.
      const password = demoPassword();
      if (!password) reject(404, 'route_not_found');
      json(res, 200, { password });
      return;
    }
    if (path === '/api/config' && req.method === 'GET') {
      // Public: tells the sign-up and sign-in pages whether self-serve accounts are open on this server, and
      // whether this is the public demo site, where visitors request their own demo (server/demo.ts).
      json(res, 200, { selfServe: selfServe(), demoSite: demoSite() });
      return;
    }
    if (path === '/api/health' && req.method === 'GET') {
      // Unauthenticated deployment check: reports only whether the database is usable, never its details.
      const database = await (verified ??= verifyRuntime()).then(() => 'ok', (error) => { verified = undefined; return databaseProblem(error); });
      json(res, database === 'ok' ? 200 : 503, { database });
      return;
    }
    const hook = /^\/api\/webhooks\/telephony\/([\w-]{43})$/.exec(path);
    if (hook) {
      // Provider webhooks: no session or origin check. The token picks the workspace and the provider's own
      // signature, checked with that workspace's credentials, decides whether the event is accepted.
      if (req.method !== 'POST') reject(405, 'method_not_allowed');
      await (verified ??= verifyRuntime()).catch((error) => { verified = undefined; reject(503, `database_${databaseProblem(error)}`); });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 65_536) { req.resume(); reject(413, 'request_too_large'); }
        chunks.push(chunk);
      }
      const headers = Object.fromEntries(Object.entries(req.headers).map(([name, value]) => [name, Array.isArray(value) ? value[0] : value]));
      const search = new URL(req.url ?? '/', origin).search;
      const reply = await receiveWebhook(hook[1]!, origin + path + search, headers, Buffer.concat(chunks));
      res.writeHead(reply.status, { 'Content-Type': reply.contentType });
      res.end(reply.body);
      return;
    }
    if (path.startsWith('/api/')) {
      await (verified ??= verifyRuntime()).catch((error) => {
        verified = undefined;
        const problem = databaseProblem(error);
        console.error('database_unavailable', problem, (error as { code?: string }).code ?? '');
        reject(503, `database_${problem}`);
      });
      // The voice agent worker (agent/) is not a browser: it authenticates with its own secret, not a session cookie.
      if (path.startsWith('/api/voice/worker/')) {
        json(res, 200, await workerRequest(req, path, () => input(req, 32_768)));
        return;
      }
      if (serverless) background(catchUp());
      const value = await api(req, res, path, correlation);
      // A write held for approval (server/approvals.ts) was accepted but not applied.
      if (!res.writableEnded) json(res, value instanceof Held ? 202 : 200, value);
      return;
    }
    if (req.method !== 'GET') reject(404, 'route_not_found');
    const asset = /^\/assets\/[\w.-]+\.(css|js|mp3|png)$/.exec(path);
    const route = path === '/' || /^\/(?:login|signup|verify|forgot-password|reset-password)$/.test(path) || /^\/platform(?:\/(?:workspaces|subscriptions|grants|models|usage))?$/.test(path) || /^\/workspaces\/[0-9a-f-]{36}(?:\/[a-z]+(?:-[a-z]+)*(?:\/[a-z0-9-]{1,100})?)?$/i.test(path);
    if (!asset && !route) reject(404, 'route_not_found');
    const data = await readFile(resolve('dist', asset ? path.slice(1) : 'index.html')).catch(() => reject(404, 'page_not_found'));
    res.writeHead(200, { 'Content-Type': staticTypes[asset?.[1] ?? 'html']! });
    res.end(data);
  } catch (error) {
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof HttpError) {
      if (error.status === 429) res.setHeader('Retry-After', '60');
      json(res, error.status, { code: error.code, correlation });
    } else {
      console.error('request_failed', correlation, (error as { code?: string }).code ?? 'internal');
      json(res, 500, { code: 'internal_error', correlation });
    }
  }
}
