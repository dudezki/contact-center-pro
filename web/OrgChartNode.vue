<script setup lang="ts">
// One unit on the org chart canvas (H02 in the approved Figma) and, below it, the units that report to it. A card
// shows the unit's name, code, head (or who stands in for a vacant post) and how many people sit in its branch.
// Clicking a card opens it in the drawer; double-clicking (or the arrow) opens its page.
import { computed } from 'vue';
import Icon from './Icon.vue';
import { headcount, initials, type OrgUnit } from './org';

defineOptions({ name: 'OrgChartNode' });
const props = defineProps<{ unit: OrgUnit; units: OrgUnit[]; canManage: boolean; selected: string; canAddUnder: (unit: OrgUnit) => boolean; href: (unit: OrgUnit) => string }>();
const emit = defineEmits<{ edit: [unit: OrgUnit]; open: [unit: OrgUnit]; add: [parent: OrgUnit] }>();
// The Main office first, General last (the server already orders by level, then name).
const children = computed(() => props.units.filter((item) => item.parentId === props.unit.id));
</script>

<template>
  <li class="org-node">
    <div class="org-card" :class="{ 'is-selected': selected === unit.id, 'is-vacant': !unit.head, 'is-home': unit.defaultHome }">
      <button type="button" class="org-card-hit" :aria-label="`${unit.name}, ${unit.level}. ${unit.head ? 'Head ' + unit.head.name : 'Vacant'}. ${headcount(unit)} people. ${canManage ? 'Edit' : 'Open'}`"
        @click="canManage ? emit('edit', unit) : emit('open', unit)" @dblclick.prevent="emit('open', unit)"></button>
      <div class="org-card-top">
        <span class="org-card-name">{{ unit.name }}</span>
        <span v-if="unit.executive" class="org-chip is-soft">Executive</span>
        <span v-if="unit.code" class="org-chip mono">{{ unit.code }}</span>
      </div>
      <div class="org-card-head">
        <template v-if="unit.head">
          <span class="org-avatar" aria-hidden="true">{{ initials(unit.head.name) }}</span>
          <span class="org-card-person">{{ unit.head.name }}</span>
        </template>
        <span v-else class="org-chip is-vacant">Vacant</span>
        <span class="org-card-count mono" :title="unit.expected !== null ? 'Placed of expected' : 'People in this branch'">{{ headcount(unit) }}</span>
      </div>
      <p v-if="!unit.head && unit.standIn" class="org-card-stand">{{ unit.standIn.unit }} stands in<template v-if="unit.standIn.name"> · {{ unit.standIn.name }}</template></p>
      <a class="org-card-open" :href="href(unit)" :aria-label="'Open ' + unit.name" data-tip="Open" @click.prevent="emit('open', unit)"><Icon name="arrow" /></a>
    </div>
    <ul v-if="children.length || (canManage && canAddUnder(unit))" class="org-children">
      <OrgChartNode v-for="child in children" :key="child.id" :unit="child" :units="units" :can-manage="canManage" :selected="selected" :can-add-under="canAddUnder" :href="href"
        @edit="(item) => emit('edit', item)" @open="(item) => emit('open', item)" @add="(item) => emit('add', item)" />
      <li v-if="canManage && canAddUnder(unit)" class="org-node org-add-slot">
        <button type="button" class="ghost small org-add" :aria-label="'Add a unit under ' + unit.name" @click="emit('add', unit)"><Icon name="plus" />Unit</button>
      </li>
    </ul>
  </li>
</template>
