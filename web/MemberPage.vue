<script setup lang="ts">
// A member's profile at /workspaces/:workspace/members/:slug, for admins (who manage the roster). Its
// role and access change through quick edit (the same form as the pencil on the Members page).
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError, type MemberProfile } from './api';
import { band, campaignLabels, clock, roleLabel } from './labels';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; edit: [target: { kind: 'member'; slug: string }]; title: [name: string] }>();

const data = ref<MemberProfile>();
const problem = ref('');
const missing = ref(false);
let controller = new AbortController();
const page = (section: string, slug = '') => `/workspaces/${props.tenant}/${section}${slug ? '/' + slug : ''}`;

async function load() {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<MemberProfile>(`/api/tenants/${props.tenant}/members/${props.slug}`, 'GET', {}, controller.signal);
    emit('title', data.value.member.subject);
    problem.value = ''; missing.value = false;
  } catch (reason) {
    if (controller.signal.aborted) return;
    missing.value = reason instanceof ApiError && [403, 404].includes(reason.status);
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

onMounted(load);
watch(() => props.slug, load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="page-head">
    <div>
      <p class="back"><a :href="page('members')" @click.prevent="emit('navigate', page('members'))">← All members</a></p>
      <h1>{{ data?.member.subject ?? 'Member' }}</h1>
      <p v-if="data" class="subtitle">{{ roleLabel(data.member.role) }}{{ data.member.you ? ' · You' : '' }}{{ data.reportsTo ? ' · reports to ' + data.reportsTo.name : '' }}</p>
    </div>
    <div v-if="data" class="actions">
      <button v-if="data.member.active" class="ghost" type="button" @click="emit('edit', { kind: 'member', slug: data.member.slug })"><Icon name="edit" />Edit access</button>
      <span class="status" :class="data.member.active ? 'is-closed' : 'is-open'">{{ data.member.active ? 'Active' : 'No access' }}</span>
    </div>
  </div>

  <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page('members')" back-label="Back to members" @retry="load" @navigate="(url) => emit('navigate', url)" />

  <template v-if="data">
    <dl class="facts">
      <div><dt>Role</dt><dd>{{ roleLabel(data.member.role) }}</dd></div>
      <div><dt>Reports to</dt><dd>
        <a v-if="data.reportsTo?.slug" class="row-link" :href="page('members', data.reportsTo.slug)" @click.prevent="emit('navigate', page('members', data.reportsTo!.slug!))">{{ data.reportsTo.name }}</a>
        <template v-else>{{ data.reportsTo?.name ?? '–' }}</template></dd></div>
      <div><dt>Teams</dt><dd>{{ data.teams.join(', ') || 'None' }}</dd></div>
      <div><dt>Assigned conversations</dt><dd>{{ data.work.assigned }} <span class="muted">· {{ data.work.open }} open · {{ data.work.pending }} pending</span></dd></div>
      <div><dt>Avg handle</dt><dd class="mono">{{ clock(data.work.handleSeconds) }}</dd></div>
      <div><dt>Quality</dt><dd><span v-if="data.quality.score !== null" class="status" :class="band(data.quality.score)">{{ data.quality.score }}%</span><span v-else class="muted">Not scored</span> <span class="muted">{{ data.quality.evaluations }} scorecards</span></dd></div>
    </dl>

    <template v-if="data.reports.length">
      <div class="block-head section-gap"><h2>Direct reports</h2><span>{{ data.reports.length }}</span></div>
      <div class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
        <tbody><tr v-for="item in data.reports" :key="item.slug" :class="{ inactive: !item.active }">
          <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ item.name.slice(0, 1).toUpperCase() }}</span><strong>{{ item.name }}</strong></span></td>
          <td>{{ roleLabel(item.role) }}</td>
          <td class="view-col"><a class="view-button" :href="page('members', item.slug)" :aria-label="'Open member ' + item.name" data-tip="Open profile" @click.prevent="emit('navigate', page('members', item.slug))"><Icon name="view" /></a></td>
        </tr></tbody>
      </table></div>
    </template>

    <template v-if="data.campaigns.length">
      <div class="block-head section-gap"><h2>Campaigns</h2><span>manages or works {{ data.campaigns.length }}</span></div>
      <div class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Campaign</th><th scope="col" class="hide-sm">Part</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
        <tbody><tr v-for="item in data.campaigns" :key="item.slug">
          <td><span class="direction" :class="item.direction"><Icon :name="item.direction" />{{ item.name }}</span></td>
          <td class="hide-sm muted">{{ item.manages ? 'Manager' : 'Agent' }}</td>
          <td><span class="status" :class="'camp-' + item.status">{{ campaignLabels[item.status] }}</span></td>
          <td class="view-col"><a class="view-button" :href="page('campaigns', item.slug)" :aria-label="'Open campaign ' + item.name" data-tip="Open campaign" @click.prevent="emit('navigate', page('campaigns', item.slug))"><Icon name="view" /></a></td>
        </tr></tbody>
      </table></div>
    </template>

    <template v-if="data.aiAgents.length">
      <div class="block-head section-gap"><h2>AI agents owned</h2><span>{{ data.aiAgents.length }}</span></div>
      <ul class="rows bleed">
        <li v-for="bot in data.aiAgents" :key="bot.name"><span class="row-main"><span class="kind kind-ai" aria-hidden="true"><Icon name="ai" /></span><strong>{{ bot.name }}</strong><span class="muted">{{ bot.purpose }}</span></span></li>
      </ul>
    </template>
  </template>
</template>
