<script setup lang="ts">
// Quick edit: the pencil next to the magnifier. It opens the same slide-out drawer with a short form for the
// fields a row's owner usually changes. The pencil only shows for roles that may make the change, and the server
// checks role, workspace and every value again on save (PATCH handlers in crm.ts, workspace.ts and control.ts).
// Only the fields that changed are sent.
import Icon from './Icon.vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { api, ApiError, type ContactProfile, type ConversationDetail, type LeadProfile, type Member, type MemberProfile } from './api';
import { leadLabels, openLeadStatuses, roleLabel, segmentLabels } from './labels';
import { toast } from './toasts';
import { confirmAction, confirmDiscard } from './confirm';

export type EditTarget =
  | { kind: 'conversation'; id: string }
  | { kind: 'contact'; slug: string }
  | { kind: 'lead'; slug: string }
  | { kind: 'member'; slug: string };

const props = defineProps<{ tenant: string; target: EditTarget; permissions: string[] }>();
const emit = defineEmits<{ close: []; saved: [message: string] }>();

const problem = ref('');
const busy = ref(false);
const loaded = ref(false);
const heading = ref('Edit');
const id = ref('');
const closed = ref(false);
// The values as loaded, and the form. Saving sends only the keys whose value differs.
const original = ref<Record<string, string | boolean>>({});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- one form serves four record kinds
const form = ref<Record<string, any>>({});
const assignees = ref<SelectOption[]>([]);
const owners = ref<SelectOption[]>([]);
const controller = new AbortController();

const base = `/api/tenants/${props.tenant}`;
const changed = computed(() => Object.keys(form.value).filter((key) => form.value[key] !== original.value[key]));
const statusOptions: SelectOption[] = ['open', 'pending', 'closed'].map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1), dot: 'ink-' + value }));
const leadOptions: SelectOption[] = Object.entries(leadLabels).map(([value, label]) => ({ value, label, dot: 'lead-' + value }));
const segmentOptions: SelectOption[] = Object.entries(segmentLabels).map(([value, label]) => ({ value, label }));
const roleOptions: SelectOption[] = ['admin', 'manager', 'supervisor', 'quality', 'agent', 'viewer', 'finance'].map((value) => ({ value, label: roleLabel(value) }));
const callableOptions: SelectOption[] = [{ value: 'ok', label: 'Callable', dot: 'ink-closed' }, { value: 'dnc', label: 'Do not call', dot: 'ink-open' }];

function start(values: Record<string, string | boolean>) {
  original.value = { ...values };
  form.value = { ...values };
  loaded.value = true;
}

async function load() {
  const target = props.target;
  const get = <T,>(part: string) => api<T>(`${base}/${part}`, 'GET', {}, controller.signal);
  try {
    if (target.kind === 'conversation') {
      const row = await get<ConversationDetail>('conversations/' + target.id);
      if (props.permissions.includes('assign')) {
        const people = await get<Member[]>('members');
        assignees.value = [{ value: '', label: 'Unassigned', icon: 'human' },
          ...people.filter((member) => member.active).map((member) => ({ value: member.id, label: member.name, detail: roleLabel(member.role), avatar: member.name }))];
      }
      id.value = row.id; heading.value = row.subject;
      start({ status: row.status, ...(props.permissions.includes('assign') ? { assignedUserId: row.assignedUserId ?? '' } : {}) });
    } else if (target.kind === 'contact') {
      const { person } = await get<ContactProfile>('contacts/' + target.slug);
      id.value = person.id; heading.value = person.name;
      start({ name: person.name, phone: person.phone, email: person.email ?? '', company: person.company ?? '', title: person.title ?? '',
        segment: person.segment, callable: person.doNotCall ? 'dnc' : 'ok' });
    } else if (target.kind === 'lead') {
      const data = await get<LeadProfile>('leads/' + target.slug);
      id.value = data.lead.id; heading.value = data.lead.name;
      closed.value = !openLeadStatuses.includes(data.lead.status);
      owners.value = [{ value: '', label: 'Unassigned', icon: 'human' }, ...data.owners.map((owner) => ({ value: owner.id, label: owner.name, avatar: owner.name }))];
      start({ status: data.lead.status, ownerId: data.lead.ownerId ?? '' });
    } else {
      const data = await get<MemberProfile>('members/' + target.slug);
      id.value = data.member.id; heading.value = data.member.name;
      closed.value = !data.member.active;
      start({ role: data.member.role, active: data.member.active });
    }
  } catch (reason) {
    if (!controller.signal.aborted) problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

function body(): Record<string, unknown> {
  const kind = props.target.kind;
  const values = form.value;
  if (kind === 'member') return { role: values.role, active: values.active };
  const result: Record<string, unknown> = {};
  for (const key of changed.value) {
    const value = values[key];
    if (kind === 'contact' && key === 'callable') result.doNotCall = value === 'dnc';
    else if (key === 'assignedUserId' || key === 'ownerId') result[key] = value || null;
    else result[key] = typeof value === 'string' ? value.trim() : value;
  }
  return result;
}

async function save() {
  if (busy.value || !changed.value.length) return;
  const kind = props.target.kind;
  const part = { conversation: 'conversations', contact: 'contacts', lead: 'leads', member: 'members' }[kind];
  // Turning a member off removes their access: they are named again before it happens.
  if (kind === 'member' && original.value.active === true && form.value.active === false && !(await confirmAction({
    title: `Remove ${heading.value} from this workspace?`, body: 'They lose access right away and their seat is freed. Their history stays.',
    confirmLabel: 'Remove access', danger: true, typeToConfirm: heading.value, matchCase: false }))) return;
  busy.value = true;
  try {
    await api(`${base}/${part}/${id.value}`, 'PATCH', body());
    original.value = { ...form.value };
    emit('saved', `${heading.value} updated.`);
  } catch (reason) {
    toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.');
  } finally { busy.value = false; }
}

async function close() {
  if (changed.value.length && !(await confirmDiscard())) return;
  emit('close');
}

onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <QuickView :title="heading" :problem="problem" @close="close">
    <template #eyebrow>Quick edit</template>
    <form v-if="loaded" id="quick-edit" class="side-form" @submit.prevent="save">
      <template v-if="target.kind === 'conversation'">
        <label>Status<UiSelect v-model="form.status" label="Status" :options="statusOptions" /></label>
        <label v-if="'assignedUserId' in form">Assignee<UiSelect v-model="form.assignedUserId" label="Assignee" :options="assignees" /></label>
      </template>

      <template v-else-if="target.kind === 'contact'">
        <label>Full name<span class="field-icon"><Icon name="human" /><input v-model="form.name" required maxlength="120" autocomplete="off"></span></label>
        <label>Phone<span class="field-icon"><Icon name="calls" /><input v-model="form.phone" required inputmode="tel" maxlength="30"></span></label>
        <label>Email <span class="hint">optional</span><span class="field-icon"><Icon name="mail" /><input v-model="form.email" type="email" maxlength="254"></span></label>
        <label>Company <span class="hint">optional</span><span class="field-icon"><Icon name="tenants" /><input v-model="form.company" maxlength="120"></span></label>
        <label>Job title <span class="hint">optional</span><span class="field-icon"><Icon name="hr" /><input v-model="form.title" maxlength="120"></span></label>
        <label>Segment<UiSelect v-model="form.segment" label="Segment" :options="segmentOptions" /></label>
        <label>Calling<UiSelect v-model="form.callable" label="Calling preference" :options="callableOptions" />
          <span v-if="form.callable === 'dnc' && original.callable !== 'dnc'" class="hint">They leave every campaign that has not reached them yet.</span></label>
      </template>

      <template v-else-if="target.kind === 'lead'">
        <p v-if="closed" class="hint">Converted and lost leads are final, so this one can no longer change.</p>
        <label>Status<UiSelect v-model="form.status" label="Lead status" :options="leadOptions" :disabled="closed" /></label>
        <label>Owner<UiSelect v-model="form.ownerId" label="Owner" :options="owners" :disabled="closed" /></label>
      </template>

      <template v-else>
        <label>Role<UiSelect v-model="form.role" label="Role" :options="roleOptions" :disabled="closed" /></label>
        <label class="check"><input v-model="form.active" type="checkbox" :disabled="closed"> Active</label>
        <p class="hint">{{ closed ? 'This member has no access. Invite them again to bring them back.' : 'Turning access off signs them out of this workspace within seconds.' }}</p>
      </template>
    </form>
    <div v-else-if="!problem" class="skeleton side-pad" role="status"><span class="sr-only">Loading…</span><i></i><i></i></div>

    <template #footer>
      <button class="ghost" type="button" @click="close">Cancel</button>
      <button class="primary" type="submit" form="quick-edit" :disabled="busy || !loaded || closed || !changed.length">Save changes</button>
    </template>
  </QuickView>
</template>
