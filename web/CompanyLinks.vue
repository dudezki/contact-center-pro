<script setup lang="ts">
// A company's or contact's web pages as a row of small icon links (LinkedIn, Facebook, Instagram, YouTube, X), in that
// order, after the website when `website` is set (profile headers; the companies list shows the address as text).
// Each opens in a new tab without the opener; a page that is not set is left out, never shown greyed.
import { computed } from 'vue';
import Icon from './Icon.vue';
import type { CompanyWeb } from './api';

const props = defineProps<{ company: Partial<CompanyWeb>; name: string; website?: boolean }>();
const pages = computed(() => ([
  ...(props.website ? [['website', 'globe', 'Website']] as const : []),
  ['linkedinUrl', 'linkedin', 'LinkedIn'], ['facebookUrl', 'facebook', 'Facebook'], ['instagramUrl', 'instagram', 'Instagram'],
  ['youtubeUrl', 'youtube', 'YouTube'], ['xUrl', 'x', 'X']
] as const).flatMap(([key, icon, label]) => props.company[key] ? [{ href: props.company[key]!, icon, label }] : []));
</script>

<template>
  <span v-if="pages.length" class="company-links">
    <a v-for="page in pages" :key="page.icon" class="company-link" :href="page.href" target="_blank" rel="noopener noreferrer"
      :aria-label="`${name} on ${page.label} (opens in a new tab)`" :data-tip="page.label" @click.stop><Icon :name="page.icon" /></a>
  </span>
</template>
