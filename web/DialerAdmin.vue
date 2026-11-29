<script setup lang="ts">
// Members page, Dialer: admins turn the dialer on per person, assign caller IDs (the workspace's synced voice
// numbers), allow international calls to chosen countries, give a monthly allowance or add credit, and set
// per-minute rates. The server enforces all of it (server/dialer.ts).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError } from './api';
import { countries, countryFor, formatE164 } from './dialing';

type Person = { id: string; subject: string; role: string; enabled: boolean; international: boolean; countries: string[];
  monthlyAllowance: string; defaultNumberId: string | null; balance: string; numberIds: string[]; callsThisMonth: number };
type View = { currency: string; defaultRate: string; holdMinutes: number; rates: { prefix: string; label: string; rate: string }[];
  people: Person[]; numbers: { id: string; e164: string; label: string | null; provider: string }[] };

const props = defineProps<{ tenant: string }>();
const emit = defineEmits<{ drawer: [open: boolean] }>();
const base = `/api/tenants/${props.tenant}/dialer`;
const view = ref<View | null>();
const problem = ref('');
const notice = ref('');
const busy = ref(false);
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function load() {
  problem.value = '';
  try { view.value = await api<View>(`${base}/admin`); resetSettings(); } catch (reason) {
    if (reason instanceof ApiError && reason.status === 403) view.value = null; else problem.value = describe(reason);
  }
}

const money = (value: string) => {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: view.value?.currency ?? 'USD', maximumFractionDigits: 4, minimumFractionDigits: 2 }).format(Number(value)); }
  catch { return `${view.value?.currency} ${value}`; }
};
const countryName = (code: string) => countryFor(code)?.name ?? `+${code}`;
const uniqueCountries = [...new Map(countries.map((item) => [item.code, item])).values()];
const countryOptions = (exclude: string[]): SelectOption[] => uniqueCountries.filter((item) => !exclude.includes(item.code))
  .map((item) => ({ value: item.code, label: item.code === '1' ? 'United States, Canada and NANP' : item.code === '7' ? 'Russia, Kazakhstan' : item.name, detail: `+${item.code}` }));

// ---- Rates ----
const settings = ref({ currency: 'USD', defaultRate: '0.0200', holdMinutes: 5, rates: [] as { prefix: string; label: string; rate: string }[] });
const settingsDirty = ref(false);
function resetSettings() {
  if (!view.value) return;
  settings.value = { currency: view.value.currency, defaultRate: view.value.defaultRate, holdMinutes: view.value.holdMinutes, rates: view.value.rates.map((item) => ({ ...item })) };
  settingsDirty.value = false;
}
const addRate = ref('');
watch(addRate, (code) => {
  if (!code) return;
  settings.value.rates.push({ prefix: code, label: countryName(code), rate: settings.value.defaultRate });
  settingsDirty.value = true;
  addRate.value = '';
});
async function saveSettings() {
  busy.value = true; problem.value = ''; notice.value = '';
  try {
    view.value = await api<View>(`${base}/settings`, 'PUT', { ...settings.value, currency: settings.value.currency.toUpperCase() });
    resetSettings();
    notice.value = 'Dialer rates saved.';
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

// ---- A person's dialer ----
type Form = { person: Person; enabled: boolean; international: boolean; countries: string[]; monthlyAllowance: string;
  numberIds: string[]; defaultNumberId: string; amount: string; note: string };
const drawer = ref<Form>();
const drawerProblem = ref('');
const drawerNotice = ref('');
const dirty = ref(false);
watch(drawer, (value, previous) => { if (!!value !== !!previous) emit('drawer', !!value); });
const addCountry = ref('');
watch(addCountry, (code) => { if (code && drawer.value && !drawer.value.countries.includes(code)) { drawer.value.countries.push(code); dirty.value = true; } addCountry.value = ''; });

function edit(person: Person) {
  drawerProblem.value = ''; drawerNotice.value = ''; dirty.value = false;
  drawer.value = { person, enabled: person.enabled, international: person.international, countries: [...person.countries],
    monthlyAllowance: person.monthlyAllowance, numberIds: [...person.numberIds], defaultNumberId: person.defaultNumberId ?? '', amount: '', note: '' };
}
function close() {
  if (dirty.value && !window.confirm('Discard unsaved changes?')) return;
  drawer.value = undefined;
}
function refresh(next: View) {
  view.value = next;
  if (drawer.value) {
    const person = next.people.find((item) => item.id === drawer.value!.person.id);
    if (person) drawer.value.person = person;
  }
}
async function savePerson() {
  const form = drawer.value;
  if (!form) return;
  busy.value = true; drawerProblem.value = ''; drawerNotice.value = '';
  try {
    refresh(await api<View>(`${base}/accounts/${form.person.id}`, 'PUT', {
      enabled: form.enabled, international: form.international, countries: form.international ? form.countries : [],
      monthlyAllowance: form.monthlyAllowance || '0', numberIds: form.numberIds, defaultNumberId: form.defaultNumberId || null,
    }));
    dirty.value = false;
    drawerNotice.value = 'Saved.';
  } catch (reason) { drawerProblem.value = describe(reason); } finally { busy.value = false; }
}
async function credit() {
  const form = drawer.value;
  if (!form?.amount.trim()) return;
  busy.value = true; drawerProblem.value = ''; drawerNotice.value = '';
  try {
    refresh(await api<View>(`${base}/accounts/${form.person.id}/credit`, 'POST', { amount: form.amount.trim(), note: form.note }));
    drawerNotice.value = `${form.amount.trim().startsWith('-') ? 'Adjusted' : 'Added'} ${money(form.amount.trim().replace(/^-/, ''))}.`;
    form.amount = ''; form.note = '';
  } catch (reason) { drawerProblem.value = describe(reason); } finally { busy.value = false; }
}
const defaultOptions = computed<SelectOption[]>(() => (view.value?.numbers ?? []).filter((item) => drawer.value?.numberIds.includes(item.id))
  .map((item) => ({ value: item.id, label: formatE164(item.e164), detail: item.label ?? undefined })));
const callerSummary = (person: Person) => {
  const numbers = view.value?.numbers.filter((item) => person.numberIds.includes(item.id)) ?? [];
  return numbers.length ? numbers.map((item) => formatE164(item.e164)).join(', ') : '–';
};

onMounted(load);
onBeforeUnmount(() => { if (drawer.value) emit('drawer', false); });
</script>

<template>
  <template v-if="view !== null">
    <div class="block-head section-gap"><h2 id="dialer-title"><Icon name="calls" class="head-icon" />Dialer</h2><span>who can dial out, caller IDs and credit</span></div>
    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <div v-if="view === undefined && !problem" class="skeleton" role="status"><span class="sr-only">Loading dialer…</span><i></i><i></i></div>
    <template v-if="view">
      <p class="hint section-note">Calls from the dialer are simulated for now: they appear on the Call dashboard and are charged, but no audio is connected.
        <template v-if="!view.numbers.length"> Sync voice numbers in Settings, Integrations, Telephony to assign caller IDs.</template></p>
      <div class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="dialer-title">
        <thead><tr><th scope="col">Member</th><th scope="col">Dialer</th><th scope="col" class="hide-sm">Caller IDs</th><th scope="col" class="hide-sm">International</th><th scope="col" class="numeric">Balance</th><th scope="col" class="numeric hide-sm">Calls this month</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody><tr v-for="person in view.people" :key="person.id">
          <td><span class="subject">{{ person.subject }}</span><span class="meta"><span>{{ person.role }}</span><span v-if="Number(person.monthlyAllowance) > 0">{{ money(person.monthlyAllowance) }} a month</span></span></td>
          <td><span v-if="person.enabled" class="status is-closed">On</span><span v-else class="status muted-status">Off</span></td>
          <td class="hide-sm mono caller-ids">{{ callerSummary(person) }}</td>
          <td class="hide-sm">{{ !person.international ? 'No' : person.countries.length ? person.countries.map(countryName).join(', ') : 'Any country' }}</td>
          <td class="numeric mono">{{ money(person.balance) }}</td>
          <td class="numeric hide-sm">{{ person.callsThisMonth }}</td>
          <td class="view-col"><button class="view-button" type="button" :aria-label="'Dialer for ' + person.subject" data-tip="Dialer and credit" @click="edit(person)"><Icon name="edit" /></button></td>
        </tr></tbody>
      </table></div>

      <form class="card dialer-rates" @input="settingsDirty = true" @submit.prevent="saveSettings">
        <h3>Rates</h3>
        <div class="pair three">
          <label>Currency<input v-model="settings.currency" required maxlength="3" pattern="[A-Za-z]{3}" class="mono" autocomplete="off"></label>
          <label>Default rate a minute<input v-model="settings.defaultRate" required inputmode="decimal" pattern="\d{1,6}(\.\d{1,4})?" class="mono"></label>
          <label>Credit held at call start<span class="with-unit"><input v-model.number="settings.holdMinutes" required type="number" min="1" max="60"> minutes</span></label>
        </div>
        <table v-if="settings.rates.length" class="rate-table">
          <thead><tr><th scope="col">Destination</th><th scope="col">Prefix</th><th scope="col">Rate a minute</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead>
          <tbody><tr v-for="(rate, index) in settings.rates" :key="rate.prefix">
            <td><input v-model="rate.label" maxlength="60" :aria-label="'Name for +' + rate.prefix"></td>
            <td class="mono">+{{ rate.prefix }}</td>
            <td><input v-model="rate.rate" inputmode="decimal" pattern="\d{1,6}(\.\d{1,4})?" class="mono" :aria-label="'Rate for ' + rate.label"></td>
            <td><button type="button" class="ghost small" :aria-label="'Remove ' + rate.label" @click="settings.rates.splice(index, 1); settingsDirty = true"><Icon name="close" /></button></td>
          </tr></tbody>
        </table>
        <p v-else class="hint">Every destination uses the default rate. Add a country to give it its own.</p>
        <div class="rate-actions">
          <UiSelect v-model="addRate" label="Add a country rate" placeholder="Add a country rate" :options="countryOptions(settings.rates.map((item) => item.prefix))" />
          <span class="foot-spacer"></span>
          <button v-if="settingsDirty" class="ghost" type="button" @click="resetSettings">Discard</button>
          <button class="primary" :disabled="busy || !settingsDirty">Save rates</button>
        </div>
      </form>
    </template>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="drawer" class="panel-layer">
        <QuickView :title="drawer.person.subject" :problem="drawerProblem" @close="close">
          <template #eyebrow>Dialer · balance {{ money(drawer.person.balance) }}</template>
          <form id="dialer-account" class="side-form" @input="dirty = true" @submit.prevent="savePerson">
            <label class="check"><input v-model="drawer.enabled" type="checkbox"> Can use the dialer</label>
            <fieldset class="check-list">
              <legend>Caller IDs</legend>
              <p v-if="!view?.numbers.length" class="hint">No voice numbers yet. Sync them in Settings, Integrations, Telephony.</p>
              <label v-for="number in view?.numbers" :key="number.id" class="check"><input v-model="drawer.numberIds" type="checkbox" :value="number.id">
                <span class="mono">{{ formatE164(number.e164) }}</span><span class="muted">{{ number.label ?? number.provider }}</span></label>
            </fieldset>
            <label v-if="drawer.numberIds.length > 1">Default caller ID<UiSelect v-model="drawer.defaultNumberId" label="Default caller ID" :options="defaultOptions" @change="dirty = true" /></label>
            <label class="check"><input v-model="drawer.international" type="checkbox"> Can call other countries</label>
            <div v-if="drawer.international" class="country-chips">
              <span class="hint">{{ drawer.countries.length ? 'Only these countries:' : 'Any country. Add countries to limit it.' }}</span>
              <span v-for="code in drawer.countries" :key="code" class="chip">{{ countryName(code) }} <span class="mono">+{{ code }}</span>
                <button type="button" class="chip-remove" :aria-label="'Remove ' + countryName(code)" @click="drawer.countries = drawer.countries.filter((item) => item !== code); dirty = true"><Icon name="close" /></button></span>
              <UiSelect v-model="addCountry" label="Add a country" placeholder="Add a country" :options="countryOptions(drawer.countries)" />
            </div>
            <label>Monthly allowance<input v-model="drawer.monthlyAllowance" inputmode="decimal" pattern="\d{1,6}(\.\d{1,4})?" class="mono">
              <span class="hint">Each month the balance is topped up to this amount on first use. 0 means no allowance.</span></label>
          </form>
          <form class="side-form credit-form" @submit.prevent="credit">
            <h3>Add credit</h3>
            <div class="pair">
              <label>Amount ({{ view?.currency }})<input v-model="drawer.amount" required inputmode="decimal" pattern="-?\d{1,6}(\.\d{1,4})?" class="mono" placeholder="10.00">
                <span class="hint">A negative amount takes credit away.</span></label>
              <label>Note <span class="hint">optional</span><input v-model="drawer.note" maxlength="200"></label>
            </div>
            <button class="ghost" :disabled="busy || !drawer.amount.trim()">Add to balance</button>
            <p v-if="drawerNotice" class="test-result ok" role="status">{{ drawerNotice }}</p>
          </form>
          <template #footer>
            <span class="foot-spacer"></span>
            <button class="primary" type="submit" form="dialer-account" :disabled="busy">Save</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
