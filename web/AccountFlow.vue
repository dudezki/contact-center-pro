<script setup lang="ts">
// Email links and password recovery for self-serve accounts (server/accounts.ts):
//   /verify#token=…          confirm the email and open the new workspace
//   /forgot-password         ask for a reset link
//   /reset-password#token=…  choose a new password
// The token arrives in the URL fragment, which browsers never send to a server. It is read once and removed from
// the address bar, so it does not linger in history or get copied along with the URL.
// Confirming takes a click rather than happening on load: mail scanners that open links must not use them up.
import BrandLogo from './BrandLogo.vue';
import Icon from './Icon.vue';
import { ApiError, api } from './api';
import { computed, nextTick, onMounted, ref } from 'vue';
import './home.css';

const props = defineProps<{ mode: 'verify' | 'forgot' | 'reset' }>();
const emit = defineEmits<{ go: [path: string] }>();

const linkToken = ref('');
const email = ref('');
const password = ref('');
const confirm = ref('');
const busy = ref(false);
const failure = ref('');
const done = ref(false);
const heading = ref<HTMLElement>();

const missing = computed(() => props.mode !== 'forgot' && !linkToken.value);
const title = computed(() => missing.value ? 'This link is incomplete'
  : props.mode === 'verify' ? 'Confirm your email'
  : props.mode === 'reset' ? 'Choose a new password'
  : done.value ? 'Check your email' : 'Reset your password');

onMounted(() => {
  if (props.mode === 'forgot') return;
  linkToken.value = /(?:^#|&)token=([\w-]{43})(?:&|$)/.exec(location.hash)?.[1] ?? '';
  if (location.hash) history.replaceState(history.state, '', location.pathname);
});

function go(event: MouseEvent, path: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  emit('go', path);
}

async function submit() {
  failure.value = '';
  if (props.mode === 'reset' && password.value !== confirm.value) { failure.value = 'The two passwords do not match.'; return; }
  busy.value = true;
  try {
    if (props.mode === 'verify') {
      const { tenant } = await api<{ tenant: string }>('/api/signup/verify', 'POST', { token: linkToken.value });
      emit('go', `/workspaces/${tenant}/command`);
      return;
    }
    if (props.mode === 'reset') {
      await api('/api/password/reset', 'POST', { token: linkToken.value, password: password.value });
      password.value = confirm.value = '';
      emit('go', '/');
      return;
    }
    await api('/api/password/forgot', 'POST', { email: email.value });
    done.value = true;
    await nextTick();
    heading.value?.focus();
  } catch (reason) {
    failure.value = reason instanceof ApiError ? reason.message : 'Something went wrong. Try again.';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="lp su-solo">
    <header class="su-top">
      <a href="/" aria-label="Lume home" @click="go($event, '/')"><BrandLogo /></a>
      <span><a href="/login" @click="go($event, '/login')">Sign in</a></span>
    </header>
    <main id="main" class="su-main" tabindex="-1">
      <div v-if="missing" class="su-form su-done">
        <h1>{{ title }}</h1>
        <p>Open the link from the email again, or copy the whole address into your browser. Links work once and expire.</p>
        <a class="lp-btn lp-btn-ghost lp-btn-lg" :href="mode === 'verify' ? '/signup' : '/forgot-password'"
          @click="go($event, mode === 'verify' ? '/signup' : '/forgot-password')">{{ mode === 'verify' ? 'Sign up again' : 'Get a new link' }}</a>
      </div>

      <div v-else-if="done" class="su-form su-done" role="status">
        <span class="lp-ico"><Icon name="check" /></span>
        <h1 ref="heading" tabindex="-1">{{ title }}</h1>
        <p>If an account uses <b>{{ email }}</b>, we sent it a link to choose a new password. The link works once, for an hour.</p>
        <a class="lp-btn lp-btn-ghost lp-btn-lg" href="/login" @click="go($event, '/login')">Back to sign in</a>
      </div>

      <form v-else class="su-form" @submit.prevent="submit">
        <h1>{{ title }}</h1>
        <p v-if="mode === 'verify'">One click and your workspace opens, with your 14-day trial running from today.</p>
        <p v-else-if="mode === 'reset'">Every other session on this account signs out when you save.</p>
        <p v-else>Enter the email you signed up with and we will send you a link.</p>
        <label v-if="mode === 'forgot'">Email<input v-model.trim="email" type="email" required autocomplete="email" maxlength="254"></label>
        <template v-if="mode === 'reset'">
          <label>New password<span class="su-hint">At least 12 characters.</span>
            <input v-model="password" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label>
          <label>Repeat it<input v-model="confirm" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label>
        </template>
        <p v-if="failure" class="su-error" role="alert">{{ failure }}</p>
        <button type="submit" class="lp-btn lp-btn-signal lp-btn-lg lp-btn-block" :disabled="busy">
          {{ busy ? 'Working…' : mode === 'verify' ? 'Open my workspace' : mode === 'reset' ? 'Save password' : 'Send reset link' }}
        </button>
      </form>
    </main>
  </div>
</template>
