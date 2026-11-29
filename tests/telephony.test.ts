// Telephony adapters: each provider's connection test, number listing and webhook signature check, against
// recorded-shape responses from a fake HTTP client. No network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import {
  adapters, azureHeaders, e164, signHs256, specOf, telephonyProviders, TelephonyProblem, twilioSignature, verifyHs256,
  type Http,
} from '../server/telephony-providers.ts';

type Seen = { url: string; init: RequestInit };
function fake(reply: (url: string) => [number, unknown]) {
  const seen: Seen[] = [];
  const http: Http = async (url, init) => {
    seen.push({ url, init });
    const [status, body] = reply(url);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { http, seen };
}
const header = (seen: Seen, name: string) => new Headers(seen.init.headers).get(name);
const url = 'https://cc.example.com/api/webhooks/telephony/' + 'a'.repeat(43);

test('every provider declares fields, capabilities and a webhook scheme, and has an adapter', () => {
  for (const key of Object.keys(telephonyProviders) as (keyof typeof telephonyProviders)[]) {
    const spec = specOf(key);
    assert.ok(spec.label && spec.capabilities.length && spec.webhook.scheme, key);
    assert.ok(adapters[key], key);
    assert.equal(new Set(spec.fields.map((field) => field.key)).size, spec.fields.length, key);
  }
  assert.deepEqual(Object.keys(telephonyProviders), ['sandbox', 'twilio', 'vapi', 'telnyx', 'vonage', 'azure-acs', 'livekit']);
  assert.equal(e164('+1 (555) 010-2400'), '+15550102400');
  assert.equal(e164('447700900123'), '+447700900123');
  assert.equal(e164('sip:agent@example.com'), null);
});

test('Twilio: basic auth, numbers, and X-Twilio-Signature over URL and sorted form parameters', async () => {
  const creds = { accountSid: 'AC' + '1'.repeat(32), authToken: 'f'.repeat(32) };
  const { http, seen } = fake(() => [200, { incoming_phone_numbers: [
    { sid: 'PN1', phone_number: '+15550100100', friendly_name: 'Main', capabilities: { voice: true, sms: false } },
    { sid: 'PN2', phone_number: 'not a number' }] }]);
  await adapters.twilio.test(creds, http);
  assert.match(seen[0]!.url, /Accounts\/AC1+\.json$/);
  assert.equal(header(seen[0]!, 'authorization'), 'Basic ' + Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64'));
  assert.deepEqual(await adapters.twilio.numbers(creds, http), [{ ref: 'PN1', e164: '+15550100100', label: 'Main', capabilities: ['voice'] }]);

  const raw = Buffer.from('CallSid=CA9&From=%2B15550109999&To=%2B15550100100&CallStatus=ringing&Direction=inbound');
  const params = new URLSearchParams(raw.toString());
  // The documented algorithm, written out: URL, then each key and value sorted by key, HMAC-SHA1, base64.
  const expected = createHmac('sha1', creds.authToken).update(url + 'CallSidCA9CallStatusringingDirectioninboundFrom+15550109999To+15550100100').digest('base64');
  assert.equal(twilioSignature(creds.authToken, url, params), expected);
  const headers = { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': expected };
  const verdict = adapters.twilio.verify({ url, headers, raw, token: 'x' }, creds);
  assert.ok(verdict.ok);
  assert.deepEqual(verdict.events[0], { type: 'call.ringing', callRef: 'CA9', direction: 'inbound', from: '+15550109999', to: '+15550100100', status: 'ringing' });
  assert.match(verdict.reply!.body, /<Response><Say>/);
  assert.deepEqual(adapters.twilio.verify({ url: url + '?x=1', headers, raw, token: 'x' }, creds), { ok: false, reason: 'bad_signature' });
  assert.equal(adapters.twilio.verify({ url, headers, raw: Buffer.from(raw.toString() + '&x=1'), token: 'x' }, creds).ok, false);
});

test('Vapi: bearer key, numbers, and the shared webhook secret', async () => {
  const creds = { apiKey: 'k'.repeat(32), webhookSecret: 's'.repeat(24) };
  const { http, seen } = fake(() => [200, [{ id: 'n1', number: '+15550100300', name: 'AI line' }, { id: 'n2', sipUri: 'sip:x@y' }]]);
  assert.deepEqual(await adapters.vapi.numbers(creds, http), [{ ref: 'n1', e164: '+15550100300', label: 'AI line', capabilities: ['voice', 'ai_voice'] }]);
  assert.equal(header(seen[0]!, 'authorization'), `Bearer ${creds.apiKey}`);
  const raw = Buffer.from(JSON.stringify({ message: { type: 'status-update', status: 'in-progress',
    call: { id: 'c1', type: 'inboundPhoneCall', customer: { number: '+15550109999' }, phoneNumber: { number: '+15550100300' } } } }));
  const verdict = adapters.vapi.verify({ url, headers: { 'x-vapi-secret': creds.webhookSecret }, raw, token: 'x' }, creds);
  assert.ok(verdict.ok);
  assert.deepEqual(verdict.events[0], { type: 'status-update', callRef: 'c1', direction: 'inbound', from: '+15550109999', to: '+15550100300', status: 'in-progress' });
  assert.equal(adapters.vapi.verify({ url, headers: { 'x-vapi-secret': 'wrong' }, raw, token: 'x' }, creds).ok, false);
  const failing = fake(() => [401, {}]);
  await assert.rejects(adapters.vapi.test(creds, failing.http), (error) => error instanceof TelephonyProblem && error.kind === 'auth');
});

test('Telnyx: Ed25519 signature over timestamp and body, within five minutes', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const creds = { apiKey: 'KEY0123456789abc', publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64') };
  const { http } = fake(() => [200, { data: [{ id: 'tn1', phone_number: '+15550100400', connection_name: 'Support' }] }]);
  assert.deepEqual(await adapters.telnyx.numbers(creds, http), [{ ref: 'tn1', e164: '+15550100400', label: 'Support', capabilities: ['voice', 'sms'] }]);
  const raw = Buffer.from(JSON.stringify({ data: { event_type: 'call.initiated', payload: { call_control_id: 'v3:1', direction: 'incoming', from: '+15550109999', to: '+15550100400', state: 'parked' } } }));
  const now = Date.now();
  const timestamp = String(Math.floor(now / 1000));
  const signature = sign(null, Buffer.concat([Buffer.from(`${timestamp}|`), raw]), privateKey).toString('base64');
  const headers = { 'telnyx-signature-ed25519': signature, 'telnyx-timestamp': timestamp };
  const verdict = adapters.telnyx.verify({ url, headers, raw, token: 'x', now }, creds);
  assert.ok(verdict.ok);
  assert.equal(verdict.events[0]!.direction, 'inbound');
  assert.equal(adapters.telnyx.verify({ url, headers, raw: Buffer.from(raw.toString() + ' '), token: 'x', now }, creds).ok, false);
  assert.deepEqual(adapters.telnyx.verify({ url, headers, raw, token: 'x', now: now + 600_000 }, creds), { ok: false, reason: 'stale' });
});

test('Vonage: signed JWT with payload hash', async () => {
  const creds = { apiKey: 'abcd1234', apiSecret: 'secret12', signatureSecret: 'v'.repeat(32) };
  const { http } = fake(() => [200, { numbers: [{ msisdn: '447700900123', type: 'mobile-lvn', features: ['VOICE', 'SMS'] }] }]);
  assert.deepEqual(await adapters.vonage.numbers(creds, http), [{ ref: '447700900123', e164: '+447700900123', label: 'mobile-lvn', capabilities: ['voice', 'sms'] }]);
  const raw = Buffer.from(JSON.stringify({ uuid: 'u1', direction: 'inbound', from: '447700900999', to: '447700900123', status: 'ringing' }));
  const now = Date.now();
  const jwt = signHs256({ iat: Math.floor(now / 1000), payload_hash: createHash('sha256').update(raw).digest('hex') }, creds.signatureSecret);
  const verdict = adapters.vonage.verify({ url, headers: { authorization: `Bearer ${jwt}` }, raw, token: 'x', now }, creds);
  assert.ok(verdict.ok);
  assert.equal(verdict.events[0]!.type, 'call.ringing');
  assert.equal(adapters.vonage.verify({ url, headers: { authorization: `Bearer ${jwt}` }, raw: Buffer.from('{}'), token: 'x', now }, creds).ok, false);
  const forged = signHs256({ iat: Math.floor(now / 1000) }, 'another-secret-value');
  assert.equal(adapters.vonage.verify({ url, headers: { authorization: `Bearer ${forged}` }, raw, token: 'x', now }, creds).ok, false);
  assert.equal(verifyHs256(signHs256({ exp: Math.floor(now / 1000) - 3600 }, 'k'), 'k', now), undefined);
});

test('Azure Communication Services: HMAC request signing, numbers, Event Grid handshake', async () => {
  const key = Buffer.from('azure-access-key-for-tests').toString('base64');
  const creds = { connectionString: `endpoint=https://cc-test.communication.azure.com/;accesskey=${key}` };
  const { http, seen } = fake(() => [200, { phoneNumbers: [{ id: '15550100500', phoneNumber: '+15550100500', phoneNumberType: 'tollFree', capabilities: { calling: 'inbound+outbound', sms: 'none' } }] }]);
  assert.deepEqual(await adapters['azure-acs'].numbers(creds, http), [{ ref: '15550100500', e164: '+15550100500', label: 'tollFree', capabilities: ['voice'] }]);
  assert.match(seen[0]!.url, /^https:\/\/cc-test\.communication\.azure\.com\/phoneNumbers\?api-version=/);
  const date = new Date('2026-11-29T00:00:00Z');
  const target = 'https://cc-test.communication.azure.com/phoneNumbers?api-version=2022-12-01&top=1';
  const signed = azureHeaders(creds.connectionString, 'GET', target, '', date);
  const hash = createHash('sha256').update('').digest('base64');
  const expected = createHmac('sha256', Buffer.from(key, 'base64'))
    .update(`GET\n/phoneNumbers?api-version=2022-12-01&top=1\n${date.toUTCString()};cc-test.communication.azure.com;${hash}`).digest('base64');
  assert.equal(signed.authorization, `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${expected}`);
  const handshake = Buffer.from(JSON.stringify([{ eventType: 'Microsoft.EventGrid.SubscriptionValidationEvent', data: { validationCode: 'abc-123' } }]));
  const verdict = adapters['azure-acs'].verify({ url, headers: { 'aeg-event-type': 'SubscriptionValidation' }, raw: handshake, token: 'x' }, creds);
  assert.ok(verdict.ok);
  assert.deepEqual(JSON.parse(verdict.reply!.body), { validationResponse: 'abc-123' });
  const incoming = Buffer.from(JSON.stringify([{ eventType: 'Microsoft.Communication.IncomingCall', data: { serverCallId: 's1', from: { phoneNumber: { value: '+15550109999' } }, to: { phoneNumber: { value: '+15550100500' } } } }]));
  const call = adapters['azure-acs'].verify({ url, headers: { 'aeg-event-type': 'Notification' }, raw: incoming, token: 'x' }, creds);
  assert.ok(call.ok);
  assert.deepEqual(call.events[0], { type: 'Microsoft.Communication.IncomingCall', callRef: 's1', direction: 'inbound', from: '+15550109999', to: '+15550100500', status: null });
  assert.equal(adapters['azure-acs'].verify({ url, headers: {}, raw: incoming, token: 'x' }, creds).ok, false);
});

test('LiveKit: Twirp with a signed access token, SIP trunk numbers, signed webhooks', async () => {
  const creds = { url: 'https://demo.livekit.cloud', apiKey: 'APIdemo', apiSecret: 'l'.repeat(32) };
  const { http, seen } = fake((target) => target.endsWith('ListSIPInboundTrunk')
    ? [200, { items: [{ sip_trunk_id: 'ST_1', name: 'Inbound', numbers: ['+15550100600', 'bad'] }] }] : [200, { rooms: [] }]);
  await adapters.livekit.test(creds, http);
  assert.equal(seen[0]!.url, 'https://demo.livekit.cloud/twirp/livekit.RoomService/ListRooms');
  const token = header(seen[0]!, 'authorization')!.replace('Bearer ', '');
  const claims = verifyHs256(token, creds.apiSecret)!;
  assert.equal(claims.iss, 'APIdemo');
  assert.deepEqual(claims.video, { roomList: true });
  assert.deepEqual(await adapters.livekit.numbers(creds, http), [{ ref: 'ST_1:+15550100600', e164: '+15550100600', label: 'Inbound', capabilities: ['voice', 'ai_voice'] }]);
  // A server without SIP answers the trunk call with an error: that is no numbers, not a broken connection.
  assert.deepEqual(await adapters.livekit.numbers(creds, fake(() => [404, {}]).http), []);

  const raw = Buffer.from(JSON.stringify({ event: 'participant_joined', room: { sid: 'RM_1', name: 'call-1' },
    participant: { kind: 'SIP', attributes: { 'sip.phoneNumber': '+15550109999', 'sip.trunkPhoneNumber': '+15550100600' } } }));
  const now = Math.floor(Date.now() / 1000);
  const jwt = signHs256({ iss: 'APIdemo', nbf: now, exp: now + 300, sha256: createHash('sha256').update(raw).digest('base64') }, creds.apiSecret);
  const verdict = adapters.livekit.verify({ url, headers: { authorization: jwt }, raw, token: 'x' }, creds);
  assert.ok(verdict.ok);
  assert.deepEqual(verdict.events[0], { type: 'participant_joined', callRef: 'RM_1', direction: 'inbound', from: '+15550109999', to: '+15550100600', status: 'participant_joined' });
  const otherKey = signHs256({ iss: 'APIother', sha256: createHash('sha256').update(raw).digest('base64') }, creds.apiSecret);
  assert.equal(adapters.livekit.verify({ url, headers: { authorization: otherKey }, raw, token: 'x' }, creds).ok, false);
  assert.equal(adapters.livekit.verify({ url, headers: { authorization: jwt }, raw: Buffer.from('{}'), token: 'x' }, creds).ok, false);
});

test('Sandbox: HMAC with the URL token, three sample numbers', async () => {
  const token = 't'.repeat(43);
  const raw = Buffer.from(JSON.stringify({ type: 'call.ringing', callId: 'SB1', direction: 'inbound', from: '+15550109999', to: '+15550100201', status: 'ringing' }));
  const signature = 'sha256=' + createHmac('sha256', token).update(raw).digest('hex');
  assert.ok(adapters.sandbox.verify({ url, headers: { 'x-sandbox-signature': signature }, raw, token }, {}).ok);
  assert.equal(adapters.sandbox.verify({ url, headers: { 'x-sandbox-signature': signature }, raw, token: 'u'.repeat(43) }, {}).ok, false);
  assert.equal((await adapters.sandbox.numbers({}, fake(() => [500, {}]).http)).length, 3);
});
