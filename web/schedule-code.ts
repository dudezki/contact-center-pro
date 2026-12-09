// Schedule template codes (docs/28-attendance-payroll.md, "Schedule templates"): 001-HR080017000-00 is sequence 001,
// department HR, 08:00 to 17:00, 0 = ends the same day, variant 00. The database builds the real code
// (dashboard.hr_template_code, migration 051); this mirrors it for the live preview in the New template drawer.
export function templateCode(input: { seq?: number | null; dept: string; starts: string; ends: string; variant: number }) {
  const seq = input.seq ? String(input.seq).padStart(3, '0') : '###';
  const dept = input.dept.trim().toUpperCase() || 'DEPT';
  const time = (value: string) => /^\d{2}:\d{2}$/.test(value) ? value.replace(':', '') : '----';
  const next = /^\d{2}:\d{2}$/.test(input.starts) && /^\d{2}:\d{2}$/.test(input.ends) ? (input.ends <= input.starts ? '1' : '0') : '-';
  const variant = Number.isInteger(input.variant) && input.variant >= 0 && input.variant <= 99 ? String(input.variant).padStart(2, '0') : '--';
  return `${seq}-${dept}${time(input.starts)}${time(input.ends)}${next}-${variant}`;
}

const names = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const weekdayNames = names.slice(1);
// [1,2,3,4,5] → "Mon–Fri"; [1,3,5] → "Mon, Wed, Fri". ISO days, 1 = Monday.
export function weekdayLabel(days: number[]) {
  const sorted = [...days].sort((a, b) => a - b);
  const run = sorted.length > 2 && sorted.every((day, i) => i === 0 || day === sorted[i - 1]! + 1);
  return run ? `${names[sorted[0]!]}–${names[sorted.at(-1)!]}` : sorted.map((day) => names[day]).join(', ');
}

// 47 → "47m", 134 → "2h": the My time chip's short worked time.
export const shortWorked = (minutes: number) => minutes < 60 ? `${Math.max(0, Math.floor(minutes))}m` : `${Math.floor(minutes / 60)}h`;
