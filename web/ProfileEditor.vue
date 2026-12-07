<script setup lang="ts">
// The Edit profile drawer of a company or contact page (docs/24-companies.md, "Editing a profile"): the record's
// photo, its name and its web pages in one place, opened from the pencil beside the name. The photo applies as soon
// as it is picked or removed (the browser crops and scales it, and the page's CSP has no blob: images to preview it
// first); the name and pages save together with Save, as one PATCH of only what changed. The server checks every
// value and the caller's permission again.
import { ref } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import { api, ApiError, uploadRecordPhoto } from './api';
import { initials as nameInitials } from './chat';
import { confirmAction } from './confirm';
import { toast } from './toasts';

export type ProfileLink = { key: string; label: string; icon: string; value: string | null; placeholder: string };
const props = defineProps<{ tenant: string; kind: 'companies' | 'contacts'; id: string; name: string; photo: string | null; links: ProfileLink[] }>();
const emit = defineEmits<{ close: []; saved: []; photo: [url: string | null] }>();

const form = ref({ name: props.name, ...Object.fromEntries(props.links.map((link) => [link.key, link.value ?? ''])) } as Record<string, string>);
const busy = ref(false);
const problem = ref('');
const picture = ref(props.photo);
const pictureBusy = ref(false);
const fileInput = ref<HTMLInputElement>();
const failed = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

async function pick() {
  const file = fileInput.value?.files?.[0];
  if (fileInput.value) fileInput.value.value = '';
  if (!file) return;
  pictureBusy.value = true;
  try {
    picture.value = await uploadRecordPhoto(props.tenant, props.kind, props.id, file);
    emit('photo', picture.value);
    toast.success('Photo updated.');
  } catch (reason) { toast.error(failed(reason)); }
  finally { pictureBusy.value = false; }
}
async function removePicture() {
  if (!(await confirmAction({ title: 'Remove this photo?', body: 'Initials show instead.', confirmLabel: 'Remove photo', danger: true }))) return;
  pictureBusy.value = true;
  try {
    await api(`/api/tenants/${props.tenant}/${props.kind}/${props.id}/photo`, 'DELETE');
    picture.value = null;
    emit('photo', null);
    toast.success('Photo removed.');
  } catch (reason) { toast.error(failed(reason)); }
  finally { pictureBusy.value = false; }
}

async function save() {
  if (busy.value) return;
  // Only what changed is sent, so an untouched page never trips its address check. An emptied page clears it.
  const before: Record<string, string> = { name: props.name, ...Object.fromEntries(props.links.map((link) => [link.key, link.value ?? ''])) };
  const changes = Object.fromEntries(Object.entries(form.value).map(([key, value]) => [key, value.trim()])
    .filter(([key, value]) => value !== before[key]).map(([key, value]) => [key, key === 'name' || value ? value : null]));
  if (!Object.keys(changes).length) { emit('close'); return; }
  busy.value = true; problem.value = '';
  try {
    await api(`/api/tenants/${props.tenant}/${props.kind}/${props.id}`, 'PATCH', changes);
    toast.success(`${form.value.name.trim()} saved.`);
    emit('saved');
  } catch (reason) { problem.value = failed(reason); }
  finally { busy.value = false; }
}
</script>

<template>
  <QuickView title="Edit profile" :problem="problem" @close="emit('close')">
    <form id="profile-edit-form" class="side-form" @submit.prevent="save">
      <div class="profile-photo">
        <img v-if="picture" class="record-avatar" :class="{ 'company-avatar': kind === 'companies' }" :src="picture" alt="">
        <span v-else class="record-avatar" :class="{ 'company-avatar': kind === 'companies' }" aria-hidden="true">{{ nameInitials(form.name || name) }}</span>
        <div>
          <span class="field-label">{{ kind === 'companies' ? 'Logo' : 'Photo' }}</span>
          <p class="hint">PNG, JPEG or WebP. Cropped to a square. Changes right away.</p>
          <span class="profile-photo-actions">
            <button type="button" class="ghost small" :disabled="pictureBusy" @click="fileInput?.click()"><Icon name="image" />{{ pictureBusy ? 'Saving…' : picture ? 'Replace' : 'Upload' }}</button>
            <button v-if="picture" type="button" class="ghost small danger-text" :disabled="pictureBusy" @click="removePicture">Remove</button>
          </span>
          <input ref="fileInput" type="file" class="sr-only" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-hidden="true" @change="pick">
        </div>
      </div>
      <label>Name<input v-model="form.name" required maxlength="120" autocomplete="off"></label>
      <fieldset class="icp-fieldset">
        <legend>Web and social</legend>
        <label v-for="link in links" :key="link.key">{{ link.label }} <span class="hint">optional</span>
          <span class="field-icon"><Icon :name="link.icon" /><input v-model="form[link.key]" type="url" inputmode="url" maxlength="200" autocomplete="off" :placeholder="link.placeholder"></span>
        </label>
      </fieldset>
    </form>
    <template #footer>
      <button class="ghost" type="button" @click="emit('close')">Cancel</button>
      <button class="primary" type="submit" form="profile-edit-form" :disabled="busy">{{ busy ? 'Saving…' : 'Save' }}</button>
    </template>
  </QuickView>
</template>
