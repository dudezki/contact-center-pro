<script setup lang="ts">
// My time in the workspace header (docs/28-attendance-payroll.md, docs/UI-STANDARDS.md "Top bar"): a clock with a
// status dot and today's worked time (47m, 2h). The dot follows the person's schedule template policy: green clocked
// in, amber on break, light red late (past the grace period with no clock-in), red absent (past "absent after").
// The menu clocks in and out and starts or ends a break; the full page is one link away.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { api, ApiError } from './api';
import { toast } from './toasts';
import { channel, listen } from './realtime';
import { shortWorked } from './schedule-code';

type State = 'in' | 'break' | 'late' | 'absent' | 'off';
type Now = { state: State; workDate: string; workedMinutes: number; breakMinutes: number; since: string | null; onLeave: boolean; graceMinutes: number;
  shift: { label: string; breakMinutes: number; starts: string; template: { code: string; name: string } | null } | null };

const props = defineProps<{ tenant: string; pageUrl: string }>();
const emit = defineEmits<{ navigate: [url: string]; status: [status: { state: State; worked: string } | null] }>();
const now = ref<Now | null>(null);
const open = ref(false);
const busy = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const panel = ref<HTMLElement>();
// The worked time keeps counting between fetches while the person is clocked in.
const loadedAt = ref(Date.now());
const tick = ref(Date.now());
let token = 0;

async function load() {
  const mine = ++token;
  try {
    const next = await api<Now>(`/api/tenants/${props.tenant}/time-clock/now`);
    if (mine !== token) return;
    now.value = next; loadedAt.value = Date.now(); tick.value = Date.now();
  } catch { if (mine === token) now.value = null; }
}
watch(() => props.tenant, () => { now.value = null; void load(); }, { immediate: true });
const timer = setInterval(() => { tick.value = Date.now(); if (!document.hidden && !busy.value) void load(); }, 60_000);
const stop = listen(channel.all(), 'attendance', () => { if (!busy.value) void load(); });
onBeforeUnmount(() => { clearInterval(timer); stop(); close(false); });

const worked = computed(() => {
  if (!now.value) return 0;
  const running = now.value.state === 'in' ? (tick.value - loadedAt.value) / 60_000 : 0;
  return now.value.workedMinutes + running;
});
const stateLabels: Record<State, string> = { in: 'Clocked in', break: 'On break', late: 'Late', absent: 'Absent', off: 'Not clocked in' };
const state = computed<State>(() => now.value?.state ?? 'off');
const short = computed(() => shortWorked(worked.value));
const long = computed(() => { const m = Math.floor(worked.value); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; });
const sinceLabel = computed(() => now.value?.since ? new Date(now.value.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
const label = computed(() => `My time: ${stateLabels[state.value]}, ${long.value} worked today`);
// The sidebar's user menu shows the same status (web/UserMenu.vue), so it shares this chip's fetch instead of its own.
watch([state, long], () => emit('status', { state: state.value, worked: long.value }), { immediate: true });
onBeforeUnmount(() => emit('status', null));
const lateNote = computed(() => state.value === 'late' ? `Your shift started at ${now.value?.shift?.starts ?? 'its start'}. Clock in now.`
  : state.value === 'absent' ? 'Past the absent time for today’s shift. Clock in if you are working, or file a correction.' : '');

function outside(event: PointerEvent) { if (!root.value?.contains(event.target as Node)) close(false); }
function keydown(event: KeyboardEvent) { if (event.key === 'Escape') { event.preventDefault(); close(); } }
async function toggle() {
  if (open.value) { close(); return; }
  open.value = true;
  void load();
  document.addEventListener('pointerdown', outside);
  document.addEventListener('keydown', keydown);
  await nextTick();
  panel.value?.querySelector<HTMLElement>('button, a')?.focus();
}
function close(returnFocus = true) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('pointerdown', outside);
  document.removeEventListener('keydown', keydown);
  if (returnFocus) button.value?.focus();
}
async function punch(action: 'in' | 'break_start' | 'break_end' | 'out') {
  busy.value = true;
  try {
    const result = await api<{ overtime: string | null }>(`/api/tenants/${props.tenant}/time-clock`, 'POST', { action });
    toast.success(result.overtime ? 'Clocked out. Your overtime was sent for approval.'
      : { in: 'Clocked in.', break_start: 'Break started.', break_end: 'Break ended. Welcome back.', out: 'Clocked out. See you next shift.' }[action]);
    busy.value = false;
    await load();
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); } finally { busy.value = false; }
}
function openPage() { close(false); emit('navigate', props.pageUrl); }
</script>

<template>
  <div ref="root" class="bell my-time">
    <button ref="button" type="button" class="ghost my-time-chip" :class="'state-' + state" :aria-label="label" :data-tip="open ? undefined : 'My time'"
      aria-haspopup="true" :aria-expanded="open" aria-controls="my-time-panel" @click="toggle">
      <span class="my-time-icon"><Icon name="time-clock" /><span class="time-dot" aria-hidden="true"></span></span>
      <span class="my-time-worked mono" aria-hidden="true">{{ short }}</span>
    </button>
    <Transition name="pop">
      <div v-if="open" id="my-time-panel" ref="panel" class="bell-panel my-time-panel" role="region" aria-label="My time">
        <div class="my-time-head">
          <span class="time-state" :class="'state-' + state"><span class="time-dot" aria-hidden="true"></span>{{ stateLabels[state] }}<template v-if="sinceLabel"> since {{ sinceLabel }}</template></span>
          <p class="my-time-big"><strong class="mono">{{ long }}</strong> worked today</p>
          <p v-if="lateNote" class="hint">{{ lateNote }}</p>
        </div>
        <div class="my-time-shift">
          <template v-if="now?.onLeave"><span>On leave today</span></template>
          <template v-else-if="now?.shift">
            <span class="mono">{{ now.shift.label }}</span>
            <span v-if="now.shift.template" class="meta"><span class="mono">{{ now.shift.template.code }}</span> · {{ now.shift.template.name }}</span>
            <span v-else class="meta">Placed on the weekly schedule</span>
          </template>
          <span v-else class="meta">Nothing scheduled today</span>
        </div>
        <div class="my-time-actions">
          <template v-if="state === 'in'">
            <button type="button" class="ghost small" :disabled="busy" @click="punch('break_start')">Start break</button>
            <button type="button" class="primary small" :disabled="busy" @click="punch('out')">Clock out</button>
          </template>
          <button v-else-if="state === 'break'" type="button" class="primary small" :disabled="busy" @click="punch('break_end')">End break</button>
          <button v-else type="button" class="primary small" :disabled="busy || !now" @click="punch('in')">Clock in</button>
        </div>
        <a class="my-time-link" :href="pageUrl" @click.prevent="openPage">Open My time<Icon name="arrow" /></a>
      </div>
    </Transition>
  </div>
</template>
