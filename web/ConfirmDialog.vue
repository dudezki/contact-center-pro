<script setup lang="ts">
// The shared confirm dialog (web/confirm.ts). A small centered alert dialog over everything, drawers included:
// while it is open every other part of the page is inert, Tab stays inside it, Escape or Cancel answer no, and
// Enter confirms only when Confirm is enabled. A sensitive action asks for a phrase to be typed first
// (web/confirm-match.ts). Focus starts in the type field, or on Cancel, and returns to the opener afterwards.
import { computed, nextTick, ref, useId, watch } from 'vue';
import { answerConfirm, confirmState } from './confirm';
import { canConfirm } from './confirm-match';

const typed = ref('');
const box = ref<HTMLElement>();
const field = ref<HTMLInputElement>();
const cancelButton = ref<HTMLButtonElement>();
const uid = useId();
const open = computed(() => confirmState.current);
const ready = computed(() => canConfirm(typed.value, open.value?.phrase));

let opener: HTMLElement | null = null;
let inerted: HTMLElement[] = [];

// Everything outside the dialog stops taking focus and clicks, including drawers teleported to <body>.
function isolate(on: boolean) {
  if (on) {
    const layer = box.value?.closest('.confirm-layer');
    inerted = [...document.body.children].filter((el): el is HTMLElement =>
      el instanceof HTMLElement && el !== layer && !el.inert && el.tagName !== 'SCRIPT'
      // Toasts and their live regions keep talking while the question is open.
      && !el.matches('.toast-stack, [aria-live]'));
    inerted.forEach((el) => { el.inert = true; });
  } else {
    inerted.forEach((el) => { el.inert = false; });
    inerted = [];
  }
}

watch(() => open.value?.id, async (id, before) => {
  if (id && !before) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  typed.value = '';
  if (id) {
    await nextTick();
    if (!before) isolate(true);
    (field.value ?? cancelButton.value)?.focus();
  } else {
    isolate(false);
    const back = opener;
    opener = null;
    void nextTick(() => { if (back?.isConnected) back.focus(); });
  }
});

function answer(ok: boolean) {
  if (ok && !ready.value) return;
  answerConfirm(ok);
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); answer(false); return; }
  if (event.key === 'Tab') {
    const items = [...(box.value?.querySelectorAll<HTMLElement>('input, button:not(:disabled)') ?? [])];
    if (!items.length) return;
    const first = items[0]!, last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
}

// Enter in the field confirms once the phrase matches; a button's own Enter keeps its normal meaning.
function submit() { answer(true); }
</script>

<template>
  <Teleport to="body">
    <Transition name="confirm">
      <div v-if="open" class="confirm-layer" @keydown="keydown">
        <div class="confirm-backdrop" aria-hidden="true" @click="answer(false)"></div>
        <form ref="box" :key="open.id" class="confirm-box" :class="{ danger: open.danger }" role="alertdialog" aria-modal="true"
          :aria-labelledby="uid + '-title'" :aria-describedby="uid + '-body'" @submit.prevent="submit">
          <h2 :id="uid + '-title'">{{ open.title }}</h2>
          <div :id="uid + '-body'" class="confirm-body">
            <p v-if="open.body">{{ open.body }}</p>
            <p v-if="open.phrase" class="confirm-ask">Type <code class="confirm-phrase">{{ open.phrase.phrase }}</code> to confirm.</p>
          </div>
          <input v-if="open.phrase" ref="field" v-model="typed" class="confirm-field" :class="{ mono: open.phrase.matchCase }" type="text"
            autocomplete="off" autocapitalize="off" spellcheck="false" :aria-label="'Type ' + open.phrase.phrase + ' to confirm'">
          <div class="confirm-actions">
            <button ref="cancelButton" class="ghost" type="button" @click="answer(false)">{{ open.cancelLabel }}</button>
            <button :class="open.danger ? 'danger-fill' : 'primary'" type="submit" :disabled="!ready">{{ open.confirmLabel }}</button>
          </div>
        </form>
      </div>
    </Transition>
  </Teleport>
</template>
