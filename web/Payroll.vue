<script setup lang="ts">
// Pay periods and HR rules (docs/28-attendance-payroll.md). /pay-periods lists open and locked periods; a period
// opens at /pay-periods/<starts>-to-<ends> with one timesheet row per person (hours, and amounts when the
// workspace pays by amounts). /hr-rules holds the configurable labor rules and the shift templates. The server
// checks payroll, payroll_manage, hr and hr_manage on every call; the flags here only decide which controls show.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { roleLabel } from './labels';
import { toast } from './toasts';
import { confirmAction } from './confirm';
import { dayLabel, duration, hours, leaveLabels, money, periodKey, periodSlug, rangeLabel } from './attendance-format';

type Period = { key: string; starts: string; ends: string; status: 'open' | 'locked'; ended: boolean; lockable?: boolean; reopenable?: boolean; lockedAt?: string };
type Periods = { canManage: boolean; today: string; payMode: 'hours' | 'amounts'; currency: string; frequency: string; periods: Period[] };
type Totals = { days: number; absentDays: number; lateMinutes: number; undertimeMinutes: number; regularMinutes: number; otMinutes: number; restDayMinutes: number;
  otPendingMinutes: number; ndMinutes: number; ndOtMinutes: number; ndRestDayMinutes: number; paidLeaveMinutes: number; unpaidLeaveMinutes: number };
type Sheet = { userId: string; name: string; slug: string | null; role: string; totals: Totals; amounts: { total: number; nightDifferential: number } | null; hourlyRate: number | null };
type Detail = { key: string; starts: string; ends: string; status: 'open' | 'locked'; lockedAt: string | null; canManage: boolean; payMode: 'hours' | 'amounts'; currency: string;
  pending: { corrections: number; leave: number; overtimeMinutes: number }; sheets: Sheet[];
  summary: { regularMinutes: number; otMinutes: number; restDayMinutes: number; ndMinutes: number; lateMinutes: number; absentDays: number; amount: number | null } };
type Rules = { timezone: string; graceMinutes: number; nightStart: string; nightEnd: string; nightRate: number; otRate: number; restDayRate: number; ndOnOt: boolean;
  otRequiresApproval: boolean; otMinimumMinutes: number; payFrequency: string; periodAnchor: string; payMode: 'hours' | 'amounts'; currency: string; leaveAllowances: Record<string, number> };
type Template = { id: string; name: string; starts: string; ends: string; breakMinutes: number; active: boolean; overnight: boolean };
type RulesView = { canManage: boolean; rules: Rules; templates: Template[]; leaveTypes: string[] };

const props = defineProps<{ tenant: string; page: 'pay-periods' | 'hr-rules'; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string]; drawer: [open: boolean] }>();

const base = computed(() => `/api/tenants/${props.tenant}`);
const pageUrl = (part: string, slug = '') => `/workspaces/${props.tenant}/${part}${slug ? '/' + slug : ''}`;
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const list = ref<Periods>();
const detail = ref<Detail>();
const view = ref<RulesView>();
const problem = ref('');
const busy = ref(false);
let controller = new AbortController();
const key = computed(() => periodKey(props.slug));

async function load() {
  controller.abort(); controller = new AbortController();
  const signal = controller.signal;
  try {
    if (props.page === 'hr-rules') {
      const next = await api<RulesView>(`${base.value}/hr-rules`, 'GET', {}, signal);
      // Unsaved edits survive a reload; otherwise the form follows the server.
      const keep = dirty.value;
      view.value = next;
      if (!keep) rulesForm.value = JSON.parse(JSON.stringify(view.value.rules)) as Rules;
    } else {
      const periods = api<Periods>(`${base.value}/pay-periods`, 'GET', {}, signal);
      if (props.slug && !key.value) { problem.value = 'That pay period address is not valid.'; return; }
      detail.value = key.value ? await api<Detail>(`${base.value}/pay-periods/${key.value}`, 'GET', {}, signal) : undefined;
      list.value = await periods;
      if (detail.value) emit('title', rangeLabel(detail.value.starts, detail.value.ends));
    }
    problem.value = '';
  } catch (reason) {
    if (!signal.aborted) problem.value = describe(reason);
  }
}
onMounted(load);
watch(() => [props.page, props.slug], () => { detail.value = undefined; problem.value = ''; void load(); });
onBeforeUnmount(() => controller.abort());

// ---------- Pay periods ----------
const frequencyLabels: Record<string, string> = { weekly: 'Weekly', biweekly: 'Every two weeks', semi_monthly: 'Twice a month', monthly: 'Monthly' };
const listed = computed(() => list.value?.periods.find((period) => period.key === key.value));
const amounts = computed(() => detail.value?.payMode === 'amounts');
const pendingNote = computed(() => {
  const pending = detail.value?.pending;
  if (!pending) return '';
  const parts = [pending.corrections ? `${pending.corrections} ${pending.corrections === 1 ? 'correction' : 'corrections'}` : '',
    pending.leave ? `${pending.leave} leave ${pending.leave === 1 ? 'request' : 'requests'}` : ''].filter(Boolean);
  return parts.length ? `${parts.join(' and ')} in this period still ${parts.length > 1 || pending.corrections + pending.leave > 1 ? 'wait' : 'waits'} for a decision. Decide them on Attendance before locking.` : '';
});
const otNote = computed(() => detail.value?.pending.overtimeMinutes ? `${duration(detail.value.pending.overtimeMinutes)} of overtime has not been approved. It is not paid unless approved before the lock.` : '');
const night = (totals: Totals) => totals.ndMinutes + totals.ndOtMinutes + totals.ndRestDayMinutes;
const leave = (totals: Totals) => totals.paidLeaveMinutes + totals.unpaidLeaveMinutes;
const exportUrl = computed(() => detail.value ? `${base.value}/pay-periods/${detail.value.key}/export` : '');

async function lock() {
  const period = detail.value;
  if (!period) return;
  const ok = await confirmAction({ title: `Lock ${rangeLabel(period.starts, period.ends)}?`,
    body: 'Timesheets are saved as they stand and the days in this period can no longer change. You can reopen it while it is the latest locked period.', confirmLabel: 'Lock period' });
  if (!ok) return;
  busy.value = true;
  try {
    const result = await api<{ sheets: number }>(`${base.value}/pay-periods/${period.key}/lock`, 'POST');
    toast.success(`Locked with ${result.sheets} ${result.sheets === 1 ? 'timesheet' : 'timesheets'}.`);
    busy.value = false;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
async function reopen() {
  const period = detail.value;
  if (!period) return;
  const ok = await confirmAction({ title: `Reopen ${rangeLabel(period.starts, period.ends)}?`,
    body: 'Its saved timesheets are deleted and recalculated from the records when the period is locked again.', confirmLabel: 'Reopen period', danger: true });
  if (!ok) return;
  busy.value = true;
  try {
    await api(`${base.value}/pay-periods/${period.key}/reopen`, 'POST');
    toast.success('Period reopened.');
    busy.value = false;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

// Hourly rate drawer (payroll_manage).
type RateForm = { userId: string; name: string; hourlyRate: string; effectiveFrom: string };
const rateForm = ref<RateForm>();
function openRate(sheet: Sheet) {
  rateForm.value = { userId: sheet.userId, name: sheet.name, hourlyRate: sheet.hourlyRate === null ? '' : String(sheet.hourlyRate), effectiveFrom: detail.value?.starts ?? '' };
}
async function saveRate() {
  const form = rateForm.value;
  if (!form) return;
  busy.value = true;
  try {
    await api(`${base.value}/pay-rates/${form.userId}`, 'PUT', { hourlyRate: Number(form.hourlyRate), effectiveFrom: form.effectiveFrom });
    toast.success(`Saved ${form.name}’s hourly rate.`);
    rateForm.value = undefined;
    busy.value = false;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

// ---------- HR rules ----------
const rulesForm = ref<Rules>();
const dirty = computed(() => !!view.value && !!rulesForm.value && JSON.stringify(rulesForm.value) !== JSON.stringify(view.value.rules));
const percent = (key: 'nightRate' | 'otRate' | 'restDayRate') => computed({
  get: () => rulesForm.value ? Math.round(rulesForm.value[key] * 10_000) / 100 : 0,
  set: (value: number) => { if (rulesForm.value) rulesForm.value[key] = Math.round(Number(value) * 100) / 10_000; }
});
const nightPercent = percent('nightRate'), otPercent = percent('otRate'), restPercent = percent('restDayRate');
const frequencyOptions: SelectOption[] = Object.entries(frequencyLabels).map(([value, label]) => ({ value, label }));
const payModeOptions: SelectOption[] = [{ value: 'hours', label: 'Hours only (timesheets)' }, { value: 'amounts', label: 'Hours and amounts' }];
const zoneOptions = computed<SelectOption[]>(() => {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const current = rulesForm.value?.timezone;
  return [...new Set([...(current ? [current] : []), ...zones])].map((value) => ({ value, label: value }));
});
function discardRules() { if (view.value) rulesForm.value = JSON.parse(JSON.stringify(view.value.rules)) as Rules; }
const paidLeave = computed(() => (view.value?.leaveTypes ?? []).filter((type) => type !== 'unpaid'));
async function saveRules() {
  const form = rulesForm.value;
  if (!form) return;
  busy.value = true;
  try {
    const result = await api<{ rules: Rules }>(`${base.value}/hr-rules`, 'PUT', { ...form, graceMinutes: Number(form.graceMinutes) });
    if (view.value) view.value.rules = result.rules;
    rulesForm.value = JSON.parse(JSON.stringify(result.rules)) as Rules;
    toast.success('HR rules saved. They apply to every day that is not in a locked pay period.');
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

type TemplateForm = { id: string | null; name: string; starts: string; ends: string; breakMinutes: number; active: boolean };
const templateForm = ref<TemplateForm>();
function openTemplate(item?: Template) {
  templateForm.value = item ? { id: item.id, name: item.name, starts: item.starts, ends: item.ends, breakMinutes: item.breakMinutes, active: item.active }
    : { id: null, name: '', starts: '09:00', ends: '18:00', breakMinutes: 60, active: true };
}
const templateHours = (item: { starts: string; ends: string; breakMinutes: number }) => {
  const [a, b] = [item.starts, item.ends].map((value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3)));
  return duration(((b! - a! + 1440) % 1440 || 1440) - item.breakMinutes);
};
async function saveTemplate() {
  const form = templateForm.value;
  if (!form) return;
  busy.value = true;
  try {
    const body = { name: form.name, starts: form.starts, ends: form.ends, breakMinutes: Number(form.breakMinutes), active: form.active };
    if (form.id) await api(`${base.value}/hr-templates/${form.id}`, 'PATCH', body);
    else await api(`${base.value}/hr-templates`, 'POST', body);
    toast.success(`Saved the ${form.name} template.`);
    templateForm.value = undefined;
    busy.value = false;
    await load();
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
watch(() => !!(rateForm.value || templateForm.value), (open) => emit('drawer', open));
</script>

<template>
  <!-- One pay period -->
  <template v-if="page === 'pay-periods' && slug">
    <div class="page-head">
      <div>
        <p class="back"><a :href="pageUrl('pay-periods')" @click.prevent="emit('navigate', pageUrl('pay-periods'))">← Pay periods</a></p>
        <h1>{{ detail ? rangeLabel(detail.starts, detail.ends) : 'Pay period' }}</h1>
        <p v-if="detail" class="subtitle">
          <span class="status" :class="detail.status === 'locked' ? 'is-closed' : 'is-pending'">{{ detail.status === 'locked' ? 'Locked' : 'Open' }}</span>
          {{ detail.status === 'locked' && detail.lockedAt ? ' Locked ' + new Date(detail.lockedAt).toLocaleString() + '.' : ' Figures update as records change.' }}
        </p>
      </div>
      <div v-if="detail" class="actions">
        <a class="button-link" :href="exportUrl" download><Icon name="exports" />Export CSV</a>
        <button v-if="detail.canManage && listed?.reopenable" class="ghost" type="button" :disabled="busy" @click="reopen">Reopen</button>
        <button v-if="detail.canManage && listed?.lockable" class="primary" type="button" :disabled="busy || !!pendingNote" @click="lock">Lock period</button>
      </div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!detail && !problem" class="skeleton" role="status"><span class="sr-only">Loading the pay period…</span><i></i><i></i><i></i></div>
    <template v-if="detail">
      <p v-if="pendingNote && detail.status === 'open'" class="alert" role="status">{{ pendingNote }}</p>
      <p v-if="otNote && detail.status === 'open'" class="hint">{{ otNote }}</p>
      <p v-if="detail.status === 'open' && listed && !listed.ended" class="hint">This period has not ended yet. It can be locked after {{ dayLabel(detail.ends, true) }}.</p>
      <dl class="kpis section-gap">
        <div class="kpi"><dt>Regular</dt><dd>{{ hours(detail.summary.regularMinutes) }}<small>h</small></dd><span class="kpi-note">{{ detail.sheets.length }} people</span></div>
        <div class="kpi"><dt>Overtime</dt><dd>{{ hours(detail.summary.otMinutes + detail.summary.restDayMinutes) }}<small>h</small></dd><span class="kpi-note">{{ hours(detail.summary.restDayMinutes) }} h on rest days</span></div>
        <div class="kpi"><dt>Night</dt><dd>{{ hours(detail.summary.ndMinutes) }}<small>h</small></dd><span class="kpi-note">night differential</span></div>
        <div class="kpi"><dt>{{ amounts ? 'Total' : 'Absences' }}</dt><dd v-if="amounts" class="kpi-money">{{ money(detail.summary.amount, detail.currency) }}</dd><dd v-else>{{ detail.summary.absentDays }}</dd>
          <span class="kpi-note">{{ amounts ? 'gross before deductions' : detail.summary.lateMinutes + ' min late in all' }}</span></div>
      </dl>
      <p v-if="!detail.sheets.length" class="empty section-gap">Nobody has time in this period.</p>
      <div v-else class="table-wrap bleed section-gap"><table v-cards class="inbox" aria-label="Timesheets">
        <thead><tr><th scope="col">Employee</th><th scope="col" class="numeric">Regular</th><th scope="col" class="numeric">Overtime</th><th scope="col" class="numeric hide-sm">Rest day</th>
          <th scope="col" class="numeric">Night</th><th scope="col" class="numeric hide-sm">Late</th><th scope="col" class="numeric hide-sm">Absent</th><th scope="col" class="numeric hide-sm">Leave</th>
          <template v-if="amounts"><th scope="col" class="numeric">Rate</th><th scope="col" class="numeric">Total</th></template>
          <th v-if="detail.canManage && amounts && detail.status === 'open'" scope="col" class="view-col"><span class="sr-only">Rate</span></th></tr></thead>
        <tbody><tr v-for="sheet in detail.sheets" :key="sheet.userId">
          <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ sheet.name.slice(0, 1) }}</span><span><strong>{{ sheet.name }}</strong><span class="meta"><span>{{ roleLabel(sheet.role) }}</span></span></span></span></td>
          <td class="numeric mono">{{ hours(sheet.totals.regularMinutes) }}</td>
          <td class="numeric mono">{{ hours(sheet.totals.otMinutes) }}<span v-if="sheet.totals.otPendingMinutes" class="muted" :data-tip="duration(sheet.totals.otPendingMinutes) + ' waiting for approval'" tabindex="0"> +{{ hours(sheet.totals.otPendingMinutes) }}</span></td>
          <td class="numeric mono hide-sm">{{ hours(sheet.totals.restDayMinutes) }}</td>
          <td class="numeric mono">{{ hours(night(sheet.totals)) }}</td>
          <td class="numeric mono hide-sm">{{ duration(sheet.totals.lateMinutes) }}</td>
          <td class="numeric mono hide-sm">{{ sheet.totals.absentDays || '–' }}</td>
          <td class="numeric mono hide-sm">{{ leave(sheet.totals) ? hours(leave(sheet.totals)) : '–' }}</td>
          <template v-if="amounts">
            <td class="numeric mono">{{ sheet.hourlyRate === null ? 'Not set' : money(sheet.hourlyRate, detail.currency) }}</td>
            <td class="numeric mono"><strong>{{ money(sheet.amounts?.total, detail.currency) }}</strong></td>
          </template>
          <td v-if="detail.canManage && amounts && detail.status === 'open'" class="view-col"><button class="view-button" type="button" :aria-label="'Hourly rate for ' + sheet.name" data-tip="Hourly rate" @click="openRate(sheet)"><Icon name="edit" /></button></td>
        </tr></tbody>
      </table></div>
      <p class="hint section-gap">Hours in decimals. {{ amounts ? 'Amounts are gross pay from the hourly rate and the premiums in HR rules, without taxes or contributions.' : 'This workspace pays by hours: export the timesheets for payroll.' }}</p>
    </template>
  </template>

  <!-- Pay periods list -->
  <template v-else-if="page === 'pay-periods'">
    <div class="page-head">
      <div>
        <h1>Pay periods</h1>
        <p class="subtitle">{{ list ? `${frequencyLabels[list.frequency]} · ${list.payMode === 'amounts' ? 'hours and amounts' : 'hours only'} · lock a period to save its timesheets` : 'Timesheets by pay period.' }}</p>
      </div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!list && !problem" class="skeleton" role="status"><span class="sr-only">Loading pay periods…</span><i></i><i></i><i></i></div>
    <div v-if="list" class="table-wrap bleed"><table v-cards class="inbox" aria-label="Pay periods">
      <thead><tr><th scope="col">Period</th><th scope="col">Status</th><th scope="col" class="hide-sm">Note</th><th scope="col" class="view-col"><span class="sr-only">Open</span></th></tr></thead>
      <tbody><tr v-for="period in list.periods" :key="period.key">
        <td><a :href="pageUrl('pay-periods', periodSlug(period.key))" @click.prevent="emit('navigate', pageUrl('pay-periods', periodSlug(period.key)))"><strong>{{ rangeLabel(period.starts, period.ends) }}</strong></a></td>
        <td><span class="status" :class="period.status === 'locked' ? 'is-closed' : period.ended ? 'is-pending' : 'is-canceled'">{{ period.status === 'locked' ? 'Locked' : period.ended ? 'Ready to lock' : 'In progress' }}</span></td>
        <td class="hide-sm muted">{{ period.status === 'locked' ? 'Locked ' + new Date(period.lockedAt!).toLocaleDateString() : period.lockable ? 'Next to lock' : period.ended ? 'Locks after the earlier period' : 'Ends ' + dayLabel(period.ends) }}</td>
        <td class="view-col"><a class="view-button" :href="pageUrl('pay-periods', periodSlug(period.key))" :aria-label="'Open ' + rangeLabel(period.starts, period.ends)" data-tip="Open" @click.prevent="emit('navigate', pageUrl('pay-periods', periodSlug(period.key)))"><Icon name="arrow" /></a></td>
      </tr></tbody>
    </table></div>
  </template>

  <!-- HR rules -->
  <template v-else>
    <div class="page-head">
      <div>
        <h1>HR rules</h1>
        <p class="subtitle">How time is counted and paid in this workspace. Defaults follow the Philippine Labor Code.</p>
      </div>
      <div v-if="view?.canManage" class="actions">
        <button class="ghost" type="button" :disabled="!dirty || busy" @click="discardRules">Discard</button>
        <button class="primary" type="submit" form="hr-rules" :disabled="!dirty || busy">Save rules</button>
      </div>
    </div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
    <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading HR rules…</span><i></i><i></i><i></i></div>
    <template v-if="view && rulesForm">
      <form id="hr-rules" class="rules-form" @submit.prevent="saveRules">
        <fieldset :disabled="!view.canManage" class="rules-grid">
          <section aria-labelledby="rules-time">
            <h2 id="rules-time">Time</h2>
            <label>Time zone<UiSelect v-model="rulesForm.timezone" label="Time zone" :options="zoneOptions" /></label>
            <label>Grace period (minutes)<input v-model.number="rulesForm.graceMinutes" type="number" min="0" max="60" step="1" required></label>
            <p class="hint">Arriving within the grace period is on time. Past it, every minute counts as late.</p>
          </section>
          <section aria-labelledby="rules-night">
            <h2 id="rules-night">Night differential</h2>
            <div class="pair pair-even"><label>Night starts<input v-model="rulesForm.nightStart" type="time" required></label><label>Night ends<input v-model="rulesForm.nightEnd" type="time" required></label></div>
            <label>Premium (%)<input v-model.number="nightPercent" type="number" min="0" max="200" step="0.01" required></label>
            <label class="check"><input v-model="rulesForm.ndOnOt" type="checkbox"> Apply the night premium on top of overtime rates</label>
          </section>
          <section aria-labelledby="rules-ot">
            <h2 id="rules-ot">Overtime</h2>
            <div class="pair pair-even"><label>Overtime premium (%)<input v-model.number="otPercent" type="number" min="0" max="300" step="0.01" required></label>
              <label>Rest-day premium (%)<input v-model.number="restPercent" type="number" min="0" max="300" step="0.01" required></label></div>
            <label>Minimum overtime (minutes)<input v-model.number="rulesForm.otMinimumMinutes" type="number" min="0" max="240" step="5" required></label>
            <p class="hint">Less time than this outside the shift in a day, such as clocking in a few minutes early, is not overtime.</p>
            <p class="hint">Overtime counts once it is approved in Approvals. Clocking out sends it. The person's manager or HR approves it unless an approval rule for Overtime names a profile (Settings → Approval rules).</p>
          </section>
          <section aria-labelledby="rules-pay">
            <h2 id="rules-pay">Pay</h2>
            <label>Pay frequency<UiSelect v-model="rulesForm.payFrequency" label="Pay frequency" :options="frequencyOptions" /></label>
            <label v-if="rulesForm.payFrequency === 'weekly' || rulesForm.payFrequency === 'biweekly'">First day of a period<input v-model="rulesForm.periodAnchor" type="date" required></label>
            <div class="pair"><label>Pay figures<UiSelect v-model="rulesForm.payMode" label="Pay figures" :options="payModeOptions" /></label>
              <label>Currency<input v-model="rulesForm.currency" maxlength="3" pattern="[A-Z]{3}" required></label></div>
            <p class="hint">Changes apply to open periods; locked periods keep the figures they were locked with.</p>
          </section>
          <section aria-labelledby="rules-leave">
            <h2 id="rules-leave">Leave allowances</h2>
            <div class="pair-three">
              <label v-for="type in paidLeave" :key="type">{{ leaveLabels[type] }} (days a year)<input v-model.number="rulesForm.leaveAllowances[type]" type="number" min="0" max="60" step="1" required></label>
            </div>
            <p class="hint">Unpaid leave has no allowance.</p>
          </section>
        </fieldset>
      </form>

      <div class="record-label-row section-gap">
        <h2 id="hr-templates">Shift templates</h2>
        <button v-if="view.canManage" class="ghost small" type="button" @click="openTemplate()">New template</button>
      </div>
      <p v-if="!view.templates.length" class="empty">No shift templates yet.</p>
      <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="hr-templates">
        <thead><tr><th scope="col">Template</th><th scope="col">Hours</th><th scope="col" class="numeric">Break</th><th scope="col" class="numeric">Paid time</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Edit</span></th></tr></thead>
        <tbody><tr v-for="item in view.templates" :key="item.id" :class="{ inactive: !item.active }">
          <td><strong>{{ item.name }}</strong></td>
          <td class="mono">{{ item.starts }}–{{ item.ends }}{{ item.overnight ? ' +1' : '' }}</td>
          <td class="numeric mono">{{ item.breakMinutes }} min</td>
          <td class="numeric mono">{{ templateHours(item) }}</td>
          <td><span class="status" :class="item.active ? 'is-closed' : 'is-canceled'">{{ item.active ? 'In use' : 'Retired' }}</span></td>
          <td class="view-col"><button v-if="view.canManage" class="view-button" type="button" :aria-label="'Edit ' + item.name" data-tip="Edit" @click="openTemplate(item)"><Icon name="edit" /></button></td>
        </tr></tbody>
      </table></div>
    </template>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="rateForm" class="panel-layer">
        <QuickView :title="rateForm.name + '’s hourly rate'" @close="rateForm = undefined">
          <form id="pay-rate" class="side-form" @submit.prevent="saveRate">
            <label>Hourly rate ({{ detail?.currency }})<input v-model="rateForm.hourlyRate" type="number" min="0" step="0.01" required></label>
            <label>Effective from<input v-model="rateForm.effectiveFrom" type="date" required></label>
            <p class="hint">Periods from this date use the new rate. Locked periods keep the rate they were locked with.</p>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="pay-rate" :disabled="busy">Save rate</button></template>
        </QuickView>
      </div>
      <div v-else-if="templateForm" class="panel-layer">
        <QuickView :title="templateForm.id ? templateForm.name : 'New shift template'" @close="templateForm = undefined">
          <form id="hr-template" class="side-form" @submit.prevent="saveTemplate">
            <label>Name<input v-model="templateForm.name" required maxlength="40" placeholder="For example: Night"></label>
            <div class="pair pair-even"><label>Starts<input v-model="templateForm.starts" type="time" required></label><label>Ends<input v-model="templateForm.ends" type="time" required></label></div>
            <label>Break (minutes)<input v-model.number="templateForm.breakMinutes" type="number" min="0" max="180" step="5" required></label>
            <p class="hint">{{ templateHours(templateForm) }} paid{{ templateForm.ends <= templateForm.starts ? ', ending the next day' : '' }}.</p>
            <label v-if="templateForm.id" class="check"><input v-model="templateForm.active" type="checkbox"> Offer this template when scheduling</label>
          </form>
          <template #footer><span class="foot-spacer"></span><button class="primary" type="submit" form="hr-template" :disabled="busy">Save template</button></template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
