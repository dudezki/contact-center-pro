// Voice backend adapters (docs/15-voice-agent.md). The app keeps one voice profile per agent
// (server/voice-profile.ts) and one worker API (server/voice.ts); an adapter only knows how to put a person and the
// agent on the same call with a given provider: a browser test, and an outbound test call to a phone. Answering
// inbound phone calls is the provider's own routing (a LiveKit dispatch rule, for example) pointed at the worker.
//
// LiveKit is the one adapter today. Vapi is listed so a workspace can see where it will plug in, but it cannot be
// chosen until its adapter exists.
import { AccessToken, AgentDispatchClient, RoomAgentDispatch, RoomConfiguration, SipClient } from 'livekit-server-sdk';
import { reject, type Client } from './db.ts';

export type BrowserGrant = { url: string; token: string };
export type BackendInfo = { key: string; label: string; supported: boolean; detail: string };

export const backends: BackendInfo[] = [
  { key: 'livekit', label: 'LiveKit', supported: true, detail: 'Browser tests, inbound phone numbers and outbound test calls through a SIP trunk.' },
  { key: 'vapi', label: 'Vapi', supported: false, detail: 'Adapter not built yet. The voice profile is ready for it.' },
];
export const supportedBackend = (key: string) => backends.some((item) => item.key === key && item.supported);

// ---- LiveKit ---------------------------------------------------------------------------------------------------
export type LiveKitAccess = { url: string; apiKey: string; apiSecret: string };
// Where the room lives, and the agent dispatched into it: the platform's worker in the platform's project, or the
// workspace's own worker in its own project (docs/15-voice-agent.md, "Bring your own LiveKit").
export type VoiceAccess = LiveKitAccess & { source: 'workspace' | 'platform'; agent: string };
export const agentName = process.env.VOICE_AGENT_NAME || 'cc-voice-agent';
// The name agent/ registers under unless its VOICE_AGENT_NAME says otherwise.
export const DEFAULT_WORKER_NAME = 'cc-voice-agent';
// The published worker image a workspace deploys in its own LiveKit project (.github/workflows/voice-agent-image.yml).
export const workerImage = /^[\w.-]+(?:\/[\w.-]+)+(?::[\w.-]+)?$/.test(process.env.VOICE_AGENT_IMAGE ?? '')
  ? process.env.VOICE_AGENT_IMAGE! : 'ghcr.io/dudezki/contact-center-voice-agent:latest';

// Filled in by the telephony provider setup (server/telephony.ts registers it).
let workspaceLiveKit: (db: Client, tenant: string) => Promise<LiveKitAccess | undefined> = async () => undefined;
export function useWorkspaceLiveKit(lookup: typeof workspaceLiveKit) { workspaceLiveKit = lookup; }

// The workspace's own LiveKit connection (Settings → Integrations → Telephony), or the platform's LiveKit project
// from LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET when the workspace has none.
export async function liveKitFor(db: Client, tenant: string): Promise<(LiveKitAccess & { source: VoiceAccess['source'] }) | undefined> {
  const workspace = await workspaceLiveKit(db, tenant);
  // Browsers connect over WebSocket; a connection may store the https:// form of the same address.
  if (workspace) return { ...workspace, url: workspace.url.replace(/^http(s?):\/\//, 'ws$1://').replace(/\/$/, ''), source: 'workspace' };
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret } = process.env;
  if (url && apiKey && apiSecret && /^wss?:\/\/[\w.-]+(?::\d+)?\/?$/.test(url)) return { url: url.replace(/\/$/, ''), apiKey, apiSecret, source: 'platform' };
  return undefined;
}

// Resolves the workspace's backend to what the adapter needs. Runs inside the request's transaction, under the
// control role. `ownAgent` is the agent name saved in the workspace's voice settings, used with its own project.
export async function backendAccess(db: Client, tenant: string, backend: string, ownAgent: string | null): Promise<VoiceAccess> {
  if (!supportedBackend(backend)) reject(409, 'voice_backend_unsupported');
  const access = await liveKitFor(db, tenant);
  if (!access) return reject(409, 'livekit_not_connected');
  return { ...access, agent: access.source === 'workspace' ? ownAgent || DEFAULT_WORKER_NAME : agentName };
}

const dispatchMetadata = (voiceToken: string) => JSON.stringify({ voiceToken });

// A browser participant's token for one room. The room configuration dispatches the agent with the start token.
export async function browserGrant(access: VoiceAccess, room: string, identity: string, name: string, voiceToken: string): Promise<BrowserGrant> {
  const token = new AccessToken(access.apiKey, access.apiSecret, { identity, name, ttl: '15m' });
  token.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: true });
  token.roomConfig = new RoomConfiguration({ agents: [new RoomAgentDispatch({ agentName: access.agent, metadata: dispatchMetadata(voiceToken) })] });
  return { url: access.url, token: await token.toJwt() };
}

// Rings a phone through the workspace's SIP outbound trunk and, once it is answered, sends the agent into the room.
// Runs outside any database transaction: it waits for the person to pick up (up to about 40 seconds).
export async function dialOut(access: VoiceAccess, request: { room: string; trunk: string; number: string; voiceToken: string; maxSeconds: number }) {
  const host = access.url.replace(/^ws(s?):\/\//, 'http$1://');
  const sip = new SipClient(host, access.apiKey, access.apiSecret);
  try {
    await sip.createSipParticipant(request.trunk, request.number, request.room, {
      participantIdentity: 'phone-test', participantName: 'Test call (phone)', hidePhoneNumber: true,
      ringingTimeout: 30, maxCallDuration: request.maxSeconds, waitUntilAnswered: true, timeout: 40,
    });
  } catch (error) {
    const text = String((error as Error)?.message ?? '');
    if (/busy|declin|no.?answer|timeout|deadline|486|480|408|603/i.test(text)) return reject(409, 'phone_not_answered');
    console.error('voice_dial_failed', text.slice(0, 200));
    return reject(502, 'voice_dial_failed');
  }
  await new AgentDispatchClient(host, access.apiKey, access.apiSecret).createDispatch(request.room, access.agent, { metadata: dispatchMetadata(request.voiceToken) })
    .catch((error) => { console.error('voice_dispatch_failed', String((error as Error)?.message ?? '').slice(0, 200)); reject(502, 'voice_dial_failed'); });
}
