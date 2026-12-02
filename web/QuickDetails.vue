<script setup lang="ts">
// Quick view drawer contents for summarized rows: a conversation, a call, a queue, a scorecard, a prospect list or
// an agent's performance. Records that have a full profile (contacts, leads, campaigns, members) open their own
// page instead. Each kind that needs more than its row fetches it from a detail endpoint, which authorizes the
// viewer the same way as the list the row came from.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import CustomerRating from './CustomerRating.vue';
import QuickView from './QuickView.vue';
import { isLive, onFloor } from './realtime';
import { api, ApiError, type AgentDetail, type AgentPerformance, type Call, type CallDetail, type CallQueue, type ConversationDetail, type Evaluation, type ListDetail, type Scores } from './api';

export type QuickTarget =
  | { kind: 'conversation'; id: string }
  | { kind: 'call'; id: string }
  | { kind: 'queue'; id: string }
  | { kind: 'evaluation'; id: string }
  | { kind: 'list'; id: string }
  | { kind: 'agent'; id: string };

const props = defineProps<{
  tenant: string; target: QuickTarget; permissions: string[];
  // Rows the page already holds: the queue (with its calls), the scorecard, or the agent's performance row.
  queue?: { stats: CallQueue; calls: Call[] }; evaluation?: Evaluation; agent?: AgentPerformance;
}>();
const emit = defineEmits<{ close: []; navigate: [url: string]; open: [target: QuickTarget] }>();

const data = ref<ConversationDetail | CallDetail | ListDetail | AgentDetail>();
const problem = ref('');
const now = ref(Date.now());
let offset = 0;
let controller = new AbortController();
let poll: number | undefined;
let tick: number | undefined;

const base = computed(() => `/api/tenants/${props.tenant}`);
const page = (section: string, slug: string) => `/workspaces/${props.tenant}/${section}/${slug}`;
const endpoints: Partial<Record<QuickTarget['kind'], string>> = { conversation: 'conversations', call: 'calls', list: 'prospecting', agent: 'performance' };

const title = (value: string) => value ? value[0].toUpperCase() + value.slice(1).replace(/_/g, ' ') : '';
const clock = (seconds: number | null | undefined) => {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
  const value = Math.max(0, Math.round(seconds));
  const h = Math.floor(value / 3600), m = Math.floor(value % 3600 / 60), s = value % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(s).padStart(2, '0');
};
const between = (from: string | null, to: string | null) => from ? ((to ? Date.parse(to) : now.value + offset) - Date.parse(from)) / 1000 : null;
const stamp = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '–';
const clipClock = (ms: number) => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const pct = (part: number, whole: number) => whole ? Math.round(part / whole * 100) : null;
const band = (score: number | null) => score === null ? '' : score >= 85 ? 'is-closed' : score >= 70 ? 'is-pending' : 'is-open';
const criteria = ['greeting', 'accuracy', 'compliance', 'empathy', 'resolution'] as const;
const callLabels: Record<string, string> = { queued: 'Waiting', ringing: 'Ringing', active: 'Talking', hold: 'On hold', wrap_up: 'Wrap-up', ended: 'Ended', abandoned: 'Abandoned' };
const stateLabels: Record<string, string> = { available: 'Available', on_call: 'On a call', wrap_up: 'Wrap-up', break: 'Break', training: 'Training', offline: 'Offline' };
const leadLabels: Record<string, string> = { new: 'New', contacted: 'Contacted', mql: 'MQL', qualified: 'SQL', converted: 'Converted', lost: 'Lost' };
const campaignLabels: Record<string, string> = { draft: 'Draft', active: 'Running', paused: 'Paused', completed: 'Completed' };
const segmentLabels: Record<string, string> = { consumer: 'Consumer', small_business: 'Small business', enterprise: 'Enterprise' };

const conversation = computed(() => props.target.kind === 'conversation' ? data.value as ConversationDetail | undefined : undefined);
const call = computed(() => props.target.kind === 'call' ? data.value as CallDetail | undefined : undefined);
const list = computed(() => props.target.kind === 'list' ? data.value as ListDetail | undefined : undefined);
const agentDetail = computed(() => props.target.kind === 'agent' ? data.value as AgentDetail | undefined : undefined);
const live = computed(() => !!call.value && !['ended', 'abandoned'].includes(call.value.status));
const scorecard = computed<(Scores & { score: number; notes: string; reviewer: string | null; createdAt: string }) | null | undefined>(() =>
  props.target.kind === 'evaluation' ? props.evaluation : conversation.value?.evaluation);

const heading = computed(() => {
  const target = props.target;
  if (target.kind === 'queue') return props.queue?.stats.name ?? 'Queue';
  if (target.kind === 'evaluation') return props.evaluation?.subject ?? 'Scorecard';
  if (target.kind === 'agent') return props.agent?.subject ?? agentDetail.value?.name ?? 'Agent';
  if (target.kind === 'conversation') return conversation.value?.subject ?? 'Conversation';
  if (target.kind === 'call') return call.value ? `${title(call.value.direction)} call` : 'Call';
  return list.value?.name ?? 'Prospect list';
});

async function load() {
  const part = endpoints[props.target.kind];
  if (!part) return;
  try {
    const result = await api<typeof data.value>(`${base.value}/${part}/${props.target.id}`, 'GET', {}, controller.signal);
    if ((result as CallDetail).serverTime) offset = Date.parse((result as CallDetail).serverTime) - Date.now();
    data.value = result; problem.value = '';
  } catch (reason) {
    if (controller.signal.aborted) return;
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
    if (reason instanceof ApiError) window.clearInterval(poll);
  }
}

function start() {
  controller.abort(); controller = new AbortController();
  window.clearInterval(poll);
  data.value = undefined; problem.value = '';
  void load();
  // A live call keeps changing, so its drawer refreshes like the Call dashboard does: on each live floor update that
  // changes this call, or every 5 seconds without live updates.
  if (props.target.kind === 'call') poll = window.setInterval(() => { if (!document.hidden && !isLive() && (live.value || !data.value)) void load(); }, 5000);
}

// The live floor says when the call changed status or someone barged in, or left it (it ended).
const stopFloor = onFloor((floor) => {
  if (props.target.kind !== 'call' || !call.value || !live.value) return;
  const row = floor.calls.find((item) => item.id === props.target.id);
  if (!row || row.status !== call.value.status || row.bargedBy !== call.value.bargedBy) void load();
});

onMounted(() => { start(); tick = window.setInterval(() => { now.value = Date.now(); }, 1000); });
watch(() => props.target, start);
onBeforeUnmount(() => { controller.abort(); stopFloor(); window.clearInterval(poll); window.clearInterval(tick); });
</script>

<template>
  <QuickView :title="heading" :problem="problem" @close="emit('close')">
    <template v-if="target.kind === 'call' && call" #eyebrow><span class="live-dot" :class="{ off: !live }" aria-hidden="true"></span>{{ live ? 'Live call' : 'Call ended' }}</template>
    <template v-else-if="target.kind === 'conversation' && conversation" #eyebrow><span class="mono">#{{ conversation.id.slice(0, 8) }}</span> · {{ title(conversation.channel ?? 'chat') }}</template>
    <template v-else-if="target.kind === 'evaluation'" #eyebrow>Scorecard</template>
    <template v-else-if="target.kind === 'queue'" #eyebrow>Queue · last 12 hours</template>
    <template v-else-if="target.kind === 'agent'" #eyebrow>Agent performance</template>
    <template v-else-if="target.kind === 'list'" #eyebrow>Prospect list</template>

    <!-- Conversation -->
    <template v-if="target.kind === 'conversation'">
      <dl v-if="conversation" class="side-facts">
        <div><dt>Status</dt><dd><span class="status" :class="'is-' + conversation.status">{{ title(conversation.status) }}</span></dd></div>
        <div><dt>Queue</dt><dd><span class="queue-tag">{{ conversation.queue }}</span></dd></div>
        <div><dt>Assignee</dt><dd>{{ conversation.assignee ?? 'Unassigned' }}</dd></div>
        <div><dt>Handle time</dt><dd class="mono">{{ clock(conversation.handleSeconds) }}</dd></div>
        <div class="wide"><dt>Opened</dt><dd><time :datetime="conversation.openedAt">{{ stamp(conversation.openedAt) }}</time></dd></div>
      </dl>
      <div v-else-if="!problem" class="skeleton side-pad" role="status"><span class="sr-only">Loading the conversation…</span><i></i><i></i></div>
      <p v-if="conversation && permissions.includes('quality') && !conversation.evaluation" class="empty side-pad">Not scored yet.</p>
      <CustomerRating v-if="conversation && permissions.includes('quality') && conversation.assignee" :tenant="tenant" kind="conversation" :id="conversation.id" />
    </template>

    <!-- Call -->
    <template v-else-if="target.kind === 'call'">
      <dl v-if="call" class="side-facts">
        <div><dt>Status</dt><dd><span class="status" :class="'call-' + call.status">{{ callLabels[call.status] ?? title(call.status) }}</span></dd></div>
        <div><dt>Direction</dt><dd><span class="direction" :class="call.direction"><Icon :name="call.direction" />{{ title(call.direction) }}</span></dd></div>
        <div><dt>Agent</dt><dd v-if="call.agent" class="side-agent"><span class="kind" :class="'kind-' + call.kind" role="img" tabindex="0" :aria-label="call.kind === 'ai' ? 'AI agent' : 'Human agent'" :data-tip="call.kind === 'ai' ? 'AI agent' : 'Human agent'"><Icon :name="call.kind ?? 'human'" /></span>{{ call.agent }}</dd><dd v-else class="muted">In queue</dd></div>
        <div><dt>Caller</dt><dd class="mono">{{ call.customer }}</dd></div>
        <div><dt>Queue</dt><dd><span class="queue-tag">{{ call.queue }}</span></dd></div>
        <div><dt>Campaign</dt><dd>
          <a v-if="call.campaignSlug" class="row-link" :href="page('campaigns', call.campaignSlug)" @click.prevent="emit('navigate', page('campaigns', call.campaignSlug))">{{ call.campaign }}</a>
          <template v-else>{{ call.campaign ?? '–' }}</template></dd></div>
        <div><dt>Wait</dt><dd class="mono">{{ clock(between(call.createdAt, call.answeredAt ?? (call.status === 'queued' ? null : call.endedAt))) }}</dd></div>
        <div><dt>Talk time</dt><dd class="mono">{{ call.answeredAt ? clock(between(call.answeredAt, call.endedAt)) : '–' }}</dd></div>
        <div><dt>Started</dt><dd><time :datetime="call.createdAt">{{ stamp(call.createdAt) }}</time></dd></div>
        <div><dt>{{ call.bargedBy ? 'Manager on call' : 'Ended' }}</dt><dd>{{ call.bargedBy ?? stamp(call.endedAt) }}</dd></div>
        <div v-if="call.agentDetail && call.kind === 'ai'" class="wide"><dt>AI agent role</dt><dd>{{ call.agentDetail }}</dd></div>
      </dl>
      <div v-else-if="!problem" class="skeleton side-pad" role="status"><span class="sr-only">Loading the call…</span><i></i><i></i></div>
      <!-- Only an answered call a human agent handled can be rated (server/ratings.ts). -->
      <CustomerRating v-if="call && !live && call.kind === 'human' && call.answeredAt && permissions.includes('quality')" :tenant="tenant" kind="call" :id="call.id" />
    </template>

    <!-- Queue: from the Call dashboard's own data -->
    <template v-else-if="target.kind === 'queue' && queue">
      <dl class="side-facts">
        <div><dt>Waiting now</dt><dd><strong :class="{ 'text-signal': queue.stats.waiting }">{{ queue.stats.waiting }}</strong></dd></div>
        <div><dt>Longest wait</dt><dd class="mono">{{ queue.stats.waiting ? clock(queue.stats.longestWait) : '–' }}</dd></div>
        <div><dt>Live</dt><dd>{{ queue.stats.active }}</dd></div>
        <div><dt>Service level</dt><dd>{{ pct(queue.stats.withinTarget, queue.stats.answered) ?? '–' }}{{ queue.stats.answered ? '%' : '' }} <span class="muted">in 20s</span></dd></div>
        <div><dt>Average wait</dt><dd class="mono">{{ clock(queue.stats.averageWait) }}</dd></div>
        <div><dt>Abandoned</dt><dd>{{ queue.stats.abandoned }}</dd></div>
      </dl>
      <section class="side-section" aria-labelledby="queue-calls">
        <h3 id="queue-calls">Calls in this queue <span class="muted">{{ queue.calls.length }}</span></h3>
        <table v-if="queue.calls.length" class="side-table">
          <thead><tr><th scope="col">Call</th><th scope="col">Agent</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
          <tbody><tr v-for="item in queue.calls" :key="item.id">
            <td><span class="direction" :class="item.direction"><Icon :name="item.direction" />{{ title(item.direction) }}</span><span class="meta mono">{{ item.customer }}</span></td>
            <td>{{ item.agent ?? 'In queue' }}</td>
            <td><span class="status" :class="'call-' + item.status">{{ callLabels[item.status] ?? title(item.status) }}</span></td>
            <td class="view-col"><button class="view-button" type="button" :aria-label="'Quick view of the call from ' + item.customer" data-tip="Quick view" @click="emit('open', { kind: 'call', id: item.id })"><Icon name="view" /></button></td>
          </tr></tbody>
        </table>
        <p v-else class="empty">No live calls in this queue.</p>
      </section>
    </template>

    <!-- Agent performance -->
    <template v-else-if="target.kind === 'agent'">
      <dl v-if="agent" class="side-facts">
        <div><dt>Now</dt><dd><span class="state" :class="'st-' + agent.state">{{ stateLabels[agent.state] ?? agent.state }}</span></dd></div>
        <div><dt>Handled</dt><dd>{{ agent.handled }}</dd></div>
        <div><dt>Resolution</dt><dd>{{ pct(agent.closed, agent.handled) ?? '–' }}{{ agent.handled ? '%' : '' }}</dd></div>
        <div><dt>Avg handle</dt><dd class="mono">{{ clock(agent.handleSeconds) }}</dd></div>
        <div><dt>Quality</dt><dd><span v-if="agent.score !== null" class="status" :class="band(agent.score)">{{ agent.score }}%</span><span v-else class="muted">Not scored</span> <span class="muted">{{ agent.evaluations }} scorecards</span></dd></div>
        <div v-if="agentDetail"><dt>Reports to</dt><dd>{{ agentDetail.reportsTo ?? '–' }}</dd></div>
        <div v-if="agentDetail" class="wide"><dt>Teams</dt><dd>{{ agentDetail.teams.join(', ') || 'None' }}</dd></div>
      </dl>
      <template v-if="agentDetail">
        <section class="side-section" aria-labelledby="agent-channels">
          <h3 id="agent-channels">By channel</h3>
          <table v-if="agentDetail.channels.length" class="side-table">
            <thead><tr><th scope="col">Channel</th><th scope="col" class="numeric">Handled</th><th scope="col" class="numeric">Resolved</th><th scope="col" class="numeric">Avg handle</th></tr></thead>
            <tbody><tr v-for="row in agentDetail.channels" :key="row.channel">
              <td>{{ title(row.channel) }}</td><td class="numeric">{{ row.handled }}</td>
              <td class="numeric">{{ pct(row.closed, row.handled) ?? '–' }}{{ row.handled ? '%' : '' }}</td><td class="numeric mono">{{ clock(row.handleSeconds) }}</td>
            </tr></tbody>
          </table>
          <p v-else class="empty">No conversations assigned yet.</p>
        </section>
        <section class="side-section" aria-labelledby="agent-scores">
          <h3 id="agent-scores">Latest scorecards</h3>
          <ul v-if="agentDetail.scorecards.length" class="side-list">
            <li v-for="item in agentDetail.scorecards" :key="item.id"><span>{{ item.subject }}<span class="meta">{{ stamp(item.createdAt) }}</span></span><span class="status" :class="band(item.score)">{{ item.score }}%</span></li>
          </ul>
          <p v-else class="empty">No scorecards yet.</p>
        </section>
      </template>
      <div v-else-if="!problem" class="skeleton side-pad" role="status"><span class="sr-only">Loading the agent…</span><i></i><i></i></div>
    </template>

    <!-- Prospect list -->
    <template v-else-if="target.kind === 'list'">
      <template v-if="list">
        <dl class="side-facts">
          <div><dt>People</dt><dd>{{ list.people.length }}</dd></div>
          <div><dt>Callable</dt><dd>{{ list.people.filter((item) => !item.doNotCall).length }}</dd></div>
          <div><dt>Open leads</dt><dd>{{ list.people.filter((item) => item.leadStatus).length }}</dd></div>
          <div><dt>Created</dt><dd>{{ stamp(list.createdAt) }}<span class="meta">by {{ list.createdBy ?? 'Former member' }}</span></dd></div>
        </dl>
        <section v-if="permissions.includes('campaigns')" class="side-section" aria-labelledby="list-campaigns">
          <h3 id="list-campaigns">Campaigns dialing it</h3>
          <ul v-if="list.campaigns.length" class="side-list">
            <li v-for="item in list.campaigns" :key="item.slug"><a class="row-link" :href="page('campaigns', item.slug)" @click.prevent="emit('navigate', page('campaigns', item.slug))">{{ item.name }}</a><span class="status" :class="'camp-' + item.status">{{ campaignLabels[item.status] }}</span></li>
          </ul>
          <p v-else class="empty">No campaign uses this list yet.</p>
        </section>
        <section class="side-section" aria-labelledby="list-people">
          <h3 id="list-people">People</h3>
          <table class="side-table">
            <thead><tr><th scope="col">Person</th><th scope="col">Lead</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody><tr v-for="item in list.people" :key="item.slug" :class="{ inactive: item.doNotCall }">
              <td><span class="subject">{{ item.name }}</span><span class="meta"><span v-if="item.company">{{ item.company }}</span><span>{{ segmentLabels[item.segment] }}</span><span v-if="item.doNotCall">Do not call</span></span></td>
              <td><span v-if="item.leadStatus" class="status" :class="'lead-' + item.leadStatus">{{ leadLabels[item.leadStatus] }}</span><span v-else class="muted">–</span></td>
              <td class="view-col"><a class="view-button" :href="page('contacts', item.slug)" :aria-label="'Open contact ' + item.name" data-tip="Open profile" @click.prevent="emit('navigate', page('contacts', item.slug))"><Icon name="view" /></a></td>
            </tr></tbody>
          </table>
        </section>
      </template>
      <div v-else-if="!problem" class="skeleton side-pad" role="status"><span class="sr-only">Loading the list…</span><i></i><i></i></div>
    </template>

    <!-- Scorecard: on its own, or the one a conversation has -->
    <template v-if="target.kind === 'evaluation' && evaluation">
      <dl class="side-facts">
        <div><dt>Score</dt><dd><span class="status" :class="band(evaluation.score)">{{ evaluation.score }}%</span></dd></div>
        <div><dt>Agent</dt><dd>{{ evaluation.agent }}</dd></div>
        <div><dt>Queue</dt><dd><span class="queue-tag">{{ evaluation.queue }}</span></dd></div>
        <div><dt>Channel</dt><dd>{{ title(evaluation.channel) }}</dd></div>
      </dl>
    </template>
    <section v-if="scorecard" class="side-section" aria-labelledby="scorecard-title">
      <h3 id="scorecard-title">{{ target.kind === 'evaluation' ? 'Breakdown' : 'Scorecard' }} <span v-if="target.kind !== 'evaluation'" class="status" :class="band(scorecard.score)">{{ scorecard.score }}%</span></h3>
      <ul class="criteria-bars">
        <li v-for="key in criteria" :key="key"><span>{{ title(key) }}</span><span class="bar-track" aria-hidden="true"><span :class="band(scorecard[key] * 20)" :style="{ width: scorecard[key] * 20 + '%' }"></span></span><strong>{{ scorecard[key] }}/5</strong></li>
      </ul>
      <blockquote v-if="scorecard.notes" class="side-note">“{{ scorecard.notes }}”</blockquote>
      <p class="meta">Scored by {{ scorecard.reviewer ?? 'Former member' }} · {{ stamp(scorecard.createdAt) }}</p>
    </section>
    <!-- Clips the reviewer cut from the recording (server/clips.ts) -->
    <section v-if="target.kind === 'evaluation' && evaluation?.clips?.length" class="side-section" aria-labelledby="clips-title">
      <h3 id="clips-title">Clips</h3>
      <ul class="scorecard-clips">
        <li v-for="(clip, index) in evaluation.clips" :key="clip.id">
          <p class="quality-clip-head"><span>{{ clip.label || 'Clip ' + (index + 1) }}</span><span class="mono muted">{{ clipClock(clip.startMs) }} – {{ clipClock(clip.endMs) }}</span>
            <a class="text-button" :href="`/api/tenants/${tenant}/quality/clips/${clip.id}`" download>Download</a></p>
          <audio :src="`/api/tenants/${tenant}/quality/clips/${clip.id}`" controls preload="none" :aria-label="clip.label || 'Clip ' + (index + 1)"></audio>
        </li>
      </ul>
    </section>

    <template v-if="(target.kind === 'evaluation' && permissions.includes('conversations')) || (target.kind === 'agent' && agentDetail?.slug)" #footer>
      <button v-if="target.kind === 'evaluation' && evaluation" class="ghost" type="button" @click="emit('open', { kind: 'conversation', id: evaluation.conversationId })">View conversation</button>
      <a v-if="target.kind === 'agent' && agentDetail?.slug" class="ghost button-link" :href="'/workspaces/' + tenant + '/members/' + agentDetail.slug" @click.prevent="emit('navigate', '/workspaces/' + tenant + '/members/' + agentDetail!.slug)">Open member profile <Icon name="arrow" /></a>
      <button class="ghost" type="button" @click="emit('close')">Close</button>
    </template>
  </QuickView>
</template>
