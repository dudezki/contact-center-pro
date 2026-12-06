<script setup lang="ts">
// Contact enrichment in the slide-out drawer (docs/10-enrichment.md). Step one picks a data provider for the
// selected contacts; step two shows, contact by contact, what the provider found next to the value the contact
// has now. Empty fields are ticked to fill; a value that would replace one the team entered starts unticked.
// Only ticked fields are applied, and the server skips any field that changed since the preview.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import QuickView from './QuickView.vue';
import Icon from './Icon.vue';
import { api, ApiError, type EnrichmentField, type EnrichmentRun, type EnrichmentSources } from './api';
import { enrichmentLabels } from './labels';
import { toast } from './toasts';

const props = defineProps<{ tenant: string; people: { id: string; name: string }[] }>();
const emit = defineEmits<{ close: []; applied: [message: string]; navigate: [url: string] }>();

const base = `/api/tenants/${props.tenant}/enrichment`;
const catalog = ref<EnrichmentSources>();
const provider = ref('data_hub');
const run = ref<EnrichmentRun>();
const picked = ref(new Set<string>());
const problem = ref('');
const busy = ref(false);
const controller = new AbortController();

const key = (person: string, field: string) => person + '|' + field;
const usable = (source: EnrichmentSources['sources'][number]) => source.enabled;
const chosen = computed(() => catalog.value?.sources.find((item) => item.provider === provider.value));
const proposals = computed(() => run.value?.contacts.flatMap((contact) => contact.fields.map((field) => ({ contact, field }))) ?? []);
const fills = computed(() => proposals.value.filter(({ field }) => field.current === null));
const unmatched = computed(() => run.value ? run.value.people - run.value.matched : 0);
const sample = computed(() => run.value?.mode === 'sandbox');

function modeNote(source: EnrichmentSources['sources'][number]) {
  if (source.kind === 'native') return 'Included with your plan. Looks people up in the platform directory, never in another workspace.';
  if (!source.enabled) return catalog.value?.canConfigure ? 'Not turned on. Set it up in Settings, Integrations.' : 'Not turned on. An admin can set it up in Settings.';
  return source.mode === 'live' ? `Live, with your workspace’s key ending ${source.keyHint ?? '••••'}.` : 'Sandbox: returns sample data so you can try the flow. No request leaves the platform.';
}

async function load() {
  try {
    catalog.value = await api<EnrichmentSources>(`${base}/sources`, 'GET', {}, controller.signal);
  } catch (reason) {
    if (!controller.signal.aborted) problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

async function find() {
  if (busy.value) return;
  busy.value = true; problem.value = '';
  try {
    run.value = await api<EnrichmentRun>(`${base}/runs`, 'POST', { provider: provider.value, personIds: props.people.map((person) => person.id) });
    picked.value = new Set(fills.value.map(({ contact, field }) => key(contact.id, field.field)));
  } catch (reason) {
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  } finally { busy.value = false; }
}

function toggle(person: string, field: string) {
  const next = new Set(picked.value);
  const id = key(person, field);
  if (next.has(id)) next.delete(id); else next.add(id);
  picked.value = next;
}
function pickAll(only: 'fills' | 'all' | 'none') {
  const rows = only === 'none' ? [] : only === 'fills' ? fills.value : proposals.value;
  picked.value = new Set(rows.map(({ contact, field }) => key(contact.id, field.field)));
}

async function applyPicked() {
  if (busy.value || !run.value) return;
  busy.value = true;
  try {
    const accept = [...picked.value].map((item) => { const [personId, field] = item.split('|'); return { personId, field }; });
    const result = await api<{ applied: number; kept: number; stale: number; people: number }>(`${base}/runs/${run.value.id}/apply`, 'POST', { accept });
    emit('applied', `Updated ${result.applied} ${result.applied === 1 ? 'field' : 'fields'} on ${result.people} ${result.people === 1 ? 'contact' : 'contacts'} from ${run.value.label}.`
      + (result.stale ? ` ${result.stale} skipped because the contact changed after the preview.` : ''));
  } catch (reason) {
    toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.');
  } finally { busy.value = false; }
}

const show = (field: EnrichmentField, value: string | null) => value === null ? 'Empty' : value;
const page = (slug: string) => `/workspaces/${props.tenant}/contacts/${slug}`;

onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <QuickView :title="run ? `Review ${run.label} results` : 'Enrich contacts'" :problem="problem" wide @close="emit('close')">
    <template #eyebrow>{{ people.length }} {{ people.length === 1 ? 'contact' : 'contacts' }} selected</template>

    <div v-if="!run && catalog" class="side-form">
      <fieldset class="source-list">
        <legend>Data provider</legend>
        <label v-for="source in catalog.sources" :key="source.provider" class="source-option" :class="{ unavailable: !usable(source) }">
          <input v-model="provider" class="sr-only" type="radio" name="provider" :value="source.provider" :disabled="!usable(source)">
          <span class="source-check" aria-hidden="true"><Icon name="check" /></span>
          <span class="source-text">
            <span class="source-name">{{ source.label }}
              <span class="queue-tag">{{ source.kind === 'native' ? 'Built in' : source.mode === 'live' ? 'Live' : source.enabled ? 'Sandbox' : 'Off' }}</span></span>
            <span class="hint">{{ source.description }} {{ modeNote(source) }}</span>
          </span>
        </label>
      </fieldset>
      <p class="hint">{{ chosen?.kind === 'external' && chosen.mode === 'live'
        ? 'Sent to the provider: each contact’s name, email and company. Phone numbers and notes never leave the platform.'
        : 'Nothing changes until you review the results and apply the fields you choose.' }}</p>
    </div>
    <div v-else-if="!run && !problem" class="skeleton side-pad" role="status"><span class="sr-only">Loading providers…</span><i></i><i></i></div>

    <div v-if="run" class="enrich-review">
      <p class="hint enrich-summary">
        {{ run.matched }} of {{ run.people }} matched{{ unmatched ? `, ${unmatched} with nothing new` : '' }}.
        <template v-if="proposals.length">{{ fills.length }} empty {{ fills.length === 1 ? 'field' : 'fields' }} to fill, {{ proposals.length - fills.length }} that differ from what you have.</template>
      </p>
      <p v-if="sample" class="notice">Sandbox results are sample data for trying the flow. Applied values are marked as sample data in each contact’s history.</p>
      <div v-if="proposals.length" class="filters enrich-picks" role="group" aria-label="Select fields">
        <button type="button" class="filter" @click="pickAll('fills')">Empty fields only</button>
        <button type="button" class="filter" @click="pickAll('all')">Everything</button>
        <button type="button" class="filter" @click="pickAll('none')">None</button>
      </div>
      <section v-for="contact in run.contacts" :key="contact.id" class="enrich-contact" :aria-label="contact.name">
        <h3><a :href="page(contact.slug)" @click.prevent="emit('navigate', page(contact.slug))">{{ contact.name }}</a></h3>
        <ul>
          <li v-for="field in contact.fields" :key="field.field">
            <label class="enrich-row">
              <input type="checkbox" :checked="picked.has(key(contact.id, field.field))" @change="toggle(contact.id, field.field)">
              <span class="enrich-field">{{ enrichmentLabels[field.field] }}
                <span class="status" :class="field.current === null ? 'lead-qualified' : 'lead-contacted'">{{ field.current === null ? 'Fill' : 'Replace' }}</span></span>
              <span class="enrich-values">
                <span v-if="field.current !== null" class="enrich-old">{{ show(field.field, field.current) }}</span>
                <span class="enrich-new">{{ field.proposed }}</span>
              </span>
              <span class="enrich-confidence" :title="'Match confidence'">{{ Math.round(field.confidence * 100) }}%</span>
            </label>
          </li>
        </ul>
      </section>
      <p v-if="!proposals.length" class="empty">{{ run.label }} found nothing new for these contacts.</p>
    </div>

    <template #footer>
      <template v-if="!run">
        <button class="ghost" type="button" @click="emit('close')">Cancel</button>
        <button class="primary" type="button" :disabled="busy || !chosen || !usable(chosen)" @click="find">{{ busy ? 'Looking up…' : 'Find matches' }}</button>
      </template>
      <template v-else>
        <button class="primary" type="button" :disabled="busy || !picked.size" @click="applyPicked">Apply {{ picked.size }} {{ picked.size === 1 ? 'change' : 'changes' }}</button>
        <button class="ghost" type="button" :disabled="busy" @click="run = undefined">Back</button>
      </template>
    </template>
  </QuickView>
</template>
