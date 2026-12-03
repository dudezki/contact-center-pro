// Live state of the Inbound and Outbound campaign lists (docs/10-campaign-setup.md, "Live calls in the lists").
// Pure functions over the list rows, so the rules are unit tested (tests/campaign-live.test.ts) and the table only
// renders them. "Live" means at least one call is ringing or connected now (server/campaigns.ts, onCall); wrap-up
// does not count because the caller has gone.

export type LiveRow = {
  name: string; direction: 'inbound' | 'outbound'; status: 'draft' | 'active' | 'paused' | 'completed';
  onCall: number; onCallSince: string | null; pacing: number | null;
  number?: string | null; queue?: string; manager?: string; aiAgent?: string | null;
};
export type ListFilter = 'all' | 'live' | 'running' | 'paused' | 'completed';
export const listFilters: { key: ListFilter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'live', label: 'Live' }, { key: 'running', label: 'Running' },
  { key: 'paused', label: 'Paused/Draft' }, { key: 'completed', label: 'Completed' }
];

export const isLive = (row: Pick<LiveRow, 'onCall'>) => row.onCall > 0;

// m:ss under an hour, h:mm:ss after; never negative (clock skew between server and browser).
export function clockText(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

// Seconds the longest live call has run, at `now` (browser ms already corrected to server time). Null when idle.
export function longestSeconds(row: Pick<LiveRow, 'onCall' | 'onCallSince'>, now: number) {
  if (!isLive(row) || !row.onCallSince) return null;
  const since = Date.parse(row.onCallSince);
  return Number.isNaN(since) ? null : Math.max(0, Math.floor((now - since) / 1000));
}

// "{n} on call · {longest mm:ss}" next to a live campaign's name.
export function liveChip(row: Pick<LiveRow, 'onCall' | 'onCallSince'>, now: number) {
  if (!isLive(row)) return null;
  const longest = longestSeconds(row, now);
  return `${row.onCall} on call` + (longest === null ? '' : ` · ${clockText(longest)}`);
}

export function matchesFilter(row: LiveRow, filter: ListFilter) {
  switch (filter) {
    case 'all': return true;
    case 'live': return isLive(row);
    case 'running': return row.status === 'active';
    case 'paused': return row.status === 'paused' || row.status === 'draft';
    case 'completed': return row.status === 'completed';
  }
}

export function matchesSearch(row: LiveRow, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const digits = needle.replace(/\D/g, '');
  return [row.name, row.queue, row.manager, row.aiAgent].some((value) => value?.toLowerCase().includes(needle))
    || (!!digits && !!row.number && row.number.replace(/\D/g, '').includes(digits));
}

export function filterCounts(rows: LiveRow[]) {
  return Object.fromEntries(listFilters.map(({ key }) => [key, rows.filter((row) => matchesFilter(row, key)).length])) as Record<ListFilter, number>;
}

export const visibleRows = <T extends LiveRow>(rows: T[], filter: ListFilter, query: string) =>
  rows.filter((row) => matchesFilter(row, filter) && matchesSearch(row, query));

// The "Live campaign calls" stat card: the count, and its caption per direction.
// Inbound: "{campaigns} campaign(s) · longest {mm:ss}". Outbound: "{busy} of {total} lines busy", where the lines are
// the pacing of running campaigns plus any line still busy on a campaign that was paused mid-call.
export function liveSummary(rows: LiveRow[], direction: 'inbound' | 'outbound', now: number) {
  const live = rows.filter(isLive);
  const calls = rows.reduce((sum, row) => sum + row.onCall, 0);
  if (direction === 'outbound') {
    const lines = rows.reduce((sum, row) => sum + (row.status === 'active' ? row.pacing ?? 0 : row.onCall), 0);
    return { calls, live: live.length, caption: `${calls} of ${lines} ${lines === 1 ? 'line' : 'lines'} busy` };
  }
  const longest = live.reduce<number | null>((max, row) => {
    const seconds = longestSeconds(row, now);
    return seconds !== null && (max === null || seconds > max) ? seconds : max;
  }, null);
  const caption = `${live.length} ${live.length === 1 ? 'campaign' : 'campaigns'}` + (longest === null ? '' : ` · longest ${clockText(longest)}`);
  return { calls, live: live.length, caption };
}

// The row menu's status action: Start a draft, Pause a running campaign, Resume a paused one.
export function toggleAction(status: LiveRow['status']): { label: 'Start' | 'Pause' | 'Resume'; to: 'active' | 'paused' } | null {
  if (status === 'draft') return { label: 'Start', to: 'active' };
  if (status === 'active') return { label: 'Pause', to: 'paused' };
  if (status === 'paused') return { label: 'Resume', to: 'active' };
  return null;
}
