<script setup lang="ts">
// The approvals inbox (docs/27-approvals.md): requests waiting on the caller, the caller's own requests and, for
// admins, every request. A request opens on its own page at /approvals/<id> (web/ApprovalRequest.vue), where its
// approvers decide it and its requester can cancel it. The server decides who may see each request; this only renders.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import UiSelect from './UiSelect.vue';
import { api } from './api';
import { ago, stamp } from './labels';
import { actionLabels, approvalState, changeTitle, failure as errorMessage, statusLabels, statusTone, type ApprovalList } from './approvals';

const props = defineProps<{ tenant: string; url: (part: string, slug: string) => string }>();
const emit = defineEmits<{ navigate: [url: string] }>();

type View = 'review' | 'mine' | 'all';
const view = ref<View>('review');
const status = ref('');
const list = ref<ApprovalList | null>(null);
const counts = ref<Record<View, number | null>>({ review: null, mine: null, all: null });
const problem = ref('');
let loadToken = 0;

const statusOptions = [
  { value: '', label: 'Any status' }, { value: 'pending', label: 'Waiting' }, { value: 'closed', label: 'Decided' }
];
const shownStatus = computed(() => status.value || (view.value === 'review' ? 'pending' : 'any'));

async function load() {
  const token = ++loadToken;
  problem.value = '';
  try {
    const next = await api<ApprovalList>(`/api/tenants/${props.tenant}/approvals?view=${view.value}&status=${shownStatus.value}`);
    if (token !== loadToken) return;
    list.value = next;
    counts.value[view.value] = next.requests.length;
    counts.value.review = view.value === 'review' && shownStatus.value === 'pending' ? next.requests.length : next.toReview;
    if (!next.canManage && view.value === 'all') view.value = 'review';
  } catch (error) {
    if (token === loadToken) problem.value = errorMessage(error);
  }
}
watch([view, status], load, { immediate: true });
// Live: another approver decided, or a new request arrived (App.vue bumps the counter on the approvals signal).
watch(() => approvalState.changed, () => { void load(); });

const show = (id: string) => emit('navigate', props.url('approvals', id));

onBeforeUnmount(() => { loadToken++; });
</script>

<template>
  <div class="page approvals-page">
    <div class="list-head bleed">
      <div class="list-tabs" role="group" aria-label="Approval lists">
        <button type="button" class="list-tab" :aria-pressed="view === 'review'" @click="view = 'review'">To review<span v-if="counts.review !== null" class="list-tab-count">{{ counts.review }}</span></button>
        <button type="button" class="list-tab" :aria-pressed="view === 'mine'" @click="view = 'mine'">My requests<span v-if="counts.mine !== null" class="list-tab-count">{{ counts.mine }}</span></button>
        <button v-if="list?.canManage" type="button" class="list-tab" :aria-pressed="view === 'all'" @click="view = 'all'">All<span v-if="counts.all !== null" class="list-tab-count">{{ counts.all }}</span></button>
      </div>
    </div>
    <div class="list-bar bleed">
      <span class="text-filter"><span class="text-filter-label">Status</span><UiSelect v-model="status" variant="chip" label="Status" :options="statusOptions" /></span>
      <span class="hint list-bar-hint">{{ view === 'review' ? 'Changes waiting on your decision' : view === 'mine' ? 'Changes you asked for' : 'Every request in this workspace' }}</span>
    </div>

    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
    <div v-else-if="!list" class="skeleton" role="status"><span class="sr-only">Loading…</span><i></i><i></i><i></i></div>
    <template v-else>
      <div v-if="list.requests.length" class="table-wrap bleed"><table v-cards class="inbox approvals-table">
        <thead><tr>
          <th scope="col">Change</th><th scope="col">Record</th><th scope="col" class="hide-sm">Asked by</th><th scope="col" class="hide-sm hide-md">Step</th>
          <th scope="col" class="hide-sm">Asked</th><th scope="col">Status</th><th scope="col" class="view-col"><span class="sr-only">Open</span></th>
        </tr></thead>
        <tbody><tr v-for="row in list.requests" :key="row.id">
          <td><span class="subject cell-clip">{{ changeTitle(row) }}</span><span class="meta"><span>{{ row.module }}</span><span>{{ actionLabels[row.action] }}</span></span></td>
          <td><span class="cell-clip">{{ row.recordLabel }}</span><span class="meta">{{ row.entityLabel }}</span></td>
          <td class="hide-sm"><span class="cell-clip">{{ row.requestedBy }}</span></td>
          <td class="hide-sm hide-md">
            <span v-if="row.status === 'pending'">{{ row.currentStep }} of {{ row.stepCount }}<span v-if="row.stepName" class="meta">{{ row.stepName }}</span></span>
            <span v-else class="muted">–</span>
          </td>
          <td class="hide-sm muted"><time :datetime="row.requestedAt" :title="stamp(row.requestedAt)">{{ ago(row.requestedAt) }}</time></td>
          <td><span class="status" :class="statusTone[row.status]">{{ statusLabels[row.status] }}</span></td>
          <td class="view-col"><button class="view-button" type="button" :aria-label="'Open request: ' + changeTitle(row) + ' on ' + row.recordLabel" data-tip="Open" @click="show(row.id)"><Icon name="view" /></button></td>
        </tr></tbody>
      </table></div>
      <p v-else-if="view === 'review'" class="empty">Nothing waits on you. Requests that need your approval show up here.</p>
      <p v-else-if="view === 'mine'" class="empty">You have not asked for any approvals. When a change you save needs one, it shows up here.</p>
      <p v-else class="empty">No requests yet. Set which changes need approval under Settings → Approvals.</p>
    </template>

  </div>
</template>
