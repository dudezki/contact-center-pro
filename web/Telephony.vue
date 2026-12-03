<script setup lang="ts">
// Settings, Integrations, Telephony: the workspace's own carrier and voice agent accounts, the numbers synced
// from them and where each number routes, and the webhook events they have sent. Admins only; the server
// checks that on every request (server/telephony.ts). Secret fields are write-only.
// Configuration only: nothing here places, answers or routes a live call.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import VoiceSettings from './VoiceSettings.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type TelephonyProviderView, type TelephonyView, type TelephonyNumber } from './api';
import { ago } from './labels';
import { lastDigits } from './confirm-match';
import { toast } from './toasts';
import { confirmAction, confirmDiscard } from './confirm';

// Integrations shows one part per tab: the providers, the numbers synced from them, or their webhook events.
const props = withDefaults(defineProps<{ tenant: string; part?: 'providers' | 'numbers' | 'events' }>(), { part: 'providers' });
const emit = defineEmits<{ drawer: [open: boolean]; navigate: [url: string] }>();

const base = `/api/tenants/${props.tenant}/telephony`;
const view = ref<TelephonyView>();
const problem = ref('');
const busy = ref(false);
const controller = new AbortController();
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function load() {
  problem.value = '';
  try { view.value = await api<TelephonyView>(base, 'GET', {}, controller.signal); } catch (reason) {
    if (!controller.signal.aborted) problem.value = describe(reason);
  }
}

const capabilityLabels: Record<string, string> = { voice: 'Voice', sms: 'SMS', ai_voice: 'AI voice', realtime_media: 'Real-time media' };
const kindLabels: Record<string, string> = { carrier: 'Carrier', voice_agent: 'Voice agent', sandbox: 'Built in' };
const problems: Record<string, string> = {
  auth: 'The provider rejected these credentials.',
  unreachable: 'The provider could not be reached.',
  failed: 'The provider returned an error.',
  config: 'These settings cannot be used. Check the server address or connection string.',
};
const providerLabel = (key: string) => view.value?.providers.find((item) => item.provider === key)?.label ?? key;

// ---- Drawer ----
// LiveKit and Vapi also carry the workspace's voice call settings in their drawer.
const isVoiceService = (provider: string): provider is 'livekit' | 'vapi' => provider === 'livekit' || provider === 'vapi';
type Form = { item: TelephonyProviderView; values: Record<string, string> };
const drawer = ref<Form>();
const result = ref<{ ok: boolean; text: string }>();
const dirty = ref(false);
const copied = ref(false);
watch(drawer, (value, previous) => { if (!!value !== !!previous) emit('drawer', !!value); });

function configure(item: TelephonyProviderView) {
  result.value = undefined; dirty.value = false; copied.value = false;
  drawer.value = { item, values: Object.fromEntries(item.fields.map((field) => [field.key, field.secret ? '' : field.value ?? ''])) };
}
async function close() {
  if (dirty.value && !(await confirmDiscard())) return;
  drawer.value = undefined;
}
function refresh(next: TelephonyView) {
  view.value = next;
  if (drawer.value) {
    const item = next.providers.find((entry) => entry.provider === drawer.value!.item.provider);
    if (item) drawer.value = { item, values: Object.fromEntries(item.fields.map((field) => [field.key, field.secret ? '' : field.value ?? ''])) };
  }
}

async function save() {
  const form = drawer.value;
  if (!form) return;
  busy.value = true; result.value = undefined;
  try {
    const fields = Object.fromEntries(Object.entries(form.values).filter(([, value]) => value.trim()));
    refresh(await api<TelephonyView>(`${base}/${form.item.provider}`, 'PUT', { fields }));
    dirty.value = false;
    toast.success(`${form.item.label} saved.`);
    result.value = { ok: true, text: 'Saved. Test the connection, then sync numbers.' };
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

async function run(action: 'test' | 'sync' | 'event') {
  const form = drawer.value;
  if (!form) return;
  busy.value = true; result.value = undefined;
  try {
    const answer = await api<{ ok: boolean; problem?: string | null; synced?: number; view: TelephonyView }>(`${base}/${form.item.provider}/${action}`, 'POST', {});
    refresh(answer.view);
    if (!answer.ok) result.value = { ok: false, text: action === 'event' ? 'The test event was rejected.' : problems[answer.problem ?? ''] ?? 'The provider did not answer.' };
    else if (action === 'test') result.value = { ok: true, text: `Connected to ${form.item.label}.` };
    else if (action === 'sync') result.value = { ok: true, text: answer.synced === 1 ? '1 number synced.' : `${answer.synced} numbers synced.` };
    else result.value = { ok: true, text: 'A signed test event was received and logged below.' };
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

async function remove() {
  const form = drawer.value;
  if (!form || !(await confirmAction({ title: `Remove ${form.item.label}?`, body: 'Its saved credentials, numbers and events are deleted from this workspace. This cannot be undone.',
    confirmLabel: 'Remove provider', danger: true, typeToConfirm: form.item.label, matchCase: false }))) return;
  busy.value = true; 
  try {
    view.value = await api<TelephonyView>(`${base}/${form.item.provider}`, 'DELETE', {});
    toast.success(`${form.item.label} removed.`);
    dirty.value = false; drawer.value = undefined;
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); copied.value = true; setTimeout(() => { copied.value = false; }, 2000); } catch { copied.value = false; }
}

// ---- Numbers ----
const routeOptions = computed<SelectOption[]>(() => [
  { value: '', label: 'Not assigned', icon: 'minus' },
  ...(view.value?.targets.queues ?? []).map((queue) => ({ value: 'q:' + queue.id, label: queue.name, detail: 'queue', icon: 'calls' })),
  ...(view.value?.targets.campaigns ?? []).map((campaign) => ({ value: 'c:' + campaign.id, label: campaign.name,
    detail: `${campaign.direction} campaign`, icon: campaign.direction === 'inbound' ? 'inbound' : 'outbound' })),
]);
const routeOf = (number: TelephonyNumber) => number.queueId ? 'q:' + number.queueId : number.campaignId ? 'c:' + number.campaignId : '';

// Moving or releasing a number that already routes calls somewhere asks for its last four digits first: calls to it
// change destination at once. Routing a free number needs no question.
async function assign(number: TelephonyNumber, value: string) {
  const before = routeOf(number);
  if (before && value !== before) {
    const from = routeOptions.value.find((option) => option.value === before)?.label ?? 'its current route';
    const to = routeOptions.value.find((option) => option.value === value)?.label;
    const ok = await confirmAction({ title: value ? `Move ${number.e164} to ${to}?` : `Release ${number.e164}?`,
      body: `Calls to it stop going to ${from}${value ? ` and go to ${to} instead` : ''}, starting with the next call.`,
      confirmLabel: value ? 'Move number' : 'Release number', danger: true, typeToConfirm: lastDigits(number.e164) });
    if (!ok) return;
  }
  busy.value = true;
  try {
    const body = value.startsWith('q:') ? { queueId: value.slice(2) } : value.startsWith('c:') ? { campaignId: value.slice(2) } : {};
    view.value = await api<TelephonyView>(`${base}/numbers/${number.id}`, 'PUT', body);
    toast.success(value ? `${number.e164} now routes to ${routeOptions.value.find((option) => option.value === value)?.label}.` : `${number.e164} is not assigned.`);
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

const statusText = (item: TelephonyProviderView) => item.status === 'connected' ? 'Connected' : item.status === 'failed' ? 'Failed' : 'Not tested';
const statusClass = (item: TelephonyProviderView) => item.status === 'connected' ? 'is-closed' : item.status === 'failed' ? 'is-open' : 'muted-status';
const secretHints = (item: TelephonyProviderView) => item.fields.filter((field) => field.secret && field.hint4).map((field) => `•••• ${field.hint4}`).join(', ');

onMounted(load);
onBeforeUnmount(() => { controller.abort(); if (drawer.value) emit('drawer', false); });
</script>

<template>
  <div v-if="part === 'providers'" class="block-head"><h2 id="telephony-title"><Icon name="calls" class="head-icon" />Telephony</h2><span>carriers and voice agents</span></div>
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
  <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading telephony…</span><i></i><i></i></div>

  <template v-if="view && part === 'providers'">
    <p class="hint section-note">Carriers are setup only for now: credentials, connection tests, numbers, routing and signed webhooks are live, and their calls in this app are still simulated. Voice agents (set up in the AI Layer) take real calls through LiveKit or Vapi; each one's voice call settings are in its row.</p>
    <div class="table-wrap bleed"><table v-cards class="inbox integrations" aria-labelledby="telephony-title">
      <thead><tr><th scope="col">Provider</th><th scope="col" class="hide-sm">Can do</th><th scope="col" class="hide-sm">Credentials</th><th scope="col">Numbers</th><th scope="col" class="status-col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody><tr v-for="item in view.providers" :key="item.provider">
        <td><span class="subject">{{ item.label }}</span><span class="meta"><span>{{ kindLabels[item.kind] }}</span><span class="hide-sm">{{ item.summary }}</span></span></td>
        <td class="hide-sm"><span class="caps">{{ item.capabilities.map((cap) => capabilityLabels[cap] ?? cap).join(' · ') }}</span></td>
        <td class="hide-sm"><span class="mono">{{ item.configured ? (secretHints(item) || 'Not needed') : '–' }}</span></td>
        <td>{{ item.configured ? item.numbers : '–' }}</td>
        <td><span v-if="item.configured" class="status" :class="statusClass(item)">{{ statusText(item) }}</span><span v-else class="muted">Not connected</span></td>
        <td class="view-col"><button class="view-button" type="button" :aria-label="(item.configured ? 'Edit ' : 'Set up ') + item.label" :data-tip="item.configured ? 'Edit' : 'Set up'" @click="configure(item)"><Icon :name="item.configured ? 'edit' : 'plus'" /></button></td>
      </tr></tbody>
    </table></div>
  </template>

  <template v-if="view && part === 'numbers'">
    <div class="block-head"><h2 id="numbers-title"><Icon name="inbound" class="head-icon" />Phone numbers</h2><span>synced from connected providers</span></div>
    <p v-if="!view.numbers.length" class="empty">No numbers yet. Connect a provider and sync its numbers.</p>
    <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="numbers-title">
      <thead><tr><th scope="col">Number</th><th scope="col">Provider</th><th scope="col" class="hide-sm">Can do</th><th scope="col">Routes to</th></tr></thead>
      <tbody><tr v-for="number in view.numbers" :key="number.id">
        <td><span class="subject mono">{{ number.e164 }}</span><span v-if="number.label" class="meta"><span>{{ number.label }}</span></span></td>
        <td>{{ providerLabel(number.provider) }}</td>
        <td class="hide-sm">{{ number.capabilities.map((cap) => capabilityLabels[cap] ?? cap).join(' · ') || '–' }}</td>
        <td class="cell-select"><UiSelect variant="cell" :label="'Route for ' + number.e164" :model-value="routeOf(number)" :options="routeOptions" :disabled="busy" @change="(value) => assign(number, value)" /></td>
      </tr></tbody>
    </table></div>
  </template>

  <template v-if="view && part === 'events'">
    <div class="block-head"><h2 id="events-title"><Icon name="history" class="head-icon" />Webhook events</h2><span>the latest 50, newest first</span><button class="ghost small" type="button" :disabled="busy" @click="load">Refresh</button></div>
    <p v-if="!view.events.length" class="empty">No webhook events yet.</p>
    <div v-else class="table-wrap bleed"><table v-cards class="inbox" aria-labelledby="events-title">
      <thead><tr><th scope="col">Received</th><th scope="col">Provider</th><th scope="col">Event</th><th scope="col" class="hide-sm">From</th><th scope="col" class="hide-sm">To</th><th scope="col" class="status-col">Signature</th></tr></thead>
      <tbody><tr v-for="event in view.events" :key="event.id">
        <td>{{ ago(event.receivedAt) }}</td>
        <td>{{ providerLabel(event.provider) }}</td>
        <td><span class="mono">{{ event.type ?? '–' }}</span><span v-if="event.direction" class="meta"><span>{{ event.direction }}</span></span></td>
        <td class="hide-sm mono">{{ event.from ?? '–' }}</td>
        <td class="hide-sm mono">{{ event.to ?? '–' }}</td>
        <td><span v-if="event.outcome === 'accepted'" class="status is-closed">Verified</span><span v-else class="status is-open" :title="event.reason ?? undefined">Rejected</span></td>
      </tr></tbody>
    </table></div>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="drawer" class="panel-layer">
        <QuickView :title="drawer.item.label" :wide="isVoiceService(drawer.item.provider)" @close="close">
          <template #eyebrow>Telephony provider · {{ kindLabels[drawer.item.kind] }}</template>
          <form id="telephony-form" class="side-form" @input="dirty = true" @submit.prevent="save">
            <p class="hint">{{ drawer.item.summary }}</p>
            <p v-if="!view?.secretStorage" class="notice warn">This server cannot store credentials yet. Set <code>INTEGRATIONS_SECRET</code> and redeploy.</p>
            <label v-for="field in drawer.item.fields" :key="field.key"><span>{{ field.label }} <span v-if="!field.required" class="hint">optional</span></span>
              <input v-model="drawer.values[field.key]" :type="field.secret ? 'password' : 'text'" maxlength="400" spellcheck="false" autocomplete="off"
                :required="field.required && !(field.secret && field.hint4)"
                :placeholder="field.secret && field.hint4 ? `Saved, ends in ${field.hint4}` : field.placeholder ?? ''">
              <span v-if="field.secret && field.hint4" class="hint">Leave empty to keep the saved value.</span>
              <span v-else-if="field.hint" class="hint">{{ field.hint }}</span></label>
            <p v-if="!drawer.item.fields.length" class="hint">No credentials needed. Save to get sample numbers and a webhook URL you can test.</p>

            <div v-if="drawer.item.webhookUrl" class="webhook-box">
              <span class="webhook-label">Webhook URL for this workspace</span>
              <span class="webhook-row"><input :value="drawer.item.webhookUrl" readonly aria-label="Webhook URL" class="mono" @focus="($event.target as HTMLInputElement).select()">
                <button class="ghost small" type="button" @click="copy(drawer.item.webhookUrl)">{{ copied ? 'Copied' : 'Copy' }}</button></span>
              <span class="hint">{{ drawer.item.webhook.setup }} Signature check: {{ drawer.item.webhook.scheme }}. Keep this URL private.</span>
            </div>
            <p v-else-if="!drawer.item.configured" class="hint">Save to get this workspace's webhook URL. Webhooks are checked with: {{ drawer.item.webhook.scheme }}.</p>
            <p v-if="drawer.item.provider === 'livekit'" class="hint">Running LiveKit voice agents needs a long-running worker hosted outside Vercel. This connection stores the project and checks its API and webhooks.</p>
            <p v-if="drawer.item.configured && drawer.item.testedAt" class="hint">Last checked {{ ago(drawer.item.testedAt) }}<template v-if="drawer.item.syncedAt">, numbers synced {{ ago(drawer.item.syncedAt) }}</template>.</p>
            <p v-if="result" class="test-result" :class="result.ok ? 'ok' : 'bad'" role="status">{{ result.text }}</p>
          </form>
          <!-- A voice service's own voice call settings (web/VoiceSettings.vue); they reload after the connection changes. -->
          <VoiceSettings v-if="isVoiceService(drawer.item.provider)" :key="`${drawer.item.provider}:${drawer.item.configured}:${drawer.item.testedAt ?? ''}`"
            :tenant="tenant" :provider="drawer.item.provider" @navigate="(url) => { drawer = undefined; emit('navigate', url); }" />
          <template #footer>
            <button v-if="drawer.item.configured" class="ghost danger-text" type="button" :disabled="busy" @click="remove">Remove</button>
            <span class="foot-spacer"></span>
            <template v-if="drawer.item.configured">
              <button class="ghost" type="button" :disabled="busy || dirty" @click="run('test')">Test</button>
              <button class="ghost" type="button" :disabled="busy || dirty" @click="run('sync')">Sync numbers</button>
              <button v-if="drawer.item.provider === 'sandbox'" class="ghost" type="button" :disabled="busy || dirty" @click="run('event')">Send test event</button>
            </template>
            <button class="primary" type="submit" form="telephony-form" :disabled="busy">Save</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
