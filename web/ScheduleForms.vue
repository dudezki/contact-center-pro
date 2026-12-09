<script setup lang="ts">
// The three Schedule templates drawers (docs/28-attendance-payroll.md): a template (new, edit, or a variant of one),
// assigning a template to people or a team from a date, and overriding one person's one day. Shared by the list
// (web/ScheduleTemplates.vue) and a template's profile (web/ScheduleTemplateProfile.vue). The server decides who may
// save; these only shape the request.
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import UiSwitch from './UiSwitch.vue';
import { api, ApiError } from './api';
import { toast } from './toasts';
import { templateCode, weekdayLabel, weekdayNames } from './schedule-code';

export type TemplateRef = { id: string; code: string; name: string; active: boolean; starts: string; ends: string; deptCode: string; variant: number;
  weekdays: number[]; breakMinutes: number; graceMinutes: number; absentAfterMinutes: number; seq?: number };
export type Options = { templates: TemplateRef[]; people: { id: string; name: string }[]; teams: { id: string; name: string }[]; departments: string[]; today: string };
export type FormRequest =
  | { kind: 'template'; template?: TemplateRef; variantOf?: TemplateRef }
  | { kind: 'assign'; templateId?: string }
  | { kind: 'override'; userId?: string; templateId?: string };

const props = defineProps<{ tenant: string; request: FormRequest; options: Options }>();
const emit = defineEmits<{ close: []; saved: [result: { slug?: string }] }>();
const base = computed(() => `/api/tenants/${props.tenant}`);
const busy = ref(false);
const problem = ref('');
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

// ---------- Template ----------
type TemplateForm = { id: string | null; seq: number | null; name: string; deptCode: string; variant: number; starts: string; ends: string; breakMinutes: number;
  weekdays: number[]; graceMinutes: number; absentAfterMinutes: number; active: boolean };
const template = ref<TemplateForm>();
const assign = ref<{ templateId: string; target: 'people' | 'team'; userIds: string[]; teamId: string; startsOn: string }>();
const override = ref<{ userId: string; day: string; kind: 'template' | 'custom' | 'rest'; templateId: string; starts: string; ends: string; breakMinutes: number; reason: string }>();

watch(() => props.request, (request) => {
  problem.value = '';
  template.value = assign.value = override.value = undefined;
  if (request.kind === 'template') {
    const from = request.template ?? request.variantOf;
    template.value = from
      ? { id: request.template?.id ?? null, seq: request.template?.seq ?? null, name: from.name + (request.variantOf ? ' (variant)' : ''), deptCode: from.deptCode,
          variant: request.variantOf ? nextVariant(request.variantOf) : from.variant, starts: from.starts, ends: from.ends, breakMinutes: from.breakMinutes,
          weekdays: [...from.weekdays], graceMinutes: from.graceMinutes, absentAfterMinutes: from.absentAfterMinutes, active: request.template?.active ?? true }
      : { id: null, seq: null, name: '', deptCode: props.options.departments[0] ?? 'OPS', variant: 0, starts: '08:00', ends: '17:00', breakMinutes: 60,
          weekdays: [1, 2, 3, 4, 5], graceMinutes: 5, absentAfterMinutes: 240, active: true };
  } else if (request.kind === 'assign') {
    assign.value = { templateId: request.templateId ?? activeTemplates.value[0]?.id ?? '', target: 'people', userIds: [], teamId: '', startsOn: props.options.today };
  } else {
    override.value = { userId: request.userId ?? '', day: props.options.today, kind: request.templateId ? 'template' : 'custom', templateId: request.templateId ?? '',
      starts: '09:00', ends: '18:00', breakMinutes: 60, reason: '' };
  }
}, { immediate: true });

// The next free variant among templates with the same department and hours.
function nextVariant(of: TemplateRef) {
  const taken = props.options.templates.filter((item) => item.deptCode === of.deptCode && item.starts === of.starts && item.ends === of.ends).map((item) => item.variant);
  let next = 0;
  while (taken.includes(next) && next < 99) next++;
  return next;
}
const knownDepartments = ['ADM', 'FIN', 'HR', 'IT', 'OPS', 'QA', 'SLS'];
const departmentOptions = computed<SelectOption[]>(() => [...new Set([...props.options.departments, ...knownDepartments, template.value?.deptCode ?? ''].filter(Boolean))]
  .sort().map((code) => ({ value: code, label: code })));
const absentChoices = [30, 60, 120, 180, 240, 300, 360, 480];
const absentOptions = computed<SelectOption[]>(() => [...new Set([...absentChoices, template.value?.absentAfterMinutes ?? 240])].sort((a, b) => a - b)
  .map((minutes) => ({ value: String(minutes), label: minutes < 60 ? `${minutes} minutes after the start` : `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'} after the start` })));
const absentValue = computed({ get: () => String(template.value?.absentAfterMinutes ?? 240), set: (value: string) => { if (template.value) template.value.absentAfterMinutes = Number(value); } });
const preview = computed(() => template.value ? templateCode({ seq: template.value.seq, dept: template.value.deptCode, starts: template.value.starts, ends: template.value.ends, variant: Number(template.value.variant) }) : '');
const paid = computed(() => {
  const form = template.value;
  if (!form) return '';
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const span = ((minutes(form.ends) - minutes(form.starts) + 1440) % 1440 || 1440) - Number(form.breakMinutes || 0);
  return `${Math.floor(span / 60)}h${span % 60 ? ' ' + (span % 60) + 'm' : ''} paid${form.ends <= form.starts ? ', ending the next day' : ''}`;
});
function toggleDay(day: number) {
  const form = template.value;
  if (!form) return;
  form.weekdays = form.weekdays.includes(day) ? form.weekdays.filter((item) => item !== day) : [...form.weekdays, day].sort((a, b) => a - b);
}
async function saveTemplate() {
  const form = template.value;
  if (!form) return;
  if (!form.weekdays.length) { problem.value = 'Pick at least one work day.'; return; }
  busy.value = true; problem.value = '';
  try {
    const body = { name: form.name, deptCode: form.deptCode, variant: Number(form.variant), starts: form.starts, ends: form.ends, breakMinutes: Number(form.breakMinutes),
      weekdays: form.weekdays, graceMinutes: Number(form.graceMinutes), absentAfterMinutes: Number(form.absentAfterMinutes), ...(form.id ? { active: form.active } : {}) };
    const result = await api<{ code: string; slug: string }>(form.id ? `${base.value}/schedule-templates/${form.id}` : `${base.value}/schedule-templates`, form.id ? 'PATCH' : 'POST', body);
    toast.success(`${result.code} saved.`);
    emit('saved', { slug: result.slug });
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

// ---------- Assign ----------
const activeTemplates = computed(() => props.options.templates.filter((item) => item.active));
const templateOptions = computed<SelectOption[]>(() => activeTemplates.value.map((item) => ({ value: item.id, label: item.code, detail: item.name })));
const assignTemplateOptions = computed<SelectOption[]>(() => [...templateOptions.value, { value: 'none', label: 'No template', detail: 'Ends their schedule from this date' }]);
const targetOptions: SelectOption[] = [{ value: 'people', label: 'People' }, { value: 'team', label: 'A team' }];
const teamOptions = computed<SelectOption[]>(() => props.options.teams.map((team) => ({ value: team.id, label: team.name })));
const personOptions = computed<SelectOption[]>(() => props.options.people.map((person) => ({ value: person.id, label: person.name })));
const peopleFilter = ref('');
const shownPeople = computed(() => props.options.people.filter((person) => person.name.toLowerCase().includes(peopleFilter.value.trim().toLowerCase())));
const assignSummary = computed(() => {
  const form = assign.value;
  if (!form) return '';
  const chosen = form.templateId === 'none' ? 'no template' : props.options.templates.find((item) => item.id === form.templateId)?.code ?? 'a template';
  const whom = form.target === 'team' ? (props.options.teams.find((team) => team.id === form.teamId)?.name ?? 'the team') + ' (everyone without their own assignment)'
    : form.userIds.length === 1 ? props.options.people.find((person) => person.id === form.userIds[0])?.name : `${form.userIds.length} people`;
  return `${whom} work ${chosen} from ${form.startsOn}, until their next assignment.`;
});
async function saveAssign() {
  const form = assign.value;
  if (!form) return;
  if (form.target === 'people' && !form.userIds.length) { problem.value = 'Pick at least one person.'; return; }
  if (form.target === 'team' && !form.teamId) { problem.value = 'Pick a team.'; return; }
  busy.value = true; problem.value = '';
  try {
    const result = await api<{ assigned: number }>(`${base.value}/schedule-assignments`, 'POST', {
      templateId: form.templateId === 'none' ? null : form.templateId, startsOn: form.startsOn,
      ...(form.target === 'team' ? { teamId: form.teamId } : { userIds: form.userIds }) });
    toast.success(form.target === 'team' ? 'Team assigned.' : `${result.assigned} ${result.assigned === 1 ? 'person' : 'people'} assigned.`);
    emit('saved', {});
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

// ---------- Override one day ----------
const overrideKinds: SelectOption[] = [{ value: 'template', label: 'Another template' }, { value: 'custom', label: 'Custom hours' }, { value: 'rest', label: 'Rest day' }];
async function saveOverride() {
  const form = override.value;
  if (!form) return;
  if (!form.userId) { problem.value = 'Pick a person.'; return; }
  if (form.kind === 'template' && !form.templateId) { problem.value = 'Pick a template.'; return; }
  busy.value = true; problem.value = '';
  try {
    await api(`${base.value}/schedule-overrides`, 'PUT', { userId: form.userId, day: form.day, kind: form.kind, reason: form.reason,
      ...(form.kind === 'template' ? { templateId: form.templateId } : form.kind === 'custom' ? { starts: form.starts, ends: form.ends, breakMinutes: Number(form.breakMinutes) } : {}) });
    toast.success(`${props.options.people.find((person) => person.id === form.userId)?.name ?? 'Their'} ${form.day} is set.`);
    emit('saved', {});
  } catch (reason) { problem.value = describe(reason); } finally { busy.value = false; }
}

const title = computed(() => props.request.kind === 'assign' ? 'Assign a template' : props.request.kind === 'override' ? 'Override one day'
  : template.value?.id ? `Edit ${props.request.kind === 'template' && props.request.template ? props.request.template.code : 'template'}` : props.request.kind === 'template' && props.request.variantOf ? 'New variant' : 'New template');
</script>

<template>
  <Teleport to="body">
    <Transition name="slide" appear>
      <div class="panel-layer">
        <QuickView :title="title" :problem="problem" @close="emit('close')">
          <form v-if="template" id="schedule-template-form" class="side-form" @submit.prevent="saveTemplate">
            <div class="code-preview" aria-live="polite"><span class="hint">Code</span><span class="mono">{{ preview }}</span></div>
            <label>Name<input v-model="template.name" required maxlength="40" placeholder="For example: Morning shift"></label>
            <div class="pair pair-even">
              <label>Department code<UiSelect v-model="template.deptCode" :options="departmentOptions" label="Department code" /></label>
              <label>Variant<input v-model.number="template.variant" type="number" min="0" max="99" step="1" required></label>
            </div>
            <div class="pair pair-even"><label>Starts<input v-model="template.starts" type="time" required></label><label>Ends<input v-model="template.ends" type="time" required></label></div>
            <label>Break (minutes)<input v-model.number="template.breakMinutes" type="number" min="0" max="180" step="5" required></label>
            <p class="hint">{{ paid }}.</p>
            <fieldset class="day-picks">
              <legend>Work days <span class="hint">{{ template.weekdays.length ? weekdayLabel(template.weekdays) : 'None yet' }}</span></legend>
              <div class="day-pick-row">
                <label v-for="(name, index) in weekdayNames" :key="name" class="day-pick" :class="{ on: template.weekdays.includes(index + 1) }">
                  <input type="checkbox" class="sr-only" :checked="template.weekdays.includes(index + 1)" @change="toggleDay(index + 1)">{{ name }}
                </label>
              </div>
            </fieldset>
            <h3 class="side-subhead">Attendance policy</h3>
            <label>Late after (minutes past the start)<input v-model.number="template.graceMinutes" type="number" min="0" max="120" step="1" required></label>
            <label>Absent after<UiSelect v-model="absentValue" :options="absentOptions" label="Absent after" /></label>
            <p class="hint">With no clock-in by then, the day counts as absent. It never runs past the shift's end.</p>
            <UiSwitch v-if="template.id" v-model="template.active" label="Active" detail="Inactive templates can't be assigned. Assigned ones can't be made inactive." />
          </form>

          <form v-else-if="assign" id="schedule-assign-form" class="side-form" @submit.prevent="saveAssign">
            <label>Template<UiSelect v-model="assign.templateId" :options="assignTemplateOptions" label="Template" show-detail /></label>
            <label>Assign to<UiSelect v-model="assign.target" :options="targetOptions" label="Assign to" /></label>
            <label v-if="assign.target === 'team'">Team<UiSelect v-model="assign.teamId" :options="teamOptions" label="Team" placeholder="Choose a team…" /></label>
            <fieldset v-else class="people-picks">
              <legend>People <span class="hint">{{ assign.userIds.length }} selected</span></legend>
              <input v-model="peopleFilter" type="search" placeholder="Filter people" aria-label="Filter people">
              <div class="people-pick-list">
                <label v-for="person in shownPeople" :key="person.id" class="check"><input v-model="assign.userIds" type="checkbox" :value="person.id"> {{ person.name }}</label>
                <p v-if="!shownPeople.length" class="hint">Nobody matches.</p>
              </div>
            </fieldset>
            <label>Starts on<input v-model="assign.startsOn" type="date" required></label>
            <p class="hint">{{ assignSummary }} A person's own assignment wins over their team's.</p>
          </form>

          <form v-else-if="override" id="schedule-override-form" class="side-form" @submit.prevent="saveOverride">
            <label>Person<UiSelect v-model="override.userId" :options="personOptions" label="Person" placeholder="Choose a person…" /></label>
            <label>Day<input v-model="override.day" type="date" required></label>
            <label>Instead<UiSelect v-model="override.kind" :options="overrideKinds" label="Instead" /></label>
            <label v-if="override.kind === 'template'">Template<UiSelect v-model="override.templateId" :options="templateOptions" label="Template" show-detail placeholder="Choose a template…" /></label>
            <template v-if="override.kind === 'custom'">
              <div class="pair pair-even"><label>Starts<input v-model="override.starts" type="time" required></label><label>Ends<input v-model="override.ends" type="time" required></label></div>
              <label>Break (minutes)<input v-model.number="override.breakMinutes" type="number" min="0" max="180" step="5" required></label>
            </template>
            <label>Reason <span class="hint">optional</span><input v-model="override.reason" maxlength="200" placeholder="For example: covering the late queue"></label>
            <p class="hint">Only this day changes. Leave on that day still wins. Saving again for the same day replaces it.</p>
          </form>

          <template #footer>
            <button class="ghost" type="button" @click="emit('close')">Cancel</button><span class="foot-spacer"></span>
            <button v-if="template" class="primary" type="submit" form="schedule-template-form" :disabled="busy"><Icon name="check" />Save template</button>
            <button v-else-if="assign" class="primary" type="submit" form="schedule-assign-form" :disabled="busy">Assign</button>
            <button v-else class="primary" type="submit" form="schedule-override-form" :disabled="busy">Save day</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
