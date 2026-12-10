<script setup lang="ts">
// One unit's page (docs/29, approved Figma H05–H07), laid out like every record page: what it is, its head, where it
// reports and who changed it on the left; its branch (the units under it) or its members in the middle; the people
// numbers and history on the right. Opened at /organisation/<slug>.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ProfileState from './ProfileState.vue';
import OrgForms, { type OrgFormRequest } from './OrgForms.vue';
import { api, ApiError } from './api';
import { ago, roleLabel, stamp } from './labels';
import { dayLabel } from './attendance-format';
import { channel, listen } from './realtime';
import { headcount, initials, type OrgLevel, type OrgOptions, type OrgPerson, type OrgUnit } from './org';

type Profile = {
  canManage: boolean; today: string; confirmed: boolean;
  unit: OrgUnit & { parent: { id: string; slug: string; name: string; level: string } | null; site: { slug: string; name: string } | null };
  children: OrgUnit[];
  members: (OrgPerson & { isHead: boolean })[];
  stats: { placed: number; expected: number; headsSet: number; units: number; vacant: number };
  ownership: { createdAt: string; createdBy: string | null; updatedAt: string; updatedBy: string | null };
  events: { summary: string; at: string; by: string | null }[];
  levels: OrgLevel[]; units: OrgOptions['units']; people: OrgPerson[];
};

const props = defineProps<{ tenant: string; slug: string; url: (part: string, slug?: string) => string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string]; drawer: [open: boolean] }>();
const data = ref<Profile | null>(null);
const problem = ref('');
const missing = ref(false);
const form = ref<OrgFormRequest>();
let token = 0;

async function load() {
  const mine = ++token;
  problem.value = '';
  missing.value = false;
  try {
    const next = await api<Profile>(`/api/tenants/${props.tenant}/org/units/${encodeURIComponent(props.slug)}`);
    if (mine !== token) return;
    data.value = next;
    emit('title', next.unit.name);
  } catch (error) {
    if (mine !== token) return;
    missing.value = error instanceof ApiError && (error.status === 404 || error.status === 403);
    problem.value = error instanceof ApiError ? error.message : 'Connection interrupted. Try again.';
  }
}
watch(() => props.slug, () => { data.value = null; void load(); }, { immediate: true });
const stop = listen(channel.all(), 'org', () => { if (!form.value) void load(); });
onBeforeUnmount(stop);
watch(() => !!form.value, (open) => emit('drawer', open));

const back = computed(() => props.url('organisation'));
const options = computed<OrgOptions | null>(() => data.value ? { levels: data.value.levels, people: data.value.people, today: data.value.today, units: data.value.units } : null);
const unitUrl = (slug: string) => props.url('organisation', slug);
const personUrl = (person: OrgPerson) => person.slug ? props.url('directory', person.slug) : '';
// A unit at the bottom level that doesn't nest holds people, not units.
const holdsUnits = computed(() => {
  const unit = data.value?.unit; const levels = data.value?.levels ?? [];
  const level = levels.find((item) => item.id === unit?.levelId);
  return !!unit && !unit.defaultHome && !!level && (level.position < levels.length - 1 || level.nests);
});
const line = computed(() => {
  const unit = data.value?.unit;
  if (!unit) return '';
  return [unit.level, unit.parent ? `under ${unit.parent.name}` : 'top of the chart', unit.site ? `${unit.site.name} branch` : ''].filter(Boolean).join(' · ');
});
function saved(result: { slug?: string }) {
  const was = form.value;
  form.value = undefined;
  // Removing this unit leaves nothing to show: back to the chart.
  if (was?.kind === 'unit' && was.unit?.id === data.value?.unit.id && !result.slug) { emit('navigate', back.value); return; }
  if (result.slug && was?.kind === 'unit' && !was.unit) { emit('navigate', unitUrl(result.slug)); return; }
  void load();
}
</script>

<template>
  <div class="contact-profile org-profile">
    <header class="record-head">
      <div class="record-title">
        <p class="back"><a :href="back" @click.prevent="emit('navigate', back)">← Organisation</a></p>
        <div class="record-name">
          <span class="record-avatar org-unit-avatar mono" aria-hidden="true">{{ data ? (data.unit.code ?? initials(data.unit.name)) : '' }}</span>
          <div>
            <h1 class="record-heading">{{ data?.unit.name ?? 'Unit' }}</h1>
            <p v-if="data" class="subtitle">{{ line }}</p>
            <p v-if="data" class="subtitle">
              <span class="status" :class="data.unit.head ? 'is-closed' : 'is-pending'">{{ data.unit.head ? 'Head set' : 'Vacant' }}</span>
              {{ data.unit.head ? data.unit.head.name : data.unit.standIn ? `${data.unit.standIn.name ?? data.unit.standIn.unit} stands in` : 'No head above' }}
            </p>
          </div>
        </div>
      </div>
      <div class="record-compose"></div>
      <div v-if="data?.canManage" class="record-tools">
        <button class="primary small" type="button" @click="form = { kind: 'unit', unit: data.unit }"><Icon name="edit" />Edit unit</button>
      </div>
    </header>

    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="back" back-label="Back to the organisation" @retry="load" @navigate="(url) => emit('navigate', url)" />

    <div v-if="data" class="record" role="region" aria-label="Unit" tabindex="0">
      <section class="record-about" aria-labelledby="unit-about" tabindex="0">
        <h2 id="unit-about" class="record-label">About</h2>
        <p v-if="data.unit.about" class="org-about">{{ data.unit.about }}</p>
        <dl class="record-props">
          <div class="prop"><dt>Level</dt><dd>{{ data.unit.level }}<template v-if="data.unit.executive"> · Executive</template><template v-if="data.unit.defaultHome"> · Default home</template></dd></div>
          <div class="prop"><dt>Code</dt><dd class="mono">{{ data.unit.code ?? '—' }}</dd></div>
          <div class="prop"><dt>Reports to</dt><dd>
            <a v-if="data.unit.parent" :href="unitUrl(data.unit.parent.slug)" @click.prevent="emit('navigate', unitUrl(data.unit.parent!.slug))">{{ data.unit.parent.name }}</a>
            <span v-else class="muted">Nobody: the top of the chart</span>
          </dd></div>
        </dl>
        <h2 class="record-label approval-gap">Head</h2>
        <dl class="record-props">
          <div class="prop"><dt>Head</dt><dd>{{ data.unit.head?.name ?? 'Vacant' }}</dd></div>
          <div v-if="data.unit.head?.since" class="prop"><dt>Since</dt><dd>{{ dayLabel(data.unit.head.since, true) }}</dd></div>
          <div v-if="!data.unit.head" class="prop"><dt>Stands in</dt><dd>{{ data.unit.standIn ? `${data.unit.standIn.name ?? 'Vacant'} (${data.unit.standIn.unit})` : 'Nobody' }}</dd></div>
        </dl>
        <h2 class="record-label approval-gap">Ownership</h2>
        <dl class="record-props">
          <div class="prop"><dt>Managed by</dt><dd>HR and admins</dd></div>
          <div class="prop"><dt>Created</dt><dd>{{ stamp(data.ownership.createdAt) }}<template v-if="data.ownership.createdBy"> · {{ data.ownership.createdBy }}</template></dd></div>
          <div class="prop"><dt>Last changed</dt><dd>{{ stamp(data.ownership.updatedAt) }}<template v-if="data.ownership.updatedBy"> · {{ data.ownership.updatedBy }}</template></dd></div>
        </dl>
      </section>

      <section class="record-feed" aria-label="Branch and members">
        <template v-if="data.children.length || holdsUnits">
          <h2 class="record-label">The branch</h2>
          <ul v-if="data.children.length" class="org-rows">
            <li v-for="child in data.children" :key="child.id">
              <a class="org-row-name" :href="unitUrl(child.slug)" @click.prevent="emit('navigate', unitUrl(child.slug))">{{ child.name }}</a>
              <span v-if="child.code" class="org-chip mono">{{ child.code }}</span>
              <span class="meta">{{ child.level }} · {{ child.head ? child.head.name : 'Vacant' }}</span>
              <span class="org-row-count mono">{{ headcount(child) }} people</span>
            </li>
          </ul>
          <p v-else class="hint">No units under {{ data.unit.name }} yet.</p>
          <button v-if="data.canManage && holdsUnits" class="ghost small org-row-add" type="button" @click="form = { kind: 'unit', parentId: data.unit.id }"><Icon name="plus" />Add a unit under {{ data.unit.name }}</button>
        </template>

        <h2 class="record-label" :class="{ 'approval-gap': data.children.length || holdsUnits }">{{ data.unit.defaultHome ? 'Not placed yet' : 'Members' }} <span class="hint mono">{{ data.members.length }}</span></h2>
        <ul v-if="data.members.length" class="schedule-people">
          <li v-for="person in data.members" :key="person.id">
            <a v-if="person.slug" :href="personUrl(person)" @click.prevent="emit('navigate', personUrl(person))">{{ person.name }}</a><span v-else>{{ person.name }}</span>
            <span class="meta">{{ roleLabel(person.role) }}<template v-if="person.since"> · since {{ dayLabel(person.since, true) }}</template></span>
            <span v-if="person.isHead" class="org-chip is-soft">Head</span>
          </li>
        </ul>
        <p v-else class="hint">{{ data.unit.defaultHome ? 'Everyone is placed in a unit.' : 'Nobody has this as their home unit. People in the units below count toward the branch.' }}</p>
        <button v-if="data.canManage && !data.unit.defaultHome" class="ghost small org-row-add" type="button" @click="form = { kind: 'place', unitId: data.unit.id }"><Icon name="plus" />Move or add a member to {{ data.unit.name }}</button>
        <p class="hint org-note">Campaign teams are separate: placing someone here doesn't change which campaigns they work.</p>
      </section>

      <aside class="record-related" aria-label="People and history">
        <section aria-labelledby="unit-people">
          <h2 id="unit-people" class="record-label">People</h2>
          <dl class="record-props">
            <div class="prop"><dt>Placed</dt><dd class="mono">{{ data.stats.placed }}</dd></div>
            <div class="prop"><dt>Expected</dt><dd class="mono">{{ data.stats.expected }}</dd></div>
            <div class="prop"><dt>Heads set</dt><dd class="mono">{{ data.stats.headsSet }} of {{ data.stats.units }}</dd></div>
            <div class="prop"><dt>Vacant posts</dt><dd class="mono">{{ data.stats.vacant }}</dd></div>
          </dl>
        </section>
        <section aria-labelledby="unit-updates">
          <h2 id="unit-updates" class="record-label">Updates</h2>
          <ul v-if="data.events.length" class="approval-feed">
            <li v-for="(update, index) in data.events" :key="index"><span>{{ update.summary }}</span>
              <span class="meta">{{ update.by ?? 'System' }} · <time :datetime="update.at" :title="stamp(update.at)">{{ ago(update.at) }}</time></span></li>
          </ul>
          <p v-else class="hint">No changes recorded yet.</p>
        </section>
      </aside>
    </div>

    <OrgForms v-if="form && options && data" :tenant="tenant" :request="form" :options="options" :confirmed="data.confirmed" @close="form = undefined" @saved="saved" />
  </div>
</template>
