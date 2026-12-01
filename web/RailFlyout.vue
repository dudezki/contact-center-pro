<script setup lang="ts">
// A flyout menu beside the icon rail (docs/UI-STANDARDS.md, "Collapsible sidebar"). It lists a group's pages; an item
// with children opens its own flyout to the side, recursively, so the menu nests to any depth. Pointer: hover or click
// opens a submenu. Keys: Up and Down move, Right or Enter opens a submenu, Left closes it, Escape closes the menu.
// Each level renders its submenu as a sibling (not inside its transformed panel), so fixed positioning stays exact.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';

export type FlyoutItem = { key: string; label: string; icon?: string; href?: string; current?: boolean; children?: FlyoutItem[] };

const props = withDefaults(defineProps<{ items: FlyoutItem[]; anchor: DOMRect; title?: string; level?: number; focusFirst?: boolean }>(), { level: 0 });
const emit = defineEmits<{ navigate: [href: string]; close: [refocus: boolean]; back: [] }>();

const panel = ref<HTMLElement>();
const position = ref({ left: 0, top: 0, flipped: false });
const openKey = ref<string | null>(null);
const childAnchor = ref<DOMRect | null>(null);
const childFocus = ref(false);
const open = computed(() => props.items.find((item) => item.key === openKey.value && item.children?.length));
// An item is "in" the current page when it or any descendant is.
const holdsCurrent = (item: FlyoutItem): boolean => !!item.current || !!item.children?.some(holdsCurrent);
let hoverTimer = 0;

const gap = () => props.level === 0 ? 10 : 4;
function place() {
  const box = panel.value?.getBoundingClientRect();
  if (!box) return;
  const margin = 8;
  let left = props.anchor.right + gap();
  let flipped = false;
  if (left + box.width > innerWidth - margin) { left = Math.max(margin, props.anchor.left - box.width - gap()); flipped = true; }
  // Line the first item up with the anchor, then keep the whole panel on screen.
  let top = props.anchor.top - (props.level === 0 ? 0 : 5);
  top = Math.min(top, innerHeight - margin - box.height);
  position.value = { left, top: Math.max(margin, top), flipped };
}

const entries = () => [...(panel.value?.querySelectorAll<HTMLElement>(':scope > .rail-flyout-list > li > [role="menuitem"]') ?? [])];
function focusAt(index: number) {
  const list = entries();
  if (!list.length) return;
  list[(index + list.length) % list.length].focus();
}

function openChild(item: FlyoutItem, target: HTMLElement, focus: boolean) {
  clearTimeout(hoverTimer);
  if (!item.children?.length) { openKey.value = null; return; }
  childAnchor.value = target.getBoundingClientRect();
  childFocus.value = focus;
  openKey.value = item.key;
}
function hover(item: FlyoutItem, event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  const target = event.currentTarget as HTMLElement;
  clearTimeout(hoverTimer);
  if (openKey.value === item.key) return;
  // A short pause, so passing over an item on the way to an open submenu does not swap it.
  hoverTimer = window.setTimeout(() => openChild(item, target, false), openKey.value ? 160 : 90);
}
function choose(item: FlyoutItem, event: MouseEvent) {
  if (item.children?.length) {
    const target = event.currentTarget as HTMLElement;
    if (openKey.value === item.key && event.detail !== 0) openKey.value = null;
    else openChild(item, target, event.detail === 0);
    return;
  }
  if (item.href) emit('navigate', item.href);
}
// Closing a submenu puts focus back on the item that opened it.
function childBack() {
  const key = openKey.value;
  openKey.value = null;
  const index = props.items.findIndex((item) => item.key === key);
  nextTick(() => focusAt(index));
}

function onKey(event: KeyboardEvent) {
  const list = entries();
  const index = list.indexOf(document.activeElement as HTMLElement);
  const item = props.items[index];
  switch (event.key) {
    case 'ArrowDown': focusAt(index + 1); break;
    case 'ArrowUp': focusAt(index < 0 ? -1 : index - 1); break;
    case 'Home': focusAt(0); break;
    case 'End': focusAt(-1); break;
    case 'ArrowRight':
      if (item?.children?.length) openChild(item, list[index], true);
      else return;
      break;
    case 'ArrowLeft':
      if (props.level > 0) emit('back'); else emit('close', true);
      break;
    case 'Escape': emit('close', true); break;
    case 'Tab': emit('close', false); return;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
}

// The root level closes on a press outside every flyout panel (a group button handles its own press), and when the
// window resizes or the rail scrolls, since its position would be stale.
function outside(event: PointerEvent) {
  const target = event.target as Element | null;
  if (target?.closest('.rail-flyout, .nav-group-toggle')) return;
  emit('close', false);
}
const stale = () => emit('close', false);
onMounted(() => {
  place();
  if (props.focusFirst) nextTick(() => focusAt(Math.max(0, props.items.findIndex(holdsCurrent))));
  if (props.level === 0) {
    document.addEventListener('pointerdown', outside, true);
    addEventListener('resize', stale);
    document.querySelector('.rail > nav')?.addEventListener('scroll', stale, { passive: true });
  }
});
onBeforeUnmount(() => {
  clearTimeout(hoverTimer);
  if (props.level === 0) {
    document.removeEventListener('pointerdown', outside, true);
    removeEventListener('resize', stale);
    document.querySelector('.rail > nav')?.removeEventListener('scroll', stale);
  }
});
</script>

<template>
  <div ref="panel" class="rail-flyout" :class="{ flipped: position.flipped, nested: level > 0 }" :style="{ left: position.left + 'px', top: position.top + 'px' }"
    role="menu" :aria-label="title" @keydown="onKey">
    <p v-if="title" class="rail-flyout-title" aria-hidden="true">{{ title }}</p>
    <ul class="rail-flyout-list" role="none">
      <li v-for="item in items" :key="item.key" role="none">
        <a v-if="!item.children?.length" role="menuitem" tabindex="-1" :href="item.href" :class="{ current: item.current }" :aria-current="item.current ? 'page' : undefined"
          @pointerenter="hover(item, $event)" @click.prevent="choose(item, $event)">
          <Icon v-if="item.icon" :name="item.icon" /><span>{{ item.label }}</span>
        </a>
        <button v-else type="button" role="menuitem" tabindex="-1" aria-haspopup="menu" :aria-expanded="openKey === item.key" :class="{ current: holdsCurrent(item), open: openKey === item.key }"
          @pointerenter="hover(item, $event)" @click="choose(item, $event)">
          <Icon v-if="item.icon" :name="item.icon" /><span>{{ item.label }}</span>
          <svg class="rail-flyout-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 3 7.5 6 4.5 9" /></svg>
        </button>
      </li>
    </ul>
  </div>
  <RailFlyout v-if="open && childAnchor" :key="open.key" :items="open.children!" :anchor="childAnchor" :title="open.label" :level="level + 1" :focus-first="childFocus"
    @navigate="(href) => emit('navigate', href)" @close="(refocus) => emit('close', refocus)" @back="childBack" />
</template>
