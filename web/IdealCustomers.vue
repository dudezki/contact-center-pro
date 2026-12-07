<script setup lang="ts">
// The Ideal customers view of the Companies page (docs/24-companies.md, "Ideal customers"): the workspace's own ideal
// customer profiles. Each says what a good-fit company looks like (industries, sizes, regions, the job titles to
// reach) and how to talk to it (pains, value, talk track, disqualifiers), with how many companies in the CRM fit it now.
// Everyone with CRM access reads them; admins and managers (canManage) add, edit and delete them in the shared drawer.
// A campaign's own profile, for the client it works for, lives on the campaign's Setup tab instead.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import TagInput from './TagInput.vue';
import { api, ApiError, type IcpList, type IcpProfile } from './api';
import { confirmAction } from './confirm';
import { sizeText } from './fit';
import { toast } from './toasts';

const props = defineProps<{ tenant: string; industries: string[] }>();
const emit = defineEmits<{ changed: [] }>();

const data = ref<IcpList>();
const problem = ref('');
const editing = ref<IcpProfile | 'new' | null>(null);
const busy = ref(false);
const formProblem = ref('');
type Form = Omit<IcpProfile, 'id' | 'updatedAt' | 'strong' | 'partial'>;
const blank = (): Form => ({ name: '', description: '', industries: [], companySizes: [], regions: [], jobTitles: [],
  painPoints: '', valueProposition: '', talkTrack: '', disqualifiers: '' });
const form = ref<Form>(blank());
let controller = new AbortController();
const base = () => `/api/tenants/${props.tenant}/icp-profiles`;

async function load() {
  controller.abort(); controller = new AbortController();
  const signal = controller.signal;
  try {
    const next = await api<IcpList>(base(), 'GET', {}, signal);
    if (signal.aborted) return;
    data.value = next; problem.value = '';
  } catch (reason) {
    if (signal.aborted) return;
    problem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
  }
}

function open(profile: IcpProfile | 'new') {
  const { id: _id, updatedAt: _at, strong: _s, partial: _p, ...fields } = profile === 'new' ? { ...blank(), id: '', updatedAt: '', strong: 0, partial: 0 } : profile;
  form.value = { ...fields, industries: [...fields.industries], companySizes: [...fields.companySizes], regions: [...fields.regions], jobTitles: [...fields.jobTitles] };
  formProblem.value = '';
  editing.value = profile;
}
const toggleSize = (size: string) => {
  const list = form.value.companySizes;
  form.value.companySizes = (data.value?.sizes ?? []).filter((item) => item === size ? !list.includes(item) : list.includes(item));
};
// Workspace industries not yet in the profile, offered as one-click additions under the field.
const suggestions = () => props.industries.filter((name) => !form.value.industries.some((item) => item.toLowerCase() === name.toLowerCase())).slice(0, 8);

async function save() {
  if (busy.value || !editing.value) return;
  busy.value = true; formProblem.value = '';
  try {
    const existing = editing.value === 'new' ? null : editing.value;
    await api(existing ? `${base()}/${existing.id}` : base(), existing ? 'PUT' : 'POST', form.value);
    toast.success(existing ? `${form.value.name.trim()} saved.` : `${form.value.name.trim()} added to ideal customers.`);
    editing.value = null;
    await load();
    emit('changed');
  } catch (reason) {
    formProblem.value = reason instanceof ApiError ? reason.message : 'Connection interrupted. Nothing was saved.';
  } finally { busy.value = false; }
}
async function remove(profile: IcpProfile) {
  if (!(await confirmAction({ title: `Delete ${profile.name}?`, body: 'Companies stop being scored against it, and contacts lose its talking points. Campaign profiles are not affected.',
    confirmLabel: 'Delete profile', danger: true }))) return;
  try {
    await api(`${base()}/${profile.id}`, 'DELETE');
    toast.success(`${profile.name} deleted.`);
    editing.value = null;
    await load();
    emit('changed');
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); }
}

onMounted(load);
watch(() => props.tenant, () => { data.value = undefined; editing.value = null; void load(); });
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <p v-if="problem" class="alert" role="alert">{{ problem }} <button class="ghost small" @click="load">Retry</button></p>
  <div v-if="!data && !problem" class="skeleton" role="status"><span class="sr-only">Loading ideal customers…</span><i></i><i></i></div>
  <template v-if="data">
    <div v-if="data.canManage && data.profiles.length" class="icp-head"><button class="primary" type="button" @click="open('new')"><Icon name="plus" />New profile</button></div>
    <ul v-if="data.profiles.length" class="icp-list">
      <li v-for="profile in data.profiles" :key="profile.id" class="icp-card">
        <div class="icp-card-head">
          <span class="icp-mark" aria-hidden="true"><Icon name="target" /></span>
          <div class="icp-title"><h2>{{ profile.name }}</h2><p v-if="profile.description">{{ profile.description }}</p></div>
          <p class="icp-counts"><span class="fit-pill band-strong"><b>{{ profile.strong }}</b>strong</span><span class="fit-pill band-partial"><b>{{ profile.partial }}</b>partial</span></p>
          <button v-if="data.canManage" class="ghost small" type="button" :aria-label="`Edit ${profile.name}`" @click="open(profile)"><Icon name="edit" />Edit</button>
        </div>
        <dl class="icp-criteria">
          <div><dt>Industries</dt><dd><span v-for="item in profile.industries" :key="item" class="queue-tag">{{ item }}</span><span v-if="!profile.industries.length" class="muted">Any</span></dd></div>
          <div><dt>Company size</dt><dd><span v-for="item in profile.companySizes" :key="item" class="queue-tag">{{ sizeText(item) }}</span><span v-if="!profile.companySizes.length" class="muted">Any</span></dd></div>
          <div><dt>Regions</dt><dd><span v-for="item in profile.regions" :key="item" class="queue-tag">{{ item }}</span><span v-if="!profile.regions.length" class="muted">Any</span></dd></div>
          <div><dt>Who to reach</dt><dd><span v-for="item in profile.jobTitles" :key="item" class="queue-tag">{{ item }}</span><span v-if="!profile.jobTitles.length" class="muted">Anyone</span></dd></div>
        </dl>
        <div v-if="profile.painPoints || profile.valueProposition || profile.talkTrack || profile.disqualifiers" class="icp-talk">
          <section v-if="profile.painPoints"><h3>Their pains</h3><p>{{ profile.painPoints }}</p></section>
          <section v-if="profile.valueProposition"><h3>What we offer</h3><p>{{ profile.valueProposition }}</p></section>
          <section v-if="profile.talkTrack"><h3>How to talk to them</h3><p>{{ profile.talkTrack }}</p></section>
          <section v-if="profile.disqualifiers"><h3>Not a fit when</h3><p>{{ profile.disqualifiers }}</p></section>
        </div>
      </li>
    </ul>
    <div v-else class="empty icp-empty">
      <span class="icp-mark" aria-hidden="true"><Icon name="target" /></span>
      <p><strong>No ideal customer profiles yet.</strong> A profile describes the companies this workspace wants as customers. Companies are scored against it, and contacts there get its talking points.</p>
      <button v-if="data.canManage" class="primary" type="button" @click="open('new')"><Icon name="plus" />New profile</button>
    </div>
  </template>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="editing" class="panel-layer">
        <QuickView :title="editing === 'new' ? 'New ideal customer profile' : `Edit ${editing.name}`" :problem="formProblem" @close="editing = null">
          <form id="icp-form" class="side-form" @submit.prevent="save">
            <label>Name<input v-model="form.name" required maxlength="80" autocomplete="off" placeholder="Dental and clinic groups"></label>
            <label>Description <span class="hint">optional</span><textarea v-model="form.description" rows="2" maxlength="500" placeholder="Who they are, in a sentence."></textarea></label>
            <fieldset class="icp-fieldset">
              <legend>What a good fit looks like</legend>
              <label>Industries<TagInput v-model="form.industries" label="Industries" placeholder="Dentistry…" /></label>
              <p v-if="suggestions().length" class="icp-suggest"><span class="hint">Add:</span>
                <button v-for="name in suggestions()" :key="name" type="button" class="cs-chip" @click="form.industries.push(name)">{{ name }}</button></p>
              <div class="icp-sizes" role="group" aria-label="Company size">
                <span class="field-label">Company size</span>
                <span class="cs-chips"><button v-for="size in data?.sizes ?? []" :key="size" type="button" class="cs-chip" :aria-pressed="form.companySizes.includes(size)" @click="toggleSize(size)">{{ sizeText(size) }}</button></span>
              </div>
              <label>Regions<TagInput v-model="form.regions" label="Regions" placeholder="United States, Ontario…" /></label>
              <label>Who to reach<TagInput v-model="form.jobTitles" label="Job titles" placeholder="Office manager…" /></label>
            </fieldset>
            <fieldset class="icp-fieldset">
              <legend>How to talk to them</legend>
              <label>Their pains<textarea v-model="form.painPoints" rows="3" maxlength="2000"></textarea></label>
              <label>What we offer<textarea v-model="form.valueProposition" rows="3" maxlength="2000"></textarea></label>
              <label>Talk track<textarea v-model="form.talkTrack" rows="4" maxlength="4000" placeholder="How to open, what to ask, who decides."></textarea></label>
              <label>Not a fit when<textarea v-model="form.disqualifiers" rows="2" maxlength="1000"></textarea></label>
            </fieldset>
          </form>
          <template #footer>
            <button v-if="editing !== 'new'" class="ghost danger-text icp-delete" type="button" @click="remove(editing)">Delete</button>
            <button class="ghost" type="button" @click="editing = null">Cancel</button>
            <button class="primary" type="submit" form="icp-form" :disabled="busy">{{ busy ? 'Saving…' : editing === 'new' ? 'Add profile' : 'Save profile' }}</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
