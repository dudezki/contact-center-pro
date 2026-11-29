// Live updates over Ably (https://ably.com), so browsers hear about changes instead of polling for them.
// Vercel functions cannot fan a message out to every open WebSocket, so the API publishes to Ably over its REST
// API after a write commits, and browsers hold one WebSocket to Ably with a short-lived token this server signs.
//
// Configuration: ABLY_API_KEY, an Ably API key ("appId.keyId:secret") with publish rights. It never leaves the
// server. Without it the app keeps polling exactly as before. ABLY_REST_URL overrides the REST host (tests).
//
// Channels are scoped to one workspace, and a token names exactly the channels its holder may subscribe to:
//   t:<tenant>:all          signals for everyone in the workspace (context, campaigns, conversations changed)
//   t:<tenant>:floor        the live call floor, for roles that see the whole floor (not agents)
//   t:<tenant>:u:<user>     one member's own events: notifications, report status, an agent's own floor view
//   t:<tenant>:call:<call>  the live transcript of a call, only for the person barged into it
//   t:<tenant>:pulse        presence only, used to keep the demo simulator moving (DEMO_SIMULATION=1)
//   t:<tenant>:online       presence only: which members have the app open, for the green dot in chats.
//                           Members of the workspace can already see each other, so this reveals nothing new.
// Most events are signals with no data, and the browser re-reads the endpoint, which authorizes as usual.
// Floor, transcript and notification events carry the data the subscriber's endpoint would have returned.
import { createHmac, randomBytes } from 'node:crypto';
import { enterTenant, type Actor, type Client } from './db.ts';
import { setDispatcher, type LiveEvent } from './outbox.ts';
import { context } from './policy.ts';

const key = process.env.ABLY_API_KEY?.trim() ?? '';
const [keyName = '', keySecret = ''] = key.split(/:(.*)/s);
export const realtimeEnabled = /^[\w-]+\.[\w-]+$/.test(keyName) && keySecret.length > 0;
const restUrl = (process.env.ABLY_REST_URL ?? 'https://main.realtime.ably.net').replace(/\/+$/, '');
// Tokens are short so a removed member or a changed role stops receiving events soon; browsers renew them.
export const tokenTtl = 5 * 60_000;
// Ably's message size limit is 64 KiB. A larger snapshot is replaced by a signal to re-read the endpoint.
const maxData = 60_000;

export const channels = {
  all: (tenant: string) => `t:${tenant}:all`,
  floor: (tenant: string) => `t:${tenant}:floor`,
  user: (tenant: string, user: string) => `t:${tenant}:u:${user}`,
  call: (tenant: string, call: string) => `t:${tenant}:call:${call}`,
  pulse: (tenant: string) => `t:${tenant}:pulse`,
  online: (tenant: string) => `t:${tenant}:online`,
};

// A signed Ably token request (https://ably.com/docs/auth/token): the browser trades it with Ably for a token
// limited to this capability and client id. Signing is local; only the key's name and the signature leave.
export function tokenRequest(clientId: string, capability: Record<string, string[]>, ttl = tokenTtl,
  timestamp = Date.now(), nonce = randomBytes(16).toString('hex')) {
  // Ably compares the canonical form: channels in sorted order, each with its operations sorted.
  const text = JSON.stringify(Object.fromEntries(Object.keys(capability).sort().map((name) => [name, [...capability[name]!].sort()])));
  const mac = createHmac('sha256', keySecret).update([keyName, ttl, text, clientId, timestamp, nonce, ''].join('\n')).digest('base64');
  return { keyName, ttl, capability: text, clientId, timestamp, nonce, mac };
}

// What a member may subscribe to in a workspace. Membership and plan are checked like any other request.
export async function realtimeAccess(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id);
  if (!realtimeEnabled) return { enabled: false as const };
  const capability: Record<string, string[]> = {
    [channels.all(tenant)]: ['subscribe'],
    [channels.user(tenant, actor.id)]: ['subscribe'],
    // Presence is keyed by the token's client id (the member's id), so nobody can appear online as someone else.
    [channels.online(tenant)]: ['presence', 'subscribe'],
  };
  const calls = workspace.permissions.includes('calls');
  if (calls && workspace.role !== 'agent') capability[channels.floor(tenant)] = ['subscribe'];
  if (workspace.permissions.includes('barge')) {
    await enterTenant(db, tenant);
    const { rows } = await db.query(`SELECT id FROM dashboard.calls WHERE tenant_id = $1 AND barged_by = $2
      AND (status IN ('active', 'hold') OR ended_at > now() - interval '1 minute') LIMIT 5`, [tenant, actor.id]);
    for (const { id } of rows) capability[channels.call(tenant, id)] = ['subscribe'];
  }
  const simulation = calls && process.env.DEMO_SIMULATION === '1';
  if (simulation) capability[channels.pulse(tenant)] = ['presence', 'subscribe'];
  return { enabled: true as const, simulation, tokenRequest: tokenRequest(actor.id, capability) };
}

// Events that only say "this changed" collapse to the last one per channel within a batch.
const collapsible = new Set(['floor', 'barge', 'campaigns', 'conversations', 'context', 'exports', 'read', 'dm-read']);

function coalesce(events: LiveEvent[]) {
  const last = new Map<string, number>();
  events.forEach((event, index) => { if (collapsible.has(event.name)) last.set(event.channel + '\n' + event.name, index); });
  return events.filter((event, index) => !collapsible.has(event.name) || last.get(event.channel + '\n' + event.name) === index);
}

const authorization = () => 'Basic ' + Buffer.from(key).toString('base64');

// Ably batch publish (POST /messages): one request for many channels.
export async function publish(events: LiveEvent[]) {
  const specs = coalesce(events).map(({ channel, name, data }) => {
    let encoded = JSON.stringify(data ?? {});
    if (encoded.length > maxData) encoded = JSON.stringify({ stale: true });
    return { channels: [channel], messages: [{ name, data: encoded, encoding: 'json' }] };
  });
  for (let start = 0; start < specs.length; start += 50) {
    const res = await fetch(restUrl + '/messages', {
      method: 'POST',
      headers: { authorization: authorization(), 'content-type': 'application/json' },
      body: JSON.stringify(specs.slice(start, start + 50)),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error('realtime_publish_failed', res.status);
  }
}

// Revokes a member's tokens after their role or access changes, so their browser fetches a new token with the
// right channels. This works only when the key has "Revocable tokens" turned on in Ably; otherwise tokens lapse
// within tokenTtl, and the browser's next renewal already gets the new channels.
export async function revokeTokens(user: string) {
  if (!realtimeEnabled) return;
  const res = await fetch(`${restUrl}/keys/${encodeURIComponent(keyName)}/revokeTokens`, {
    method: 'POST',
    headers: { authorization: authorization(), 'content-type': 'application/json' },
    body: JSON.stringify({ targets: ['clientId:' + user] }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
  if (res && !res.ok && res.status !== 400) console.error('realtime_revoke_failed', res.status);
}

// Keeps a serverless function alive until background work finishes (Vercel's waitUntil). Locally the process
// stays up anyway.
export function background(work: Promise<unknown>) {
  const handled = work.catch((error) => console.error('background_failed', (error as { code?: string }).code ?? 'internal'));
  const request = (globalThis as { [key: symbol]: { get?: () => { waitUntil?: (p: Promise<unknown>) => void } } | undefined })[
    Symbol.for('@vercel/request-context')]?.get?.();
  request?.waitUntil?.(handled);
}

if (realtimeEnabled) setDispatcher((events) => background(publish(events)));
