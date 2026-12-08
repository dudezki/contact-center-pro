<script setup lang="ts">
// One approval request's page at /approvals/<id> (docs/27-approvals.md, "The request page"). Every module's request
// uses this one page: the header, the facts, the sign-off path, the activity and the decision never change; only
// "What this request does" takes its shape from the module (field changes for an edit, the proposed values for a
// new record or request, a snapshot for a delete). The server decides who may see and decide it; this only renders.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError } from './api';
import { ago, stamp } from './labels';
import { toast } from './toasts';
import { confirmAction } from './confirm';
import { actionLabels, approvalState, changeTitle, failure, refreshApprovals, statusLabels, statusTone, type ApprovalDetail } from './approvals';

const props = defineProps<{ tenant: string; id: string; url: (part: string, slug: string) => string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string] }>();

const data = ref<ApprovalDetail | null>(null);
const problem = ref('');
const missing = ref(false);
const actionProblem = ref('');
const reason = ref('');
const busy = ref(false);
let token = 0;

async function load(quiet = false) {
  const mine = ++token;
  if (!quiet) { problem.value = ''; missing.value = false; }
  try {
    const next = await api<ApprovalDetail>(`/api/tenants/${props.tenant}/approvals/${props.id}`);
    if (mine !== token) return;
    data.value = next;
    emit('title', changeTitle(titleSource(next)));
  } catch (error) {
    if (mine !== token || quiet) return;
    missing.value = error instanceof ApiError && (error.status === 404 || error.status === 403);
    problem.value = failure(error);
  }
}
watch(() => props.id, () => { data.value = null; reason.value = ''; actionProblem.value = ''; void load(); }, { immediate: true });
// Live: another approver decided, or the request was cancelled elsewhere (App.vue bumps the counter on the signal).
watch(() => approvalState.changed, () => { if (data.value && !busy.value) void load(true); });
onBeforeUnmount(() => { token++; });

const back = computed(() => `/workspaces/${props.tenant}/approvals`);
const titleSource = (detail: ApprovalDetail) => ({ ...detail, fieldLabels: detail.action === 'update' ? detail.changes.map((change) => change.label) : [] });
const title = computed(() => {
  const detail = data.value;
  if (!detail) return 'Approval request';
  const what = changeTitle(titleSource(detail));
  return detail.recordLabel ? `${what} on ${detail.recordLabel}` : what;
});
const pending = computed(() => data.value?.status === 'pending');
const finalStep = computed(() => !!data.value && data.value.currentStep === data.value.stepCount);
const activeStep = computed(() => data.value?.steps.find((step) => step.position === data.value!.currentStep) ?? null);
const recordUrl = computed(() => data.value?.link ? `/workspaces/${props.tenant}/${data.value.link}` : '');

// "What this request does": its heading and columns follow the action.
const bodyHeading = computed(() => data.value?.action === 'delete' ? 'What would be deleted'
  : data.value?.action === 'create' ? 'What would be added' : 'What changes');

const outcome = computed(() => {
  const detail = data.value;
  if (!detail || detail.status === 'pending') return '';
  if (detail.status === 'approved') return `Approved${detail.decidedBy ? ' by ' + detail.decidedBy : ''} and applied.`;
  if (detail.status === 'rejected') return `Rejected${detail.decidedBy ? ' by ' + detail.decidedBy : ''}${detail.reason ? ': “' + detail.reason + '”' : '.'}`;
  if (detail.status === 'cancelled') return 'Cancelled. Nothing was changed.';
  return detail.reason ?? 'Not applied. The record changed or could no longer be saved this way. Nothing was changed.';
});

// Plain checks for the person deciding. They restate what the server enforces; they never decide anything.
const checks = computed(() => {
  const detail = data.value;
  if (!detail || detail.status !== 'pending') return [];
  const list: { tone: 'ok' | 'warn' | 'note'; text: string }[] = [];
  if (detail.action !== 'create') list.push(detail.changedSince
    ? { tone: 'warn', text: 'The record changed after this was asked. If it is approved, it closes without applying, so nothing is overwritten.' }
    : { tone: 'ok', text: 'Nothing has changed on the record since this was asked.' });
  if (detail.recordId) list.push({ tone: 'note', text: 'The record is locked: other changes to it wait until this is decided.' });
  if (detail.action === 'delete') list.push({ tone: 'warn', text: 'Approving deletes the record. It can’t be undone.' });
  if (detail.youAsked) list.push({ tone: 'note', text: 'You asked for this, so other people decide it. You can cancel it while it waits.' });
  else if (detail.youAreSubject) list.push({ tone: 'note', text: 'This request is about you, so other people decide it.' });
  return list;
});

const people = (step: ApprovalDetail['steps'][number]) => step.approvers.map((person) => person.you ? 'you' : person.name);
const stepLine = (step: ApprovalDetail['steps'][number]) => {
  const names = people(step);
  if (!names.length) return 'Workspace admins';
  const line = (step.mode === 'all' ? 'Everyone: ' : names.length > 1 ? 'Any one of: ' : '') + names.join(', ');
  return line.charAt(0).toUpperCase() + line.slice(1);
};
const stepState = (step: ApprovalDetail['steps'][number]) => {
  if (step.status === 'approved') {
    const by = step.approvers.filter((person) => person.decision === 'approve');
    const last = by.map((person) => person.at).filter(Boolean).sort().at(-1);
    return { tone: '', text: `Approved by ${by.map((person) => person.you ? 'you' : person.name).join(', ') || 'an approver'}${last ? ' · ' + stamp(last) : ''}` };
  }
  if (step.status === 'rejected') {
    const by = step.approvers.find((person) => person.decision === 'reject');
    return { tone: 'danger-text', text: `Rejected by ${by ? (by.you ? 'you' : by.name) : 'an approver'}${by?.at ? ' · ' + stamp(by.at) : ''}` };
  }
  if (step.status === 'active' && data.value?.status === 'pending') {
    const mine = step.approvers.find((person) => person.you);
    if (mine && !mine.decision && data.value.canDecide) return { tone: 'approval-waiting', text: 'Waiting on you' };
    const done = step.approvers.filter((person) => person.decision === 'approve').length;
    return { tone: 'approval-waiting', text: step.mode === 'all' && done ? `Waiting · ${done} of ${step.approvers.length} approved` : 'Waiting' };
  }
  return { tone: 'muted', text: data.value?.status === 'pending' ? 'Next' : 'Not reached' };
};
const notes = (step: ApprovalDetail['steps'][number]) => step.approvers.filter((person) => person.reason);

// What happened, oldest first: the request, each decision, and how it closed.
const activity = computed(() => {
  const detail = data.value;
  if (!detail) return [];
  const rows: { text: string; at: string }[] = [{ text: `${detail.youAsked ? 'You' : detail.requestedBy} asked for approval`, at: detail.requestedAt }];
  for (const step of detail.steps) for (const person of step.approvers) {
    if (!person.decision || !person.at) continue;
    const who = person.you ? 'You' : person.name;
    rows.push({ text: `${who} ${person.decision === 'approve' ? 'approved' : 'rejected'}${detail.stepCount > 1 ? ' step ' + step.position : ''}`, at: person.at });
  }
  if (detail.decidedAt && detail.status !== 'rejected') {
    rows.push({ text: detail.status === 'approved' ? 'Applied' : detail.status === 'cancelled' ? `Cancelled${detail.decidedBy ? ' by ' + detail.decidedBy : ''}` : 'Closed without applying', at: detail.decidedAt });
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at));
});

async function decide(decision: 'approve' | 'reject') {
  const detail = data.value;
  if (!detail || busy.value) return;
  if (decision === 'reject' && !reason.value.trim()) { actionProblem.value = 'Say why you are rejecting it. The requester sees this.'; return; }
  busy.value = true;
  actionProblem.value = '';
  try {
    const result = await api<{ status: string; step?: number }>(`/api/tenants/${props.tenant}/approvals/${detail.id}/decide`, 'POST',
      { decision, reason: reason.value.trim() || undefined });
    toast.success(decision === 'reject' ? 'Rejected. The requester was told why.'
      : result.status === 'approved' ? 'Approved and applied.'
      : result.status === 'pending' ? (result.step === detail.currentStep ? 'Approved. The step waits for the others in it.' : 'Approved. It moves to the next step.')
      : `Closed: ${statusLabels[result.status as keyof typeof statusLabels] ?? result.status}.`);
    reason.value = '';
    void refreshApprovals(props.tenant);
    await load(true);
  } catch (error) {
    actionProblem.value = failure(error);
    await load(true);
  } finally {
    busy.value = false;
  }
}

async function cancelRequest() {
  const detail = data.value;
  if (!detail || busy.value) return;
  if (!(await confirmAction({ title: 'Cancel this request?', body: 'The change is discarded and the record unlocks.', confirmLabel: 'Cancel request', cancelLabel: 'Keep it', danger: true }))) return;
  busy.value = true;
  actionProblem.value = '';
  try {
    await api(`/api/tenants/${props.tenant}/approvals/${detail.id}/cancel`, 'POST');
    toast.success('Request cancelled.');
    void refreshApprovals(props.tenant);
    await load(true);
  } catch (error) {
    actionProblem.value = failure(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="approval-request">
    <p class="back"><a :href="back" @click.prevent="emit('navigate', back)">← Approvals</a></p>
    <header class="approval-request-head">
      <p class="approval-request-kind">
        <span>{{ data ? `${data.module} · ${data.entityLabel} · ${actionLabels[data.action]}` : 'Approval request' }}</span>
        <span v-if="data" class="status" :class="statusTone[data.status]">{{ statusLabels[data.status] }}<template v-if="pending"> · step {{ data.currentStep }} of {{ data.stepCount }}</template></span>
      </p>
      <h1>{{ title }}</h1>
      <p v-if="data" class="subtitle">Asked by {{ data.youAsked ? 'you' : data.requestedBy }} · <time :datetime="data.requestedAt">{{ stamp(data.requestedAt) }}</time><template v-if="data.profiles.length"> · {{ data.profiles.length === 1 ? 'Profile' : 'Profiles' }}: {{ data.profiles.join(', ') }}</template></p>
    </header>

    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="back" back-label="Back to approvals" @retry="load()" @navigate="(url) => emit('navigate', url)" />

    <div v-if="data" class="approval-request-body">
      <div class="approval-request-main">
        <p v-if="outcome" class="approval-outcome" :class="statusTone[data.status]" role="status">{{ outcome }}</p>

        <dl class="approval-facts">
          <div><dt>Requested by</dt><dd>{{ data.youAsked ? 'You' : data.requestedBy }}</dd></div>
          <div v-if="data.subject"><dt>About</dt><dd>{{ data.youAreSubject ? 'You' : data.subject }}</dd><dd class="hint">They can see it but never decide it</dd></div>
          <div><dt>Record</dt><dd>{{ data.recordLabel || data.entityLabel }}</dd><dd class="hint">{{ data.module }}<template v-if="!data.recordId && data.action === 'create'"> · {{ data.status === 'approved' ? 'Created when approved' : 'Created once approved' }}</template></dd></div>
          <div v-if="pending && activeStep"><dt>Decides now</dt><dd>{{ activeStep.name }}</dd><dd class="hint">Step {{ data.currentStep }} of {{ data.stepCount }}<template v-if="finalStep"> · final</template></dd></div>
          <div v-else-if="data.decidedAt"><dt>Closed</dt><dd><time :datetime="data.decidedAt">{{ stamp(data.decidedAt) }}</time></dd><dd v-if="data.decidedBy" class="hint">{{ data.decidedBy }}</dd></div>
        </dl>

        <section aria-labelledby="approval-body">
          <h2 id="approval-body" class="record-label">{{ bodyHeading }}</h2>
          <div v-if="data.changes.length" class="table-wrap approval-body-table"><table class="approval-diff">
            <thead><tr>
              <th scope="col">{{ data.action === 'update' ? 'Field' : 'Detail' }}</th>
              <th v-if="data.action === 'update'" scope="col">When asked</th>
              <th v-if="data.action === 'update' && pending" scope="col">Now</th>
              <th v-if="data.action === 'update'" scope="col">Proposed</th>
              <th v-else scope="col">{{ data.action === 'delete' ? 'Value' : 'Proposed' }}</th>
            </tr></thead>
            <tbody><tr v-for="change in data.changes" :key="change.field">
              <th scope="row">{{ change.label }}</th>
              <template v-if="data.action === 'update'">
                <td :class="{ muted: change.before === null }">{{ change.before ?? 'Empty' }}</td>
                <td v-if="pending" :class="{ muted: change.current === null, 'approval-drift': change.current !== change.before }">{{ change.current ?? 'Empty' }}</td>
                <td class="approval-proposed" :class="{ muted: change.proposed === null }">{{ change.proposed ?? 'Empty' }}</td>
              </template>
              <td v-else-if="data.action === 'delete'" :class="{ muted: change.before === null }">{{ change.before ?? 'Empty' }}</td>
              <td v-else class="approval-proposed" :class="{ muted: change.proposed === null }">{{ change.proposed ?? 'Empty' }}</td>
            </tr></tbody>
          </table></div>
          <p v-else class="hint">The module sent no details to show for this request.</p>
        </section>

        <section v-if="checks.length" aria-labelledby="approval-checks">
          <h2 id="approval-checks" class="record-label">Before you decide</h2>
          <ul class="approval-checks">
            <li v-for="check in checks" :key="check.text" :class="'is-' + check.tone">{{ check.text }}</li>
          </ul>
        </section>

        <p v-if="actionProblem" class="alert" role="alert">{{ actionProblem }}</p>

        <section v-if="data.canDecide" class="approval-decision" aria-labelledby="approval-decision">
          <h2 id="approval-decision" class="record-label">Your decision</h2>
          <label class="field"><span>Reason <span class="hint">(needed to reject; the requester sees it)</span></span>
            <textarea v-model="reason" rows="3" maxlength="500" :placeholder="finalStep ? 'Optional when approving' : 'Optional when approving; the next step sees it'"></textarea></label>
          <div class="approval-decision-actions">
            <a v-if="recordUrl" class="text-action" :href="recordUrl" @click.prevent="emit('navigate', recordUrl)">Open record</a>
            <span class="grow"></span>
            <button v-if="data.canCancel" class="ghost" type="button" :disabled="busy" @click="cancelRequest">Cancel request</button>
            <button class="ghost danger-text" type="button" :disabled="busy" @click="decide('reject')">Reject</button>
            <button class="primary" type="button" :disabled="busy" @click="decide('approve')">{{ finalStep ? 'Approve and apply' : 'Approve' }}</button>
          </div>
        </section>
        <div v-else-if="recordUrl || data.canCancel" class="approval-decision-actions">
          <a v-if="recordUrl" class="text-action" :href="recordUrl" @click.prevent="emit('navigate', recordUrl)">Open record</a>
          <span class="grow"></span>
          <button v-if="data.canCancel" class="ghost" type="button" :disabled="busy" @click="cancelRequest">Cancel request</button>
        </div>
      </div>

      <aside class="approval-request-rail" aria-label="Sign-off path and activity">
        <section aria-labelledby="approval-path">
          <h2 id="approval-path" class="record-label">Sign-off path</h2>
          <ol class="approval-steps">
            <li v-for="step in data.steps" :key="step.position" :class="'is-' + step.status">
              <div class="approval-step-head">
                <span class="approval-step-number" aria-hidden="true">{{ step.position }}</span>
                <strong>{{ step.name }}</strong>
                <span v-if="step.position === data.stepCount" class="status is-closed">Final approval</span>
              </div>
              <p class="hint">{{ stepLine(step) }}</p>
              <p class="approval-step-state" :class="stepState(step).tone">{{ stepState(step).text }}</p>
              <p v-for="person in notes(step)" :key="person.name" class="approval-reason">“{{ person.reason }}” <span class="hint">— {{ person.you ? 'you' : person.name }}</span></p>
            </li>
          </ol>
          <p class="hint">Nobody approves their own request, or one about them. If a step has nobody left, the workspace's admins decide.</p>
        </section>
        <section aria-labelledby="approval-activity">
          <h2 id="approval-activity" class="record-label">Activity</h2>
          <ul class="approval-feed">
            <li v-for="(row, index) in activity" :key="index"><span>{{ row.text }}</span>
              <span class="meta"><time :datetime="row.at" :title="stamp(row.at)">{{ ago(row.at) }}</time></span></li>
          </ul>
        </section>
      </aside>
    </div>
  </div>
</template>
