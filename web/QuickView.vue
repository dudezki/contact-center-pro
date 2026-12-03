<script setup lang="ts">
// The reusable slide-out drawer (quick view). It slides in from the right edge over the page, like the barge
// panel, which is built on it. It is a modal dialog: the page behind is inert while it is open (App.vue sets
// that), Escape, the close button or a tap outside closes it, focus moves to the close button when it opens and
// returns to the control that opened it when it closes. The parent mounts it inside a "slide" transition.
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import Icon from './Icon.vue';

withDefaults(defineProps<{ title: string; problem?: string; scroll?: boolean; wide?: boolean }>(),
  { problem: '', scroll: true, wide: false });
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement>();
const heading = useId();
const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); emit('close'); }
}

onMounted(async () => {
  await nextTick();
  panel.value?.querySelector<HTMLElement>('.side-panel-close')?.focus();
});
onBeforeUnmount(() => {
  // The opener may have been re-rendered while the drawer was open; fall back to the page's main region.
  void nextTick(() => { if (opener?.isConnected) opener.focus(); else document.getElementById('main')?.focus(); });
});
</script>

<template>
  <div class="panel-backdrop" aria-hidden="true" @click="emit('close')"></div>
  <aside ref="panel" class="side-panel" :class="{ 'side-panel-wide': wide }" role="dialog" aria-modal="true" :aria-labelledby="heading" @keydown="keydown">
    <header class="side-panel-head">
      <!-- lead: an optional avatar or mark before the title, such as the simulator's agent with its call status. -->
      <div class="side-panel-heading">
        <slot name="lead" />
        <div>
          <p v-if="$slots.eyebrow" class="side-panel-eyebrow"><slot name="eyebrow" /></p>
          <h2 :id="heading">{{ title }}</h2>
          <!-- subtitle: a line under the title, such as the simulator's agent, campaign and status chip. -->
          <p v-if="$slots.subtitle" class="side-panel-subtitle"><slot name="subtitle" /></p>
        </div>
      </div>
      <div class="side-panel-head-actions">
        <slot name="actions" />
        <button class="ghost icon-button side-panel-close" type="button" aria-label="Close panel" @click="emit('close')"><Icon name="close" /></button>
      </div>
    </header>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <div class="side-panel-body" :class="{ 'pinned-body': !scroll }"><slot /></div>
    <footer v-if="$slots.footer" class="side-panel-foot"><slot name="footer" /></footer>
  </aside>
</template>
