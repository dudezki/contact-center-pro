// Live-update events raised while a database transaction runs. They are held until the transaction commits,
// so a browser never hears about a change that was rolled back, and dropped if it does not commit.
// server/db.ts opens a batch for each transaction; server/realtime.ts registers the dispatcher that publishes them.
import { AsyncLocalStorage } from 'node:async_hooks';

export type LiveEvent = { channel: string; name: string; data: unknown };

const pending = new AsyncLocalStorage<LiveEvent[]>();
let dispatcher: ((events: LiveEvent[]) => void) | undefined;

export function setDispatcher(dispatch: (events: LiveEvent[]) => void) { dispatcher = dispatch; }

// Queues an event in the current transaction, or sends it at once outside one.
export function emit(channel: string, name: string, data: unknown = {}) {
  const batch = pending.getStore();
  if (batch) batch.push({ channel, name, data });
  else dispatch([{ channel, name, data }]);
}

export function dispatch(events: LiveEvent[]) {
  if (events.length && dispatcher) dispatcher(events);
}

// Runs work with its own batch and returns the events it queued, for the caller to dispatch after commit.
export async function collect<T>(work: () => Promise<T>): Promise<{ result: T; events: LiveEvent[] }> {
  const events: LiveEvent[] = [];
  const result = await pending.run(events, work);
  return { result, events };
}
