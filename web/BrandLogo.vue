<script setup lang="ts">
// The product logo (docs/UI-STANDARDS.md, "Shared components"). Light and dark versions are web-sized copies of
// assets/images/logo-new.png (assets/images/web/); the right one shows for the theme, or always the light-text version on
// a dark surface (`on-dark`, such as the sign-in panel). The parent link or heading gives it its accessible name.
import dark from '../assets/images/web/logo-dark.png';
import light from '../assets/images/web/logo-light.png';

defineProps<{ onDark?: boolean }>();
</script>

<template>
  <span class="brand-logo" :class="{ 'on-dark': onDark }">
    <img v-if="!onDark" class="brand-logo-light" :src="light" alt="" width="136" height="48" decoding="async">
    <img class="brand-logo-dark" :src="dark" alt="" width="136" height="48" decoding="async">
  </span>
</template>
