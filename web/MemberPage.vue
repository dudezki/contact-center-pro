<script setup lang="ts">
// A member's profile at /workspaces/:workspace/members/:slug, for admins (who manage the roster); "My profile" opens
// it too. Built on the agent profile spec (assets/ui specs/user profile specs.tiff): a page title with a one-line
// summary and actions; a profile card (photo, quality score ring, name and title, Registered / Last active / Last
// edited, action buttons, then label and value rows with icons); and an activity card with tabs, filter chips with
// counts, a timeframe and a timeline of cards. Lume colours and real data only. Access changes through quick edit.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import ProfileState from './ProfileState.vue';
import UiSelect from './UiSelect.vue';
import { api, ApiError, type MemberProfile } from './api';
import { initials, tone } from './chat';
import { ago, band, campaignLabels, clock, roleLabel, stamp } from './labels';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string]; edit: [target: { kind: 'member'; slug: string }]; title: [name: string] }>();

type Item = MemberProfile['activity'][number];
type Kind = Item['kind'];
const data = ref<MemberProfile>();
const problem = ref('');
const missing = ref(false);
const tab = ref<'activity' | 'campaigns' | 'teams' | 'reports' | 'ai'>('activity');
const filter = ref<'all' | Kind>('all');
const timeframe = ref('all');
const copied = ref(false);
let controller = new AbortController();
const page = (section: string, slug = '') => `/workspaces/${props.tenant}/${section}${slug ? '/' + slug : ''}`;

async function load() {
  controller.abort(); controller = new AbortController();
  try {
    data.value = await api<MemberProfile>(`/api/tenants/${props.tenant}/members/${props.slug}`, 'GET', {}, controller.signal);
    emit('title', name.value);
    problem.value = ''; missing.value = false;
  } catch (reason) {
    if (controller.signal.aborted) return;
    missing.value = reason instanceof ApiError && [403, 404].includes(reason.status);
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}
onMounted(load);
watch(() => props.slug, () => { tab.value = 'activity'; filter.value = 'all'; void load(); });
onBeforeUnmount(() => controller.abort());

const name = computed(() => data.value?.person.name ?? data.value?.member.subject ?? 'Member');
const score = computed(() => data.value?.quality.score ?? null);
const ring = computed(() => `${((score.value ?? 0) / 100) * 113.1} 113.1`);
const heading = computed(() => data.value?.member.role === 'agent' ? 'Agent profile' : 'Member profile');
// The line under the page title, like the spec's "Responded 2 discussion in 1 Property".
const summary = computed(() => {
  const counts = data.value?.activityCounts;
  if (!counts) return '';
  const parts = [counts.call && `Handled ${counts.call} ${counts.call === 1 ? 'call' : 'calls'}`, counts.conversation && `${counts.conversation} ${counts.conversation === 1 ? 'conversation' : 'conversations'}`,
    counts.scorecard && `${counts.scorecard} ${counts.scorecard === 1 ? 'scorecard' : 'scorecards'}`, counts.run && `${counts.run} AI ${counts.run === 1 ? 'run' : 'runs'}`].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No activity yet';
});
const day = (value: string | null) => value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–';

const kinds: { key: Kind; label: string; icon: string }[] = [
  { key: 'call', label: 'Calls', icon: 'calls' }, { key: 'conversation', label: 'Conversations', icon: 'conversations' },
  { key: 'scorecard', label: 'Scorecards', icon: 'quality' }, { key: 'change', label: 'Changes', icon: 'edit' }, { key: 'run', label: 'AI runs', icon: 'ai' },
];
const chips = computed(() => kinds.filter((kind) => (data.value?.activityCounts[kind.key] ?? 0) > 0));
const iconOf = (kind: Kind) => kinds.find((item) => item.key === kind)!.icon;
const tabs = computed(() => data.value ? [
  { key: 'activity' as const, label: 'Activity', count: null },
  { key: 'campaigns' as const, label: 'Campaigns', count: data.value.campaigns.length },
  { key: 'teams' as const, label: 'Teams', count: data.value.teams.length },
  ...(data.value.reports.length ? [{ key: 'reports' as const, label: 'Direct reports', count: data.value.reports.length }] : []),
  ...(data.value.aiAgents.length ? [{ key: 'ai' as const, label: 'AI agents', count: data.value.aiAgents.length }] : []),
] : []);
const timeframes = [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: '365', label: 'Last year' }, { value: 'all', label: 'All time' }];
const shown = computed(() => {
  const since = timeframe.value === 'all' ? 0 : Date.now() - Number(timeframe.value) * 86_400_000;
  return (data.value?.activity ?? []).filter((item) => (filter.value === 'all' || item.kind === filter.value) && Date.parse(item.at) >= since);
});

const fieldLabels: Record<string, string> = { full_name: 'Name', title: 'Title', department: 'Department', location: 'Location', start_date: 'Start date',
  employment: 'Employment', status: 'Status', signed: 'Agreement', onboarding: 'Onboarding', email: 'Email', phone: 'Phone' };
const humanize = (value: string | null) => { const text = (value ?? '').replace(/[._]+/g, ' ').trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
function headline(item: Item) {
  switch (item.kind) {
    case 'call': return `${item.title === 'inbound' ? 'Inbound' : 'Outbound'} call`;
    case 'conversation': return item.title || 'Conversation';
    case 'scorecard': return item.title === 'given' ? `Scored ${item.by ?? 'a member'}` : 'Scorecard received';
    case 'change': return `${fieldLabels[item.title ?? ''] ?? humanize(item.title)} changed`;
    case 'run': return humanize(item.title);
  }
}
// A status word shown as a badge, as in the spec's "status changed to Done".
function badge(item: Item): [string, string] | null {
  if (item.kind === 'scorecard' && item.score !== null) return [`${item.score}%`, band(item.score)];
  if (item.kind === 'call' && item.detail) return [humanize(item.detail), item.detail === 'ended' ? 'is-closed' : item.detail === 'missed' || item.detail === 'abandoned' ? 'is-open' : 'is-pending'];
  if (item.kind === 'conversation' && item.detail) return [humanize(item.detail), item.detail === 'closed' ? 'is-closed' : item.detail === 'open' ? 'is-open' : 'is-pending'];
  if (item.kind === 'run' && item.detail) return [humanize(item.detail), item.detail === 'success' ? 'is-closed' : item.detail === 'error' ? 'is-open' : 'is-pending'];
  if (item.kind === 'change') return [item.body || '–', 'is-pending'];
  return null;
}
function line(item: Item) {
  const time = item.seconds != null && item.seconds > 0 ? clock(item.seconds) : '';
  switch (item.kind) {
    case 'call': return [item.body, time && 'talk ' + time].filter(Boolean).join(' · ');
    case 'conversation': return [humanize(item.body), time && 'handled in ' + time].filter(Boolean).join(' · ');
    case 'scorecard': return item.body ?? '';
    case 'change': return item.detail ? `Was ${item.detail}` : '';
    case 'run': return [humanize(item.body), time].filter(Boolean).join(' · ');
  }
}
async function share() {
  try { await navigator.clipboard.writeText(location.href); copied.value = true; setTimeout(() => (copied.value = false), 1600); } catch { /* clipboard blocked */ }
}
</script>

<template>
  <div class="mp">
    <div class="mp-head">
      <div>
        <p class="back"><a :href="page('members')" @click.prevent="emit('navigate', page('members'))">← All members</a></p>
        <h1>{{ heading }}</h1>
        <p v-if="data" class="subtitle">{{ summary }}</p>
      </div>
      <div v-if="data" class="mp-head-actions">
        <button class="mp-share" type="button" @click="share"><Icon name="share" />{{ copied ? 'Link copied' : 'Share profile' }}</button>
        <div v-if="data.reports.length" class="mp-stack" :aria-label="data.reports.length + ' direct reports'">
          <span v-for="item in data.reports.slice(0, 4)" :key="item.slug" class="avatar" :class="'tone-' + tone(item.name)" :title="item.name" aria-hidden="true">{{ initials(item.name) }}</span>
          <span v-if="data.reports.length > 4" class="avatar mp-stack-more" aria-hidden="true">+{{ data.reports.length - 4 }}</span>
        </div>
      </div>
    </div>

    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="page('members')" back-label="Back to members" @retry="load" @navigate="(url) => emit('navigate', url)" />

    <div v-if="data" class="mp-grid">
      <!-- Profile card -->
      <section class="mp-card mp-profile" aria-labelledby="mp-name">
        <div class="mp-top">
          <div class="mp-photo">
            <img v-if="data.person.avatarUrl" class="mp-avatar" :src="data.person.avatarUrl" alt="">
            <span v-else class="mp-avatar" :class="'tone-' + tone(name)" aria-hidden="true">{{ initials(name) }}</span>
          </div>
          <div class="mp-ident">
            <div class="mp-name-row">
              <span class="mp-ring" :class="band(score) || 'is-pending'" :title="score === null ? 'No scorecards yet' : `Quality score ${score}% from ${data.quality.evaluations} scorecards`">
                <svg viewBox="0 0 44 44" aria-hidden="true"><circle class="mp-ring-track" cx="22" cy="22" r="18" /><circle class="mp-ring-value" cx="22" cy="22" r="18" :stroke-dasharray="ring" /></svg>
                <span aria-hidden="true">{{ score ?? '–' }}</span><span class="sr-only">{{ score === null ? 'No quality score yet' : `Quality score ${score} percent` }}</span>
              </span>
              <div class="mp-name">
                <h2 id="mp-name">{{ name }}</h2>
                <p>{{ data.person.title ?? roleLabel(data.member.role) }}<template v-if="data.person.department"><span class="mp-dot" aria-hidden="true">•</span><span class="mp-link">{{ data.person.department }}</span></template></p>
              </div>
              <div class="mp-tools">
                <button v-if="data.member.active" class="mp-icon" type="button" aria-label="Edit access" title="Edit access" @click="emit('edit', { kind: 'member', slug: data.member.slug })"><Icon name="edit" /></button>
                <button class="mp-icon" type="button" :aria-label="copied ? 'Link copied' : 'Copy link to this profile'" :title="copied ? 'Link copied' : 'Copy link'" @click="share"><Icon name="share" /></button>
              </div>
            </div>
            <dl class="mp-dates">
              <div><dt>Registered</dt><dd>{{ day(data.person.registeredAt) }}</dd></div>
              <div><dt>Last activity</dt><dd :title="data.lastActiveAt ? stamp(data.lastActiveAt) + ' (newest item in their activity)' : 'Nothing recorded yet'">{{ data.lastActiveAt ? ago(data.lastActiveAt) : 'None yet' }}</dd></div>
              <div><dt>Last edited</dt><dd :title="stamp(data.person.editedAt)">{{ data.person.editedAt ? ago(data.person.editedAt) : '–' }}</dd></div>
            </dl>
            <div class="mp-buttons">
              <a v-if="!data.member.you && data.member.active" class="mp-button" :href="page('messages', data.member.slug)" @click.prevent="emit('navigate', page('messages', data.member.slug))"><Icon name="messages" />Message</a>
              <a v-if="data.person.email" class="mp-button" :href="'mailto:' + data.person.email"><Icon name="mail" />Send email</a>
              <button v-if="data.member.active" class="mp-button" type="button" @click="emit('edit', { kind: 'member', slug: data.member.slug })"><Icon name="lock" />Edit access</button>
            </div>
          </div>
        </div>

        <dl class="mp-fields">
          <div><dt><Icon name="members" />Role</dt><dd>{{ roleLabel(data.member.role) }} <span class="status" :class="data.member.active ? 'is-closed' : 'is-open'">{{ data.member.active ? 'Active' : 'No access' }}</span></dd></div>
          <div><dt><Icon name="lock" />Sign-in</dt><dd class="mono">{{ data.member.subject }}</dd></div>
          <div><dt><Icon name="tenants" />Location</dt><dd>{{ data.person.location ?? '–' }}</dd></div>
          <div><dt><Icon name="mail" />Email</dt><dd><a v-if="data.person.email" class="mp-link" :href="'mailto:' + data.person.email">{{ data.person.email }}</a><span v-else class="muted">Not set</span></dd></div>
          <div><dt><Icon name="calls" />Phone number</dt><dd><span v-if="data.person.phone">{{ data.person.phone }}</span><span v-else class="muted">Not set</span></dd></div>
          <div><dt><Icon name="teams" />Department</dt><dd>{{ data.person.department ?? '–' }}</dd></div>
          <div><dt><Icon name="schedule" />Start date</dt><dd>{{ data.person.startDate ? day(data.person.startDate + 'T00:00:00') : '–' }}</dd></div>
          <div><dt><Icon name="conversations" />Workload</dt><dd>{{ data.work.assigned }} assigned <span class="muted">· {{ data.work.open }} open · {{ data.work.pending }} pending · avg handle {{ clock(data.work.handleSeconds) }}</span></dd></div>
          <div><dt><Icon name="quality" />Quality</dt><dd><template v-if="score !== null">{{ score }}% <span class="muted">from {{ data.quality.evaluations }} scorecards</span></template><span v-else class="muted">Not scored yet</span></dd></div>
          <div><dt><Icon name="human" />Reports to</dt><dd>
            <span v-if="data.reportsTo" class="mp-person"><span class="avatar" :class="'tone-' + tone(data.reportsTo.name)" aria-hidden="true">{{ initials(data.reportsTo.name) }}</span>
              <a v-if="data.reportsTo.slug" :href="page('members', data.reportsTo.slug)" @click.prevent="emit('navigate', page('members', data.reportsTo!.slug!))">{{ data.reportsTo.name }}</a><template v-else>{{ data.reportsTo.name }}</template></span>
            <span v-else class="muted">No manager set</span></dd></div>
        </dl>
      </section>

      <!-- Activity card -->
      <section class="mp-card mp-activity" aria-label="Activity and connections">
        <div class="mp-tabs" role="tablist" aria-label="Profile sections">
          <button v-for="item in tabs" :key="item.key" type="button" role="tab" class="mp-tab" :aria-selected="tab === item.key" @click="tab = item.key">
            {{ item.label }}<span v-if="item.count !== null" class="mp-tab-count">{{ item.count }}</span></button>
        </div>

        <div v-if="tab === 'activity'" class="mp-panel" role="tabpanel" aria-label="Activity">
          <div class="mp-chips" role="group" aria-label="Show activity">
            <button type="button" class="mp-chip" :aria-pressed="filter === 'all'" @click="filter = 'all'">All</button>
            <button v-for="kind in chips" :key="kind.key" type="button" class="mp-chip" :aria-pressed="filter === kind.key" @click="filter = kind.key">
              <Icon :name="kind.icon" />{{ kind.label }}<span>{{ data.activityCounts[kind.key] }}</span></button>
          </div>
          <div class="mp-filter-row">
            <span class="text-filter"><span class="text-filter-label">Timeframe</span><UiSelect v-model="timeframe" variant="chip" label="Timeframe" :options="timeframes" /></span>
            <span class="hint">{{ shown.length }} {{ shown.length === 1 ? 'item' : 'items' }}</span>
          </div>
          <ol v-if="shown.length" class="mp-feed">
            <li v-for="item in shown" :key="item.kind + item.id + item.title" :class="'mp-' + item.kind">
              <span class="mp-feed-mark" aria-hidden="true"><Icon :name="iconOf(item.kind)" /></span>
              <div class="mp-feed-card">
                <div class="mp-feed-text">
                  <p class="mp-feed-title"><strong>{{ headline(item) }}</strong>
                    <template v-if="badge(item)"><span v-if="item.kind === 'change'" class="muted"> to </span> <span class="status" :class="badge(item)![1]">{{ badge(item)![0] }}</span></template>
                    <span class="mp-feed-when"><time :datetime="item.at" :title="stamp(item.at)">{{ new Date(item.at).toLocaleString(undefined, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) }}</time></span></p>
                  <p v-if="line(item)" class="mp-feed-body">{{ line(item) }}</p>
                </div>
                <span v-if="item.by" class="avatar mp-feed-by" :class="'tone-' + tone(item.by)" :title="item.by" aria-hidden="true">{{ initials(item.by) }}</span>
                <span v-if="item.by" class="sr-only">by {{ item.by }}</span>
              </div>
            </li>
          </ol>
          <p v-else class="empty">{{ data.activity.length ? 'Nothing in this timeframe.' : 'No activity yet.' }}</p>
          <p v-if="shown.length" class="hint mp-note">Showing the latest 40 of each kind.</p>
        </div>

        <div v-else-if="tab === 'campaigns'" class="mp-panel" role="tabpanel" aria-label="Campaigns">
          <ul v-if="data.campaigns.length" class="mp-list">
            <li v-for="item in data.campaigns" :key="item.slug">
              <span class="mp-feed-mark" aria-hidden="true"><Icon :name="item.direction" /></span>
              <div><a :href="page('campaigns', item.slug)" @click.prevent="emit('navigate', page('campaigns', item.slug))">{{ item.name }}</a>
                <p class="muted">{{ item.direction === 'inbound' ? 'Inbound' : 'Outbound' }} · {{ item.manages ? 'Manager' : 'Agent' }}</p></div>
              <span class="status" :class="'camp-' + item.status">{{ campaignLabels[item.status] }}</span>
            </li>
          </ul>
          <p v-else class="empty">Not on any campaign.</p>
        </div>

        <div v-else-if="tab === 'teams'" class="mp-panel" role="tabpanel" aria-label="Teams">
          <ul v-if="data.teams.length" class="mp-list">
            <li v-for="team in data.teams" :key="team"><span class="mp-feed-mark" aria-hidden="true"><Icon name="teams" /></span><div><strong>{{ team }}</strong></div></li>
          </ul>
          <p v-else class="empty">Not on a team.</p>
        </div>

        <div v-else-if="tab === 'reports'" class="mp-panel" role="tabpanel" aria-label="Direct reports">
          <ul class="mp-list">
            <li v-for="item in data.reports" :key="item.slug">
              <span class="avatar mp-list-avatar" :class="'tone-' + tone(item.name)" aria-hidden="true">{{ initials(item.name) }}</span>
              <div><a :href="page('members', item.slug)" @click.prevent="emit('navigate', page('members', item.slug))">{{ item.name }}</a><p class="muted">{{ roleLabel(item.role) }}</p></div>
              <span class="status" :class="item.active ? 'is-closed' : 'is-open'">{{ item.active ? 'Active' : 'No access' }}</span>
            </li>
          </ul>
        </div>

        <div v-else class="mp-panel" role="tabpanel" aria-label="AI agents">
          <ul class="mp-list">
            <li v-for="bot in data.aiAgents" :key="bot.name"><span class="mp-feed-mark" aria-hidden="true"><Icon name="ai" /></span><div><strong>{{ bot.name }}</strong><p class="muted">{{ bot.purpose }}</p></div></li>
          </ul>
        </div>
      </section>
    </div>
  </div>
</template>
