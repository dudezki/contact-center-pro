<script setup lang="ts">
// Voice call settings inside a voice service's drawer (Settings → Integrations → Telephony, the LiveKit or Vapi row;
// admins). Each service's drawer holds what belongs to it: whether it runs this workspace's voice calls, and for
// LiveKit the SIP outbound trunk for an outbound campaign's "Call my phone" test and the guided setup for running
// the voice agent worker in the workspace's own LiveKit project; for Vapi the assistant setup, the default outbound
// number and the bridge that lets Vapi assistants answer in LiveKit calls. The agents themselves (Gatekeeper, voice
// profiles, simulator) are in Assistants. The server checks everything (server/voice.ts); the worker credential
// is shown once and only its hash is stored.
import { computed, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type VoiceSettingsView } from './api';
import { ago } from './labels';
import { toast } from './toasts';
import { confirmAction } from './confirm';

const props = defineProps<{ tenant: string; provider: 'livekit' | 'vapi' }>();
const emit = defineEmits<{ navigate: [url: string] }>();
const base = `/api/tenants/${props.tenant}/voice`;
const view = ref<VoiceSettingsView>();
const form = ref({ backend: 'livekit', outboundTrunk: '', agentName: '' });
const problem = ref('');
const busy = ref(false);
const shownSecret = ref('');
const copied = ref('');
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

// Vapi readiness (server/vapi.ts vapiStatus): what the workspace has set up for its own Vapi assistants.
type VapiStatus = { connected: boolean; connection: string | null; numbers: { id: string; e164: string; label: string | null; campaign: string | null }[];
  defaultNumberId: string | null; linkedAgents: number; webhookSeenAt: string | null; selected: boolean };
const vapi = ref<VapiStatus>();
const vapiNumber = ref('');
async function loadVapi() {
  try { vapi.value = await api<VapiStatus>(`${base}/vapi`); vapiNumber.value = vapi.value.defaultNumberId ?? ''; } catch (reason) { problem.value = describe(reason); }
}
async function saveVapiNumber() {
  busy.value = true;
  try { vapi.value = await api<VapiStatus>(`${base}/vapi`, 'PUT', { numberId: vapiNumber.value || null }); toast.success('Default Vapi number saved.'); }
  catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
const vapiNumberOptions = computed<SelectOption[]>(() => [{ value: '', label: 'None', detail: 'Campaigns use their own Vapi number' },
  ...(vapi.value?.numbers ?? []).map((item) => ({ value: item.id, label: item.e164, detail: item.campaign ? `Assigned to ${item.campaign}` : item.label ?? undefined }))]);
const onVapi = computed(() => props.provider === 'vapi');
const serviceLabel = computed(() => props.provider === 'vapi' ? 'Vapi' : 'LiveKit');
// Whether this service runs the workspace's voice calls (the saved backend), and switching to it.
const runsCalls = computed(() => view.value?.backend === props.provider);
const supported = computed(() => view.value?.backends.find((item) => item.key === props.provider)?.supported ?? false);
const runningLabel = computed(() => view.value?.backends.find((item) => item.key === view.value?.backend)?.label ?? view.value?.backend);
async function useForCalls() {
  if (!view.value || !(await confirmAction({ title: `Run voice calls on ${serviceLabel.value}?`, body: 'New calls in this workspace use it right away.', confirmLabel: `Use ${serviceLabel.value}` }))) return;
  form.value.backend = props.provider;
  await save();
}
async function changeBridge(enable: boolean) {
  if (!enable && !(await confirmAction({ title: 'Disconnect the Vapi bridge?', body: 'New LiveKit calls will use the voice worker.', confirmLabel: 'Disconnect', danger: true }))) return;
  await run(async () => {
    await api(`${base}/vapi-bridge`, enable ? 'POST' : 'DELETE');
    return api<VoiceSettingsView>(`${base}/settings`);
  }, enable ? 'Vapi bridge connected.' : 'Vapi bridge disconnected.');
}
const numbersPage = computed(() => `/workspaces/${props.tenant}/integrations/numbers`);

const saved = (next: VoiceSettingsView) => ({ backend: next.backend, outboundTrunk: next.outboundTrunk ?? '', agentName: next.worker.agentName ?? '' });
function show(next: VoiceSettingsView) {
  view.value = next;
  form.value = saved(next);
}
async function load() {
  try { show(await api<VoiceSettingsView>(`${base}/settings`)); problem.value = ''; } catch (reason) { problem.value = describe(reason); }
}

const dirty = computed(() => !!view.value && JSON.stringify(form.value) !== JSON.stringify(saved(view.value)));
const aiPage = computed(() => `/workspaces/${props.tenant}/agents`);
const own = computed(() => view.value?.liveKitSource === 'workspace');

async function run(action: () => Promise<VoiceSettingsView>, done: string) {
  busy.value = true;
  try { const next = await action(); show(next); toast.success(done); return next; } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}
const save = () => run(async () => { const next = await saveSettings(); if (next.backend === 'vapi') await loadVapi(); return next; }, 'Voice settings saved.');
const saveSettings = () => api<VoiceSettingsView>(`${base}/settings`, 'PUT', { backend: form.value.backend,
  outboundTrunk: form.value.outboundTrunk.trim() || null, agentName: form.value.agentName.trim() || null });
async function generate() {
  const worker = view.value?.worker;
  if (worker?.credential && !(await confirmAction({ title: 'Generate a new worker credential?', body: 'The worker using the current one stops answering until you update its secret.',
    confirmLabel: 'Generate new credential', danger: true, typeToConfirm: worker.hint ?? 'replace', matchCase: !!worker.hint }))) return;
  const next = await run(() => api<VoiceSettingsView & { secret: string }>(`${base}/worker-secret`, 'POST'), 'Credential generated. Copy it now: it is not shown again.');
  if (next && 'secret' in next) shownSecret.value = String(next.secret);
}
async function revoke() {
  // The phrase is the credential's last characters, as shown in step 2.
  const hint = view.value?.worker.hint;
  if (!(await confirmAction({ title: 'Revoke the worker credential?', body: 'Your own worker stops answering calls until you generate a new one.',
    confirmLabel: 'Revoke credential', danger: true, typeToConfirm: hint ?? 'revoke', matchCase: !!hint }))) return;
  shownSecret.value = '';
  await run(() => api<VoiceSettingsView>(`${base}/worker-secret`, 'DELETE'), 'Credential revoked.');
}

const agentName = computed(() => form.value.agentName.trim() || 'cc-voice-agent');
// LiveKit Cloud builds a hosted agent from a Dockerfile, so a one-line Dockerfile on the published image is enough.
const deployCommand = computed(() => [
  'lk cloud auth',
  'mkdir cc-voice-agent && cd cc-voice-agent',
  `echo "FROM ${view.value?.worker.image ?? 'ghcr.io/dudezki/contact-center-voice-agent:latest'}" > Dockerfile`,
  `lk agent create \\`,
  `  --secrets CC_API_URL=${location.origin} \\`,
  `  --secrets CC_WORKSPACE_ID=${props.tenant} \\`,
  `  --secrets VOICE_AGENT_SECRET=${shownSecret.value || '<the credential from step 2>'} \\`,
  `  --secrets VOICE_AGENT_NAME=${agentName.value}`,
].join('\n'));
async function copy(text: string, what: string) {
  try { await navigator.clipboard.writeText(text); copied.value = what; setTimeout(() => { if (copied.value === what) copied.value = ''; }, 2000); } catch { copied.value = ''; }
}
onMounted(() => { void load(); void loadVapi(); });
</script>

<template>
  <section class="voice-settings side-form" aria-labelledby="voice-settings-title">
    <div class="block-head"><h3 id="voice-settings-title"><Icon name="calls" class="head-icon" />Voice calls</h3>
      <span v-if="view">{{ runsCalls ? `run on ${serviceLabel}` : `run on ${runningLabel}` }}</span></div>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <div v-if="!view && !problem" class="skeleton" role="status"><span class="sr-only">Loading voice settings…</span><i></i></div>
    <div v-if="view" class="voice-use">
      <p v-if="runsCalls" class="hint">{{ serviceLabel }} runs this workspace's voice calls.</p>
      <template v-else>
        <p class="hint">{{ supported ? `Voice calls run on ${runningLabel} now.` : `${serviceLabel} cannot run voice calls on this deployment yet.` }}</p>
        <button class="ghost small" type="button" :disabled="busy || !supported" @click="useForCalls">Use {{ serviceLabel }} for voice calls</button>
      </template>
    </div>
    <form v-if="view && !onVapi" class="byo-name" @submit.prevent="save">
      <label><span>SIP outbound trunk <span class="muted">(optional)</span></span><input v-model="form.outboundTrunk" maxlength="80" placeholder="ST_abc123" :disabled="busy" spellcheck="false"></label>
      <button class="ghost small" type="submit" :disabled="busy || !dirty">Save</button>
    </form>
    <ul v-if="view" class="hint voice-settings-notes">
      <li>The agents that take calls, the Gatekeeper and their simulators are in the <a class="row-link" :href="aiPage" @click.prevent="emit('navigate', aiPage)">Assistants</a>.</li>
      <template v-if="!onVapi">
        <li>The SIP outbound trunk is only for an outbound campaign's "Call my phone" test.</li>
        <li v-if="!view.ready">Voice calls are not enabled on this deployment yet (VOICE_AGENT_SECRET is missing).</li>
        <li v-if="!view.liveKit">No LiveKit project yet: fill in the connection above, or ask the platform team to enable theirs.</li>
      </template>
      <li v-else>Vapi runs your own assistants on phone calls. Browser test calls and barge audio need LiveKit for now.</li>
    </ul>

    <section v-if="view && onVapi" class="byo-livekit" aria-labelledby="vapi-title">
      <div class="block-head"><h3 id="vapi-title">Your Vapi assistants</h3><span>{{ vapi?.selected ? 'calls run on Vapi' : 'use Vapi for voice calls to run them' }}</span></div>
      <ol v-if="vapi" class="byo-steps">
        <li :class="{ done: vapi.connected }">
          <p class="byo-step-title">Connect your Vapi account</p>
          <p class="hint">{{ vapi.connected ? 'Connected.' : vapi.connection === 'failed' ? 'The last connection test failed. Check the private API key above.'
            : 'Fill in the connection above: your private API key, and a webhook secret of your choice (16 or more characters). Then test it.' }}</p>
        </li>
        <li :class="{ done: vapi.numbers.length > 0 }">
          <p class="byo-step-title">Sync your Vapi phone numbers</p>
          <p class="hint">{{ vapi.numbers.length ? `${vapi.numbers.length} synced.` : 'Sync them with Sync numbers below, then route each one to a campaign or queue in' }}
            <a v-if="!vapi.numbers.length" class="row-link" :href="numbersPage" @click.prevent="emit('navigate', numbersPage)">Phone numbers</a></p>
        </li>
        <li :class="{ done: !!vapi.webhookSeenAt }">
          <p class="byo-step-title">Point Vapi at this workspace</p>
          <p class="hint">In Vapi, set this workspace's webhook URL (copy it from above) as the Server URL on your assistants or phone numbers,
            with a Bearer Token credential that sends the webhook secret in the <span class="mono">X-Vapi-Secret</span> header (no Bearer prefix).
            Leave a number's assistant empty to let this app choose it per campaign.
            {{ vapi.webhookSeenAt ? `Last event received ${ago(vapi.webhookSeenAt)}.` : 'No event received yet.' }}</p>
        </li>
        <li :class="{ done: vapi.linkedAgents > 0 }">
          <p class="byo-step-title">Link Vapi assistants to your assistants</p>
          <p class="hint">{{ vapi.linkedAgents ? `${vapi.linkedAgents} ${vapi.linkedAgents === 1 ? 'agent is' : 'agents are'} linked.` : 'On an agent’s page, Voice, pick its Vapi assistant.' }}
            Pick those agents on campaigns and as the Gatekeeper, as usual, in the <a class="row-link" :href="aiPage" @click.prevent="emit('navigate', aiPage)">Assistants</a>.</p>
        </li>
        <li :class="{ done: !!vapi.defaultNumberId }">
          <p class="byo-step-title">Default number for outbound calls</p>
          <form class="byo-name" @submit.prevent="saveVapiNumber">
            <UiSelect v-model="vapiNumber" label="Default Vapi number" :options="vapiNumberOptions" :disabled="busy || !vapi.numbers.length" />
            <button class="ghost small" type="submit" :disabled="busy || vapiNumber === (vapi.defaultNumberId ?? '')">Save</button>
          </form>
          <p class="hint">Used by an outbound campaign that has no Vapi number of its own.</p>
        </li>
        <li :class="{ done: view.vapiBridge }">
          <p class="byo-step-title">Use Vapi assistants in LiveKit calls</p>
          <p class="hint">{{ view.vapiBridge ? 'Connected. Link a Vapi assistant on an agent’s Voice page.' :
            'Needs LiveKit connected too (its row in the list). The bridge dials your Vapi assistant into LiveKit calls; agents without a linked assistant use the voice worker.' }}</p>
          <button v-if="view.vapiBridge" class="ghost small" type="button" :disabled="busy" @click="changeBridge(false)">Disconnect Vapi bridge</button>
          <button v-else class="ghost small" type="button" :disabled="busy || dirty || !view.liveKit || !view.ready || !vapi?.connected"
            @click="changeBridge(true)">Connect Vapi bridge</button>
        </li>
      </ol>
    </section>

    <section v-if="view && !onVapi" class="byo-livekit" aria-labelledby="byo-title">
      <div class="block-head"><h3 id="byo-title">Your own LiveKit worker</h3><span>{{ own ? `calls run in your project, answered by ${view.agentName}` : view.liveKit ? 'calls run in the platform’s LiveKit project' : 'not set up' }}</span></div>
      <ol class="byo-steps">
        <li :class="{ done: own }">
          <p class="byo-step-title">Connect your LiveKit project</p>
          <p class="hint">{{ own ? 'Connected. Test calls and dispatch use your project.' : 'Fill in the connection above with its URL, API key and secret. Until then the platform’s project and agent are used.' }}</p>
        </li>
        <li :class="{ done: view.worker.credential }">
          <p class="byo-step-title">Generate the worker credential</p>
          <p class="hint">Your worker uses it instead of the platform's secret, and can only answer this workspace's calls.
            <template v-if="view.worker.credential && !shownSecret">Current credential ends in <span class="mono">{{ view.worker.hint }}</span>.</template></p>
          <div v-if="shownSecret" class="byo-secret"><code class="mono">{{ shownSecret }}</code>
            <button class="ghost small" type="button" @click="copy(shownSecret, 'secret')">{{ copied === 'secret' ? 'Copied' : 'Copy' }}</button></div>
          <p v-if="shownSecret" class="hint warn">Copy it now. It is not shown again.</p>
          <div class="voice-settings-actions">
            <button class="ghost small" type="button" :disabled="busy" @click="generate">{{ view.worker.credential ? 'Generate a new one' : 'Generate' }}</button>
            <button v-if="view.worker.credential" class="ghost small" type="button" :disabled="busy" @click="revoke">Revoke</button>
          </div>
        </li>
        <li :class="{ done: !!view.worker.agentName }">
          <p class="byo-step-title">Name the agent</p>
          <form class="byo-name" @submit.prevent="save">
            <input v-model="form.agentName" maxlength="64" placeholder="cc-voice-agent" spellcheck="false" aria-label="Agent name" :disabled="busy">
            <button class="ghost small" type="submit" :disabled="busy || !dirty">Save</button>
          </form>
          <p class="hint">The name your worker registers under. Dispatch rules for your phone numbers use it too.</p>
        </li>
        <li :class="{ done: !!view.worker.seenAt }">
          <p class="byo-step-title">Deploy the worker to LiveKit Cloud</p>
          <p class="hint">Install the <a class="row-link" href="https://docs.livekit.io/home/cli/" target="_blank" rel="noopener">LiveKit CLI</a>, then run these in an empty folder. They deploy the published voice agent image (<span class="mono">{{ view.worker.image }}</span>) to your project. Later updates: <span class="mono">lk agent deploy</span> in the same folder.</p>
          <pre class="byo-command mono">{{ deployCommand }}</pre>
          <button class="ghost small" type="button" @click="copy(deployCommand, 'command')">{{ copied === 'command' ? 'Copied' : 'Copy commands' }}</button>
        </li>
        <li :class="{ done: !!view.worker.seenAt }">
          <p class="byo-step-title">Verify</p>
          <p class="hint" role="status">{{ view.worker.seenAt ? `Your worker checked in ${ago(view.worker.seenAt)}.` : 'Your worker has not checked in yet. It does when it starts.' }}
            Then talk to an agent in its simulator (Assistants).</p>
          <button class="ghost small" type="button" :disabled="busy" @click="load">Check again</button>
        </li>
      </ol>
    </section>
  </section>
</template>
