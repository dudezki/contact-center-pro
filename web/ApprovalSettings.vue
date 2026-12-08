<script setup lang="ts">
// Settings → Approvals (docs/27-approvals.md), for admins. Rules: per module and record, which actions or fields need
// approval and through which profile. Profiles: the approval flows, each with its own page. Groups: named sets of
// approvers a profile step can use. Only records a module registers on the server (server/approval-registry.ts) and
// this workspace's plan includes are offered; a rule whose record or field a module no longer offers shows as such.
import { computed, ref, watch } from 'vue';
import ApprovalProfileEditor from './ApprovalProfileEditor.vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect from './UiSelect.vue';
import UiSwitch from './UiSwitch.vue';
import { api } from './api';
import { confirmAction } from './confirm';
import { toast } from './toasts';
import { actionLabels, failure, type ApprovalAction, type ApprovalGroup, type ApprovalRule, type ApprovalSettings, type CatalogEntry } from './approvals';

const props = defineProps<{ tenant: string; tab: string; url: (part: string, slug: string) => string }>();
const emit = defineEmits<{ navigate: [url: string] }>();

type Tab = 'rules' | 'profiles' | 'groups';
const tab = computed<Tab>(() => props.tab === 'profiles' || props.tab === 'groups' ? props.tab : 'rules');
const go = (next: Tab) => emit('navigate', next === 'rules' ? `/workspaces/${props.tenant}/approval-rules` : props.url('approval-rules', next));

const data = ref<ApprovalSettings | null>(null);
const problem = ref('');
const moduleFilter = ref('');
let token = 0;

async function load() {
  const mine = ++token;
  problem.value = '';
  try {
    const next = await api<ApprovalSettings>(`/api/tenants/${props.tenant}/approval-settings`);
    if (mine === token) data.value = next;
  } catch (error) {
    if (mine === token) problem.value = failure(error);
  }
}
watch(() => props.tenant, load, { immediate: true });

const modules = computed(() => [...new Set((data.value?.catalog ?? []).map((item) => item.module))]);
const moduleOptions = computed(() => [{ value: '', label: 'All modules' }, ...modules.value.map((name) => ({ value: name, label: name }))]);
const byModule = computed(() => modules.value.filter((name) => !moduleFilter.value || name === moduleFilter.value)
  .map((name) => ({ name, items: data.value!.catalog.filter((item) => item.module === name) })));
const rulesOf = (entity: string) => (data.value?.rules ?? []).filter((rule) => rule.entity === entity && !rule.orphaned);
const orphaned = computed(() => (data.value?.rules ?? []).filter((rule) => rule.orphaned));
const flowName = (id: string | null) => id ? data.value?.flows.find((flow) => flow.id === id)?.name ?? 'Removed profile' : 'Default profile';
const hasDefault = computed(() => data.value?.flows.some((flow) => flow.isDefault) ?? false);

function cell(entity: string, action: ApprovalAction) {
  const rule = rulesOf(entity).find((item) => item.action === action && !item.field);
  return rule ? { on: rule.active, flow: flowName(rule.flowId) } : null;
}
const fieldRules = (entity: string) => rulesOf(entity).filter((rule) => rule.field);

// ---- The setup drawer for one record ----
type Line = { action: ApprovalAction; field: string | null; on: boolean; flowId: string; savedFlowId: string; ruleId: string | null; active: boolean; removed?: boolean };
const editing = ref<CatalogEntry | null>(null);
const lines = ref<Line[]>([]);
const addField = ref('');
const drawerProblem = ref('');
const busy = ref(false);

function setUp(item: CatalogEntry) {
  const existing = rulesOf(item.entity);
  lines.value = item.actions.map((action) => {
    const rule = existing.find((candidate) => candidate.action === action && !candidate.field);
    return { action, field: null, on: !!rule?.active, flowId: rule?.flowId ?? '', savedFlowId: rule?.flowId ?? '', ruleId: rule?.id ?? null, active: rule?.active ?? false };
  });
  for (const rule of existing.filter((candidate) => candidate.field)) {
    lines.value.push({ action: 'update', field: rule.field, on: rule.active, flowId: rule.flowId ?? '', savedFlowId: rule.flowId ?? '', ruleId: rule.id, active: rule.active });
  }
  addField.value = '';
  drawerProblem.value = '';
  editing.value = item;
}
const flowOptions = computed(() => [
  { value: '', label: 'Default profile', detail: hasDefault.value ? data.value!.flows.find((flow) => flow.isDefault)!.name : 'None set: admins approve' },
  ...(data.value?.flows ?? []).map((flow) => ({ value: flow.id, label: flow.name, detail: `${flow.steps.length} ${flow.steps.length === 1 ? 'step' : 'steps'}` }))
]);
const fieldLabel = (key: string | null) => editing.value?.fields.find((field) => field.key === key)?.label ?? key ?? '';
const fieldOptions = computed(() => (editing.value?.fields ?? []).filter((field) => !lines.value.some((line) => line.field === field.key && !line.removed))
  .map((field) => ({ value: field.key, label: field.label })));
const actionLines = computed(() => lines.value.filter((line) => !line.field));
const fieldLines = computed(() => lines.value.filter((line) => line.field && !line.removed));
const actionText: Record<ApprovalAction, string> = { create: 'Adding one needs approval', update: 'Any edit needs approval', delete: 'Deleting one needs approval' };
// A request kind always needs a decision: the switch only chooses a profile instead of its default approvers.
const lineText = (line: Line) => editing.value?.always && line.action === 'create' ? 'Route through a profile' : actionText[line.action];
const lineDetail = (line: Line) => editing.value?.always && line.action === 'create' ? 'Off: its default approvers decide'
  : line.action === 'update' ? 'Every edit, whichever field changes' : undefined;
watch(addField, (key) => {
  if (!key) return;
  const earlier = lines.value.find((line) => line.field === key);
  if (earlier) { earlier.removed = false; earlier.on = true; addField.value = ''; return; }
  lines.value.push({ action: 'update', field: key, on: true, flowId: '', savedFlowId: '', ruleId: null, active: false });
  addField.value = '';
});

async function saveSetup() {
  const item = editing.value;
  if (!item || busy.value) return;
  busy.value = true;
  drawerProblem.value = '';
  const base = `/api/tenants/${props.tenant}/approval-rules`;
  try {
    for (const line of lines.value) {
      const body = { entity: item.entity, action: line.action, field: line.field, flowId: line.flowId || null, active: true };
      // Off keeps the rule (and its profile choice) switched off; Remove deletes it.
      if (line.removed) { if (line.ruleId) await api(`${base}/${line.ruleId}`, 'DELETE'); }
      else if (!line.ruleId) { if (line.on) await api(base, 'POST', body); }
      else if (line.on !== line.active || line.flowId !== line.savedFlowId) await api(`${base}/${line.ruleId}`, 'PATCH', { ...body, active: line.on });
    }
    toast.success(`${item.label} approvals saved. They apply to changes saved from now on.`);
    editing.value = null;
  } catch (error) {
    drawerProblem.value = failure(error);
  } finally {
    busy.value = false;
    await load();
    if (editing.value) setUp(editing.value);
  }
}

async function dropRule(rule: ApprovalRule) {
  if (!(await confirmAction({ title: 'Remove this rule?', body: 'It no longer matches anything this workspace can change.', confirmLabel: 'Remove', danger: true }))) return;
  try { await api(`/api/tenants/${props.tenant}/approval-rules/${rule.id}`, 'DELETE'); toast.success('Rule removed.'); }
  catch (error) { toast.error(failure(error)); }
  await load();
}

// ---- Profiles ----
const creating = ref(false);
const openProfile = (id: string) => emit('navigate', props.url('approval-profiles', id));
const stepLine = (flow: ApprovalSettings['flows'][number]) => flow.steps.map((step) => step.approver).join(' → ');

// ---- Groups ----
const group = ref<{ id: string | null; name: string; description: string; memberIds: string[] } | null>(null);
const groupProblem = ref('');
const memberSearch = ref('');
const editGroup = (item: ApprovalGroup | null) => {
  groupProblem.value = '';
  memberSearch.value = '';
  group.value = item ? { id: item.id, name: item.name, description: item.description, memberIds: [...item.memberIds] } : { id: null, name: '', description: '', memberIds: [] };
};
const people = computed(() => (data.value?.people ?? []).filter((person) => !memberSearch.value || person.name.toLowerCase().includes(memberSearch.value.toLowerCase())));
const usedBy = (id: string) => (data.value?.flows ?? []).filter((flow) => flow.steps.some((step) => step.groupId === id)).map((flow) => flow.name);

async function saveGroup() {
  const draft = group.value;
  if (!draft || busy.value) return;
  if (!draft.name.trim()) { groupProblem.value = 'Give the group a name.'; return; }
  if (!draft.memberIds.length) { groupProblem.value = 'Add at least one person.'; return; }
  busy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/approval-groups${draft.id ? '/' + draft.id : ''}`, draft.id ? 'PATCH' : 'POST',
      { name: draft.name, description: draft.description, memberIds: draft.memberIds });
    toast.success(draft.id ? 'Group saved. Open requests keep the approvers they were given.' : 'Group created.');
    group.value = null;
    await load();
  } catch (error) {
    groupProblem.value = failure(error);
  } finally {
    busy.value = false;
  }
}

async function deleteGroup() {
  const draft = group.value;
  if (!draft?.id) return;
  if (!(await confirmAction({ title: `Delete ${draft.name}?`, confirmLabel: 'Delete group', danger: true, typeToConfirm: draft.name, matchCase: false }))) return;
  busy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/approval-groups/${draft.id}`, 'DELETE');
    toast.success('Group deleted.');
    group.value = null;
    await load();
  } catch (error) {
    groupProblem.value = failure(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="page approval-settings">
    <div class="list-head bleed">
      <div class="list-tabs" role="group" aria-label="Approval settings">
        <button type="button" class="list-tab" :aria-pressed="tab === 'rules'" @click="go('rules')">Rules<span v-if="data" class="list-tab-count">{{ data.rules.length }}</span></button>
        <button type="button" class="list-tab" :aria-pressed="tab === 'profiles'" @click="go('profiles')">Profiles<span v-if="data" class="list-tab-count">{{ data.flows.length }}</span></button>
        <button type="button" class="list-tab" :aria-pressed="tab === 'groups'" @click="go('groups')">Groups<span v-if="data" class="list-tab-count">{{ data.groups.length }}</span></button>
      </div>
      <button v-if="tab === 'profiles'" class="primary small" type="button" @click="creating = true"><Icon name="plus" />New profile</button>
      <button v-else-if="tab === 'groups'" class="primary small" type="button" @click="editGroup(null)"><Icon name="plus" />New group</button>
    </div>

    <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" type="button" @click="load">Retry</button></p>
    <div v-else-if="!data" class="skeleton" role="status"><span class="sr-only">Loading…</span><i></i><i></i><i></i></div>

    <template v-else-if="tab === 'rules'">
      <div class="list-bar bleed">
        <span class="text-filter"><span class="text-filter-label">Module</span><UiSelect v-model="moduleFilter" variant="chip" label="Module" :options="moduleOptions" /></span>
        <span class="hint list-bar-hint">Anything without a rule saves at once, as it does today.</span>
      </div>
      <p v-if="!hasDefault && data.rules.some((rule) => !rule.flowId)" class="alert" role="status">No default profile is set, so rules that use the default go to this workspace's admins.
        <button class="link-button" type="button" @click="go('profiles')">Set one up</button></p>
      <section v-for="mod in byModule" :key="mod.name" class="approval-module" :aria-labelledby="'module-' + mod.name">
        <h2 :id="'module-' + mod.name" class="record-label">{{ mod.name }}</h2>
        <div class="table-wrap bleed"><table v-cards class="inbox approval-rules-table">
          <thead><tr>
            <th scope="col">Record</th><th scope="col">Add</th><th scope="col">Edit any field</th><th scope="col">Delete</th>
            <th scope="col" class="hide-sm">Specific fields</th><th scope="col" class="view-col"><span class="sr-only">Set up</span></th>
          </tr></thead>
          <tbody><tr v-for="item in mod.items" :key="item.entity">
            <td><span class="subject">{{ item.label }}</span></td>
            <td v-for="action in (['create', 'update', 'delete'] as const)" :key="action">
              <span v-if="!item.actions.includes(action)" class="muted" :title="'Not offered for ' + item.label.toLowerCase()">n/a</span>
              <span v-else-if="cell(item.entity, action)" class="approval-cell"><span class="status" :class="cell(item.entity, action)!.on ? 'is-pending' : 'is-canceled'">{{ cell(item.entity, action)!.on ? 'Needs approval' : 'Rule off' }}</span><span class="meta">{{ cell(item.entity, action)!.flow }}</span></span>
              <span v-else-if="item.always" class="approval-cell"><span class="status is-pending">Always</span><span class="meta">Its default approvers</span></span>
              <span v-else class="muted">Saves at once</span>
            </td>
            <td class="hide-sm">
              <span v-if="fieldRules(item.entity).length" class="approval-cell"><span>{{ fieldRules(item.entity).map((rule) => rule.fieldLabels[0] + (rule.active ? '' : ' (off)')).join(', ') }}</span>
                <span class="meta">{{ [...new Set(fieldRules(item.entity).map((rule) => flowName(rule.flowId)))].join(', ') }}</span></span>
              <span v-else class="muted">None</span>
            </td>
            <td class="view-col"><button class="view-button" type="button" :aria-label="'Set up approvals for ' + item.label" data-tip="Set up" @click="setUp(item)"><Icon name="edit" /></button></td>
          </tr></tbody>
        </table></div>
      </section>
      <p v-if="!byModule.length" class="empty">No module in this workspace's plan offers approvals yet.</p>
      <section v-if="orphaned.length" class="approval-module" aria-labelledby="orphaned-rules">
        <h2 id="orphaned-rules" class="record-label">No longer offered</h2>
        <p class="hint">A module stopped offering these records or fields, so the rules match nothing. Remove them when you are ready.</p>
        <ul class="approval-orphans">
          <li v-for="rule in orphaned" :key="rule.id"><span>{{ rule.entityLabel }} · {{ actionLabels[rule.action] }}<template v-if="rule.field"> · {{ rule.fieldLabels[0] }}</template></span>
            <button class="ghost small" type="button" @click="dropRule(rule)">Remove</button></li>
        </ul>
      </section>
    </template>

    <template v-else-if="tab === 'profiles'">
      <div v-if="data.flows.length" class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Profile</th><th scope="col">Steps</th><th scope="col" class="hide-sm">Owner</th><th scope="col" class="numeric">Rules</th><th scope="col" class="view-col"><span class="sr-only">Open</span></th></tr></thead>
        <tbody><tr v-for="flow in data.flows" :key="flow.id">
          <td><a class="subject" :href="url('approval-profiles', flow.id)" @click.prevent="openProfile(flow.id)">{{ flow.name }}</a>
            <span class="meta"><span v-if="flow.isDefault" class="status is-closed">Default</span><span v-if="flow.description" class="cell-clip">{{ flow.description }}</span></span></td>
          <td><span>{{ flow.steps.length }} {{ flow.steps.length === 1 ? 'step' : 'steps' }}</span><span class="meta cell-clip">{{ stepLine(flow) }}</span></td>
          <td class="hide-sm">{{ flow.owner ?? '–' }}</td>
          <td class="numeric">{{ flow.ruleCount }}</td>
          <td class="view-col"><button class="view-button" type="button" :aria-label="'Open ' + flow.name" data-tip="Open" @click="openProfile(flow.id)"><Icon name="arrow" /></button></td>
        </tr></tbody>
      </table></div>
      <p v-else class="empty">No approval profiles yet. A profile is the sign-off path a change takes: who approves, in what order.</p>
    </template>

    <template v-else>
      <div v-if="data.groups.length" class="table-wrap bleed"><table v-cards class="inbox">
        <thead><tr><th scope="col">Group</th><th scope="col">People</th><th scope="col" class="hide-sm">Used by</th><th scope="col" class="view-col"><span class="sr-only">Edit</span></th></tr></thead>
        <tbody><tr v-for="item in data.groups" :key="item.id">
          <td><span class="subject">{{ item.name }}</span><span v-if="item.description" class="meta cell-clip">{{ item.description }}</span></td>
          <td><span class="cell-clip">{{ item.members.join(', ') }}</span></td>
          <td class="hide-sm"><span class="cell-clip" :class="{ muted: !usedBy(item.id).length }">{{ usedBy(item.id).join(', ') || 'No profile yet' }}</span></td>
          <td class="view-col"><button class="view-button" type="button" :aria-label="'Edit ' + item.name" data-tip="Edit" @click="editGroup(item)"><Icon name="edit" /></button></td>
        </tr></tbody>
      </table></div>
      <p v-else class="empty">No approver groups yet. A group lets a step go to a set of people, such as finance leads.</p>
    </template>

    <Teleport to="body">
      <Transition name="slide" appear>
        <div v-if="editing" class="panel-layer">
          <QuickView :title="editing.label + ' approvals'" :problem="drawerProblem" wide @close="editing = null">
            <template #eyebrow>{{ editing.module }}</template>
            <section class="side-section">
              <h3>Whole record</h3>
              <ul class="approval-lines">
                <li v-for="line in actionLines" :key="line.action">
                  <UiSwitch v-model="line.on" :label="lineText(line)" :detail="lineDetail(line)" />
                  <UiSelect v-if="line.on || line.ruleId" v-model="line.flowId" :label="actionLabels[line.action] + ' profile'" :options="flowOptions" show-detail />
                </li>
              </ul>
            </section>
            <section v-if="editing.actions.includes('update') && editing.fields.length" class="side-section">
              <h3>Specific fields</h3>
              <p class="hint">An edit needs approval only when one of these fields changes. Each can go through its own profile.</p>
              <ul class="approval-lines">
                <li v-for="line in fieldLines" :key="line.field!">
                  <UiSwitch v-model="line.on" :label="fieldLabel(line.field)" detail="Changing it needs approval" />
                  <span class="approval-line-pick">
                    <UiSelect v-model="line.flowId" :label="fieldLabel(line.field) + ' profile'" :options="flowOptions" show-detail />
                    <button class="ghost small" type="button" :aria-label="'Remove the ' + fieldLabel(line.field) + ' rule'" @click="line.removed = true">Remove</button>
                  </span>
                </li>
              </ul>
              <UiSelect v-if="fieldOptions.length" v-model="addField" label="Add a field" :options="fieldOptions" placeholder="Add a field…" />
            </section>
            <template #footer>
              <button class="ghost" type="button" @click="editing = null">Cancel</button>
              <button class="primary" type="button" :disabled="busy" @click="saveSetup">{{ busy ? 'Saving…' : 'Save' }}</button>
            </template>
          </QuickView>
        </div>
      </Transition>
      <Transition name="slide" appear>
        <div v-if="group" class="panel-layer">
          <QuickView :title="group.id ? 'Edit group' : 'New approver group'" :problem="groupProblem" @close="group = null">
            <form id="approval-group-form" class="side-form" @submit.prevent="saveGroup">
              <label>Name<input v-model="group.name" maxlength="60" required></label>
              <label>Description<textarea v-model="group.description" rows="2" maxlength="300"></textarea></label>
              <fieldset class="approval-members">
                <legend>People <span class="hint">{{ group.memberIds.length }} chosen</span></legend>
                <input v-model="memberSearch" type="search" placeholder="Find a person" aria-label="Find a person">
                <label v-for="person in people" :key="person.id" class="check"><input v-model="group.memberIds" type="checkbox" :value="person.id">{{ person.name }} <span class="hint">{{ person.role }}</span></label>
              </fieldset>
            </form>
            <template #footer>
              <button v-if="group.id" class="ghost danger-text" type="button" :disabled="busy || !!usedBy(group.id).length"
                :title="usedBy(group.id).length ? 'Profiles use this group: ' + usedBy(group.id).join(', ') : undefined" @click="deleteGroup">Delete</button>
              <button class="ghost" type="button" @click="group = null">Cancel</button>
              <button class="primary" type="submit" form="approval-group-form" :disabled="busy">{{ busy ? 'Saving…' : 'Save group' }}</button>
            </template>
          </QuickView>
        </div>
      </Transition>
    </Teleport>

    <ApprovalProfileEditor v-if="creating" :tenant="tenant" :initial="null" @close="creating = false"
      @saved="(id) => { creating = false; openProfile(id); }" />
  </div>
</template>
