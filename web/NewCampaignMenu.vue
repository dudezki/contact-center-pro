<script setup lang="ts">
// One "New campaign" button for every channel (web/campaign-channels.ts). It opens a menu on the shared popover
// surface; channels not built yet are listed as "Coming soon" and cannot be chosen. Keys: Enter, Space or Down opens
// with focus on the first channel, Up and Down move, Escape closes and returns to the button.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { campaignChannels, type CampaignChannel } from './campaign-channels';

// `channels` narrows the menu to the channels a page offers (the Outbound campaigns page leaves out Inbound calls).
const props = defineProps<{ channels?: CampaignChannel[] }>();
const shown = computed(() => props.channels ? campaignChannels.filter((item) => props.channels!.includes(item.key)) : campaignChannels);
const emit = defineEmits<{ choose: [channel: CampaignChannel] }>();
const open = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
// The menu opens under the button's right edge, or its left edge when that would run off the screen (on phones the
// button sits at the left of the page).
const alignLeft = ref(false);

const items = () => [...(list.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
function focusAt(index: number) {
  const all = items();
  if (all.length) all[(index + all.length) % all.length].focus();
}
async function show(focus: boolean) {
  alignLeft.value = false;
  open.value = true;
  await nextTick();
  if ((list.value?.getBoundingClientRect().left ?? 0) < 8) alignLeft.value = true;
  if (focus) focusAt(0);
}
function close(refocus = false) {
  open.value = false;
  if (refocus) button.value?.focus();
}
function toggle(event: MouseEvent) {
  if (open.value) close();
  else show(event.detail === 0);
}
function pick(channel: (typeof campaignChannels)[number]) {
  if (!channel.available) return;
  close();
  emit('choose', channel.key);
}
function onButtonKey(event: KeyboardEvent) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  show(true).then(() => event.key === 'ArrowUp' && focusAt(-1));
}
function onMenuKey(event: KeyboardEvent) {
  const index = items().indexOf(document.activeElement as HTMLElement);
  switch (event.key) {
    case 'ArrowDown': focusAt(index + 1); break;
    case 'ArrowUp': focusAt(index - 1); break;
    case 'Home': focusAt(0); break;
    case 'End': focusAt(-1); break;
    case 'Escape': close(true); break;
    case 'Tab': close(); return;
    default: return;
  }
  event.preventDefault();
}

const outside = (event: PointerEvent) => { if (!root.value?.contains(event.target as Node)) close(); };
watch(open, (now) => {
  if (now) document.addEventListener('pointerdown', outside, true);
  else document.removeEventListener('pointerdown', outside, true);
});
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside, true));
</script>

<template>
  <div ref="root" class="new-campaign">
    <button ref="button" class="primary" type="button" aria-haspopup="menu" :aria-expanded="open" aria-controls="new-campaign-menu"
      @click="toggle" @keydown="onButtonKey">
      <Icon name="plus" />New campaign<svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" /></svg>
    </button>
    <div v-if="open" id="new-campaign-menu" ref="list" class="new-campaign-menu" :class="{ left: alignLeft }" role="menu" aria-label="Campaign channel" @keydown="onMenuKey">
      <p class="new-campaign-label" aria-hidden="true">Choose a channel</p>
      <button v-for="channel in shown" :key="channel.key" type="button" role="menuitem" tabindex="-1"
        :aria-disabled="channel.available ? undefined : 'true'" :class="{ soon: !channel.available }" @click="pick(channel)">
        <span class="new-campaign-icon" aria-hidden="true"><Icon :name="channel.icon" /></span>
        <span class="new-campaign-text">
          <span class="new-campaign-name">{{ channel.label }}<span v-if="!channel.available" class="soon-tag">Coming soon</span></span>
          <span class="new-campaign-note">{{ channel.note }}</span>
        </span>
      </button>
    </div>
  </div>
</template>
