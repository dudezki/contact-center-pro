<script setup lang="ts">
// Sign-up and "talk to sales" page at /signup?plan=basic|pro|enterprise. With self-serve open on the server
// (GET /api/config), Basic and Pro post to /api/signup and the person confirms their email to open the workspace
// (server/accounts.ts). Otherwise, and for Enterprise until the sales inbox is built, the form sends nothing and
// points people to the live demo.
import BrandLogo from './BrandLogo.vue';
import Icon from './Icon.vue';
import UiSelect from './UiSelect.vue';
import { planByKey, plans, type PlanKey } from './plans';
import { ApiError, api } from './api';
import { publicConfig } from './config';
import { computed, nextTick, onMounted, ref } from 'vue';
import './home.css';

const props = defineProps<{ plan: string }>();
const emit = defineEmits<{ go: [path: string] }>();

const selected = computed(() => planByKey(props.plan) ?? plans[0]);
const sales = computed(() => selected.value.key === 'enterprise');
const form = ref({ name: '', email: '', company: '', size: '', message: '', password: '', terms: false });
const sent = ref(false);
const open = ref(false);
const busy = ref(false);
const failure = ref('');
// The address the link went to, kept after the form clears so the confirmation can name it.
const sentTo = ref('');
const live = computed(() => open.value && !sales.value);
onMounted(async () => { open.value = (await publicConfig()).selfServe; });
const heading = ref<HTMLElement>();
const sizes = ['1–10', '11–50', '51–200', '201–1,000', '1,000+'].map((value) => ({ value, label: `${value} seats` }));

function go(event: MouseEvent, path: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  emit('go', path);
}
const planLink = (key: PlanKey) => `/signup?plan=${key}`;

async function submit() {
  failure.value = '';
  if (live.value) {
    busy.value = true;
    try {
      const { name, email, company, size, password, terms } = form.value;
      await api('/api/signup', 'POST', { plan: selected.value.key, name, email, company, size, password, terms });
      sentTo.value = email;
      form.value.password = '';
    } catch (reason) {
      failure.value = reason instanceof ApiError ? reason.message : 'Something went wrong. Try again.';
      return;
    } finally {
      busy.value = false;
    }
  }
  sent.value = true;
  await nextTick();
  heading.value?.focus();
}
</script>

<template>
  <div class="lp su">
    <aside class="su-side" aria-label="Chosen plan">
      <a href="/" aria-label="Lume home" @click="go($event, '/')"><BrandLogo on-dark /></a>
      <div class="su-plan">
        <nav class="su-switch" aria-label="Plans">
          <a v-for="item in plans" :key="item.key" :href="planLink(item.key)" :aria-current="item.key === selected.key ? 'page' : undefined"
            @click="go($event, planLink(item.key))">{{ item.name }}</a>
        </nav>
        <h2>{{ selected.tagline }}</h2>
        <p class="lp-price"><b>{{ selected.price.annual }}</b><span>{{ selected.price.unit }}</span></p>
        <ul>
          <li v-for="feature in selected.features" :key="feature"><Icon name="check" />{{ feature }}</li>
        </ul>
      </div>
    </aside>

    <main id="main" class="su-main" tabindex="-1">
      <div class="su-top">
        <a class="su-back" href="/#pricing" @click="go($event, '/#pricing')"><Icon name="back" />Back to plans</a>
        <span>Have an account? <a href="/login" @click="go($event, '/login')">Sign in</a></span>
      </div>

      <div v-if="sent" class="su-form su-done" role="status">
        <span class="lp-ico"><Icon name="check" /></span>
        <template v-if="live">
          <h1 ref="heading" tabindex="-1">Check your email</h1>
          <p>We sent a link to <b>{{ sentTo }}</b>. Open it within 24 hours to confirm your address and open your workspace. Nothing arrived? Check spam, or sign up again in a few minutes.</p>
          <a class="lp-btn lp-btn-ghost lp-btn-lg" href="/login" @click="go($event, '/login')">Back to sign in</a>
        </template>
        <template v-else>
          <h1 ref="heading" tabindex="-1">{{ sales ? 'Thanks, we\'ll be in touch.' : 'You\'re on the list.' }}</h1>
          <p>{{ sales ? 'The sales inbox is not connected yet in this demo' : 'Self-serve workspaces are not open yet in this demo' }}, so nothing was saved or sent. You can explore a fully seeded contact center right now with a demo sign-in.</p>
          <a class="lp-btn lp-btn-signal lp-btn-lg" href="/login" @click="go($event, '/login')">Open the live demo <Icon name="arrow" /></a>
        </template>
      </div>

      <form v-else class="su-form" @submit.prevent="submit">
        <h1>{{ sales ? 'Talk to sales' : selected.key === 'pro' ? 'Start with Pro' : 'Start your 14-day free trial' }}</h1>
        <p>{{ sales ? 'Tell us about your floor and we will put together a plan for your clients and your brand.' : selected.key === 'pro' ? 'Create your workspace in a minute. You add billing details once your floor is set up.' : 'Create your workspace in a minute. No credit card needed for the trial.' }}</p>
        <div class="su-row">
          <label>Full name<input v-model.trim="form.name" required autocomplete="name" maxlength="100"></label>
          <label>Work email<input v-model.trim="form.email" type="email" required autocomplete="email" maxlength="200"></label>
        </div>
        <div class="su-row">
          <label>Company<input v-model.trim="form.company" required autocomplete="organization" maxlength="120"></label>
          <label>Team size<UiSelect v-model="form.size" :options="sizes" label="Team size" placeholder="Choose…" required /></label>
        </div>
        <label v-if="sales">What should we know?<span class="su-hint">Clients you serve, channels, carriers, timelines.</span>
          <textarea v-model="form.message" maxlength="2000" /></label>
        <label v-if="live">Password<span class="su-hint">At least 12 characters.</span>
          <input v-model="form.password" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label>
        <label class="su-terms"><input v-model="form.terms" type="checkbox" required>I agree to the terms of service and privacy policy.</label>
        <p v-if="failure" class="su-error" role="alert">{{ failure }}</p>
        <button type="submit" class="lp-btn lp-btn-signal lp-btn-lg lp-btn-block" :disabled="busy">{{ busy ? 'Sending…' : sales ? 'Contact sales' : selected.cta }}</button>
      </form>
    </main>
  </div>
</template>
