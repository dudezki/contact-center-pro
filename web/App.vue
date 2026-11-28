<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import SignIn from './SignIn.vue';
import Icon from './Icon.vue';
import { api, ApiError, type Catalog, type Context, type Conversation, type Count, type Grant, type Identity, type Member, type Report, type Workspace } from './api';

const person = ref<Identity>();
const workspaces = ref<Workspace[]>([]);
const current = ref<Context>();
const section = ref('');
const workspaceId = ref('');
const view = ref<'loading'|'login'|'select'|'workspace'|'platform'|'error'>('loading');
const error = ref('');
const notice = ref('');
const busy = ref(false);
const counts = ref<Count[]>([]);
const queues = ref<{ name: string; count: number }[]>([]);
const workspaceName = ref('');
const records = ref<Conversation[]>([]);
const reports = ref<Report[]>([]);
const members = ref<Member[]>([]);
const catalog = ref<Catalog[]>([]);
const grants = ref<Grant[]>([]);
const grantForm = ref({ user: '', role: 'provisioner', active: true });
const dirty = ref(false);
let lastRoute = location.pathname + location.search;
let accessTimer: number | undefined;
let checkingAccess = false;
let signingOut = false;
const main = ref<HTMLElement>();
const pending = ref<AbortController>();
const loadingSection = ref(false);
const signIn = ref({ user: '', password: '' });
const invitation = ref('');
const memberForm = ref({ invitee: '', role: 'agent' });
const provisionForm = ref({ name: '', slug: '' });
const exportRequests = new Map<string, string>();
let provisioningRequest: { payload: string; key: string } | undefined;
const bootstrapForm = ref({ tenant: '', invitee: '' });
const invitationToken = ref('');
const bootstrapId = ref('');
const sections = computed(() => [
  ...(current.value?.modules ?? []),
  ...(current.value?.permissions.includes('members') ? ['members'] : [])
]);
const statusTotals = computed(() => ['open', 'pending', 'closed'].map((status) => ({
  status, count: counts.value.find((item) => item.status === status)?.count ?? 0
})));
const total = computed(() => statusTotals.value.reduce((sum, item) => sum + item.count, 0));
const largestQueue = computed(() => Math.max(1, ...queues.value.map((queue) => queue.count)));
const title = (value: string) => value ? value[0].toUpperCase() + value.slice(1) : '';
const path = (part: string) => `/api/tenants/${workspaceId.value}/${part}`;
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

function resetContent() {
  counts.value = []; queues.value = []; records.value = []; reports.value = []; members.value = [];
  invitationToken.value = ''; bootstrapId.value = ''; memberForm.value = { invitee: '', role: 'agent' };
  filter.value = 'all';
}

function showError(reason: unknown) {
  if (reason instanceof ApiError && reason.status === 401) {
    exportRequests.clear();
    person.value = undefined;
    workspaces.value = [];
    current.value = undefined;
    resetContent();
    view.value = 'login';
  }
  error.value = describe(reason);
}

async function loadSection(controller: AbortController) {
  const signal = controller.signal;
  const selected = section.value;
  const target = path(selected);
  try {
    if (selected === 'overview' || selected === 'analytics') {
      const data = await api<{ counts: Count[]; queues: { name: string; count: number }[] }>(target, 'GET', {}, signal);
      if (!signal.aborted) { counts.value = data.counts; queues.value = data.queues; }
    } else if (selected === 'conversations') {
      const data = await api<Conversation[]>(target, 'GET', {}, signal);
      const assignees = current.value?.role === 'admin'
        ? await api<Member[]>(path('members'), 'GET', {}, signal) : [];
      if (!signal.aborted) { records.value = data; members.value = assignees.filter((member) => member.active); }
    } else if (selected === 'exports') {
      const data = await api<Report[]>(target, 'GET', {}, signal);
      if (!signal.aborted) reports.value = data;
    } else if (selected === 'members') {
      const data = await api<Member[]>(target, 'GET', {}, signal);
      if (!signal.aborted) members.value = data;
    }
  } catch (reason) {
    if (!signal.aborted) {
      if (reason instanceof ApiError && [403,404].includes(reason.status)) {
        current.value = undefined;
        resetContent();
        view.value = 'error';
      }
      showError(reason);
    }
  }
}

async function route(moveFocus = false) {
  const previous = view.value;
  pending.value?.abort();
  const controller = new AbortController();
  pending.value = controller;
  current.value = undefined;
  loadingSection.value = false;
  error.value = ''; notice.value = ''; resetContent();
  view.value = 'loading';
  dirty.value = false;
  lastRoute = location.pathname + location.search;
  catalog.value = []; grants.value = [];
  const routePath = location.pathname;
  const match = /^\/workspaces\/([a-f\d-]{36})(?:\/([a-z]+))?$/i.exec(routePath);
  try {
    const signal = controller.signal;
    const [identity, memberships] = await Promise.all([
      api<Identity>('/api/me','GET',{},signal), api<Workspace[]>('/api/me/tenants','GET',{},signal)
    ]);
    if (signal.aborted) return;
    person.value = identity; workspaces.value = memberships;
    if (routePath === '/platform' && identity.platform.length) {
      if (identity.platform.includes('subscription_admin')) {
        const items = await api<Catalog[]>('/api/platform/tenants','GET',{},signal);
        if (signal.aborted) return;
        catalog.value = items;
      }
      if (identity.platform.includes('platform_admin')) {
        const items = await api<Grant[]>('/api/platform/grants','GET',{},signal);
        if (signal.aborted) return;
        grants.value = items;
      }
      view.value = 'platform';
    } else {
      const direct = routePath === '/' && !location.search && memberships.length === 1 ? memberships[0] : undefined;
      if (direct) {
        lastRoute = `/workspaces/${direct.id}/overview`;
        history.replaceState(null,'',lastRoute);
      }
      workspaceId.value = match?.[1] ?? direct?.id ?? '';
      if (!workspaceId.value) {
        view.value = 'select';
      } else {
        const data = await api<Context>(path('context'),'GET',{},signal);
        if (signal.aborted) return;
        current.value = data;
        workspaceName.value = data.displayName;
        section.value = match?.[2] ?? 'overview';
        if (!sections.value.includes(section.value)) {
          view.value = 'error';
          error.value = 'Your role or plan does not allow this page.';
          return;
        }
        view.value = 'workspace';
        loadingSection.value = true;
        await loadSection(controller);
      }
    }
  } catch (reason) {
    if (!controller.signal.aborted) {
      view.value = 'error';
      showError(reason);
      // A missing session on first load or right after sign-out is the normal signed-out state, not an expiry.
      if (reason instanceof ApiError && reason.status === 401 && (signingOut || previous === 'loading' || previous === 'login')) error.value = '';
    }
  } finally {
    signingOut = false;
    if (!controller.signal.aborted) {
      loadingSection.value = false;
      if (moveFocus) { await nextTick(); main.value?.focus(); }
    }
  }
}

function canLeave() {
  return !dirty.value || window.confirm('Discard unsaved changes?');
}

function navigate(destination: string) {
  moreOpen.value = false;
  if (!canLeave()) return;
  history.pushState(null,'',destination);
  void route(true);
}

async function run(work: () => Promise<void>) {
  if (busy.value) return;
  const controller = pending.value;
  busy.value = true; error.value = ''; notice.value = '';
  try { await work(); }
  catch (reason) { if (controller === pending.value) showError(reason); }
  finally { busy.value = false; }
}

async function login() {
  await run(async () => {
    await api('/api/sign-in','POST',signIn.value);
    signIn.value.password = '';
    await route(true);
  });
}

async function logout() {
  await run(async () => {
    if (!canLeave()) return;
    await api('/api/sign-out','POST');
    signingOut = true;
    exportRequests.clear();
    dirty.value = false;
    navigate('/');
  });
}

async function acceptInvite() {
  await run(async () => {
    const result = await api<{ tenantId: string }>('/api/invitations/accept','POST',{ token: invitation.value });
    invitation.value = ''; dirty.value = false;
    navigate(`/workspaces/${result.tenantId}/overview`);
  });
}

async function saveStatus(event: Event, record: Conversation) {
  const select = event.target as HTMLSelectElement;
  const controller = pending.value;
  const status = select.value;
  select.value = record.status;
  await run(async () => {
    const result = await api<Conversation>(path('conversations/' + record.id),'PATCH',{ status });
    if (controller === pending.value) { record.status = result.status; notice.value = 'Conversation updated.'; }
  });
}

async function saveAssignment(event: Event, record: Conversation) {
  const select = event.target as HTMLSelectElement;
  const controller = pending.value;
  const assignedUserId = select.value || null;
  select.value = record.assignedUserId ?? '';
  await run(async () => {
    const result = await api<Conversation>(path('conversations/' + record.id),'PATCH',{ assignedUserId });
    if (controller === pending.value) { record.assignedUserId = result.assignedUserId; notice.value = 'Assignment updated.'; }
  });
}

async function requestExport() {
  const controller = pending.value;
  await run(async () => {
    const tenant = workspaceId.value;
    const requestKey = exportRequests.get(tenant) ?? crypto.randomUUID();
    exportRequests.set(tenant, requestKey);
    await api(path('exports'),'POST',{ requestKey });
    exportRequests.delete(tenant);
    if (controller && controller === pending.value) {
      await loadSection(controller);
      notice.value = 'Report queued. Refresh to check when it is ready.';
    }
  });
}

async function issueInvite(bootstrap: boolean) {
  const controller = pending.value;
  await run(async () => {
    const result = await api<{ token: string; id: string }>(bootstrap ? `/api/platform/tenants/${bootstrapForm.value.tenant}/bootstrap-invitations` : path('invitations'),'POST',
      bootstrap ? { invitee: bootstrapForm.value.invitee } : memberForm.value);
    if (controller === pending.value) {
      invitationToken.value = result.token;
      if (bootstrap) bootstrapId.value = result.id;
      dirty.value = false;
      notice.value = 'Invitation created. Share the token with the intended demo account.';
    }
  });
}

async function createTenant() {
  const controller = pending.value;
  await run(async () => {
    const form = { ...provisionForm.value };
    const payload = JSON.stringify(form);
    if (provisioningRequest?.payload !== payload) provisioningRequest = { payload, key: crypto.randomUUID() };
    const result = await api<{ id: string }>('/api/platform/tenants','POST',{ ...form, requestKey: provisioningRequest.key });
    if (controller === pending.value) {
      bootstrapForm.value.tenant = result.id;
      dirty.value = false;
      notice.value = 'Workspace created. Invite its administrator.';
    }
  });
}

async function changeSubscription(item: Catalog, form: Event) {
  const data = new FormData(form.target as HTMLFormElement);
  const controller = pending.value;
  await run(async () => {
    await api(`/api/platform/tenants/${item.id}/subscription`,'PUT',
      { plan: data.get('plan'), status: data.get('status'), revision: item.revision });
    const response = await api<Catalog[]>('/api/platform/tenants');
    if (controller === pending.value) { dirty.value = false; catalog.value = response; notice.value = 'Subscription updated.'; }
  });
}

async function saveSettings() {
  const controller = pending.value;
  await run(async () => {
    await api(path('settings'),'PATCH',{ name: workspaceName.value });
    if (controller === pending.value) {
      dirty.value = false;
      await route();
      notice.value = 'Workspace name saved.';
    }
  });
}

async function changeMember(member: Member, event: Event) {
  const values = new FormData(event.target as HTMLFormElement);
  const controller = pending.value;
  await run(async () => {
    await api(path('members/' + member.id),'PATCH',{ role: values.get('role'), active: values.get('active') === 'on' });
    if (controller && controller === pending.value) {
      dirty.value = false;
      if (member.id === person.value?.id) await route(true);
      else await loadSection(controller);
    }
  });
}

async function cancelInvitation() {
  const request = '/api/platform/tenants/' + bootstrapForm.value.tenant + '/bootstrap-invitations/' + bootstrapId.value;
  const controller = pending.value;
  await run(async () => {
    await api(request, 'DELETE');
    if (controller === pending.value) {
      invitationToken.value = ''; bootstrapId.value = ''; notice.value = 'Invitation canceled.';
    }
  });
}

async function changeGrant() {
  const controller = pending.value;
  await run(async () => {
    await api('/api/platform/grants','PUT',grantForm.value);
    if (controller === pending.value) {
      dirty.value = false;
      if (grantForm.value.user === person.value?.subject) { await route(true); return; }
      const result = await api<Grant[]>('/api/platform/grants');
      if (controller === pending.value) { grants.value = result; notice.value = 'Grant saved.'; }
    }
  });
}

async function recheckAccess() {
  const controller = pending.value;
  const active = current.value;
  if (checkingAccess || !controller || !active || view.value !== 'workspace') return;
  checkingAccess = true;
  try {
    const next = await api<Context>(path('context'), 'GET', {}, controller.signal);
    if (controller !== pending.value || controller.signal.aborted) return;
    if (JSON.stringify(next) !== JSON.stringify(active)) await route();
  } catch (reason) {
    if (controller === pending.value && !controller.signal.aborted &&
        reason instanceof ApiError && [401,403,404].includes(reason.status)) {
      controller.abort();
      current.value = undefined;
      resetContent();
      view.value = 'error';
      showError(reason);
    }
  } finally {
    checkingAccess = false;
  }
}

const filter = ref<'all'|'open'|'pending'|'closed'>('all');
const modulesInCatalog = ['overview', 'conversations', 'analytics', 'exports'];
const lockedModules = computed(() => modulesInCatalog.filter((item) => current.value && !current.value.modules.includes(item)));
const visibleRecords = computed(() => filter.value === 'all' ? records.value : records.value.filter((item) => item.status === filter.value));
const recordTotals = computed(() => ({
  all: records.value.length,
  open: records.value.filter((item) => item.status === 'open').length,
  pending: records.value.filter((item) => item.status === 'pending').length,
  closed: records.value.filter((item) => item.status === 'closed').length
}));
const share = (count: number) => total.value ? Math.round(count / total.value * 100) : 0;
const resolved = computed(() => share(statusTotals.value.find((item) => item.status === 'closed')?.count ?? 0));
const queueTotal = computed(() => queues.value.reduce((sum, item) => sum + item.count, 0));
const donut = computed(() => {
  let offset = 25;
  return statusTotals.value.map((item) => {
    const length = total.value ? item.count / total.value * 100 : 0;
    const segment = { status: item.status, length, offset };
    offset -= length;
    return segment;
  });
});
const activeSeats = computed(() => members.value.filter((member) => member.active).length);
const monogram = (name: string) => name.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase();
const tone = (id: string) => [...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
const assigneeName = (id: string | null) => members.value.find((member) => member.id === id)?.subject ?? 'Unassigned';
function ago(value: string) {
  const minutes = Math.round((Date.now() - Date.parse(value)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}
const stamp = (value: string) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '';
const platformLabels: Record<string, string> = {
  provisioner: 'Tenant Provisioner', subscription_admin: 'Subscription Administrator', platform_admin: 'Platform Administrator'
};

// Mobile tab row: keep two tabs inline (always including the current one) and move the rest into a "More" menu.
const narrow = ref(false);
const moreOpen = ref(false);
const moreMenu = ref<HTMLElement>();
const moreButton = ref<HTMLButtonElement>();
const narrowQuery = window.matchMedia('(max-width: 900px)');
const syncNarrow = () => { narrow.value = narrowQuery.matches; if (!narrow.value) moreOpen.value = false; };
const inlineSections = computed(() => {
  if (!narrow.value) return sections.value;
  const shown = sections.value.slice(0, 2);
  if (sections.value.includes(section.value) && !shown.includes(section.value)) shown[shown.length - 1] = section.value;
  return shown;
});
const overflowSections = computed(() => sections.value.filter((item) => !inlineSections.value.includes(item)));
const hasOverflow = computed(() => narrow.value && (overflowSections.value.length > 0 || !!person.value?.platform.length));
async function toggleMore() {
  moreOpen.value = !moreOpen.value;
  if (moreOpen.value) { await nextTick(); moreMenu.value?.querySelector('a')?.focus(); }
}
function moreKeydown(event: KeyboardEvent) {
  const links = [...(moreMenu.value?.querySelectorAll('a') ?? [])];
  const index = links.indexOf(document.activeElement as HTMLAnchorElement);
  if (event.key === 'Escape') { moreOpen.value = false; moreButton.value?.focus(); }
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    links[(index + (event.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length]?.focus();
  }
}
const closeMore = (event: PointerEvent) => {
  if (moreOpen.value && !moreMenu.value?.parentElement?.contains(event.target as Node)) moreOpen.value = false;
};

const historyChanged = () => {
  if (canLeave()) void route(true);
  else history.pushState(null, '', lastRoute);
};
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (dirty.value) { event.preventDefault(); event.returnValue = true; }
};
onMounted(() => {
  window.addEventListener('popstate',historyChanged);
  window.addEventListener('beforeunload',beforeUnload);
  document.addEventListener('visibilitychange',recheckAccess);
  accessTimer = window.setInterval(recheckAccess, 8000);
  syncNarrow();
  narrowQuery.addEventListener('change', syncNarrow);
  document.addEventListener('pointerdown', closeMore);
  void route();
});
onBeforeUnmount(() => {
  pending.value?.abort();
  window.clearInterval(accessTimer);
  window.removeEventListener('popstate',historyChanged);
  window.removeEventListener('beforeunload',beforeUnload);
  document.removeEventListener('visibilitychange',recheckAccess);
  narrowQuery.removeEventListener('change', syncNarrow);
  document.removeEventListener('pointerdown', closeMore);
});
</script>


<template>
  <a class="skip" href="#main">Skip to content</a>

  <SignIn v-if="view === 'login'" v-model:user="signIn.user" v-model:password="signIn.password" :busy="busy" :error="error" @submit="login" />

  <div v-else-if="view === 'workspace' && current" class="shell">
    <aside class="rail">
      <a class="wordmark rail-brand" href="/?choose=1" @click.prevent="navigate('/?choose=1')"><span aria-hidden="true" class="mark"><i></i><i></i><i></i><i></i><i></i></span> Contact Center</a>
      <label class="switcher">
        <span class="chip-mono" :class="'tone-' + tone(current.id)" aria-hidden="true">{{ monogram(current.displayName) }}</span>
        <span class="sr-only">Switch workspace</span>
        <select :value="current.id" @change="navigate('/workspaces/' + ($event.target as HTMLSelectElement).value + '/overview')">
          <option v-for="item in workspaces" :key="item.id" :value="item.id">{{ item.displayName }}</option>
        </select>
        <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" /></svg>
      </label>
      <nav aria-label="Workspace">
        <a v-for="item in inlineSections" :key="item" :href="'/workspaces/' + current.id + '/' + item" :aria-current="section === item ? 'page' : undefined"
          @click.prevent="navigate('/workspaces/' + current.id + '/' + item)"><Icon :name="item" />{{ title(item) }}</a>
        <a v-if="person?.platform.length && !narrow" href="/platform" class="nav-platform" @click.prevent="navigate('/platform')"><Icon name="platform" />Platform console</a>
        <div v-if="hasOverflow" class="more">
          <button ref="moreButton" type="button" class="more-button" aria-haspopup="true" :aria-expanded="moreOpen" aria-controls="more-menu" @click="toggleMore">
            More<svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" /></svg>
          </button>
          <div v-if="moreOpen" id="more-menu" ref="moreMenu" class="more-menu" @keydown="moreKeydown">
            <a v-for="item in overflowSections" :key="item" :href="'/workspaces/' + current.id + '/' + item"
              @click.prevent="navigate('/workspaces/' + current.id + '/' + item)"><Icon :name="item" />{{ title(item) }}</a>
            <a v-if="person?.platform.length" href="/platform" @click.prevent="navigate('/platform')"><Icon name="platform" />Platform console</a>
          </div>
        </div>
      </nav>
      <div class="plan-card">
        <p class="plan-name">{{ title(current.plan) }} plan</p>
        <p class="plan-meta">Up to {{ current.seats }} active members</p>
        <ul v-if="lockedModules.length" class="plan-locked" aria-label="Not included in this plan">
          <li v-for="item in lockedModules" :key="item"><Icon name="lock" />{{ title(item) }}</li>
        </ul>
        <p v-else class="plan-meta">Every module is included.</p>
      </div>
      <div class="rail-user">
        <span class="avatar" aria-hidden="true">{{ person?.subject.slice(0,1).toUpperCase() }}</span><span class="rail-name">{{ person?.subject }}</span>
        <button class="ghost icon-button" type="button" aria-label="Sign out" title="Sign out" :disabled="busy" @click="logout"><Icon name="out" /></button>
      </div>
    </aside>

    <div class="stage">
      <header class="stage-head">
        <p class="crumbs"><span>{{ current.displayName }}</span><span aria-hidden="true">/</span><span>{{ title(section) }}</span></p>
        <p class="role-chip"><span class="dot" aria-hidden="true"></span>{{ title(current.role) }} · {{ title(current.plan) }}</p>
      </header>

      <main id="main" ref="main" tabindex="-1" class="content">
        <div class="page-head">
          <div>
            <h1>{{ title(section) }}</h1>
            <p v-if="section === 'overview'" class="subtitle">{{ current.role === 'agent' ? 'Counts include only the conversations assigned to you.' : 'Current workload across every queue in this workspace.' }}</p>
            <p v-else-if="section === 'analytics'" class="subtitle">How conversations are distributed by status and queue.</p>
            <p v-else-if="section === 'conversations'" class="subtitle">{{ records.length }} {{ current.role === 'agent' ? 'assigned to you' : 'in this workspace' }}</p>
            <p v-else-if="section === 'exports'" class="subtitle">CSV snapshots of conversation totals. Only you can download the reports you request.</p>
            <p v-else-if="section === 'members'" class="subtitle">Invite people, change roles and remove access.</p>
          </div>
          <a v-if="section === 'overview' && sections.includes('conversations')" class="text-action" :href="'/workspaces/' + current.id + '/conversations'" @click.prevent="navigate('/workspaces/' + current.id + '/conversations')">Open inbox <Icon name="arrow" /></a>
          <div v-else-if="section === 'exports'" class="actions">
            <button class="ghost" type="button" @click="route()">Refresh</button>
            <button class="primary" type="button" :disabled="busy" @click="requestExport">Request report</button>
          </div>
        </div>

        <p v-if="error" class="alert" role="alert">{{ error }} <button class="ghost small" @click="route()">Retry</button></p>
        <p v-if="notice" class="notice" role="status">{{ notice }}</p>

        <div v-if="loadingSection" class="skeleton" role="status"><span class="sr-only">Loading {{ section }}…</span><i></i><i></i><i></i></div>

        <template v-else-if="section === 'overview' && !error">
          <dl class="kpis">
            <div class="kpi kpi-open"><dt>Open</dt><dd>{{ statusTotals[0].count }}</dd><span class="kpi-note">waiting on the team</span></div>
            <div class="kpi"><dt>Pending</dt><dd>{{ statusTotals[1].count }}</dd><span class="kpi-note">waiting on the customer</span></div>
            <div class="kpi"><dt>Closed</dt><dd>{{ statusTotals[2].count }}</dd><span class="kpi-note">of {{ total }} total</span></div>
            <div class="kpi"><dt>Resolved</dt><dd>{{ resolved }}<small>%</small></dd><span class="kpi-note">closed share</span></div>
          </dl>
          <div v-if="total" class="mix" aria-hidden="true">
            <span v-for="item in statusTotals" :key="item.status" :class="'seg-' + item.status" :style="{ flexGrow: item.count }"></span>
          </div>
          <section class="block" aria-labelledby="queue-counts">
            <div class="block-head"><h2 id="queue-counts">Queue workload</h2><span>{{ queues.length }} {{ queues.length === 1 ? 'queue' : 'queues' }}</span></div>
            <ul v-if="queues.length" class="bars">
              <li v-for="queue in queues" :key="queue.name">
                <span class="bar-label">{{ queue.name }}</span>
                <span class="bar-track" aria-hidden="true"><span :style="{ width: (queue.count / largestQueue * 100) + '%' }"></span></span>
                <strong>{{ queue.count }}</strong>
              </li>
            </ul>
            <p v-else class="empty">No conversations yet. New conversations will appear here once they reach a queue.</p>
          </section>
        </template>

        <template v-else-if="section === 'analytics' && !error">
          <div class="analytics">
            <section class="block" aria-labelledby="status-share">
              <div class="block-head"><h2 id="status-share">Status share</h2><span>{{ total }} conversations</span></div>
              <div class="donut-row">
                <svg class="donut" viewBox="0 0 42 42" aria-hidden="true">
                  <circle class="donut-base" cx="21" cy="21" r="15.915" />
                  <circle v-for="item in donut" :key="item.status" :class="'ring-' + item.status" cx="21" cy="21" r="15.915"
                    :stroke-dasharray="item.length + ' ' + (100 - item.length)" :stroke-dashoffset="item.offset" />
                  <text x="21" y="22.5">{{ resolved }}%</text>
                </svg>
                <table class="legend">
                  <thead><tr><th scope="col">Status</th><th scope="col" class="numeric">Count</th><th scope="col" class="numeric">Share</th></tr></thead>
                  <tbody><tr v-for="item in statusTotals" :key="item.status">
                    <td><span class="swatch" :class="'seg-' + item.status" aria-hidden="true"></span>{{ title(item.status) }}</td>
                    <td class="numeric">{{ item.count }}</td><td class="numeric">{{ share(item.count) }}%</td>
                  </tr></tbody>
                </table>
              </div>
            </section>
            <section class="block" aria-labelledby="queue-share">
              <div class="block-head"><h2 id="queue-share">Queue share</h2><span>{{ queues.length }} {{ queues.length === 1 ? 'queue' : 'queues' }}</span></div>
              <table v-if="queues.length" class="legend">
                <thead><tr><th scope="col">Queue</th><th scope="col" class="numeric">Conversations</th><th scope="col" class="numeric">Share</th></tr></thead>
                <tbody><tr v-for="queue in queues" :key="queue.name">
                  <td>{{ queue.name }}</td><td class="numeric">{{ queue.count }}</td>
                  <td class="numeric">{{ queueTotal ? Math.round(queue.count / queueTotal * 100) : 0 }}%</td>
                </tr></tbody>
              </table>
              <p v-else class="empty">No conversations are available to analyze.</p>
            </section>
          </div>
        </template>

        <template v-else-if="section === 'conversations'">
          <div v-if="records.length" class="filters" role="group" aria-label="Filter by status">
            <button v-for="key in (['all','open','pending','closed'] as const)" :key="key" type="button" class="filter" :aria-pressed="filter === key" @click="filter = key">
              {{ key === 'all' ? 'All' : title(key) }}<span>{{ recordTotals[key] }}</span>
            </button>
          </div>
          <div v-if="visibleRecords.length" class="table-wrap bleed"><table class="inbox">
            <thead><tr>
              <th scope="col">Conversation</th><th scope="col">Queue</th><th scope="col" class="hide-sm">Opened</th>
              <th scope="col">Status</th><th v-if="current.role === 'admin'" scope="col">Assignee</th>
            </tr></thead>
            <tbody><tr v-for="record in visibleRecords" :key="record.id">
              <td><span class="subject">{{ record.subject }}</span><span class="meta"><span class="mono">#{{ record.id.slice(0,8) }}</span><span class="show-sm">{{ ago(record.openedAt) }}</span></span></td>
              <td><span class="queue-tag">{{ record.queue }}</span></td>
              <td class="hide-sm muted"><time :datetime="record.openedAt" :title="stamp(record.openedAt)">{{ ago(record.openedAt) }}</time></td>
              <td>
                <span v-if="current.permissions.includes('update')" class="status-select" :class="'is-' + record.status">
                  <select :aria-label="'Status for ' + record.id.slice(0,8)" :value="record.status" :disabled="busy" @change="saveStatus($event,record)">
                    <option v-for="status in ['open','pending','closed']" :key="status" :value="status">{{ title(status) }}</option>
                  </select>
                </span>
                <span v-else class="status" :class="'is-' + record.status">{{ title(record.status) }}</span>
              </td>
              <td v-if="current.role === 'admin'">
                <select class="plain-select" :aria-label="'Assignee for ' + record.id.slice(0,8)" :title="assigneeName(record.assignedUserId)" :value="record.assignedUserId ?? ''" :disabled="busy" @change="saveAssignment($event,record)">
                  <option value="">Unassigned</option>
                  <option v-for="member in members" :key="member.id" :value="member.id">{{ member.subject }}</option>
                </select>
              </td>
            </tr></tbody>
          </table></div>
          <p v-else-if="records.length" class="empty">No {{ filter }} conversations right now.</p>
          <p v-else-if="!error" class="empty">No conversations are available. {{ current.role === 'agent' ? 'Nothing is assigned to you yet.' : '' }}</p>
        </template>

        <template v-else-if="section === 'exports'">
          <ul v-if="reports.length" class="rows bleed">
            <li v-for="report in reports" :key="report.id">
              <span class="row-main"><strong>Conversation totals</strong><span class="mono">#{{ report.id.slice(0,8) }}</span></span>
              <span class="status" :class="'is-' + report.status">{{ title(report.status) }}</span>
              <a v-if="report.status === 'ready'" class="text-action" :href="path('exports/' + report.id + '/download')" download>Download CSV</a>
              <span v-else class="muted row-action">{{ report.status === 'queued' ? 'Generating' : 'Request again' }}</span>
            </li>
          </ul>
          <p v-else-if="!error" class="empty">No reports yet. Request one to get a CSV of conversation totals by status.</p>
        </template>

        <template v-else-if="section === 'members'">
          <div class="seat-meter">
            <p><strong>{{ activeSeats }}</strong> of {{ current.seats }} seats in use</p>
            <span class="bar-track" aria-hidden="true"><span :style="{ width: Math.min(100, activeSeats / current.seats * 100) + '%' }"></span></span>
          </div>
          <div class="cards">
            <form class="card" @input="dirty = true" @submit.prevent="saveSettings">
              <h2>Workspace</h2>
              <label>Workspace name<input v-model="workspaceName" maxlength="100" required></label>
              <button class="ghost" :disabled="busy">Save name</button>
            </form>
            <form class="card" @input="dirty = true" @submit.prevent="issueInvite(false)">
              <h2>Invite a member</h2>
              <div class="pair">
                <label>Demo username<input v-model="memberForm.invitee" required spellcheck="false"></label>
                <label>Role<select v-model="memberForm.role"><option v-for="role in ['admin','supervisor','agent','viewer']" :key="role" :value="role">{{ title(role) }}</option></select></label>
              </div>
              <button class="primary" :disabled="busy">Create invitation</button>
              <label v-if="invitationToken">Invitation token<input class="mono" readonly :value="invitationToken" @focus="($event.target as HTMLInputElement).select()"></label>
            </form>
          </div>
          <section class="block" aria-labelledby="member-list">
            <div class="block-head"><h2 id="member-list">People</h2><span>{{ members.length }} total</span></div>
            <ul class="rows members">
              <li v-for="member in members" :key="member.id" :class="{ inactive: !member.active }">
                <form class="member-form" @input="dirty = true" @submit.prevent="changeMember(member,$event)">
                  <span class="row-main"><span class="avatar" aria-hidden="true">{{ member.subject.slice(0,1).toUpperCase() }}</span><strong>{{ member.subject }}</strong><span v-if="member.id === person?.id" class="muted">You</span></span>
                  <label><span class="sr-only">Role for {{ member.subject }}</span><select name="role" :value="member.role"><option v-for="role in ['admin','supervisor','agent','viewer']" :key="role" :value="role">{{ title(role) }}</option></select></label>
                  <label class="check"><input name="active" type="checkbox" :checked="member.active" :disabled="!member.active"> Active</label>
                  <button class="ghost small" :disabled="busy || !member.active">Save access</button>
                </form>
              </li>
            </ul>
          </section>
        </template>
      </main>
    </div>
  </div>

  <template v-else>
    <header class="top">
      <a class="wordmark" :href="person ? '/?choose=1' : '/'" @click.prevent="navigate(person ? '/?choose=1' : '/')"><span aria-hidden="true" class="mark"><i></i><i></i><i></i><i></i><i></i></span> Contact Center</a>
      <div v-if="person" class="top-actions">
        <label v-if="workspaces.length" class="switcher compact">
          <span class="sr-only">Switch workspace</span>
          <select :value="''" @change="navigate('/workspaces/' + ($event.target as HTMLSelectElement).value + '/overview')">
            <option value="" disabled>Choose workspace</option>
            <option v-for="item in workspaces" :key="item.id" :value="item.id">{{ item.displayName }}</option>
          </select>
          <svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" /></svg>
        </label>
        <span class="muted hide-sm">{{ person.subject }}</span>
        <button class="ghost" type="button" :disabled="busy" @click="logout">Sign out</button>
      </div>
    </header>

    <main id="main" ref="main" tabindex="-1" class="standalone">
      <div v-if="view === 'loading'" class="skeleton" role="status"><span class="sr-only">Loading workspace…</span><i></i><i></i><i></i></div>

      <template v-if="view === 'select' || view === 'error'">
        <div class="page-head">
          <div>
            <h1>{{ view === 'error' ? 'Workspace unavailable' : 'Your workspaces' }}</h1>
            <p class="subtitle">{{ view === 'error' ? 'This page is outside what your account can open right now. Choose a workspace you can access.' : workspaces.length ? 'Pick where you are working. Each workspace has its own role, plan and data.' : 'You are not a member of any workspace yet.' }}</p>
          </div>
          <div v-if="view === 'error'" class="actions"><button class="ghost" @click="route()">Retry</button><a class="text-action" href="/?choose=1" @click.prevent="navigate('/?choose=1')">Workspace selection</a></div>
        </div>
        <ul v-if="workspaces.length" class="tiles">
          <li v-for="item in workspaces" :key="item.id">
            <a class="tile" :class="{ off: !item.available }" :href="'/workspaces/' + item.id + '/overview'" @click.prevent="navigate('/workspaces/' + item.id + '/overview')">
              <span class="chip-mono large" :class="'tone-' + tone(item.id)" aria-hidden="true">{{ monogram(item.displayName) }}</span>
              <span class="tile-name">{{ item.displayName }}</span>
              <span class="tile-meta">{{ item.available ? title(item.role) : 'Pending or suspended' }}</span>
            </a>
          </li>
        </ul>
        <div class="cards">
          <form v-if="person" class="card" @input="dirty = true" @submit.prevent="acceptInvite">
            <h2>Have an invitation?</h2>
            <label>Invitation token<input v-model="invitation" class="mono" required spellcheck="false"></label>
            <button class="primary" :disabled="busy">Accept invitation</button>
          </form>
          <div v-if="person?.platform.length" class="card">
            <h2>Platform staff</h2>
            <p class="muted">{{ person.platform.map((item) => platformLabels[item] ?? item).join(', ') }}</p>
            <a class="text-action" href="/platform" @click.prevent="navigate('/platform')">Open platform console <Icon name="arrow" /></a>
          </div>
        </div>
      </template>

      <template v-if="view === 'platform'">
        <div class="page-head">
          <div><h1>Platform console</h1><p class="subtitle">Platform actions never grant access to a workspace's data.</p></div>
          <a class="text-action" href="/?choose=1" @click.prevent="navigate('/?choose=1')">Workspace selection</a>
        </div>
        <div v-if="person?.platform.includes('provisioner')" class="cards">
          <form class="card" @input="dirty = true" @submit.prevent="createTenant">
            <h2>Create workspace</h2>
            <label>Name<input v-model="provisionForm.name" required maxlength="100"></label>
            <label>Slug<input v-model="provisionForm.slug" class="mono" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="64" spellcheck="false"></label>
            <button class="primary" :disabled="busy">Create workspace</button>
          </form>
          <form class="card" @input="dirty = true" @submit.prevent="issueInvite(true)">
            <h2>Invite first administrator</h2>
            <label>Workspace ID<input v-model="bootstrapForm.tenant" class="mono" required spellcheck="false"></label>
            <label>Demo username<input v-model="bootstrapForm.invitee" required spellcheck="false"></label>
            <button class="primary" :disabled="busy">Create invitation</button>
            <label v-if="invitationToken">Invitation token<input class="mono" readonly :value="invitationToken" @focus="($event.target as HTMLInputElement).select()"></label>
            <button v-if="bootstrapId" class="ghost" :disabled="busy" type="button" @click="cancelInvitation">Cancel invitation</button>
          </form>
        </div>
        <section v-if="person?.platform.includes('subscription_admin')" class="block" aria-labelledby="subscriptions">
          <div class="block-head"><h2 id="subscriptions">Subscriptions</h2><span>{{ catalog.length }} workspaces</span></div>
          <ul class="rows">
            <li v-for="item in catalog" :key="item.id">
              <form class="member-form" @input="dirty = true" @submit.prevent="changeSubscription(item,$event)">
                <span class="row-main"><span class="chip-mono" :class="'tone-' + tone(item.id)" aria-hidden="true">{{ monogram(item.displayName) }}</span><strong>{{ item.displayName }}</strong></span>
                <label>Plan<select name="plan" :value="item.plan ?? 'starter'"><option v-for="plan in ['starter','professional','enterprise']" :key="plan" :value="plan">{{ title(plan) }}</option></select></label>
                <label>Status<select name="status" :value="item.status ?? 'active'"><option value="active">Active</option><option value="suspended">Suspended</option></select></label>
                <button class="ghost small" :disabled="busy">Save subscription</button>
              </form>
            </li>
          </ul>
        </section>
        <section v-if="person?.platform.includes('platform_admin')" class="block" aria-labelledby="grants">
          <div class="block-head"><h2 id="grants">Platform grants</h2><span>{{ grants.length }} grants</span></div>
          <form class="card inline" @input="dirty = true" @submit.prevent="changeGrant">
            <label>Demo username<input v-model="grantForm.user" required spellcheck="false"></label>
            <label>Grant<select v-model="grantForm.role"><option value="provisioner">Tenant Provisioner</option><option value="subscription_admin">Subscription Administrator</option><option value="platform_admin">Platform Administrator</option></select></label>
            <label class="check"><input v-model="grantForm.active" type="checkbox"> Active</label>
            <button class="primary" :disabled="busy">Save grant</button>
          </form>
          <ul class="rows">
            <li v-for="grant in grants" :key="grant.subject + grant.role">
              <span class="row-main"><span class="avatar" aria-hidden="true">{{ grant.subject.slice(0,1).toUpperCase() }}</span><strong>{{ grant.subject }}</strong></span>
              <span class="muted">{{ platformLabels[grant.role] ?? grant.role }}</span>
              <span class="status" :class="grant.active ? 'is-ready' : 'is-canceled'">{{ grant.active ? 'Active' : 'Inactive' }}</span>
            </li>
          </ul>
        </section>
      </template>

      <p v-if="error && view !== 'loading'" class="alert" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    </main>
  </template>
</template>
