<script setup lang="ts">
// The global dialer in the workspace header: a dialpad on every page for people an admin has enabled.
// They pick one of their assigned caller IDs and a country, and type a number in any common form (national,
// +international, or with an IDD prefix such as 00 or 011). The server decides whether the call may start and
// charges it (server/dialer.ts). Calls are simulated: no audio is connected.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { callingCode, countries, countryFor, formatE164, toE164 } from './dialing';

type Call = { id: string; callerId: string; destination: string; international: boolean; rate: string; status: 'active' | 'ended';
  startedAt: string; endedAt: string | null; seconds: number | null; charge: string | null; maxSeconds: number };
type State = { enabled: false; reason: string } | {
  enabled: true; currency: string; balance: string; international: boolean; countries: string[];
  callerIds: { id: string; e164: string; label: string | null }[]; defaultNumberId: string | null;
  active: Call | null; recent: Call[];
};

const props = defineProps<{ tenant: string }>();
const state = ref<State>();
const open = ref(false);
const busy = ref(false);
const problem = ref('');
const root = ref<HTMLElement>();
const panel = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const field = ref<HTMLInputElement>();
const numberId = ref('');
const typed = ref('');
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;

const ready = computed(() => state.value?.enabled ? state.value : undefined);
const base = `/api/tenants/${props.tenant}/dialer`;

async function load() {
  try {
    state.value = await api<State>(base);
    const view = ready.value;
    if (view) {
      if (!view.callerIds.some((item) => item.id === numberId.value)) numberId.value = view.defaultNumberId ?? '';
      const line = view.callerIds.find((item) => item.id === numberId.value);
      if (!countryKey.value && line) countryKey.value = keyFor(callingCode(line.e164));
    }
  } catch { state.value = { enabled: false, reason: 'error' }; }
}

const money = (value: string | null | undefined) => {
  const view = ready.value;
  if (!view || value == null) return '–';
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: view.currency, maximumFractionDigits: 4, minimumFractionDigits: 2 }).format(Number(value)); }
  catch { return `${view.currency} ${Number(value).toFixed(2)}`; }
};
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const callerOptions = computed<SelectOption[]>(() => (ready.value?.callerIds ?? []).map((item) => ({ value: item.id, label: formatE164(item.e164), detail: item.label ?? undefined, icon: 'outbound' })));
const countryOptions = computed<SelectOption[]>(() => countries.map((item) => ({ value: `${item.iso}:${item.code}`, label: item.name, detail: `+${item.code}` })));
const countryKey = ref('');
const country = computed(() => countryKey.value.split(':')[1] ?? '');
const keyFor = (code: string) => { const match = countries.find((item) => item.code === code); return match ? `${match.iso}:${match.code}` : ''; };
const destination = computed(() => typed.value.trim() ? toE164(typed.value, country.value || '1') : null);
const caller = computed(() => ready.value?.callerIds.find((item) => item.id === numberId.value));
const international = computed(() => !!destination.value && !!caller.value && callingCode(destination.value) !== callingCode(caller.value.e164));
const destinationCountry = computed(() => destination.value ? countryFor(callingCode(destination.value))?.name ?? `+${callingCode(destination.value)}` : '');
const elapsed = computed(() => {
  const call = ready.value?.active;
  return call ? Math.min(call.maxSeconds, Math.max(0, (now.value - Date.parse(call.startedAt)) / 1000)) : 0;
});

watch(numberId, (id) => {
  const line = ready.value?.callerIds.find((item) => item.id === id);
  if (line && !typed.value) countryKey.value = keyFor(callingCode(line.e164));
});
watch(() => ready.value?.active, (call) => {
  clearInterval(timer);
  if (call) timer = setInterval(() => {
    now.value = Date.now();
    // The server ends a call when its credit runs out; refresh once it should have.
    if ((now.value - Date.parse(call.startedAt)) / 1000 > call.maxSeconds + 2) { clearInterval(timer); void load(); }
  }, 500);
});

const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function dial() {
  if (!destination.value || busy.value) return;
  busy.value = true; problem.value = '';
  try {
    state.value = await api<State>(`${base}/calls`, 'POST', { to: typed.value, country: country.value || '1', numberId: numberId.value });
    now.value = Date.now();
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
async function hangUp() {
  const call = ready.value?.active;
  if (!call || busy.value) return;
  busy.value = true; problem.value = '';
  try { state.value = await api<State>(`${base}/calls/${call.id}/hangup`, 'POST', {}); typed.value = ''; }
  catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}
function press(key: string) { typed.value = (typed.value + key).slice(0, 30); field.value?.focus(); }
function redial(call: Call) { typed.value = call.destination; countryKey.value = keyFor(callingCode(call.destination)); }

function outside(event: PointerEvent) { if (!root.value?.contains(event.target as Node) && !panel.value?.contains(event.target as Node) && !(event.target as Element).closest?.('.ui-select-list')) close(false); }
function keydown(event: KeyboardEvent) { if (event.key === 'Escape' && !document.querySelector('.ui-select-list')) { event.preventDefault(); close(); } }
async function toggle() {
  if (open.value) { close(); return; }
  open.value = true; problem.value = '';
  document.addEventListener('pointerdown', outside);
  document.addEventListener('keydown', keydown);
  void load();
  await nextTick();
  field.value?.focus();
}
function close(returnFocus = true) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('pointerdown', outside);
  document.removeEventListener('keydown', keydown);
  if (returnFocus) button.value?.focus();
}
onMounted(load);
onBeforeUnmount(() => { close(false); clearInterval(timer); });
</script>

<template>
  <div v-if="ready" ref="root" class="bell dialer">
    <button ref="button" type="button" class="ghost icon-button bell-button" :class="{ 'on-call': ready.active }"
      :aria-label="ready.active ? 'Dialer, on a call' : 'Dialer'" :title="ready.active ? 'On a call' : 'Dialer'"
      aria-haspopup="true" :aria-expanded="open" aria-controls="dialer-panel" @click="toggle">
      <Icon name="calls" /><span v-if="ready.active" class="bell-badge live" aria-hidden="true"></span>
    </button>
    <Teleport to="body"><Transition name="pop">
      <div v-if="open" id="dialer-panel" ref="panel" class="bell-panel dialer-panel" role="region" aria-label="Dialer">
        <div class="bell-head"><h2>Dialer</h2><span class="dialer-balance" :class="{ low: Number(ready.balance) <= 0 }">{{ money(ready.balance) }} credit</span></div>
        <div class="dialer-body">
          <template v-if="ready.active">
            <p class="dialer-live-number mono">{{ formatE164(ready.active.destination) }}</p>
            <p class="dialer-live-meta">Simulated call · <strong>{{ clock(elapsed) }}</strong><span v-if="ready.active.international"> · International</span></p>
            <p class="hint">From {{ formatE164(ready.active.callerId) }} at {{ money(ready.active.rate) }} a minute. No audio is connected yet.</p>
            <button type="button" class="primary danger-fill" :disabled="busy" @click="hangUp">Hang up</button>
          </template>
          <form v-else class="dialer-form" @submit.prevent="dial">
            <p v-if="!ready.callerIds.length" class="notice warn">No caller ID is assigned to you yet. Ask an admin.</p>
            <label>Caller ID<UiSelect v-model="numberId" label="Caller ID" :options="callerOptions" placeholder="Choose a caller ID" /></label>
            <label>Country<UiSelect v-model="countryKey" label="Country" :options="countryOptions" placeholder="Choose a country" /></label>
            <label>Number<input ref="field" v-model="typed" class="dialer-input mono" type="tel" inputmode="tel" autocomplete="off" maxlength="30"
              placeholder="Number, +44…, 00… or 011…" aria-describedby="dialer-preview"></label>
            <p id="dialer-preview" class="hint dialer-preview">
              <template v-if="destination">Dials <strong class="mono">{{ formatE164(destination) }}</strong> · {{ destinationCountry }}<span v-if="international" class="dialer-tag">International</span></template>
              <template v-else-if="typed.trim()">Keep typing: that is not a full number yet.</template>
              <template v-else>National numbers use the country above.</template>
            </p>
            <div class="dialpad" role="group" aria-label="Keypad">
              <button v-for="key in ['1','2','3','4','5','6','7','8','9','+','0','⌫']" :key="key" type="button" class="dial-key"
                :aria-label="key === '⌫' ? 'Delete' : key" @click="key === '⌫' ? (typed = typed.slice(0, -1)) : press(key)">{{ key }}</button>
            </div>
            <p v-if="problem" class="test-result bad" role="alert">{{ problem }}</p>
            <button class="primary dial-button" :disabled="busy || !destination || !numberId"><Icon name="outbound" /> Call</button>
          </form>
          <p v-if="ready.active && problem" class="test-result bad" role="alert">{{ problem }}</p>
          <template v-if="ready.recent.length && !ready.active">
            <h3 class="dialer-recent-title">Recent</h3>
            <ul class="dialer-recent">
              <li v-for="call in ready.recent.slice(0, 5)" :key="call.id">
                <button type="button" class="dialer-recent-item" :aria-label="'Dial ' + formatE164(call.destination) + ' again'" @click="redial(call)">
                  <span class="mono">{{ formatE164(call.destination) }}</span>
                  <span class="muted">{{ clock(call.seconds ?? 0) }} · {{ money(call.charge) }}</span>
                </button>
              </li>
            </ul>
          </template>
        </div>
      </div>
    </Transition></Teleport>
  </div>
</template>
