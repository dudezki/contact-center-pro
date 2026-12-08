<script setup lang="ts">
// The approvals inbox (docs/27-approvals.md): requests waiting on the caller, the caller's own requests and, for
// admins, every request. A request opens in the drawer at /approvals/<id>, where its approvers approve or reject it
// and its requester can cancel it. The server decides who may see and decide each request; this page only renders.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect from './UiSelect.vue';
import { api, ApiError } from './api';
import { ago, stamp } from './labels';
import { toast } from './toasts';
import { confirmAction } from './confirm';
import { actionLabels, approvalState, changeTitle, failure as errorMessage, refreshApprovals, statusLabels, statusTone,
  type ApprovalDetail, type ApprovalList } from './approvals';

const props = defineProps<{ tenant: string; request: string; url: (part: string, slug: string) => string }>();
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
watch(() => approvalState.changed, () => { void load(); if (open.value) void openRequest(open.value.id, true); });

// ---- The request drawer, synced to /approvals/<id> ----
const open = ref<ApprovalDetail | null>(null);
const drawerProblem = ref('');
const reason = ref('');
const busy = ref(false);
let detailToken = 0;

async function openRequest(id: string, quiet = false) {
  const token = ++detailToken;
  if (!quiet) { drawerProblem.value = ''; reason.value = ''; }
  try {
    const detail = await api<ApprovalDetail>(`/api/tenants/${props.tenant}/approvals/${id}`);
    if (token === detailToken && (!quiet || open.value?.id === id)) open.value = detail;
  } catch (error) {
    if (token !== detailToken || quiet) return;
    toast.error(errorMessage(error));
    if (error instanceof ApiError && error.status === 404) emit('navigate', `/workspaces/${props.tenant}/approvals`);
  }
}
watch(() => props.request, (id) => {
  if (id) void openRequest(id);
  else { detailToken++; open.value = null; }
}, { immediate: true });

const show = (id: string) => emit('navigate', props.url('approvals', id));
const close = () => emit('navigate', `/workspaces/${props.tenant}/approvals`);

async function decide(decision: 'approve' | 'reject') {
  const detail = open.value;
  if (!detail || busy.value) return;
  if (decision === 'reject' && !reason.value.trim()) { drawerProblem.value = 'Say why you are rejecting it. The requester sees this.'; return; }
  busy.value = true;
  drawerProblem.value = '';
  try {
    const result = await api<{ status: string; step?: number }>(`/api/tenants/${props.tenant}/approvals/${detail.id}/decide`, 'POST',
      { decision, reason: reason.value.trim() || undefined });
    toast.success(decision === 'reject' ? 'Rejected. The requester was told why.'
      : result.status === 'approved' ? 'Approved and applied.'
      : result.status === 'pending' ? (result.step === detail.currentStep ? 'Approved. The step waits for the others in it.' : 'Approved. It moves to the next step.') : `Closed: ${statusLabels[result.status as keyof typeof statusLabels] ?? result.status}.`);
    void refreshApprovals(props.tenant);
    await load();
    await openRequest(detail.id, true);
  } catch (error) {
    drawerProblem.value = errorMessage(error);
    await openRequest(detail.id, true);
  } finally {
    busy.value = false;
  }
}

async function cancelRequest() {
  const detail = open.value;
  if (!detail || busy.value) return;
  if (!(await confirmAction({ title: 'Cancel this request?', body: 'The change is discarded and the record unlocks.', confirmLabel: 'Cancel request', cancelLabel: 'Keep it', danger: true }))) return;
  busy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/approvals/${detail.id}/cancel`, 'POST');
    toast.success('Request cancelled.');
    void refreshApprovals(props.tenant);
    await load();
    await openRequest(detail.id, true);
  } catch (error) {
    drawerProblem.value = errorMessage(error);
  } finally {
    busy.value = false;
  }
}

const openTitle = computed(() => open.value
  ? changeTitle({ ...open.value, fieldLabels: open.value.action === 'update' ? open.value.changes.map((change) => change.label) : [] }) : '');
const decisionLabel = (decision: 'approve' | 'reject' | null) => decision === 'approve' ? 'Approved' : decision === 'reject' ? 'Rejected' : 'Waiting';
const stepTone = (step: ApprovalDetail['steps'][number]) =>
  step.status === 'approved' ? 'is-closed' : step.status === 'rejected' ? 'is-open' : step.status === 'active' ? 'is-pending' : 'is-canceled';
const stepLabel = (step: ApprovalDetail['steps'][number]) =>
  step.status === 'active' ? 'Now' : step.status === 'waiting' ? 'Next' : step.status === 'approved' ? 'Approved' : 'Rejected';
const outcome = computed(() => {
  const detail = open.value;
  if (!detail || detail.status === 'pending') return '';
  if (detail.status === 'approved') return `Approved${detail.decidedBy ? ' by ' + detail.decidedBy : ''} and applied.`;
  if (detail.status === 'rejected') return `Rejected${detail.decidedBy ? ' by ' + detail.decidedBy : ''}${detail.reason ? ': “' + detail.reason + '”' : '.'}`;
  if (detail.status === 'cancelled') return 'Cancelled. Nothing was changed.';
  return detail.reason ?? 'Not applied. The record changed or could no longer be saved this way. Nothing was changed.';
});

onBeforeUnmount(() => { loadToken++; detailToken++; });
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

    <Teleport to="body">
      <Transition name="slide" appear>
        <div v-if="open" class="panel-layer">
          <QuickView :title="openTitle" :problem="drawerProblem" wide @close="close">
            <template #eyebrow>{{ open.module }} · {{ open.entityLabel }}</template>
            <template #subtitle>
              <span class="status" :class="statusTone[open.status]">{{ statusLabels[open.status] }}</span>
              {{ open.recordLabel }} · asked by {{ open.requestedBy }} <time :datetime="open.requestedAt" :title="stamp(open.requestedAt)">{{ ago(open.requestedAt) }}</time>
            </template>

            <section v-if="outcome" class="side-section">
              <p class="approval-outcome" :class="statusTone[open.status]">{{ outcome }}</p>
            </section>

            <section class="side-section" aria-labelledby="approval-changes">
              <h3 id="approval-changes">{{ open.action === 'delete' ? 'What would be deleted' : open.action === 'create' ? 'What would be added' : 'What changes' }}</h3>
              <p v-if="open.changedSince" class="alert" role="status">This record changed after the request. If it is approved, the request closes without applying, so nothing is overwritten.</p>
              <div class="table-wrap"><table class="approval-diff">
                <thead><tr>
                  <th scope="col">Field</th>
                  <th v-if="open.action !== 'create'" scope="col">When asked</th>
                  <th v-if="open.status === 'pending' && open.action !== 'create'" scope="col">Now</th>
                  <th v-if="open.action !== 'delete'" scope="col">Proposed</th>
                </tr></thead>
                <tbody><tr v-for="change in open.changes" :key="change.field">
                  <th scope="row">{{ change.label }}</th>
                  <td v-if="open.action !== 'create'" :class="{ muted: change.before === null }">{{ change.before ?? 'Empty' }}</td>
                  <td v-if="open.status === 'pending' && open.action !== 'create'" :class="{ muted: change.current === null, 'approval-drift': change.current !== change.before }">{{ change.current ?? 'Empty' }}</td>
                  <td v-if="open.action !== 'delete'" class="approval-proposed" :class="{ muted: change.proposed === null }">{{ change.proposed ?? 'Empty' }}</td>
                </tr></tbody>
              </table></div>
            </section>

            <section class="side-section" aria-labelledby="approval-steps">
              <h3 id="approval-steps">Approval steps</h3>
              <ol class="approval-steps">
                <li v-for="step in open.steps" :key="step.position" :class="'is-' + step.status">
                  <div class="approval-step-head">
                    <span class="approval-step-number" aria-hidden="true">{{ step.position }}</span>
                    <strong>{{ step.name }}</strong>
                    <span v-if="step.position === open.stepCount" class="hint">Final approval</span>
                    <span class="status" :class="stepTone(step)">{{ stepLabel(step) }}</span>
                  </div>
                  <p class="hint">{{ step.mode === 'all' ? 'Everyone below approves' : 'Any one of them approves' }}</p>
                  <ul class="approval-approvers">
                    <li v-for="person in step.approvers" :key="person.name">
                      <span>{{ person.name }}<template v-if="person.you"> (you)</template></span>
                      <span :class="person.decision === 'reject' ? 'danger-text' : person.decision ? '' : 'muted'">{{ decisionLabel(person.decision) }}<template v-if="person.at"> · {{ ago(person.at) }}</template></span>
                      <p v-if="person.reason" class="approval-reason">“{{ person.reason }}”</p>
                    </li>
                  </ul>
                </li>
              </ol>
            </section>

            <section v-if="open.canDecide" class="side-section">
              <label class="field"><span>Reason <span class="hint">(needed to reject; the requester sees it)</span></span>
                <textarea v-model="reason" rows="3" maxlength="500"></textarea></label>
            </section>

            <template #footer>
              <a v-if="open.link" class="text-action" :href="'/workspaces/' + tenant + '/' + open.link" @click.prevent="emit('navigate', '/workspaces/' + tenant + '/' + open.link)">Open record</a>
              <button v-if="open.canCancel" class="ghost" type="button" :disabled="busy" @click="cancelRequest">Cancel request</button>
              <template v-if="open.canDecide">
                <button class="ghost danger-text" type="button" :disabled="busy" @click="decide('reject')">Reject</button>
                <button class="primary" type="button" :disabled="busy" @click="decide('approve')">{{ open.currentStep === open.stepCount ? 'Approve and apply' : 'Approve' }}</button>
              </template>
            </template>
          </QuickView>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
