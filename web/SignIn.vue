<script setup lang="ts">
import BrandLogo from './BrandLogo.vue';
import QuickView from './QuickView.vue';
import { ApiError, api } from './api';
import { publicConfig } from './config';
import { toast } from './toasts';
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';

const user = defineModel<string>('user', { required: true });
const password = defineModel<string>('password', { required: true });
defineProps<{ busy: boolean; error: string }>();
const emit = defineEmits<{ submit: []; go: [path: string] }>();
// With self-serve accounts open (docs/23-self-serve-signup.md) the same field takes an email.
const selfServe = ref(false);
// On the public demo site (DEMO_SITE_MODE=demo) the seeded accounts are not listed and do not sign in: a visitor
// requests a demo and gets their own logins by email, for two hours (server/demo.ts).
const demoSite = ref(false);
onMounted(async () => { const config = await publicConfig(); selfServe.value = config.selfServe; demoSite.value = config.demoSite === true; });

const DEMO_HOURS = 2;
const requesting = ref(false);
const request = ref({ name: '', email: '', reason: '' });
const requestBusy = ref(false);
const requestProblem = ref('');
const sentTo = ref('');
async function requestDemo() {
  requestBusy.value = true;
  requestProblem.value = '';
  try {
    const { name, email, reason } = request.value;
    await api('/api/demo-requests', 'POST', { name, email, reason });
    sentTo.value = email.trim();
    requesting.value = false;
    request.value = { name: '', email: '', reason: '' };
    toast.success(`Demo logins sent to ${sentTo.value}.`);
  } catch (reason) {
    requestProblem.value = reason instanceof ApiError ? reason.message : 'Something went wrong. Try again.';
  } finally {
    requestBusy.value = false;
  }
}
function go(event: MouseEvent, path: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  emit('go', path);
}

// Each option shows a photo when one exists, otherwise initials, with the name and position · tenant.
type Account = { user: string; position: string; tenant: string; avatar?: string };
const groups: { label: string; accounts: Account[] }[] = [
  { label: 'Workspace operators', accounts: [
    { user: 'jordan', position: 'Agent, supervisor', tenant: 'Atlas Support, Beacon CX' },
    { user: 'atlas-agent', position: 'Agent', tenant: 'Atlas Support' },
    { user: 'atlas-admin', position: 'Administrator', tenant: 'Atlas Support' },
    { user: 'beacon-admin', position: 'Administrator', tenant: 'Beacon CX' },
    { user: 'invitee', position: 'Invitee', tenant: 'No workspace yet' }
  ] },
  { label: 'Northstar call center', accounts: [
    { user: 'ns-manager', position: 'Manager', tenant: 'Northstar' },
    { user: 'ns-quality', position: 'Quality analyst', tenant: 'Northstar' },
    { user: 'ns-agent', position: 'Call agent', tenant: 'Northstar' },
    { user: 'ns-finance', position: 'Finance', tenant: 'Northstar' },
    { user: 'ns-hr', position: 'HR', tenant: 'Northstar' },
    { user: 'ns-admin', position: 'Administrator', tenant: 'Northstar' }
  ] },
  { label: 'Platform staff', accounts: [
    { user: 'provisioner', position: 'Provisioner', tenant: 'Platform' },
    { user: 'subscription-admin', position: 'Subscription admin', tenant: 'Platform' },
    { user: 'platform-admin', position: 'Platform admin', tenant: 'Platform' }
  ] }
];
const initials = (name: string) => name.split(/[-.\s]+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('');
const tone = (name: string) => [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
const accounts = groups.flatMap((group) => group.accounts);

const open = ref(false);
const upward = ref(false);
const maxHeight = ref(440);
const active = ref(0);
const picker = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const passwordField = ref<HTMLInputElement>();
const options = ref<HTMLElement[]>([]);

async function show() {
  const bounds = trigger.value?.getBoundingClientRect();
  if (bounds) {
    const below = innerHeight - bounds.bottom;
    upward.value = below < 420 && bounds.top > below;
    // Keep the whole menu on screen: the dropup opens above the label, the dropdown below the field.
    maxHeight.value = Math.max(180, Math.min(440, (upward.value ? bounds.top - 32 : below) - 16));
  }
  active.value = Math.max(0, accounts.findIndex((item) => item.user === user.value.trim().toLowerCase()));
  open.value = true;
  await nextTick();
  options.value[active.value]?.focus();
}

function hide(returnFocus = true) {
  open.value = false;
  if (returnFocus) trigger.value?.focus();
}

// On the public hosted demo the server shares the synthetic accounts' password; elsewhere this stays empty.
const sharedPassword = ref('');
onMounted(async () => {
  const response = await fetch('/api/demo-password').catch(() => undefined);
  if (response?.ok) sharedPassword.value = ((await response.json()) as { password?: string }).password ?? '';
});

async function choose(account: Account) {
  user.value = account.user;
  if (sharedPassword.value) password.value = sharedPassword.value;
  open.value = false;
  await nextTick();
  passwordField.value?.focus();
}

function move(step: number) {
  active.value = (active.value + step + accounts.length) % accounts.length;
  options.value[active.value]?.focus();
}

function keydown(event: KeyboardEvent) {
  const keys: Record<string, () => void> = {
    ArrowDown: () => move(1),
    ArrowUp: () => move(-1),
    Home: () => move(-active.value),
    End: () => move(accounts.length - 1 - active.value),
    Enter: () => void choose(accounts[active.value]),
    ' ': () => void choose(accounts[active.value]),
    Escape: () => hide()
  };
  if (event.key === 'Tab') { hide(false); return; }
  const action = keys[event.key];
  if (action) { event.preventDefault(); action(); }
}

function outside(event: PointerEvent) {
  if (open.value && !picker.value?.contains(event.target as Node)) hide(false);
}
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside));
const index = (account: Account) => accounts.indexOf(account);
</script>

<template>
  <div class="auth" :inert="requesting || undefined">
    <section class="promo" aria-labelledby="promo-title">
      <div class="promo-top">
        <span class="wordmark light" role="img" aria-label="Contact Center Pro"><BrandLogo on-dark /></span>
        <span class="promo-tag">{{ demoSite || sharedPassword ? 'Hosted synthetic demo' : 'Local synthetic environment' }}</span>
      </div>

      <div class="promo-body">
        <p class="eyebrow">Multi-tenant operations</p>
        <h2 id="promo-title" class="promo-title">Every client floor runs behind its own wall.</h2>
        <p class="promo-lede">One account can work several client workspaces. Each one brings its own role, plan and queues, and the server checks all three again on every request.</p>

        <figure class="floors" aria-label="Example: jordan's two workspaces">
          <div class="floor">
            <div class="floor-head"><span class="chip-mono tone-0">AS</span><div><strong>Atlas Support</strong><span>Agent · Starter</span></div></div>
            <ul>
              <li><span>Account support</span><b>4</b></li>
              <li><span>Order support</span><b>4</b></li>
            </ul>
            <p class="floor-mods"><span>Command Center</span><span>Conversations</span><span class="off">Analytics</span><span class="off">Exports</span></p>
          </div>
          <div class="floor-switch" aria-hidden="true"><span>jordan</span><svg viewBox="0 0 48 12"><path d="M0 6h44m0 0-5-4m5 4-5 4" /></svg></div>
          <div class="floor">
            <div class="floor-head"><span class="chip-mono tone-2">BC</span><div><strong>Beacon CX</strong><span>Supervisor · Enterprise</span></div></div>
            <ul>
              <li><span>Priority care</span><b>4</b></li>
              <li><span>Technical support</span><b>4</b></li>
            </ul>
            <p class="floor-mods"><span>Command Center</span><span>Conversations</span><span>Analytics</span><span>Exports</span></p>
          </div>
          <figcaption>Switching workspace changes the menu, the data and the allowed actions together. Nothing from the previous workspace stays on screen.</figcaption>
        </figure>
      </div>

      <ol class="principles">
        <li><b>01</b><strong>Isolated by row</strong><span>PostgreSQL row security scopes every query to one tenant.</span></li>
        <li><b>02</b><strong>Roles per workspace</strong><span>Platform grants never open a tenant, and tenant roles never open the platform.</span></li>
        <li><b>03</b><strong>Plans enforced on the server</strong><span>A downgrade removes modules and cancels reports on the next request.</span></li>
      </ol>
    </section>

    <main id="main" tabindex="-1" class="auth-panel">
      <div class="auth-form-wrap">
        <h1>Sign in</h1>
        <p v-if="demoSite" class="subtitle">Use the demo logins we emailed you. Nothing here touches real customers.</p>
        <p v-else class="subtitle">{{ selfServe ? 'Use your work email, or a demo account.' : 'Use a demo account.' }} Nothing here touches real customers.</p>

        <form class="auth-form" @submit.prevent="emit('submit')">
          <div ref="picker" class="picker">
            <label for="sign-in-user">{{ selfServe ? 'Email or demo username' : 'Username' }}</label>
            <div class="field-group" :class="{ single: demoSite }">
              <input id="sign-in-user" v-model="user" autocomplete="username" required maxlength="254" spellcheck="false" autocapitalize="none"
                :placeholder="demoSite ? 'ns-admin-k7q2' : undefined">
              <button v-if="!demoSite" ref="trigger" type="button" class="dots" aria-label="Choose a demo account" aria-haspopup="listbox"
                :aria-expanded="open" aria-controls="demo-accounts" @click="open ? hide() : show()" @keydown.down.prevent="show">
                <span aria-hidden="true"><i></i><i></i><i></i></span>
              </button>
            </div>
            <div v-if="open && !demoSite" id="demo-accounts" class="picker-menu" :class="{ up: upward }" :style="{ maxHeight: maxHeight + 'px' }" role="listbox" aria-label="Demo accounts" @keydown="keydown">
              <template v-for="group in groups" :key="group.label">
                <p class="picker-group" aria-hidden="true">{{ group.label }}</p>
                <div v-for="account in group.accounts" :key="account.user" :ref="(element) => { if (element) options[index(account)] = element as HTMLElement; }"
                  role="option" tabindex="-1" class="picker-option" :aria-selected="user.trim().toLowerCase() === account.user"
                  @click="choose(account)" @focus="active = index(account)">
                  <img v-if="account.avatar" class="picker-avatar" :src="account.avatar" alt="">
                  <span v-else class="picker-avatar" :class="'tone-' + tone(account.user)" aria-hidden="true">{{ initials(account.user) }}</span>
                  <span class="picker-user">{{ account.user }}</span>
                  <span class="picker-detail">{{ account.position }} · {{ account.tenant }}</span>
                </div>
              </template>
            </div>
          </div>
          <div class="field">
            <span class="label-row"><label for="sign-in-password">Password</label><a v-if="selfServe" href="/forgot-password" @click="go($event, '/forgot-password')">Forgot password?</a></span>
            <input id="sign-in-password" ref="passwordField" v-model="password" autocomplete="current-password" type="password" required maxlength="256">
          </div>
          <p v-if="error" class="alert" role="alert">{{ error }}</p>
          <button class="primary wide" :disabled="busy">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
          <button v-if="demoSite" type="button" class="ghost wide" @click="requesting = true">Request a demo</button>
        </form>

        <p v-if="selfServe" class="auth-hint">New here? <a href="/signup" @click="go($event, '/signup')">Start a 14-day free trial</a>.</p>
        <p v-if="demoSite && sentTo" class="auth-hint" role="status">Logins sent to <b>{{ sentTo }}</b>. Check your inbox, and the spam folder if it is not there in a minute.</p>
        <p v-else-if="demoSite" class="auth-hint">No logins yet? Request a demo for a private copy of the Northstar workspace, with a login for every role, for {{ DEMO_HOURS }} hours.</p>
        <p v-else-if="sharedPassword" class="auth-hint">Public demo: choose an account with the <b aria-hidden="true">•••</b> button and the password fills in.</p>
        <p v-else class="auth-hint">Passwords come from <code>scripts/seed.ts</code>. The seed prints them once and rotates them on every run.</p>
      </div>
      <p class="auth-foot">Synthetic data only. Live voice is planned for Milestone 4.</p>
    </main>
  </div>

  <Teleport to="body">
    <Transition name="slide">
      <div v-if="requesting" class="panel-layer">
        <QuickView title="Request a demo" :problem="requestProblem" @close="requesting = false">
          <form id="demo-request-form" class="side-form create-form" @submit.prevent="requestDemo">
            <p class="demo-request-lede">We email you a sign-in for each role (administrator, manager, quality, agent, finance and HR) in a private copy of the Northstar workspace. The logins and the copy last {{ DEMO_HOURS }} hours. All data is synthetic.</p>
            <label>Name<input v-model="request.name" required maxlength="80" autocomplete="name"></label>
            <label>Work email<input v-model="request.email" type="email" required maxlength="254" autocomplete="email" spellcheck="false" autocapitalize="none"></label>
            <label>What would you like to see?<textarea v-model="request.reason" required maxlength="500" rows="4" placeholder="For example: how supervisors barge into calls, or how campaigns are set up."></textarea></label>
          </form>
          <template #footer>
            <button class="ghost" type="button" @click="requesting = false">Cancel</button>
            <button class="primary" type="submit" form="demo-request-form" :disabled="requestBusy">{{ requestBusy ? 'Setting up your demo…' : 'Email my logins' }}</button>
          </template>
        </QuickView>
      </div>
    </Transition>
  </Teleport>
</template>
