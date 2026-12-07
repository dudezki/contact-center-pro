<script setup lang="ts">
// Find matches (docs/10-campaign-setup.md): the companies already in this workspace's CRM that fit the campaign's
// saved ideal customer profile, which describes the customers of the client the campaign works for. Each company
// shows its fit and the contacts who could join: callable and not on the campaign yet, those whose title matches the
// profile first and ticked. Adding posts the ticked people to the campaign's contact list, which checks them again
// (do-not-call, already on it). Finding new companies outside the CRM is a separate, later step.
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import { api, ApiError, type CampaignMatches } from './api';
import { bandLabel, factorText, sizeText } from './fit';
import { toast } from './toasts';

const props = defineProps<{ tenant: string; campaign: string; campaignName: string }>();
const emit = defineEmits<{ close: []; navigate: [url: string] }>();

const data = ref<CampaignMatches>();
const problem = ref('');
const picked = ref<string[]>([]);
const busy = ref(false);
const base = () => `/api/tenants/${props.tenant}/campaigns/${props.campaign}`;
const page = (section: string, slug: string) => `/workspaces/${props.tenant}/${section}/${slug}`;

async function load() {
  problem.value = '';
  try {
    data.value = await api<CampaignMatches>(`${base()}/matches`);
    picked.value = data.value.companies.flatMap((company) => company.people.filter((person) => person.match).map((person) => person.id));
  } catch (reason) { problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'; }
}
const people = computed(() => (data.value?.companies ?? []).reduce((sum, company) => sum + company.people.length, 0));
const allIn = (company: CampaignMatches['companies'][number]) => company.people.length > 0 && company.people.every((person) => picked.value.includes(person.id));
function toggleCompany(company: CampaignMatches['companies'][number]) {
  const ids = company.people.map((person) => person.id);
  picked.value = allIn(company) ? picked.value.filter((id) => !ids.includes(id)) : [...new Set([...picked.value, ...ids])];
}
const factors = (company: CampaignMatches['companies'][number]) => company.factors.map((factor) =>
  `${factor.status === 'match' ? '✓' : factor.status === 'miss' ? '✗' : '?'} ${factorText(factor)}`).join('\n');

async function add() {
  if (busy.value || !picked.value.length) return;
  busy.value = true;
  try {
    const result = await api<{ added: number; skipped: number }>(`${base()}/contacts`, 'POST', { personIds: picked.value.slice(0, 300) });
    toast.success(`${result.added} added to ${props.campaignName}.` + (result.skipped ? ` ${result.skipped} skipped: already on it or marked do not call.` : ''));
    emit('close');
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Nothing was added.'); }
  finally { busy.value = false; }
}

watch(() => props.campaign, load, { immediate: true });
</script>

<template>
  <QuickView title="Find matches" :problem="problem" @close="emit('close')">
    <template #eyebrow>{{ campaignName }}{{ data?.client ? ` · ${data.client}’s customers` : '' }}</template>
    <div v-if="!data && !problem" class="skeleton" role="status"><span class="sr-only">Finding matches…</span><i></i><i></i></div>
    <template v-else-if="data">
      <p v-if="!data.hasProfile" class="empty">Describe who this campaign is for under Ideal customer profile, save, then find matches.</p>
      <p v-else-if="!data.companies.length" class="empty">No company in this workspace fits the profile yet. Add industry, size and location to companies, or widen the profile.</p>
      <template v-else>
        <p class="match-intro">{{ data.companies.length }} {{ data.companies.length === 1 ? 'company fits' : 'companies fit' }} the saved profile, with {{ people }} {{ people === 1 ? 'contact' : 'contacts' }} who could join. Contacts in a role the profile reaches are ticked.</p>
        <ul class="match-list">
          <li v-for="company in data.companies" :key="company.id" class="match-company">
            <div class="match-head">
              <span class="match-name"><a :href="page('companies', company.slug)" @click.prevent="emit('navigate', page('companies', company.slug))">{{ company.name }}</a>
                <span class="meta"><span v-if="company.industry">{{ company.industry }}</span><span v-if="company.companySize">{{ sizeText(company.companySize) }}</span><span v-if="company.location">{{ company.location }}</span></span></span>
              <span class="fit-pill" :class="'band-' + company.band" :data-tip="factors(company)" tabindex="0" :aria-label="`${bandLabel[company.band]}, ${company.score} of 100. ${factors(company).replace(/\n/g, '. ')}`"><b>{{ company.score }}</b>{{ bandLabel[company.band] }}</span>
            </div>
            <div v-if="company.people.length" class="match-people">
              <button type="button" class="link-button match-all" @click="toggleCompany(company)">{{ allIn(company) ? 'Clear all' : 'Pick all' }}</button>
              <label v-for="person in company.people" :key="person.id" class="pick-card match-person" :class="{ on: picked.includes(person.id) }">
                <input v-model="picked" class="pick-input" type="checkbox" :value="person.id">
                <span class="pick-box" aria-hidden="true"><Icon name="check" /></span>
                <span class="pick-body"><strong>{{ person.name }}</strong><span class="meta"><span>{{ person.title ?? 'No title' }}</span><span v-if="person.match" class="match-role">Role match</span></span></span>
              </label>
            </div>
            <p v-else class="match-none">Everyone here is already on the campaign or marked do not call.</p>
          </li>
        </ul>
      </template>
    </template>
    <template #footer>
      <button class="ghost" type="button" @click="emit('close')">Cancel</button>
      <button class="primary" type="button" :disabled="busy || !picked.length" @click="add">{{ busy ? 'Adding…' : picked.length ? `Add ${picked.length} to campaign` : 'Add to campaign' }}</button>
    </template>
  </QuickView>
</template>
