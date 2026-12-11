<script setup lang="ts">
// The signed-in person at the bottom of the sidebar. The trigger shows their avatar with a My time status dot (green
// clocked in, amber on break, none otherwise), their name, and their role with that status. The menu pops up above
// it: who they are, their My time status (a link to the page), profile and settings when the role allows them, the
// Light · Dark · System theme, and sign out. Workspaces are switched from the row at the top of the sidebar.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { setTheme, theme, type Theme } from './theme';

export type TimeStatus = { state: 'in' | 'break' | 'late' | 'absent' | 'off'; worked: string };
// name is the person's full name, shown everywhere; subject (the sign-in name) under it in the menu.
const props = defineProps<{ subject: string; name?: string | null; firstName?: string | null; busy?: boolean; canProfile?: boolean; canSettings?: boolean;
  role?: string | null; status?: TimeStatus | null }>();
const emit = defineEmits<{ profile: []; settings: []; signOut: []; time: [] }>();

// The full name when the API sends one; without it the first part of the sign-in name ("maya.reyes" or
// "atlas-admin"), capitalised.
const fullName = computed(() => {
  if (props.name?.trim()) return props.name.trim();
  if (props.firstName?.trim()) return props.firstName.trim();
  const first = props.subject.split(/[.\-_@\s]+/).find(Boolean) ?? props.subject;
  return first.charAt(0).toUpperCase() + first.slice(1);
});
const stateLabels: Record<TimeStatus['state'], string> = { in: 'Clocked in', break: 'On break', late: 'Late', absent: 'Absent', off: 'Not clocked in' };
// The dot and the trigger's status word only for the two states worth a glance; the menu row always says where they are.
const dot = computed(() => props.status?.state === 'in' || props.status?.state === 'break' ? props.status.state : null);
const detail = computed(() => [props.role, dot.value && stateLabels[dot.value]].filter(Boolean).join(' · '));
const statusLine = computed(() => props.status ? stateLabels[props.status.state] + (props.status.state === 'in' || props.status.state === 'break' ? ' · ' + props.status.worked : '') : '');
const themes: { value: Theme | null; label: string }[] = [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: null, label: 'System' }];

const open = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const items = () => [...(list.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]') ?? [])];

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
  const all = items().filter((item) => !item.disabled);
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
      <span class="avatar-wrap" aria-hidden="true"><span class="avatar">{{ fullName.slice(0, 1) }}</span><span v-if="dot" class="status-dot" :class="'is-' + dot"></span></span>
      <span class="user-trigger-text"><span class="rail-name">{{ fullName }}</span><span v-if="detail" class="user-trigger-detail">{{ detail }}</span></span>
      <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 4.75 6 2.25l2.5 2.5M3.5 7.25 6 9.75l2.5-2.5" /></svg>
    </button>
    <div v-if="open" id="user-menu" ref="list" class="user-menu" role="menu" :aria-label="fullName" @keydown="onKey">
      <p class="user-menu-id"><strong>{{ fullName }}</strong><span>{{ subject }}</span></p>
      <template v-if="status">
        <button type="button" role="menuitem" class="user-menu-status" @click="choose(() => emit('time'))">
          <span class="status-dot" :class="'is-' + status.state" aria-hidden="true"></span>{{ statusLine }}
        </button>
        <hr class="user-menu-rule">
      </template>
      <template v-if="canProfile || canSettings">
        <button v-if="canProfile" type="button" role="menuitem" @click="choose(() => emit('profile'))"><Icon name="members" />My profile</button>
        <button v-if="canSettings" type="button" role="menuitem" @click="choose(() => emit('settings'))"><Icon name="settings" />Workspace settings</button>
        <hr class="user-menu-rule">
      </template>
      <!-- Choosing a theme applies at once and keeps the menu open, so the person sees the result. System clears the saved choice. -->
      <div class="user-menu-theme" role="group" aria-labelledby="user-menu-theme-label">
        <span id="user-menu-theme-label" class="user-menu-theme-label">Theme</span>
        <span class="segmented">
          <button v-for="option in themes" :key="option.label" type="button" role="menuitemradio" :aria-checked="theme.choice === option.value"
            @click="setTheme(option.value)">{{ option.label }}</button>
        </span>
      </div>
      <hr class="user-menu-rule">
      <button type="button" role="menuitem" :disabled="busy" @click="choose(() => emit('signOut'))"><Icon name="out" />Sign out</button>
    </div>
  </div>
</template>
