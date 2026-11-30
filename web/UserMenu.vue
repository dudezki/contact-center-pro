<script setup lang="ts">
// The signed-in person at the bottom of the sidebar. Their first name opens a menu that pops up above it:
// profile and settings when the role allows them, the light/dark switch, and sign out.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { currentTheme, toggleTheme } from './theme';

const props = defineProps<{ subject: string; firstName?: string | null; busy?: boolean; canProfile?: boolean; canSettings?: boolean }>();
const emit = defineEmits<{ profile: []; settings: []; signOut: [] }>();

// The profile's first name when the API sends one; otherwise the first part of the sign-in name
// ("maya.reyes" or "atlas-admin"), capitalised.
const shownName = computed(() => {
  if (props.firstName?.trim()) return props.firstName.trim();
  const first = props.subject.split(/[.\-_@\s]+/).find(Boolean) ?? props.subject;
  return first.charAt(0).toUpperCase() + first.slice(1);
});
const dark = computed(() => currentTheme() === 'dark');

const open = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const items = () => [...(list.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];

function toggle() {
  open.value = !open.value;
  if (open.value) void nextTick(() => items()[0]?.focus());
}
function close(focus = false) {
  open.value = false;
  if (focus) button.value?.focus();
}
function choose(action: () => void) {
  close(true);
  action();
}
function onKey(event: KeyboardEvent) {
  const all = items();
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === 'Escape') { event.preventDefault(); close(true); }
  else if (event.key === 'ArrowDown') { event.preventDefault(); all[(at + 1) % all.length]?.focus(); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); all[(at - 1 + all.length) % all.length]?.focus(); }
  else if (event.key === 'Home') { event.preventDefault(); all[0]?.focus(); }
  else if (event.key === 'End') { event.preventDefault(); all.at(-1)?.focus(); }
  else if (event.key === 'Tab') close();
}
function outside(event: PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) close();
}
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside));
</script>

<template>
  <div ref="root" class="rail-user">
    <button ref="button" type="button" class="user-trigger" aria-haspopup="menu" :aria-expanded="open" aria-controls="user-menu"
      :title="subject" @click="toggle">
      <span class="avatar" aria-hidden="true">{{ shownName.slice(0, 1) }}</span><span class="rail-name">{{ shownName }}</span>
      <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 7.5 6 4.5 9 7.5" /></svg>
    </button>
    <div v-if="open" id="user-menu" ref="list" class="user-menu" role="menu" :aria-label="subject" @keydown="onKey">
      <p class="user-menu-id">Signed in as <strong>{{ subject }}</strong></p>
      <button v-if="canProfile" type="button" role="menuitem" @click="choose(() => emit('profile'))"><Icon name="members" />My profile</button>
      <button v-if="canSettings" type="button" role="menuitem" @click="choose(() => emit('settings'))"><Icon name="settings" />Workspace settings</button>
      <button type="button" role="menuitem" @click="choose(toggleTheme)"><Icon :name="dark ? 'sun' : 'moon'" />{{ dark ? 'Light mode' : 'Dark mode' }}</button>
      <button type="button" role="menuitem" :disabled="busy" @click="choose(() => emit('signOut'))"><Icon name="out" />Sign out</button>
    </div>
  </div>
</template>
