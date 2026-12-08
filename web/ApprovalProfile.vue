<script setup lang="ts">
// An approval profile's page (docs/27-approvals.md), laid out like the other record pages: purpose and ownership on
// the left, the sign-off path in the middle, and on the right how it is doing, the requests that went through it
// and its history. Admins only (the server checks approvals_manage).
import { computed, ref, watch } from 'vue';
import ApprovalProfileEditor, { type ProfileDraft } from './ApprovalProfileEditor.vue';
import Icon from './Icon.vue';
import ProfileState from './ProfileState.vue';
import { api, ApiError } from './api';
import { ago, stamp } from './labels';
import { actionLabels, changeTitle, duration, failure, statusLabels, statusTone, type ApprovalProfile } from './approvals';

const props = defineProps<{ tenant: string; id: string; url: (part: string, slug: string) => string }>();
const emit = defineEmits<{ navigate: [url: string]; title: [name: string] }>();

const data = ref<ApprovalProfile | null>(null);
const problem = ref('');
const missing = ref(false);
const editing = ref(false);
let token = 0;

async function load() {
  const mine = ++token;
  problem.value = '';
  missing.value = false;
  try {
    const next = await api<ApprovalProfile>(`/api/tenants/${props.tenant}/approval-flows/${props.id}`);
    if (mine !== token) return;
    data.value = next;
    emit('title', next.profile.name);
  } catch (error) {
    if (mine !== token) return;
    missing.value = error instanceof ApiError && (error.status === 404 || error.status === 403);
    problem.value = failure(error);
  }
}
watch(() => props.id, () => { data.value = null; void load(); }, { immediate: true });

const back = computed(() => props.url('approval-rules', 'profiles'));
const draft = computed<ProfileDraft | null>(() => data.value && ({
  id: data.value.profile.id, name: data.value.profile.name, isDefault: data.value.profile.isDefault, description: data.value.profile.description,
  reason: data.value.profile.reason, context: data.value.profile.context, ownerId: data.value.profile.ownerId,
  steps: data.value.steps.map((step) => ({ name: step.name, mode: step.mode, groupId: step.groupId, userId: step.userId }))
}));
const decided = computed(() => data.value ? data.value.summary.approved + data.value.summary.rejected : 0);
const approvedShare = computed(() => decided.value ? Math.round(100 * data.value!.summary.approved / decided.value) : null);
const openRequest = (id: string) => emit('navigate', props.url('approvals', id));
const ruleLine = (rule: ApprovalProfile['usedBy'][number]) => `${rule.entityLabel} · ${rule.field ? rule.fieldLabels[0] : actionLabels[rule.action]}`;
</script>

<template>
  <div class="contact-profile approval-profile">
    <header class="record-head">
      <div class="record-title">
        <p class="back"><a :href="back" @click.prevent="emit('navigate', back)">← All approval profiles</a></p>
        <div class="record-name">
          <div>
            <h1 class="record-heading"><span>{{ data?.profile.name ?? 'Approval profile' }}</span><button v-if="data?.canManage" type="button" class="name-edit"
              aria-label="Edit profile" data-tip="Edit profile" @click="editing = true"><Icon name="edit" /></button></h1>
            <p v-if="data" class="subtitle">
              <span v-if="data.profile.isDefault" class="status is-closed">Default</span>
              {{ data.steps.length }} {{ data.steps.length === 1 ? 'step' : 'steps' }} · used by {{ data.usedBy.length }} {{ data.usedBy.length === 1 ? 'rule' : 'rules' }}
            </p>
          </div>
        </div>
      </div>
      <div v-if="data" class="record-compose approval-profile-lede">
        <p>{{ data.profile.description || 'No purpose written yet.' }}</p>
      </div>
      <div v-if="data?.canManage" class="record-tools">
        <button class="ghost small" type="button" @click="editing = true"><Icon name="edit" />Edit profile</button>
      </div>
    </header>

    <ProfileState :problem="problem" :missing="missing" :loading="!data" :back="back" back-label="Back to approval profiles" @retry="load" @navigate="(url) => emit('navigate', url)" />

    <div v-if="data" class="record" role="region" aria-label="Approval profile" tabindex="0">
      <section class="record-about" aria-labelledby="profile-about" tabindex="0">
        <h2 id="profile-about" class="record-label">About</h2>
        <dl class="record-props">
          <div class="prop"><dt>Purpose</dt><dd :class="{ muted: !data.profile.description }">{{ data.profile.description || 'Not written yet' }}</dd></div>
          <div class="prop"><dt>Why it needs sign-off</dt><dd :class="{ muted: !data.profile.reason }">{{ data.profile.reason || 'Not written yet' }}</dd></div>
          <div class="prop"><dt>Context</dt><dd :class="{ muted: !data.profile.context }">{{ data.profile.context || 'None' }}</dd></div>
        </dl>
        <h2 class="record-label approval-gap">Ownership</h2>
        <dl class="record-props">
          <div class="prop"><dt>Owner</dt><dd>{{ data.profile.owner ?? '–' }}</dd></div>
          <div class="prop"><dt>Created</dt><dd>{{ stamp(data.profile.createdAt) }}<template v-if="data.profile.createdBy"> · {{ data.profile.createdBy }}</template></dd></div>
          <div class="prop"><dt>Last changed</dt><dd>{{ stamp(data.profile.updatedAt) }}<template v-if="data.profile.updatedBy"> · {{ data.profile.updatedBy }}</template></dd></div>
        </dl>
      </section>

      <section class="record-feed" aria-labelledby="profile-steps">
        <h2 id="profile-steps" class="record-label">Sign-off path</h2>
        <ol class="approval-steps approval-steps-page">
          <li v-for="step in data.steps" :key="step.position">
            <div class="approval-step-head">
              <span class="approval-step-number" aria-hidden="true">{{ step.position }}</span>
              <strong>{{ step.name }}</strong>
              <span v-if="step.position === data.steps.length" class="status is-closed">Final approval</span>
            </div>
            <p class="hint">{{ step.kind === 'group' ? step.approver + ' · ' : '' }}{{ step.mode === 'all' ? 'Everyone approves' : 'Any one approves' }}</p>
            <ul class="approval-approvers">
              <li v-for="person in step.people" :key="person"><span>{{ person }}</span></li>
              <li v-if="!step.people.length" class="muted">Nobody in this group. Admins approve instead.</li>
            </ul>
          </li>
        </ol>
        <p class="hint">The person who asked never approves their own change. If a step has nobody else eligible, the workspace's admins approve it.</p>

        <h2 class="record-label approval-gap">Used by</h2>
        <ul v-if="data.usedBy.length" class="approval-used">
          <li v-for="rule in data.usedBy" :key="rule.id"><span>{{ ruleLine(rule) }}</span><span class="meta">{{ rule.module }}<template v-if="!rule.active"> · off</template><template v-if="rule.orphaned"> · no longer offered</template></span></li>
        </ul>
        <p v-else class="hint">No rule uses this profile yet. Pick it for a record under Approvals → Rules.</p>
      </section>

      <aside class="record-related" aria-label="Summary and activity">
        <section aria-labelledby="profile-summary">
          <h2 id="profile-summary" class="record-label">Last 90 days</h2>
          <dl class="record-props approval-summary">
            <div class="prop"><dt>Waiting</dt><dd>{{ data.summary.waiting }}</dd></div>
            <div class="prop"><dt>Approved</dt><dd>{{ data.summary.approved }}<template v-if="approvedShare !== null"> · {{ approvedShare }}%</template></dd></div>
            <div class="prop"><dt>Rejected</dt><dd>{{ data.summary.rejected }}</dd></div>
            <div class="prop"><dt>Typical time to decide</dt><dd>{{ duration(data.summary.medianSeconds) }}</dd></div>
          </dl>
        </section>
        <section aria-labelledby="profile-requests">
          <h2 id="profile-requests" class="record-label">Requests</h2>
          <ul v-if="data.requests.length" class="approval-feed">
            <li v-for="row in data.requests" :key="row.id">
              <a :href="url('approvals', row.id)" @click.prevent="openRequest(row.id)">{{ changeTitle(row) }}</a>
              <span class="meta">{{ row.recordLabel }} · {{ row.requestedBy }} · <time :datetime="row.requestedAt" :title="stamp(row.requestedAt)">{{ ago(row.requestedAt) }}</time></span>
              <span class="status" :class="statusTone[row.status]">{{ statusLabels[row.status] }}</span>
            </li>
          </ul>
          <p v-else class="hint">No requests have gone through it yet.</p>
        </section>
        <section aria-labelledby="profile-updates">
          <h2 id="profile-updates" class="record-label">Updates</h2>
          <ul v-if="data.updates.length" class="approval-feed">
            <li v-for="(update, index) in data.updates" :key="index"><span>{{ update.summary }}</span>
              <span class="meta">{{ update.actor }} · <time :datetime="update.at" :title="stamp(update.at)">{{ ago(update.at) }}</time></span></li>
          </ul>
          <p v-else class="hint">No changes recorded yet.</p>
        </section>
      </aside>
    </div>

    <ApprovalProfileEditor v-if="editing && draft" :tenant="tenant" :initial="draft"
      @close="editing = false" @saved="editing = false; load()" @deleted="editing = false; emit('navigate', back)" />
  </div>
</template>
