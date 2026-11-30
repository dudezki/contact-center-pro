// Telephony provider registry and adapters.
//
// Each provider is one declarative entry (what it is, which credential fields it needs and which of them are
// secret, what it can do, how it signs webhooks) plus one adapter with the same four operations:
//   test(credentials)        check the credentials against the provider's API
//   numbers(credentials)     list the phone numbers the account holds
//   verify(request, creds)   check a webhook's signature and turn its body into common call events
// The rest of the app (server/telephony.ts, the Settings page) only ever talks to this interface, so adding a
// provider is one entry and one adapter here, with no change to the core, the database or the page.
//
// This module calls providers and checks signatures. It never touches the database, and it has no state.
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as verifySignature } from 'node:crypto';

export type Capability = 'voice' | 'sms' | 'ai_voice' | 'realtime_media';
export type Field = {
  key: string; label: string; secret: boolean; required: boolean;
  placeholder?: string; hint?: string; pattern?: RegExp; max?: number;
};
export type ProviderSpec = {
  label: string; kind: 'carrier' | 'voice_agent' | 'sandbox'; summary: string;
  capabilities: Capability[]; fields: Field[];
  webhook: { scheme: string; setup: string };
};
export type Credentials = Record<string, string>;
export type SyncedNumber = { ref: string; e164: string; label: string | null; capabilities: string[] };
export type CallEvent = {
  type: string; callRef: string | null; direction: 'inbound' | 'outbound' | null;
  from: string | null; to: string | null; status: string | null;
};
export type WebhookRequest = { url: string; headers: Record<string, string | undefined>; raw: Buffer; token: string; now?: number };
export type Reply = { contentType: string; body: string };
// `payload` is the parsed body, for a provider whose webhooks also drive calls (Vapi, server/vapi.ts).
export type Verdict = { ok: false; reason: string } | { ok: true; events: CallEvent[]; reply?: Reply; payload?: Record<string, unknown> };
export type Http = (url: string, init: RequestInit) => Promise<Response>;

// What went wrong when the server called a provider: shown to the admin as a plain sentence.
export class TelephonyProblem extends Error {
  readonly kind: 'auth' | 'unreachable' | 'failed' | 'config';
  constructor(kind: TelephonyProblem['kind']) { super(kind); this.kind = kind; }
}

type Adapter = {
  test(creds: Credentials, http: Http): Promise<void>;
  numbers(creds: Credentials, http: Http): Promise<SyncedNumber[]>;
  verify(request: WebhookRequest, creds: Credentials): Verdict;
};

// ---- Shared helpers ------------------------------------------------------------------------------------------

const TIMEOUT_MS = 10_000;
export const defaultHttp: Http = (url, init) => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });

async function call(http: Http, url: string, init: RequestInit = {}) {
  let response: Response;
  try { response = await http(url, init); } catch { throw new TelephonyProblem('unreachable'); }
  if (response.status === 401 || response.status === 403) throw new TelephonyProblem('auth');
  if (!response.ok) throw new TelephonyProblem('failed');
  try { return await response.json() as Record<string, unknown>; } catch { throw new TelephonyProblem('failed'); }
}

const basic = (user: string, password: string) => 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');

function same(a: string | undefined, b: string) {
  if (typeof a !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function parseJson(raw: Buffer): unknown {
  try { return JSON.parse(raw.toString('utf8')); } catch { return undefined; }
}

const text = (value: unknown, max = 120) => typeof value === 'string' && value ? value.slice(0, max) : null;
const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

// A number as E.164 (+ and 7 to 15 digits), or null when the provider gave something else (a SIP address).
export function e164(value: unknown) {
  if (typeof value !== 'string') return null;
  const digits = value.replace(/[\s().-]/g, '');
  const plus = digits.startsWith('+') ? digits : `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(plus) ? plus : null;
}

function direction(value: unknown): CallEvent['direction'] {
  if (typeof value !== 'string') return null;
  if (/^(inbound|incoming)/i.test(value)) return 'inbound';
  if (/^(outbound|outgoing)/i.test(value)) return 'outbound';
  return null;
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');

export function signHs256(claims: Record<string, unknown>, secret: string) {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(claims));
  return `${head}.${body}.${createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
}

// An HS256 JSON web token's claims when the signature matches and it is within its time window (5 minutes of
// clock skew allowed), otherwise undefined.
export function verifyHs256(token: string | undefined, secret: string, now = Date.now()) {
  const parts = token?.replace(/^Bearer\s+/i, '').split('.');
  if (!parts || parts.length !== 3) return undefined;
  const [head, body, signature] = parts as [string, string, string];
  const header = record(parseJson(Buffer.from(head, 'base64url')));
  if (header.alg !== 'HS256') return undefined;
  const expected = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  if (!same(signature, expected)) return undefined;
  const claims = record(parseJson(Buffer.from(body, 'base64url')));
  const seconds = now / 1000;
  if (typeof claims.exp === 'number' && claims.exp + 300 < seconds) return undefined;
  if (typeof claims.nbf === 'number' && claims.nbf - 300 > seconds) return undefined;
  if (typeof claims.iat === 'number' && Math.abs(claims.iat - seconds) > 86_400) return undefined;
  return claims;
}

const noEvent: CallEvent = { type: 'unknown', callRef: null, direction: null, from: null, to: null, status: null };

// ---- Registry ------------------------------------------------------------------------------------------------

const webhookSecretField = (provider: string): Field => ({
  key: 'webhookSecret', label: 'Webhook secret', secret: true, required: true, max: 200, pattern: /^[\x21-\x7e]{16,200}$/,
  hint: `The secret you set on the ${provider} side for this server URL. At least 16 characters.`,
});

export const telephonyProviders = {
  sandbox: {
    label: 'Sandbox', kind: 'sandbox', capabilities: ['voice', 'sms'],
    summary: 'Sample numbers and signed test events, with no provider account and no calls.',
    fields: [],
    webhook: { scheme: 'HMAC-SHA256 of the body in X-Sandbox-Signature, keyed with this URL’s token', setup: 'Use Send test event to post a signed sample event to this URL.' },
  },
  twilio: {
    label: 'Twilio', kind: 'carrier', capabilities: ['voice', 'sms'],
    summary: 'Programmable Voice and Messaging numbers.',
    fields: [
      { key: 'accountSid', label: 'Account SID', secret: false, required: true, pattern: /^AC[0-9a-f]{32}$/, placeholder: 'AC…', hint: 'Twilio Console, Account info.' },
      { key: 'authToken', label: 'Auth token', secret: true, required: true, pattern: /^[0-9a-f]{32}$/, hint: 'Also signs the webhooks Twilio sends.' },
    ],
    webhook: { scheme: 'X-Twilio-Signature (HMAC-SHA1 with the auth token)', setup: 'Set it as the Voice “A call comes in” and status callback URL on each number.' },
  },
  vapi: {
    label: 'Vapi', kind: 'voice_agent', capabilities: ['voice', 'ai_voice'],
    summary: 'AI voice agents with their own numbers.',
    fields: [
      { key: 'apiKey', label: 'Private API key', secret: true, required: true, pattern: /^[\w-]{16,100}$/, hint: 'Vapi dashboard, API Keys.' },
      { key: 'assistantId', label: 'Default Assistant ID', secret: false, required: false, pattern: /^[\w-]{1,100}$/,
        hint: 'Copy the Assistant ID from Vapi. An agent can select this assistant on its Talk tab.' },
      { ...webhookSecretField('Vapi'), required: false, hint: 'Leave blank to generate a secret on first save. Enter your own only if you configure the webhook manually in Vapi.' },
    ],
    webhook: { scheme: 'X-Vapi-Secret header matching the webhook secret', setup: 'Set it as the Server URL, with the same secret, on the assistant or phone number.' },
  },
  telnyx: {
    label: 'Telnyx', kind: 'carrier', capabilities: ['voice', 'sms'],
    summary: 'Call Control and Messaging numbers.',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, pattern: /^KEY[\w-]{10,200}$/, placeholder: 'KEY…', hint: 'Mission Control, API Keys.' },
      { key: 'publicKey', label: 'Webhook public key', secret: false, required: true, pattern: /^[A-Za-z0-9+/]{43}=$/, hint: 'Mission Control, Keys & Credentials, Public Key. Checks webhook signatures.' },
    ],
    webhook: { scheme: 'Telnyx-Signature-Ed25519 over timestamp and body', setup: 'Set it as the webhook URL on your Call Control application or messaging profile.' },
  },
  vonage: {
    label: 'Vonage', kind: 'carrier', capabilities: ['voice', 'sms'],
    summary: 'Voice API and SMS numbers.',
    fields: [
      { key: 'apiKey', label: 'API key', secret: false, required: true, pattern: /^[0-9a-f]{8}$/i },
      { key: 'apiSecret', label: 'API secret', secret: true, required: true, pattern: /^[\w]{8,64}$/ },
      { key: 'signatureSecret', label: 'Signature secret', secret: true, required: true, pattern: /^[\x21-\x7e]{16,200}$/, hint: 'Vonage dashboard, API settings. Signs Voice API webhooks.' },
    ],
    webhook: { scheme: 'Signed JWT (HS256) in the Authorization header, with a payload hash', setup: 'Set it as the Answer and Event URL of your Vonage application, with signed webhooks on.' },
  },
  'azure-acs': {
    label: 'Azure Communication Services', kind: 'carrier', capabilities: ['voice', 'sms'],
    summary: 'Microsoft Azure phone numbers and Call Automation.',
    fields: [
      { key: 'connectionString', label: 'Connection string', secret: true, required: true, max: 400,
        pattern: /^endpoint=https:\/\/[a-z0-9-]+\.communication\.azure\.com\/?;accesskey=[A-Za-z0-9+/=]{20,200}$/i,
        placeholder: 'endpoint=https://…communication.azure.com/;accesskey=…', hint: 'Azure portal, your resource, Keys.' },
    ],
    webhook: { scheme: 'Event Grid validation handshake; this URL’s unguessable token is the shared secret', setup: 'Create an Event Grid subscription on the resource (IncomingCall and call events) with this URL as a Web Hook endpoint.' },
  },
  livekit: {
    label: 'LiveKit', kind: 'voice_agent', capabilities: ['voice', 'ai_voice', 'realtime_media'],
    summary: 'Real-time voice agents and SIP trunks, LiveKit Cloud or self-hosted.',
    fields: [
      { key: 'url', label: 'Server URL', secret: false, required: true, max: 300, placeholder: 'wss://your-project.livekit.cloud', hint: 'LiveKit Cloud project URL or your own server, reachable over HTTPS.' },
      { key: 'apiKey', label: 'API key', secret: false, required: true, pattern: /^[\w-]{6,100}$/ },
      { key: 'apiSecret', label: 'API secret', secret: true, required: true, pattern: /^[\w-]{16,200}$/, hint: 'Also signs the webhooks LiveKit sends.' },
    ],
    webhook: { scheme: 'Signed JWT (HS256, API secret) in the Authorization header with the body’s SHA-256', setup: 'Add it as a webhook URL in LiveKit Cloud settings, or under webhook.urls in your server’s config.' },
  },
} satisfies Record<string, ProviderSpec>;

export type TelephonyProvider = keyof typeof telephonyProviders;
export const isTelephonyProvider = (value: unknown): value is TelephonyProvider =>
  typeof value === 'string' && Object.hasOwn(telephonyProviders, value);
export const specOf = (provider: TelephonyProvider): ProviderSpec => telephonyProviders[provider];

// ---- Adapters ------------------------------------------------------------------------------------------------

const sandbox: Adapter = {
  async test() {},
  async numbers() {
    return [
      { ref: 'sandbox-main', e164: '+15550100201', label: 'Sandbox main line', capabilities: ['voice', 'sms'] },
      { ref: 'sandbox-sales', e164: '+15550100202', label: 'Sandbox sales line', capabilities: ['voice'] },
      { ref: 'sandbox-support', e164: '+15550100203', label: 'Sandbox support line', capabilities: ['voice', 'sms'] },
    ];
  },
  verify(request) {
    const expected = 'sha256=' + createHmac('sha256', request.token).update(request.raw).digest('hex');
    if (!same(request.headers['x-sandbox-signature'], expected)) return { ok: false, reason: 'bad_signature' };
    const body = record(parseJson(request.raw));
    return { ok: true, events: [{ type: text(body.type, 80) ?? 'unknown', callRef: text(body.callId), direction: direction(body.direction),
      from: text(body.from, 60), to: text(body.to, 60), status: text(body.status, 40) }] };
  },
};

// Twilio signs the full URL plus, for form posts, every parameter name and value sorted by name.
export function twilioSignature(authToken: string, url: string, params: URLSearchParams | null) {
  let data = url;
  if (params) for (const key of [...new Set(params.keys())].sort()) for (const value of params.getAll(key)) data += key + value;
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

const twilio: Adapter = {
  async test(creds, http) {
    await call(http, `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}.json`, { headers: { authorization: basic(creds.accountSid!, creds.authToken!) } });
  },
  async numbers(creds, http) {
    const data = await call(http, `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/IncomingPhoneNumbers.json?PageSize=200`,
      { headers: { authorization: basic(creds.accountSid!, creds.authToken!) } });
    return (Array.isArray(data.incoming_phone_numbers) ? data.incoming_phone_numbers : []).flatMap((item: Record<string, unknown>) => {
      const number = e164(item.phone_number);
      const caps = record(item.capabilities);
      return number && typeof item.sid === 'string' ? [{ ref: item.sid, e164: number, label: text(item.friendly_name),
        capabilities: (['voice', 'sms'] as const).filter((key) => caps[key] === true) }] : [];
    });
  },
  verify(request, creds) {
    const form = /application\/x-www-form-urlencoded/.test(request.headers['content-type'] ?? '');
    let params: URLSearchParams | null = null;
    if (form) params = new URLSearchParams(request.raw.toString('utf8'));
    else {
      // JSON bodies are covered by a bodySHA256 query parameter, which the signed URL includes.
      const hash = new URL(request.url).searchParams.get('bodySHA256');
      if (!hash || !same(hash, createHash('sha256').update(request.raw).digest('hex'))) return { ok: false, reason: 'bad_signature' };
    }
    if (!same(request.headers['x-twilio-signature'], twilioSignature(creds.authToken!, request.url, params))) return { ok: false, reason: 'bad_signature' };
    const get = (key: string) => params?.get(key) ?? null;
    return { ok: true,
      events: [{ type: get('CallStatus') ? 'call.' + get('CallStatus') : get('SmsStatus') ? 'message.' + get('SmsStatus') : 'twilio.webhook',
        callRef: text(get('CallSid') ?? get('MessageSid')), direction: direction(get('Direction')), from: text(get('From'), 60), to: text(get('To'), 60),
        status: text(get('CallStatus') ?? get('SmsStatus'), 40) }],
      // Calls are not routed yet: answer with a short message instead of leaving the caller in silence.
      reply: { contentType: 'text/xml; charset=utf-8', body: '<?xml version="1.0" encoding="UTF-8"?><Response><Say>This line is not connected yet. Goodbye.</Say></Response>' } };
  },
};

// Vapi's API. VAPI_BASE_URL points the check script at its local stand-in (tests/mock-anthropic.ts).
export const vapiBase = () => (process.env.VAPI_BASE_URL ?? 'https://api.vapi.ai').replace(/\/$/, '');

const vapi: Adapter = {
  async test(creds, http) {
    await call(http, `${vapiBase()}/phone-number?limit=1`, { headers: { authorization: `Bearer ${creds.apiKey}` } });
  },
  async numbers(creds, http) {
    let data: unknown;
    try {
      const response = await http(`${vapiBase()}/phone-number?limit=100`, { headers: { authorization: `Bearer ${creds.apiKey}` } });
      if (response.status === 401 || response.status === 403) throw new TelephonyProblem('auth');
      if (!response.ok) throw new TelephonyProblem('failed');
      data = await response.json();
    } catch (error) { throw error instanceof TelephonyProblem ? error : new TelephonyProblem('unreachable'); }
    return (Array.isArray(data) ? data : []).flatMap((item: Record<string, unknown>) => {
      const number = e164(item.number);
      return number && typeof item.id === 'string' ? [{ ref: item.id, e164: number, label: text(item.name), capabilities: ['voice', 'ai_voice'] }] : [];
    });
  },
  verify(request, creds) {
    if (!same(request.headers['x-vapi-secret'], creds.webhookSecret!)) return { ok: false, reason: 'bad_signature' };
    const message = record(record(parseJson(request.raw)).message);
    const callInfo = record(message.call);
    const inbound = callInfo.type === 'inboundPhoneCall';
    const customer = text(record(callInfo.customer).number, 60);
    const line = text(record(message.phoneNumber ?? callInfo.phoneNumber).number, 60);
    return { ok: true, events: [{ type: text(message.type, 80) ?? 'vapi.webhook', callRef: text(callInfo.id),
      direction: callInfo.type ? (inbound ? 'inbound' : 'outbound') : null,
      from: inbound ? customer : line, to: inbound ? line : customer, status: text(message.status ?? callInfo.status, 40) }], payload: message };
  },
};

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const telnyx: Adapter = {
  async test(creds, http) {
    await call(http, 'https://api.telnyx.com/v2/phone_numbers?page[size]=1', { headers: { authorization: `Bearer ${creds.apiKey}` } });
  },
  async numbers(creds, http) {
    const data = await call(http, 'https://api.telnyx.com/v2/phone_numbers?page[size]=250', { headers: { authorization: `Bearer ${creds.apiKey}` } });
    return (Array.isArray(data.data) ? data.data : []).flatMap((item: Record<string, unknown>) => {
      const number = e164(item.phone_number);
      return number && typeof item.id === 'string' ? [{ ref: item.id, e164: number, label: text(item.connection_name ?? item.tags), capabilities: ['voice', 'sms'] }] : [];
    });
  },
  verify(request, creds) {
    const signature = request.headers['telnyx-signature-ed25519'];
    const timestamp = request.headers['telnyx-timestamp'];
    if (!signature || !timestamp || !/^\d{9,11}$/.test(timestamp)) return { ok: false, reason: 'bad_signature' };
    if (Math.abs((request.now ?? Date.now()) / 1000 - Number(timestamp)) > 300) return { ok: false, reason: 'stale' };
    let valid = false;
    try {
      const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(creds.publicKey!, 'base64')]), format: 'der', type: 'spki' });
      valid = verifySignature(null, Buffer.concat([Buffer.from(`${timestamp}|`), request.raw]), key, Buffer.from(signature, 'base64'));
    } catch { valid = false; }
    if (!valid) return { ok: false, reason: 'bad_signature' };
    const data = record(record(parseJson(request.raw)).data);
    const payload = record(data.payload);
    return { ok: true, events: [{ type: text(data.event_type, 80) ?? 'telnyx.webhook', callRef: text(payload.call_control_id ?? payload.call_leg_id ?? payload.id),
      direction: direction(payload.direction), from: text(payload.from, 60), to: text(payload.to, 60), status: text(payload.state, 40) }] };
  },
};

const vonage: Adapter = {
  async test(creds, http) {
    await call(http, 'https://rest.nexmo.com/account/numbers?size=1', { headers: { authorization: basic(creds.apiKey!, creds.apiSecret!) } });
  },
  async numbers(creds, http) {
    const data = await call(http, 'https://rest.nexmo.com/account/numbers?size=100', { headers: { authorization: basic(creds.apiKey!, creds.apiSecret!) } });
    return (Array.isArray(data.numbers) ? data.numbers : []).flatMap((item: Record<string, unknown>) => {
      const number = e164(item.msisdn);
      const features = Array.isArray(item.features) ? item.features.map((feature) => String(feature).toLowerCase()) : [];
      return number ? [{ ref: String(item.msisdn), e164: number, label: text(item.type), capabilities: features.filter((feature) => feature === 'voice' || feature === 'sms') }] : [];
    });
  },
  verify(request, creds) {
    const claims = verifyHs256(request.headers.authorization, creds.signatureSecret!, request.now);
    if (!claims) return { ok: false, reason: 'bad_signature' };
    if (typeof claims.payload_hash === 'string' && !same(claims.payload_hash, createHash('sha256').update(request.raw).digest('hex'))) return { ok: false, reason: 'bad_signature' };
    const body = record(parseJson(request.raw));
    const from = typeof body.from === 'string' ? body.from : record(body.from).number;
    const to = typeof body.to === 'string' ? body.to : record(body.to).number;
    return { ok: true, events: [{ type: body.status ? 'call.' + String(body.status) : 'vonage.webhook', callRef: text(body.uuid ?? body.conversation_uuid),
      direction: direction(body.direction), from: text(from, 60), to: text(to, 60), status: text(body.status, 40) }] };
  },
};

// Azure Communication Services: requests are signed with the resource's access key (HMAC-SHA256).
export function azureParts(connectionString: string) {
  const match = /^endpoint=(https:\/\/[a-z0-9-]+\.communication\.azure\.com)\/?;accesskey=([A-Za-z0-9+/=]+)$/i.exec(connectionString.trim());
  if (!match) throw new TelephonyProblem('config');
  return { endpoint: match[1]!.toLowerCase(), key: Buffer.from(match[2]!, 'base64') };
}
export function azureHeaders(connectionString: string, method: string, url: string, body = '', date = new Date()) {
  const { key } = azureParts(connectionString);
  const target = new URL(url);
  const stamp = date.toUTCString();
  const hash = createHash('sha256').update(body).digest('base64');
  const signed = `${method}\n${target.pathname}${target.search}\n${stamp};${target.host};${hash}`;
  const signature = createHmac('sha256', key).update(signed, 'utf8').digest('base64');
  return { 'x-ms-date': stamp, 'x-ms-content-sha256': hash, authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}` };
}
const azure: Adapter = {
  async test(creds, http) {
    const url = `${azureParts(creds.connectionString!).endpoint}/phoneNumbers?api-version=2022-12-01&top=1`;
    await call(http, url, { headers: azureHeaders(creds.connectionString!, 'GET', url) });
  },
  async numbers(creds, http) {
    const url = `${azureParts(creds.connectionString!).endpoint}/phoneNumbers?api-version=2022-12-01&top=100`;
    const data = await call(http, url, { headers: azureHeaders(creds.connectionString!, 'GET', url) });
    return (Array.isArray(data.phoneNumbers) ? data.phoneNumbers : []).flatMap((item: Record<string, unknown>) => {
      const number = e164(item.phoneNumber);
      const caps = record(item.capabilities);
      return number ? [{ ref: String(item.id ?? number), e164: number, label: text(item.phoneNumberType),
        capabilities: [...(caps.calling && caps.calling !== 'none' ? ['voice'] : []), ...(caps.sms && caps.sms !== 'none' ? ['sms'] : [])] }] : [];
    });
  },
  verify(request) {
    // The URL's token was already matched, which is the shared secret Event Grid web hooks carry. Event Grid also
    // sends its own event type header, so a request without it is not from Event Grid.
    const kind = request.headers['aeg-event-type'];
    if (kind !== 'SubscriptionValidation' && kind !== 'Notification') return { ok: false, reason: 'not_event_grid' };
    const body = parseJson(request.raw);
    const list = (Array.isArray(body) ? body : [body]).map(record).slice(0, 10);
    const handshake = list.find((item) => item.eventType === 'Microsoft.EventGrid.SubscriptionValidationEvent');
    if (handshake) {
      const code = text(record(handshake.data).validationCode, 200);
      if (!code) return { ok: false, reason: 'bad_handshake' };
      return { ok: true, events: [{ ...noEvent, type: 'eventgrid.subscription_validated' }],
        reply: { contentType: 'application/json; charset=utf-8', body: JSON.stringify({ validationResponse: code }) } };
    }
    const phone = (value: unknown) => text(record(record(value).phoneNumber).value ?? record(value).rawId, 60);
    return { ok: true, events: list.map((item) => {
      const data = record(item.data);
      const type = text(item.eventType, 80) ?? 'azure.event';
      return { type, callRef: text(data.serverCallId ?? data.callConnectionId ?? data.correlationId),
        direction: type === 'Microsoft.Communication.IncomingCall' ? 'inbound' : null,
        from: phone(data.from), to: phone(data.to), status: text(data.callConnectionState ?? data.status, 40) };
    }) };
  },
};

// LiveKit: the server API (Twirp) takes a short-lived token signed with the API secret.
export function liveKitBase(url: string) {
  return url.trim().replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:').replace(/\/+$/, '');
}
function liveKitToken(creds: Credentials, grants: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  return signHs256({ iss: creds.apiKey, nbf: now - 10, exp: now + 120, ...grants }, creds.apiSecret!);
}
const twirp = (creds: Credentials, service: string, grants: Record<string, unknown>) => ({
  method: 'POST', headers: { authorization: `Bearer ${liveKitToken(creds, grants)}`, 'content-type': 'application/json' }, body: '{}',
  url: `${liveKitBase(creds.url!)}/twirp/${service}`,
});
const livekit: Adapter = {
  async test(creds, http) {
    const request = twirp(creds, 'livekit.RoomService/ListRooms', { video: { roomList: true } });
    await call(http, request.url, request);
  },
  async numbers(creds, http) {
    const request = twirp(creds, 'livekit.SIP/ListSIPInboundTrunk', { sip: { admin: true } });
    let data: Record<string, unknown>;
    try { data = await call(http, request.url, request); } catch (error) {
      // A server without SIP has no trunks, which is not an error for the connection.
      if (error instanceof TelephonyProblem && error.kind === 'failed') return [];
      throw error;
    }
    return (Array.isArray(data.items) ? data.items : []).flatMap((trunk: Record<string, unknown>) =>
      (Array.isArray(trunk.numbers) ? trunk.numbers : []).flatMap((value: unknown) => {
        const number = e164(value);
        return number ? [{ ref: `${String(trunk.sip_trunk_id ?? trunk.sipTrunkId ?? 'trunk')}:${number}`, e164: number,
          label: text(trunk.name), capabilities: ['voice', 'ai_voice'] }] : [];
      }));
  },
  verify(request, creds) {
    const claims = verifyHs256(request.headers.authorization, creds.apiSecret!, request.now);
    if (!claims || claims.iss !== creds.apiKey) return { ok: false, reason: 'bad_signature' };
    if (!same(String(claims.sha256 ?? ''), createHash('sha256').update(request.raw).digest('base64'))) return { ok: false, reason: 'bad_signature' };
    const body = record(parseJson(request.raw));
    const room = record(body.room);
    const participant = record(body.participant);
    const attributes = record(participant.attributes);
    return { ok: true, events: [{ type: text(body.event, 80) ?? 'livekit.webhook', callRef: text(room.sid ?? room.name),
      direction: participant.kind === 'SIP' || attributes['sip.phoneNumber'] ? 'inbound' : null,
      from: text(attributes['sip.phoneNumber'], 60), to: text(attributes['sip.trunkPhoneNumber'], 60), status: text(body.event, 40) }] };
  },
};

export const adapters: Record<TelephonyProvider, Adapter> = { sandbox, twilio, vapi, telnyx, vonage, 'azure-acs': azure, livekit };
