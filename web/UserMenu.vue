<script setup lang="ts">
// The signed-in person at the bottom of the sidebar, with the workspace they are in. It opens a menu that pops up
// above it: their workspaces to switch between, profile and settings when the role allows them, the light/dark
// switch, and sign out. Switching only navigates; the server checks membership on every request.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { currentTheme, toggleTheme } from './theme';

type Workspace = { id: string; name: string; role: string; tone: number };
// name is the person's full name, shown everywhere; subject (the sign-in name) only in "Signed in as".
const props = defineProps<{ subject: string; name?: string | null; firstName?: string | null; busy?: boolean; canProfile?: boolean; canSettings?: boolean;
  workspaces?: Workspace[]; currentId?: string | null }>();
const emit = defineEmits<{ profile: []; settings: []; signOut: []; workspace: [id: string] }>();
const current = computed(() => props.workspaces?.find((item) => item.id === props.currentId));
const monogram = (name: string) => name.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase();

// The profile's first name when the API sends one; otherwise the first word of the full name, and only without
// either the first part of the sign-in name ("maya.reyes" or "atlas-admin"), capitalised.
const fullName = computed(() => props.name?.trim() || props.subject);
const shownName = computed(() => {
  if (props.firstName?.trim()) return props.firstName.trim();
  if (props.name?.trim()) return props.name.trim().split(/\s+/)[0]!;
  const first = props.subject.split(/[.\-_@\s]+/).find(Boolean) ?? props.subject;
  return first.charAt(0).toUpperCase() + first.slice(1);
});
const dark = computed(() => currentTheme() === 'dark');

const open = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const items = () => [...(list.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]') ?? [])];

function toggle() {
  open.value = !open.value;
  if (open.value) void nextTick(() => (list.value?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? items()[0])?.focus());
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
      :title="fullName" @click="toggle">
      <span class="avatar" aria-hidden="true">{{ shownName.slice(0, 1) }}</span>
      <span class="user-trigger-text"><span class="rail-name">{{ shownName }}</span><span v-if="current" class="user-trigger-workspace">{{ current.name }}</span></span>
      <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 7.5 6 4.5 9 7.5" /></svg>
    </button>
    <div v-if="open" id="user-menu" ref="list" class="user-menu" role="menu" :aria-label="fullName" @keydown="onKey">
      <p class="user-menu-id">Signed in as <strong>{{ subject }}</strong></p>
      <template v-if="workspaces?.length">
        <p class="user-menu-label" aria-hidden="true">Workspaces</p>
        <div class="user-menu-workspaces" role="group" aria-label="Workspaces">
          <button v-for="item in workspaces" :key="item.id" type="button" role="menuitemradio" :aria-checked="item.id === currentId"
            @click="choose(() => item.id !== currentId && emit('workspace', item.id))">
            <span class="ui-select-avatar" :class="'tone-' + item.tone" aria-hidden="true">{{ monogram(item.name) }}</span>
            <span class="user-menu-text"><span>{{ item.name }}</span><span class="user-menu-detail">{{ item.role }}</span></span>
            <Icon v-if="item.id === currentId" name="check" class="user-menu-check" />
          </button>
        </div>
        <hr class="user-menu-rule">
      </template>
      <button v-if="canProfile" type="button" role="menuitem" @click="choose(() => emit('profile'))"><Icon name="members" />My profile</button>
      <button v-if="canSettings" type="button" role="menuitem" @click="choose(() => emit('settings'))"><Icon name="settings" />Workspace settings</button>
      <button type="button" role="menuitem" @click="choose(toggleTheme)"><Icon :name="dark ? 'sun' : 'moon'" />{{ dark ? 'Light mode' : 'Dark mode' }}</button>
      <button type="button" role="menuitem" :disabled="busy" @click="choose(() => emit('signOut'))"><Icon name="out" />Sign out</button>
    </div>
  </div>
</template>
