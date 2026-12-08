<script setup lang="ts">
// The approval profile drawer (docs/27-approvals.md): a profile's name, purpose and owner, and its ordered steps.
// Each step names a group or one person and whether any one or all of them approve; the last step is the final
// approval. Used to create a profile from Settings → Approvals and to edit one from its page. Steps are saved as a
// whole; requests already open keep the steps they were given.
import { computed, onMounted, reactive, ref } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect from './UiSelect.vue';
import UiSwitch from './UiSwitch.vue';
import { api } from './api';
import { confirmAction } from './confirm';
import { toast } from './toasts';
import { failure, type ApprovalSettings } from './approvals';

export type ProfileDraft = {
  id: string | null; name: string; isDefault: boolean; description: string; reason: string; context: string; ownerId: string | null;
  steps: { name: string; mode: 'any' | 'all'; groupId: string | null; userId: string | null }[];
};

const props = defineProps<{ tenant: string; initial: ProfileDraft | null; ruleCount?: number }>();
const emit = defineEmits<{ close: []; saved: [id: string]; deleted: [] }>();

const draft = reactive<ProfileDraft>(props.initial ? structuredClone({ ...props.initial, steps: props.initial.steps.map((step) => ({ ...step })) })
  : { id: null, name: '', isDefault: false, description: '', reason: '', context: '', ownerId: null, steps: [{ name: 'Final approval', mode: 'any', groupId: null, userId: null }] });
const settings = ref<ApprovalSettings | null>(null);
const problem = ref('');
const busy = ref(false);

onMounted(async () => {
  try { settings.value = await api<ApprovalSettings>(`/api/tenants/${props.tenant}/approval-settings`); }
  catch (error) { problem.value = failure(error); }
});

const approverOptions = computed(() => [
  ...(settings.value?.groups ?? []).map((group) => ({ value: 'g:' + group.id, label: group.name, detail: `Group · ${group.members.length} ${group.members.length === 1 ? 'person' : 'people'}`, icon: 'teams' })),
  ...(settings.value?.people ?? []).map((person) => ({ value: 'u:' + person.id, label: person.name, detail: 'Person · ' + person.role }))
]);
const ownerOptions = computed(() => (settings.value?.people ?? []).map((person) => ({ value: person.id, label: person.name, detail: person.role })));
const modeOptions = [{ value: 'any', label: 'Any one approves' }, { value: 'all', label: 'Everyone approves' }];

const approverOf = (step: ProfileDraft['steps'][number]) => step.groupId ? 'g:' + step.groupId : step.userId ? 'u:' + step.userId : '';
function setApprover(step: ProfileDraft['steps'][number], value: string) {
  step.groupId = value.startsWith('g:') ? value.slice(2) : null;
  step.userId = value.startsWith('u:') ? value.slice(2) : null;
}
function addStep() {
  if (draft.steps.length >= 10) return;
  draft.steps.push({ name: `Step ${draft.steps.length + 1}`, mode: 'any', groupId: null, userId: null });
}
function move(index: number, by: -1 | 1) {
  const [step] = draft.steps.splice(index, 1);
  draft.steps.splice(index + by, 0, step!);
}

async function save() {
  problem.value = '';
  if (!draft.name.trim()) { problem.value = 'Give the profile a name.'; return; }
  if (draft.steps.some((step) => !step.name.trim() || (!step.groupId && !step.userId))) { problem.value = 'Every step needs a name and an approver.'; return; }
  busy.value = true;
  try {
    const body = { name: draft.name, isDefault: draft.isDefault, description: draft.description, reason: draft.reason, context: draft.context,
      ownerId: draft.ownerId ?? undefined, steps: draft.steps };
    const { id } = await api<{ id: string }>(`/api/tenants/${props.tenant}/approval-flows${draft.id ? '/' + draft.id : ''}`, draft.id ? 'PATCH' : 'POST', body);
    toast.success(draft.id ? 'Profile saved. Open requests keep their steps.' : 'Profile created.');
    emit('saved', id);
  } catch (error) {
    problem.value = failure(error);
  } finally {
    busy.value = false;
  }
}

async function remove() {
  if (!draft.id) return;
  if (!(await confirmAction({ title: `Delete ${draft.name}?`, body: 'Requests it already handled keep their history.', confirmLabel: 'Delete profile', danger: true, typeToConfirm: draft.name, matchCase: false }))) return;
  busy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/approval-flows/${draft.id}`, 'DELETE');
    toast.success('Profile deleted.');
    emit('deleted');
  } catch (error) {
    problem.value = failure(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="slide" appear>
      <div class="panel-layer">
        <QuickView :title="draft.id ? 'Edit approval profile' : 'New approval profile'" :problem="problem" wide @close="emit('close')">
          <form id="approval-profile-form" class="side-form" @submit.prevent="save">
            <label>Name<input v-model="draft.name" maxlength="60" required></label>
            <UiSwitch v-model="draft.isDefault" label="Default profile" detail="Rules that name no profile use this one. Only one profile is the default." />
            <label>Purpose<textarea v-model="draft.description" rows="2" maxlength="600" placeholder="What this profile protects"></textarea></label>
            <label>Why it needs sign-off<textarea v-model="draft.reason" rows="2" maxlength="600" placeholder="The risk or policy behind it"></textarea></label>
            <label>Context<textarea v-model="draft.context" rows="2" maxlength="600" placeholder="Anything approvers should know"></textarea></label>
            <UiSelect v-model="draft.ownerId as string" label="Owner" :options="ownerOptions" placeholder="Whoever creates it" show-detail />

            <fieldset class="approval-step-editor">
              <legend>Steps <span class="hint">Run in order. A rejection at any step ends the request.</span></legend>
              <ol>
                <li v-for="(step, index) in draft.steps" :key="index">
                  <div class="approval-step-row">
                    <span class="approval-step-number" aria-hidden="true">{{ index + 1 }}</span>
                    <label class="grow"><span class="sr-only">Step {{ index + 1 }} name</span><input v-model="step.name" maxlength="60" :aria-label="'Step ' + (index + 1) + ' name'"></label>
                    <span v-if="index === draft.steps.length - 1" class="status is-closed">Final approval</span>
                    <span class="approval-step-tools">
                      <button class="ghost icon-button" type="button" :disabled="index === 0" :aria-label="'Move step ' + (index + 1) + ' up'" @click="move(index, -1)"><Icon name="up" /></button>
                      <button class="ghost icon-button" type="button" :disabled="index === draft.steps.length - 1" :aria-label="'Move step ' + (index + 1) + ' down'" @click="move(index, 1)"><Icon name="down" /></button>
                      <button class="ghost icon-button" type="button" :disabled="draft.steps.length === 1" :aria-label="'Remove step ' + (index + 1)" @click="draft.steps.splice(index, 1)"><Icon name="close" /></button>
                    </span>
                  </div>
                  <div class="approval-step-row approval-step-pick">
                    <UiSelect :model-value="approverOf(step)" :label="'Step ' + (index + 1) + ' approver'" :options="approverOptions" placeholder="Choose a group or person" show-detail
                      @update:model-value="(value) => setApprover(step, value)" />
                    <UiSelect v-model="step.mode" :label="'Step ' + (index + 1) + ' rule'" :options="modeOptions" />
                  </div>
                </li>
              </ol>
              <button class="ghost small" type="button" :disabled="draft.steps.length >= 10" @click="addStep"><Icon name="plus" />Add a step</button>
            </fieldset>
          </form>
          <template #footer>
            <button v-if="draft.id" class="ghost danger-text" type="button" :disabled="busy || !!ruleCount" :title="ruleCount ? 'Rules use this profile. Move them to another first.' : undefined" @click="remove">Delete</button>
            <button class="ghost" type="button" @click="emit('close')">Cancel</button>
            <button class="primary" type="submit" form="approval-profile-form" :disabled="busy || !settings">{{ busy ? 'Saving…' : draft.id ? 'Save profile' : 'Create profile' }}</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
