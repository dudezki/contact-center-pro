<script setup lang="ts">
// Attendance (docs/28-attendance-payroll.md): /time-clock is everyone's own clock, DTR and requests; /attendance is
// the floor for HR, managers and supervisors (today's board). The server decides scope: managers and supervisors see
// their direct reports, HR and admins everyone. Leave, corrections and overtime are decided in the approvals inbox
// (docs/27-approvals.md); a request answers 202 (HeldError) and web/approvals.ts says it was sent.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, HeldError } from './api';
import { approvalState } from './approvals';
import { roleLabel } from './labels';
import { toast } from './toasts';
import { channel, listen } from './realtime';
import { addDays, clockTime, dayLabel, duration, hours, leaveLabels, rangeLabel, requestClass, statusClass, statusLabels, zonedDate, zonedIso } from './attendance-format';

type Entry = { id: string; kind: 'work' | 'break'; startedAt: string; endedAt: string | null; source: string };
type Day = {
  date: string; status: string; restDay: boolean; open: boolean; firstIn: string | null; lastOut: string | null;
  scheduledMinutes: number; workedMinutes: number; breakMinutes: number; regularMinutes: number; lateMinutes: number; undertimeMinutes: number; overbreakMinutes: number;
  otWorkedMinutes: number; otMinutes: number; otPendingMinutes: number; ndMinutes: number; ndOtMinutes: number; leaveMinutes: number; leavePaid: boolean;
  shifts: { id: string; kind: string; label: string; breakMinutes: number }[]; entries: Entry[]; overtime: { minutes: number; status: string } | null; locked: boolean;
  otRequested: boolean;
};
type Totals = { days: number; absentDays: number; lateDays: number; workedMinutes: number; regularMinutes: number; lateMinutes: number; undertimeMinutes: number;
  overbreakMinutes: number; otMinutes: number; restDayMinutes: number; otPendingMinutes: number; ndMinutes: number; ndOtMinutes: number; ndRestDayMinutes: number;
  paidLeaveMinutes: number; unpaidLeaveMinutes: number };
type Correction = { id: string; workDate: string; action: string; kind: string; startedAt: string | null; endedAt: string | null; reason: string; status: string; decisionNote?: string; approvalId?: string | null };
type Leave = { id: string; type: string; starts: string; ends: string; days: number; paid: boolean; reason: string; status: string; approvalId: string | null };
type Clock = {
  timezone: string; today: string; period: { starts: string; ends: string }; graceMinutes: number; status: 'off' | 'working' | 'break'; since: string | null;
  workDate: string | null; todayDay: Day | null; days: Day[]; totals: Totals; corrections: Correction[]; leave: Leave[];
  allowances: Record<string, { days: number; used: number }>; hasPresence: boolean; presence: string | null;
};
type BoardRow = { id: string; name: string; slug: string | null; role: string; status: string; shift: string | null; firstIn: string | null; lastOut: string | null;
  lateMinutes: number; workedMinutes: number; otPendingMinutes: number; ndMinutes: number };
type Board = { date: string; timezone: string; rows: BoardRow[]; counts: { scheduled: number; onClock: number; onBreak: number; late: number; absent: number; notIn: number; leave: number } };
type Dtr = { employee: { id: string; name: string; role: string } | null; timezone: string; from: string; to: string; canEdit: boolean;
  days: Day[]; totals: Totals; corrections: Correction[] };

const props = defineProps<{ tenant: string; page: 'time-clock' | 'attendance' }>();
const emit = defineEmits<{ drawer: [open: boolean]; navigate: [url: string] }>();

const base = computed(() => `/api/tenants/${props.tenant}`);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const mine = ref<Clock>();
const board = ref<Board>();
const problem = ref('');
const busy = ref(false);
const boardDate = ref('');
let controller = new AbortController();

async function load() {
  controller.abort(); controller = new AbortController();
  const signal = controller.signal;
  try {
    if (props.page === 'time-clock') {
      mine.value = await api<Clock>(`${base.value}/time-clock`, 'GET', {}, signal);
    } else {
      // The board opens on the workspace's own today: ask for the browser's date first, then follow the server's.
      board.value = await api<Board>(`${base.value}/attendance/${boardDate.value || zonedDate(new Date().toISOString(), board.value?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)}`, 'GET', {}, signal);
      if (!boardDate.value) boardDate.value = board.value.date;
    }
    problem.value = '';
  } catch (reason) {
    if (!signal.aborted) problem.value = describe(reason);
  }
}
// Live updates when Ably is on; a slow poll otherwise, and so a running clock's minutes keep moving.
let timer: ReturnType<typeof setInterval> | undefined;
let stop: (() => void) | undefined;
onMounted(() => {
  void load();
  timer = setInterval(() => { if (!busy.value && !document.hidden) void load(); }, 60_000);
  stop = listen(channel.all(), 'attendance', () => { if (!busy.value) void load(); });
});
onBeforeUnmount(() => { controller.abort(); clearInterval(timer); stop?.(); });
watch(() => props.page, () => { problem.value = ''; void load(); });

const tz = computed(() => mine.value?.timezone ?? board.value?.timezone ?? 'UTC');
const at = (iso: string | null | undefined) => clockTime(iso, tz.value);
const span = (startedAt: string | null, endedAt: string | null) => `${at(startedAt)}–${endedAt ? at(endedAt) : 'now'}`;
const shiftText = (day: Day) => day.shifts.filter((shift) => shift.kind !== 'leave').map((shift) => shift.label).join(', ') || (day.status === 'leave' ? 'Leave' : 'Rest day');
// Overtime counts once approved; until then it shows as waiting (sent) or not sent yet.
const ot = (day: Day) => day.otPendingMinutes
  ? `${duration(day.otMinutes) === '–' ? '' : duration(day.otMinutes) + ' + '}${duration(day.otPendingMinutes)} ${day.otRequested ? 'waiting' : 'not sent'}`
  : duration(day.otMinutes);
const canAskOvertime = (day: Day) => day.otPendingMinutes > 0 && !day.otRequested && !day.open && !day.locked;
// A request the server holds for approval comes back as HeldError: sent, not failed (web/approvals.ts says so).
const sent = (reason: unknown) => reason instanceof HeldError;

// ---------- My time ----------
const clockLabel = computed(() => {
  const data = mine.value;
  if (!data) return '';
  if (data.status === 'working') return `Working since ${at(data.since)}`;
  if (data.status === 'break') return `On break since ${at(data.since)}`;
  return 'Off the clock';
});
const todayShift = computed(() => {
  const day = mine.value?.todayDay;
  if (!day) return 'Nothing scheduled today';
  const shifts = day.shifts.filter((shift) => shift.kind !== 'leave');
  if (day.status === 'leave') return 'On leave today';
  return shifts.length ? `Shift ${shifts.map((shift) => shift.label).join(', ')}` + (shifts[0]!.breakMinutes ? ` · ${shifts[0]!.breakMinutes} min break` : '') : 'Rest day';
});
const presenceNote: Record<string, string> = { available: 'Your status is Available.', break: 'Your status is On break.', offline: 'Your status is Offline.' };
async function punch(action: 'in' | 'break_start' | 'break_end' | 'out') {
  busy.value = true;
  try {
    const result = await api<{ overtime: string | null }>(`${base.value}/time-clock`, 'POST', { action });
    const done = { in: 'Clocked in.', break_start: 'Break started.', break_end: 'Break ended. Welcome back.', out: 'Clocked out. See you next shift.' }[action];
    toast.success(result.overtime ? 'Clocked out. Your overtime was sent for approval.' : done);
    busy.value = false;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

// Correction drawer: the person's own (pending until decided), or HR's direct edit for someone else.
type CorrectionForm = { userId: string | null; name: string; workDate: string; action: 'add' | 'change' | 'remove'; entryId: string; kind: 'work' | 'break';
  starts: string; ends: string; reason: string; apply: boolean; entries: Entry[] };
const correction = ref<CorrectionForm>();
const actionOptions: SelectOption[] = [{ value: 'add', label: 'Add a missing entry' }, { value: 'change', label: 'Change an entry' }, { value: 'remove', label: 'Remove an entry' }];
const kindOptions: SelectOption[] = [{ value: 'work', label: 'Work' }, { value: 'break', label: 'Break' }];
const wall = (iso: string | null) => iso ? at(iso) : '';
function openCorrection(day?: Day, person?: { id: string; name: string }, apply = false) {
  const date = day?.date ?? mine.value?.today ?? addDays(new Date().toISOString().slice(0, 10), -1);
  const entries = (day?.entries ?? []).filter((entry) => entry.endedAt);
  const first = entries[0];
  correction.value = { userId: person?.id ?? null, name: person?.name ?? '', workDate: date, action: first ? 'change' : 'add', entryId: first?.id ?? '', kind: first?.kind ?? 'work',
    starts: wall(first?.startedAt ?? null) || (day?.shifts[0]?.label.slice(0, 5) ?? '09:00'), ends: wall(first?.endedAt ?? null) || (day?.shifts[0]?.label.slice(6, 11) ?? '18:00'),
    reason: '', apply, entries };
}
const entryOptions = computed<SelectOption[]>(() => (correction.value?.entries ?? []).map((entry) => ({ value: entry.id, label: `${entry.kind === 'work' ? 'Work' : 'Break'} ${span(entry.startedAt, entry.endedAt)}` })));
watch(() => correction.value?.entryId, (id) => {
  const form = correction.value;
  const entry = form?.entries.find((item) => item.id === id);
  if (form && entry) { form.kind = entry.kind; form.starts = wall(entry.startedAt); form.ends = wall(entry.endedAt); }
});
const correctionDays = computed<SelectOption[]>(() => {
  if (correction.value?.userId) return [];
  return (mine.value?.days ?? []).filter((day) => !day.locked).map((day) => ({ value: day.date, label: dayLabel(day.date) }));
});
watch(() => correction.value?.workDate, (date) => {
  const form = correction.value;
  if (!form || form.userId || !date) return;
  const day = mine.value?.days.find((item) => item.date === date);
  form.entries = (day?.entries ?? []).filter((entry) => entry.endedAt);
  if (!form.entries.some((entry) => entry.id === form.entryId)) { form.entryId = form.entries[0]?.id ?? ''; if (!form.entryId) form.action = 'add'; }
});
async function sendCorrection() {
  const form = correction.value;
  if (!form) return;
  const startedAt = zonedIso(form.workDate, form.starts, tz.value);
  // An end at or before the start runs past midnight, as overnight shifts do.
  const endedAt = zonedIso(form.ends <= form.starts ? addDays(form.workDate, 1) : form.workDate, form.ends, tz.value);
  busy.value = true;
  try {
    await api(`${base.value}/dtr-corrections`, 'POST', {
      ...(form.userId ? { userId: form.userId, apply: form.apply } : {}), workDate: form.workDate, action: form.action, kind: form.kind,
      ...(form.action !== 'add' ? { entryId: form.entryId } : {}), ...(form.action !== 'remove' ? { startedAt, endedAt } : {}), reason: form.reason });
    toast.success(`Updated ${form.name}’s record.`);
    correction.value = undefined;
    if (dtrView.value) await openDtr(dtrView.value.employee!);
    await load();
  } catch (reason) {
    if (!sent(reason)) { toast.error(describe(reason)); return; }
    correction.value = undefined;
    busy.value = false;
    await load();
  } finally { busy.value = false; }
}

// Leave drawer
type LeaveForm = { type: string; starts: string; ends: string; reason: string };
const leaveForm = ref<LeaveForm>();
const leaveOptions = computed<SelectOption[]>(() => Object.entries(leaveLabels).map(([value, label]) => {
  const allowance = mine.value?.allowances[value];
  return { value, label: allowance ? `${label} · ${Math.max(0, allowance.days - allowance.used)} of ${allowance.days} days left` : label };
}));
function openLeave() {
  const from = addDays(mine.value?.today ?? new Date().toISOString().slice(0, 10), 7);
  leaveForm.value = { type: 'vacation', starts: from, ends: from, reason: '' };
}
async function sendLeave() {
  const form = leaveForm.value;
  if (!form) return;
  busy.value = true;
  try {
    await api(`${base.value}/leave`, 'POST', { type: form.type, starts: form.starts, ends: form.ends, reason: form.reason });
  } catch (reason) {
    if (!sent(reason)) { toast.error(describe(reason)); busy.value = false; return; }
    leaveForm.value = undefined;
    busy.value = false;
    await load();
  } finally { busy.value = false; }
}
// Withdraws one's own waiting request through the approvals engine.
async function withdraw(approvalId: string, what: string) {
  busy.value = true;
  try {
    await api(`${base.value}/approvals/${approvalId}/cancel`, 'POST');
    toast.success(`${what} cancelled.`);
    busy.value = false;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
async function askOvertime(day: Day) {
  busy.value = true;
  try {
    await api(`${base.value}/overtime`, 'POST', { workDate: day.date });
  } catch (reason) {
    if (!sent(reason)) { toast.error(describe(reason)); busy.value = false; return; }
    busy.value = false;
    await load();
  } finally { busy.value = false; }
}
const requestLabels: Record<string, string> = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' };
const correctionText = (item: Correction) => item.action === 'remove' ? `Remove ${item.kind} ${span(item.startedAt, item.endedAt)}`
  : `${item.action === 'add' ? 'Add' : 'Change to'} ${item.kind} ${span(item.startedAt, item.endedAt)}`;

// ---------- Attendance board ----------
const boardFilter = ref('all');
const boardFilters: SelectOption[] = [{ value: 'all', label: 'Everyone' }, { value: 'working', label: 'On the clock' }, { value: 'late', label: 'Late' },
  { value: 'missing', label: 'Absent or not in' }, { value: 'leave', label: 'On leave' }];
const boardRows = computed(() => (board.value?.rows ?? []).filter((row) => {
  if (boardFilter.value === 'working') return row.status === 'on_clock' || row.status === 'on_break';
  if (boardFilter.value === 'late') return row.lateMinutes > 0;
  if (boardFilter.value === 'missing') return row.status === 'absent' || row.status === 'not_in';
  if (boardFilter.value === 'leave') return row.status === 'leave';
  return true;
}).sort((a, b) => Number(!a.shift && !a.firstIn) - Number(!b.shift && !b.firstIn) || a.name.localeCompare(b.name)));
function moveDay(days: number) { boardDate.value = days ? addDays(boardDate.value, days) : ''; void load(); }
function pickDay(event: Event) { const value = (event.target as HTMLInputElement).value; if (value) { boardDate.value = value; void load(); } }
const inboxUrl = computed(() => `/workspaces/${props.tenant}/approvals`);

// One person's DTR in a drawer: the last two weeks, with HR's direct edit.
const dtrView = ref<Dtr>();
async function openDtr(person: { id: string; name?: string }) {
  const to = board.value?.date ?? boardDate.value;
  try {
    dtrView.value = await api<Dtr>(`${base.value}/dtr/${person.id}/${addDays(to, -13)}~${to}`);
  } catch (reason) { toast.error(describe(reason)); }
}
watch(() => !!(correction.value || leaveForm.value || dtrView.value), (open) => emit('drawer', open));
</script>

<template>
  <!-- My time -->
  <template v-if="page === 'time-clock'">
    <div class="page-head">
      <div>
        <h1>My time</h1>
        <p class="subtitle">{{ mine ? `Pay period ${rangeLabel(mine.period.starts, mine.period.ends)} · times in ${mine.timezone}` : 'Your time clock, daily time record and requests.' }}</p>
      </div>
      <div class="actions">
        <button class="ghost" type="button" :disabled="!mine" @click="openLeave">Request leave</button>
        <button class="ghost" type="button" :disabled="!mine" @click="openCorrection(mine?.days.find((day) => !day.locked && day.entries.length))">Request correction</button>
      </div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!mine && !problem" class="skeleton" role="status"><span class="sr-only">Loading your time…</span><i></i><i></i><i></i></div>
    <template v-if="mine">
      <section class="clock-card" aria-labelledby="clock-state">
        <div class="clock-state">
          <span class="clock-dot" :class="'is-' + mine.status" aria-hidden="true"></span>
          <div>
            <h2 id="clock-state">{{ clockLabel }}</h2>
            <p class="muted">{{ todayShift }}<template v-if="mine.todayDay?.workedMinutes"> · {{ duration(mine.todayDay.workedMinutes) }} worked</template><template v-if="mine.todayDay?.lateMinutes"> · {{ mine.todayDay.lateMinutes }} min late</template></p>
            <p v-if="mine.hasPresence && mine.presence" class="hint">{{ presenceNote[mine.presence] ?? '' }} The clock sets it for you.</p>
          </div>
        </div>
        <div class="clock-actions" aria-live="polite">
          <button v-if="mine.status === 'off'" class="primary" type="button" :disabled="busy" @click="punch('in')">Clock in</button>
          <template v-else-if="mine.status === 'working'">
            <button class="ghost" type="button" :disabled="busy" @click="punch('break_start')">Start break</button>
            <button class="primary" type="button" :disabled="busy" @click="punch('out')">Clock out</button>
          </template>
          <button v-else class="primary" type="button" :disabled="busy" @click="punch('break_end')">End break</button>
        </div>
      </section>

      <dl class="kpis section-gap">
        <div class="kpi"><dt>Worked</dt><dd>{{ hours(mine.totals.workedMinutes) }}<small>h</small></dd><span class="kpi-note">{{ mine.totals.days }} {{ mine.totals.days === 1 ? 'day' : 'days' }} this period</span></div>
        <div class="kpi"><dt>Late</dt><dd>{{ mine.totals.lateMinutes }}<small>min</small></dd><span class="kpi-note">{{ mine.totals.lateDays }} {{ mine.totals.lateDays === 1 ? 'day' : 'days' }} · {{ mine.graceMinutes }} min grace</span></div>
        <div class="kpi"><dt>Overtime</dt><dd>{{ hours(mine.totals.otMinutes + mine.totals.restDayMinutes) }}<small>h</small></dd><span class="kpi-note">{{ mine.totals.otPendingMinutes ? duration(mine.totals.otPendingMinutes) + ' waiting for approval' : 'approved' }}</span></div>
        <div class="kpi"><dt>Night</dt><dd>{{ hours(mine.totals.ndMinutes + mine.totals.ndOtMinutes + mine.totals.ndRestDayMinutes) }}<small>h</small></dd><span class="kpi-note">night differential · {{ mine.totals.absentDays }} absent</span></div>
      </dl>

      <h2 class="section-title section-gap">Daily time record</h2>
      <p v-if="!mine.days.length" class="empty">Nothing in this pay period yet.</p>
      <div v-else class="table-wrap bleed"><table v-cards class="inbox dtr-table" aria-label="Daily time record">
        <thead><tr><th scope="col">Date</th><th scope="col">Shift</th><th scope="col">In</th><th scope="col">Out</th><th scope="col" class="numeric">Worked</th>
          <th scope="col" class="numeric">Late</th><th scope="col" class="numeric hide-sm">Undertime</th><th scope="col" class="numeric">Overtime</th><th scope="col" class="numeric hide-sm">Night</th>
          <th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="day in mine.days" :key="day.date">
          <td><strong>{{ dayLabel(day.date) }}</strong></td>
          <td class="mono">{{ shiftText(day) }}</td>
          <td class="mono">{{ at(day.firstIn) }}</td>
          <td class="mono">{{ day.open ? 'now' : at(day.lastOut) }}</td>
          <td class="numeric mono">{{ duration(day.workedMinutes) }}</td>
          <td class="numeric mono" :class="{ 'danger-text': day.lateMinutes }">{{ duration(day.lateMinutes) }}</td>
          <td class="numeric mono hide-sm">{{ duration(day.undertimeMinutes) }}</td>
          <td class="numeric mono">{{ ot(day) }}<button v-if="canAskOvertime(day)" class="text-action att-ask" type="button" :disabled="busy" @click="askOvertime(day)">Send for approval</button></td>
          <td class="numeric mono hide-sm">{{ duration(day.ndMinutes + day.ndOtMinutes) }}</td>
          <td><span class="status" :class="statusClass[day.status]">{{ statusLabels[day.status] }}</span><span v-if="day.locked" class="muted"> · locked</span></td>
          <td class="view-col"><button v-if="!day.locked && day.status !== 'upcoming'" class="view-button" type="button" :aria-label="'Request a correction for ' + dayLabel(day.date)" data-tip="Request correction" @click="openCorrection(day)"><Icon name="edit" /></button></td>
        </tr></tbody>
      </table></div>

      <div class="att-requests section-gap">
        <section aria-labelledby="my-corrections">
          <h2 id="my-corrections" class="section-title">Corrections</h2>
          <p v-if="!mine.corrections.length" class="empty">No correction requests.</p>
          <ul v-else class="att-list">
            <li v-for="item in mine.corrections" :key="item.id">
              <span><strong>{{ dayLabel(item.workDate) }}</strong> <span class="mono">{{ correctionText(item) }}</span><span class="meta"><span>{{ item.reason }}</span><span v-if="item.decisionNote">Note: {{ item.decisionNote }}</span></span></span>
              <span class="att-list-end">
                <button v-if="item.approvalId" class="ghost small" type="button" :disabled="busy" @click="withdraw(item.approvalId, 'Correction request')">Cancel</button>
                <span class="status" :class="requestClass[item.status]">{{ requestLabels[item.status] ?? item.status }}</span>
              </span>
            </li>
          </ul>
        </section>
        <section aria-labelledby="my-leave">
          <h2 id="my-leave" class="section-title">Leave</h2>
          <p class="hint">{{ Object.entries(mine.allowances).map(([type, value]) => `${leaveLabels[type]} ${Math.max(0, value.days - value.used)} of ${value.days}`).join(' · ') }} days left this year</p>
          <p v-if="!mine.leave.length" class="empty">No leave requested.</p>
          <ul v-else class="att-list">
            <li v-for="item in mine.leave" :key="item.id">
              <span><strong>{{ leaveLabels[item.type] }}</strong> {{ item.starts === item.ends ? dayLabel(item.starts) : rangeLabel(item.starts, item.ends) }}
                <span class="meta"><span>{{ item.days }} {{ item.days === 1 ? 'day' : 'days' }}{{ item.paid ? '' : ', unpaid' }}</span><span v-if="item.reason">{{ item.reason }}</span></span></span>
              <span class="att-list-end">
                <button v-if="item.approvalId" class="ghost small" type="button" :disabled="busy" @click="withdraw(item.approvalId, 'Leave request')">Cancel</button>
                <span class="status" :class="requestClass[item.status]">{{ requestLabels[item.status] ?? item.status }}</span>
              </span>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </template>

  <!-- Attendance: today's board; requests are decided in the approvals inbox -->
  <template v-else>
    <div class="page-head">
      <div>
        <h1>Attendance</h1>
        <p class="subtitle">{{ board ? `${dayLabel(board.date, true)} · times in ${board.timezone}` : 'Who is in, who is late, and who is on leave.' }}</p>
      </div>
      <div class="actions">
        <button class="ghost" type="button" aria-label="Previous day" @click="moveDay(-1)"><Icon name="back" /></button>
        <input class="att-date" type="date" :value="boardDate" aria-label="Day" @change="pickDay">
        <button class="ghost" type="button" aria-label="Next day" @click="moveDay(1)"><Icon name="arrow" /></button>
        <button class="ghost" type="button" @click="moveDay(0)">Today</button>
      </div>
    </div>
    <div class="att-bar">
      <UiSelect v-model="boardFilter" label="Filter people" :options="boardFilters" />
      <a class="text-action" :href="inboxUrl" @click.prevent="emit('navigate', inboxUrl)">Leave, corrections and overtime are in Approvals<template v-if="approvalState.toReview"> · {{ approvalState.toReview }} waiting on you</template></a>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!board && !problem" class="skeleton" role="status"><span class="sr-only">Loading attendance…</span><i></i><i></i><i></i></div>

    <section v-if="board" aria-label="Attendance board">
      <dl class="kpis">
        <div class="kpi"><dt>On the clock</dt><dd>{{ board.counts.onClock }}</dd><span class="kpi-note">{{ board.counts.onBreak }} on break · {{ board.counts.scheduled }} scheduled</span></div>
        <div class="kpi"><dt>Late</dt><dd>{{ board.counts.late }}</dd><span class="kpi-note">past the grace period</span></div>
        <div class="kpi"><dt>Not in</dt><dd>{{ board.counts.notIn + board.counts.absent }}</dd><span class="kpi-note">{{ board.counts.absent }} absent · {{ board.counts.notIn }} not in yet</span></div>
        <div class="kpi"><dt>On leave</dt><dd>{{ board.counts.leave }}</dd><span class="kpi-note">approved leave</span></div>
      </dl>
      <p v-if="!boardRows.length" class="empty section-gap">Nobody matches this filter.</p>
      <div v-else class="table-wrap bleed section-gap"><table v-cards class="inbox" aria-label="Attendance board">
        <thead><tr><th scope="col">Person</th><th scope="col">Shift</th><th scope="col">Status</th><th scope="col">In</th><th scope="col" class="hide-sm">Out</th>
          <th scope="col" class="numeric">Late</th><th scope="col" class="numeric">Worked</th><th scope="col" class="numeric hide-sm">Night</th><th scope="col" class="view-col"><span class="sr-only">Record</span></th></tr></thead>
        <tbody><tr v-for="row in boardRows" :key="row.id">
          <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ row.name.slice(0, 1) }}</span><span><strong>{{ row.name }}</strong><span class="meta"><span>{{ roleLabel(row.role) }}</span></span></span></span></td>
          <td class="mono">{{ row.shift ?? '–' }}</td>
          <td><span class="status" :class="statusClass[row.status]">{{ statusLabels[row.status] }}</span></td>
          <td class="mono">{{ at(row.firstIn) }}</td>
          <td class="mono hide-sm">{{ row.status === 'on_clock' || row.status === 'on_break' ? '–' : at(row.lastOut) }}</td>
          <td class="numeric mono" :class="{ 'danger-text': row.lateMinutes }">{{ duration(row.lateMinutes) }}</td>
          <td class="numeric mono">{{ duration(row.workedMinutes) }}<span v-if="row.otPendingMinutes" class="muted"> +{{ duration(row.otPendingMinutes) }} OT</span></td>
          <td class="numeric mono hide-sm">{{ duration(row.ndMinutes) }}</td>
          <td class="view-col"><button class="view-button" type="button" :aria-label="'Time record for ' + row.name" data-tip="Time record" @click="openDtr(row)"><Icon name="view" /></button></td>
        </tr></tbody>
      </table></div>
    </section>

  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="correction" class="panel-layer">
        <QuickView :title="correction.apply ? 'Edit ' + correction.name + '’s record' : 'Request a correction'" @close="correction = undefined">
          <form id="att-correction" class="side-form" @submit.prevent="sendCorrection">
            <label v-if="correctionDays.length">Day<UiSelect v-model="correction.workDate" label="Day" :options="correctionDays" /></label>
            <p v-else class="hint">{{ dayLabel(correction.workDate, true) }}</p>
            <label>What should change<UiSelect v-model="correction.action" label="What should change" :options="correction.entries.length ? actionOptions : actionOptions.slice(0, 1)" /></label>
            <label v-if="correction.action !== 'add'">Entry<UiSelect v-model="correction.entryId" label="Entry" :options="entryOptions" /></label>
            <label v-else>Kind<UiSelect v-model="correction.kind" label="Kind" :options="kindOptions" /></label>
            <div v-if="correction.action !== 'remove'" class="pair">
              <label>Start<input v-model="correction.starts" type="time" required></label>
              <label>End<input v-model="correction.ends" type="time" required></label>
            </div>
            <p v-if="correction.action !== 'remove'" class="hint">Times in {{ tz }}. An end before the start runs past midnight.</p>
            <label>Reason<textarea v-model="correction.reason" required maxlength="500" rows="3" placeholder="For example: forgot to clock out after the team huddle"></textarea></label>
            <p v-if="!correction.apply" class="hint">Your manager or HR decides in Approvals. Your record changes once it is approved.</p>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="att-correction" :disabled="busy">{{ correction.apply ? 'Save to record' : 'Send request' }}</button></template>
        </QuickView>
      </div>
      <div v-else-if="leaveForm" class="panel-layer">
        <QuickView title="Request leave" @close="leaveForm = undefined">
          <form id="att-leave" class="side-form" @submit.prevent="sendLeave">
            <label>Type<UiSelect v-model="leaveForm.type" label="Type" :options="leaveOptions" /></label>
            <div class="pair pair-even"><label>From<input v-model="leaveForm.starts" type="date" required></label><label>To<input v-model="leaveForm.ends" type="date" :min="leaveForm.starts" required></label></div>
            <label>Reason <span class="muted">(optional)</span><textarea v-model="leaveForm.reason" maxlength="500" rows="3"></textarea></label>
            <p class="hint">Up to 30 days in one request. Approved leave shows on the schedule and counts as paid time unless it is unpaid leave.</p>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="att-leave" :disabled="busy">Send request</button></template>
        </QuickView>
      </div>
      <div v-else-if="dtrView" class="panel-layer">
        <QuickView :title="dtrView.employee?.name ?? 'Time record'" wide @close="dtrView = undefined">
          <template #eyebrow>{{ rangeLabel(dtrView.from, dtrView.to) }} · {{ duration(dtrView.totals.workedMinutes) }} worked · {{ dtrView.totals.lateMinutes }} min late · {{ dtrView.totals.absentDays }} absent</template>
          <div class="side-form">
            <div class="table-wrap"><table class="inbox dtr-table" aria-label="Daily time record">
              <thead><tr><th scope="col">Date</th><th scope="col">Shift</th><th scope="col">Entries</th><th scope="col" class="numeric">Late</th><th scope="col" class="numeric">OT</th><th scope="col">Status</th><th v-if="dtrView.canEdit" scope="col" class="view-col"><span class="sr-only">Edit</span></th></tr></thead>
              <tbody><tr v-for="day in dtrView.days" :key="day.date">
                <td>{{ dayLabel(day.date) }}</td>
                <td class="mono">{{ shiftText(day) }}</td>
                <td class="mono">{{ day.entries.map((entry) => (entry.kind === 'break' ? 'Break ' : '') + span(entry.startedAt, entry.endedAt)).join(', ') || '–' }}</td>
                <td class="numeric mono">{{ duration(day.lateMinutes) }}</td>
                <td class="numeric mono">{{ ot(day) }}</td>
                <td><span class="status" :class="statusClass[day.status]">{{ statusLabels[day.status] }}</span></td>
                <td v-if="dtrView.canEdit" class="view-col"><button v-if="!day.locked && day.status !== 'upcoming'" class="view-button" type="button" :aria-label="'Edit ' + dayLabel(day.date)" data-tip="Edit record" @click="openCorrection(day, dtrView.employee!, true)"><Icon name="edit" /></button></td>
              </tr></tbody>
            </table></div>
          </div>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
