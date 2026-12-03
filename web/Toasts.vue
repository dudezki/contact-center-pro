<script setup lang="ts">
// The floating toast stack, bottom right (web/toasts.ts), newest at the bottom. Mounted once in the App.vue shell
// and teleported to <body>, so it stays usable while a drawer makes the page inert. Screen readers hear each
// message through two live regions: polite for success and info, assertive for errors (no role="alert" on the always-present region, so a page with no error has no alert). Toasts never
// take focus; Tab reaches their close buttons like any other control, and hover or focus pauses the timer.
// The progress bar is a CSS animation whose length comes from --toast-ms, paused together with the timer.
import Icon from './Icon.vue';
import { dismissToast, holdToast, toasts, toggleToastSound, type Toast } from './toasts';

const icons = { success: 'check', info: 'info', error: 'alert' } as const;

// Resume only when focus left the toast entirely, not when it moved to its own close button.
function blur(item: Toast, event: FocusEvent) {
  const card = event.currentTarget as HTMLElement;
  if (!card.contains(event.relatedTarget as Node | null)) holdToast(item.id, false);
}
</script>

<template>
  <Teleport to="body">
    <div class="sr-only" role="status" aria-live="polite">{{ toasts.polite }}</div>
    <div class="sr-only" aria-live="assertive" aria-atomic="true">{{ toasts.assertive }}</div>
    <div class="toast-stack">
      <TransitionGroup name="toast" tag="ol" class="toast-list" aria-label="Notifications">
        <li v-for="item in toasts.items" :key="item.id" class="toast" :class="['is-' + item.kind, { paused: item.runningSince === null }]"
          :style="{ '--toast-ms': item.duration + 'ms' }"
          @mouseenter="holdToast(item.id, true)" @mouseleave="holdToast(item.id, false)"
          @focusin="holdToast(item.id, true)" @focusout="blur(item, $event)">
          <span class="toast-icon" aria-hidden="true"><Icon :name="icons[item.kind]" /></span>
          <p class="toast-text">{{ item.text }}</p>
          <button class="toast-close" type="button" :aria-label="item.kind === 'error' ? 'Dismiss error' : 'Dismiss notification'" @click="dismissToast(item.id)"><Icon name="close" /></button>
          <span class="toast-bar" aria-hidden="true"></span>
        </li>
      </TransitionGroup>
      <!-- A pressed toggle: pressed means muted. Kept outside the list so it does not move with the toasts. -->
      <button v-if="toasts.items.length" class="toast-sound" type="button" :aria-pressed="toasts.muted"
        :title="toasts.muted ? 'Notification sounds are off' : 'Notification sounds are on'" aria-label="Mute notification sounds" @click="toggleToastSound">
        <Icon :name="toasts.muted ? 'volume-off' : 'volume'" />
      </button>
    </div>
  </Teleport>
</template>
