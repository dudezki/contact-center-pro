<script setup lang="ts">
import { computed } from 'vue';
import Icon from './Icon.vue';
import { currentTheme, toggleTheme } from './theme';

const dark = computed(() => currentTheme() === 'dark');
</script>

<template>
  <button type="button" class="ghost icon-button theme-toggle" :aria-label="dark ? 'Switch to light mode' : 'Switch to dark mode'"
    :title="dark ? 'Light mode' : 'Dark mode'" @click="toggleTheme"><Icon :name="dark ? 'sun' : 'moon'" /></button>
</template>
