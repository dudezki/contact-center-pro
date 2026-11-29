// Live updates in the browser (server/realtime.ts has the server side and the channel list).
// After a workspace opens, the app asks the API whether live updates are on. If they are, it opens one WebSocket to
// Ably with a token the API signed for this member, and pages listen to their channels instead of polling.
// If they are off, or the connection is down, `live.status` is not 'live' and pages keep their polling timers,
// so nothing depends on Ably being reachable. The Ably client is loaded only when live updates are on.
import { reactive } from 'vue';
import type { RealtimeClient, TokenRequest } from 'ably';
import { api, type CallFloor } from './api';

type Access = { enabled: false } | { enabled: true; simulation: boolean; tokenRequest: TokenRequest };
type Handler = (data: any) => void;
type Client = RealtimeClient;

export const live = reactive({ status: 'off' as 'off' | 'connecting' | 'live' | 'down', tenant: '', user: '' });
export const isLive = () => live.status === 'live';

let client: Client | undefined;
let generation = 0;
let simulation = false;
const listeners = new Map<string, Set<{ name: string; handler: Handler }>>();
const resumed = new Set<() => void>();

export const channel = {
  all: () => `t:${live.tenant}:all`,
  floor: () => `t:${live.tenant}:floor`,
  user: () => `t:${live.tenant}:u:${live.user}`,
  call: (id: string) => `t:${live.tenant}:call:${id}`,
  pulse: () => `t:${live.tenant}:pulse`,
  online: () => `t:${live.tenant}:online`,
};

const access = (tenant: string) => api<Access>(`/api/tenants/${tenant}/realtime`);

function attach(name: string, entry: { name: string; handler: Handler }) {
  void client?.channels.get(name).subscribe(entry.name, (message) => entry.handler(message.data)).catch(() => {
    // Not allowed yet (a call joined after the token was issued) or a network problem: reauthorize() retries.
  });
}

// Opens the live connection for a workspace. Safe to call again for the same workspace.
export async function connect(tenant: string, user: string) {
  if (live.tenant === tenant && live.user === user && live.status !== 'off') return;
  disconnect();
  const mine = ++generation;
  live.tenant = tenant; live.user = user;
  let first: Access;
  try { first = await access(tenant); } catch { return; }
  if (mine !== generation || !first.enabled) return;
  live.status = 'connecting';
  simulation = first.simulation;
  const { BaseRealtime, WebSocketTransport, FetchRequest, RealtimePresence } = await import('ably/modular');
  if (mine !== generation) return;
  let initial: TokenRequest | undefined = first.tokenRequest;
  client = new BaseRealtime({
    clientId: user,
    // Renewals ask the API again, which re-checks membership and recomputes the channels this member may use.
    authCallback: (_params, done) => {
      const ready = initial;
      initial = undefined;
      if (ready) { done(null, ready); return; }
      access(tenant).then(
        (next) => next.enabled ? done(null, next.tokenRequest) : done('Live updates are off', null),
        () => done('Could not renew the live connection', null));
    },
    plugins: { WebSocketTransport, FetchRequest, RealtimePresence },
  });
  let wasLive = false;
  client.connection.on((change) => {
    if (mine !== generation) return;
    if (change.current === 'connected') {
      live.status = 'live';
      // Anything published while the connection was down was missed: let pages re-read once.
      if (wasLive) resumed.forEach((fn) => fn());
      wasLive = true;
    } else if (change.current !== 'connecting' || wasLive) {
      live.status = 'down';
    }
  });
  for (const [name, entries] of listeners) entries.forEach((entry) => attach(name, entry));
  for (const name of rooms.keys()) attachRoom(name);
}

export function disconnect() {
  generation++;
  rooms.forEach((fns) => fns.forEach((fn) => fn([])));
  stopPulse();
  client?.close();
  client = undefined;
  live.status = 'off'; live.tenant = ''; live.user = '';
}

// Listens for one event on a channel, now and across reconnects. Returns the function that stops listening.
export function listen(name: string, event: string, handler: Handler) {
  const entry = { name: event, handler };
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name)!.add(entry);
  attach(name, entry);
  return () => {
    const entries = listeners.get(name);
    entries?.delete(entry);
    if (!entries?.size) {
      listeners.delete(name);
      const open = client?.channels.get(name);
      if (open) { open.unsubscribe(); void open.detach().catch(() => {}); }
    } else {
      client?.channels.get(name).unsubscribe(event);
      entries.forEach((other) => attach(name, other));
    }
  };
}

// Presence: this browser announces its member on a room and hears who else is there (by member id). Ably keys
// presence by the token's client id, so nobody can appear as someone else. Without live updates the list is empty.
const rooms = new Map<string, Set<(ids: string[]) => void>>();
function attachRoom(name: string) {
  if (!client) return;
  const room = client.channels.get(name);
  const refresh = () => room.presence.get().then((members) => {
    const ids = [...new Set(members.map((member) => member.clientId))];
    rooms.get(name)?.forEach((fn) => fn(ids));
  }, () => {});
  void room.presence.subscribe(() => { void refresh(); }).then(refresh, () => {});
  void room.presence.enter().catch(() => {});
}
export function followPresence(name: string, fn: (ids: string[]) => void) {
  const first = !rooms.has(name);
  if (first) rooms.set(name, new Set());
  rooms.get(name)!.add(fn);
  if (first) attachRoom(name);
  return () => {
    const fns = rooms.get(name);
    fns?.delete(fn);
    if (fns?.size) return;
    rooms.delete(name);
    const room = client?.channels.get(name);
    if (room) { room.presence.unsubscribe(); void room.presence.leave().catch(() => {}); }
  };
}

// Runs after the connection comes back from an outage.
export function onResume(fn: () => void) {
  resumed.add(fn);
  return () => resumed.delete(fn);
}

// Gets a fresh token, for example right after joining a call, so its transcript channel is allowed.
export async function reauthorize() {
  if (!client) return;
  try {
    await client.auth.authorize();
    for (const name of listeners.keys()) {
      const open = client.channels.get(name);
      if (open.state === 'failed' || open.state === 'detached') {
        void open.attach().catch(() => {});
        listeners.get(name)!.forEach((entry) => attach(name, entry));
      }
    }
  } catch { /* The connection keeps its current token; pages fall back to polling if it drops. */ }
}

// Whole-floor viewers get the shared floor and work out their own barge rights; the server checks every barge.
type SharedCall = CallFloor['calls'][number] & { lineId: string | null; bargedById: string | null };
export function projectFloor(data: Omit<CallFloor, 'me' | 'calls'> & { calls: SharedCall[] }, me: string, permissions: string[]): CallFloor {
  return {
    ...data,
    me: null,
    calls: data.calls.map(({ lineId, bargedById, ...call }) => ({
      ...call,
      barging: bargedById === me,
      canBarge: permissions.includes('barge') && ['active', 'hold'].includes(call.status) && !bargedById && lineId === me,
    })),
  };
}

// The newest floor for the open workspace, shared by the Call dashboard and the call quick view.
const floorWatchers = new Set<(floor: CallFloor) => void>();
export function onFloor(fn: (floor: CallFloor) => void) {
  floorWatchers.add(fn);
  return () => floorWatchers.delete(fn);
}
export function shareFloor(floor: CallFloor) { floorWatchers.forEach((fn) => fn(floor)); }

// Demo simulator (DEMO_SIMULATION=1). Without polling nothing would advance the synthetic calls on Vercel, so the
// open Call dashboards of a workspace elect one tab (by Ably presence) that sends a light request every 4 seconds.
let pulsing: { leave: () => void } | undefined;
export function startPulse() {
  if (pulsing || !client || !simulation) return;
  const tenant = live.tenant;
  const room = client.channels.get(channel.pulse());
  let timer: number | undefined;
  const elect = async () => {
    const members = await room.presence.get().catch(() => []);
    const ids = members.map((member) => member.connectionId).sort();
    const leader = !document.hidden && ids[0] === client?.connection.id;
    if (leader && !timer) {
      timer = window.setInterval(() => { if (!document.hidden) void api(`/api/tenants/${tenant}/pulse`).catch(() => {}); }, 4000);
    } else if (!leader && timer) {
      window.clearInterval(timer); timer = undefined;
    }
  };
  // A hidden tab leaves, so a tab someone is looking at takes over.
  const visibility = () => { void (document.hidden ? room.presence.leave() : room.presence.enter()).catch(() => {}).then(elect); };
  void room.presence.subscribe(() => { void elect(); });
  if (!document.hidden) void room.presence.enter().catch(() => {}).then(elect);
  document.addEventListener('visibilitychange', visibility);
  pulsing = {
    leave: () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      room.presence.unsubscribe();
      void room.presence.leave().catch(() => {});
    }
  };
}
export function stopPulse() { pulsing?.leave(); pulsing = undefined; }
