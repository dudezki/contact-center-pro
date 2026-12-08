// Formatting shared by the attendance pages (web/Attendance.vue, web/Payroll.vue). Times show in the workspace's
// HR time zone, not the browser's, so a supervisor abroad reads the same DTR as the floor (docs/27).

export const statusLabels: Record<string, string> = {
  present: 'Present', on_clock: 'On the clock', on_break: 'On break', absent: 'Absent', not_in: 'Not in yet', upcoming: 'Upcoming',
  leave: 'On leave', rest: 'Rest day', rest_day_work: 'Rest-day work'
};
export const statusClass: Record<string, string> = {
  present: 'is-closed', on_clock: 'is-ready', on_break: 'is-pending', absent: 'is-open', not_in: 'is-pending', upcoming: 'is-canceled',
  leave: 'is-canceled', rest: 'is-canceled', rest_day_work: 'is-ready'
};
export const leaveLabels: Record<string, string> = { vacation: 'Vacation', sick: 'Sick', emergency: 'Emergency', unpaid: 'Unpaid' };
export const requestClass: Record<string, string> = { pending: 'is-pending', approved: 'is-closed', rejected: 'is-open', cancelled: 'is-canceled' };

// 95 → "1h 35m"; 0 → "–" so empty cells stay quiet.
export function duration(minutes: number | null | undefined) {
  if (!minutes) return '–';
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}
export const hours = (minutes: number) => (minutes / 60).toFixed(minutes % 60 ? 1 : 0);

export function clockTime(iso: string | null | undefined, timeZone: string) {
  if (!iso) return '–';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
}
export function dayLabel(date: string, withYear = false) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
}
export function rangeLabel(starts: string, ends: string) {
  const a = new Date(starts + 'T00:00:00Z'), b = new Date(ends + 'T00:00:00Z');
  const short = (d: Date, year: boolean) => d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  return `${short(a, a.getUTCFullYear() !== b.getUTCFullYear())} – ${short(b, true)}`;
}
export function money(value: number | null | undefined, currency: string) {
  if (value === null || value === undefined) return '–';
  try { return value.toLocaleString([], { style: 'currency', currency }); } catch { return `${currency} ${value.toFixed(2)}`; }
}

// The minutes a time zone is ahead of UTC at an instant.
function offset(at: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  return (Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!) - at) / 60_000;
}
// A wall time on a date in the workspace's zone, as an ISO instant. Checked twice so a DST change between the
// guess and the answer still lands on the right hour.
export function zonedIso(date: string, time: string, timeZone: string) {
  const [y, mo, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y!, mo! - 1, d!, h!, mi!);
  let at = wall - offset(wall, timeZone) * 60_000;
  at = wall - offset(at, timeZone) * 60_000;
  return new Date(at).toISOString();
}
export function addDays(date: string, days: number) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
// The date of an instant in the workspace's zone.
export function zonedDate(iso: string, timeZone: string) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone });
}

// Pay period keys: the API takes "starts~ends"; page addresses use "starts-to-ends" so they stay plain slugs.
export const periodSlug = (key: string) => key.replace('~', '-to-');
export const periodKey = (slug: string) => /^\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}$/.test(slug) ? slug.replace('-to-', '~') : '';
