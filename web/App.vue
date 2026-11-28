<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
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
    if (!controller.signal.aborted) { view.value = 'error'; showError(reason); }
  } finally {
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
  void route();
});
onBeforeUnmount(() => {
  pending.value?.abort();
  window.clearInterval(accessTimer);
  window.removeEventListener('popstate',historyChanged);
  window.removeEventListener('beforeunload',beforeUnload);
  document.removeEventListener('visibilitychange',recheckAccess);
});
</script>

<template>
  <a class="skip" href="#main">Skip to content</a>
  <header class="top">
    <a class="wordmark" :href="person ? '/?choose=1' : '/'" @click.prevent="navigate(person ? '/?choose=1' : '/')"><span aria-hidden="true" class="mark"><i></i><i></i><i></i><i></i><i></i></span> Contact Center</a>
    <div v-if="person" class="top-actions">
      <label v-if="workspaces.length" class="workspace-select">
        <span class="sr-only">Switch workspace</span>
        <select :value="current?.id ?? ''" @change="navigate('/workspaces/' + ($event.target as HTMLSelectElement).value + '/overview')">
          <option value="" disabled>Choose workspace</option>
          <option v-for="item in workspaces" :key="item.id" :value="item.id">{{ item.displayName }}</option>
        </select>
      </label>
      <button class="secondary" type="button" :disabled="busy" @click="logout">Sign out</button>
    </div>
  </header>

  <div v-if="view === 'workspace' && current" class="layout">
    <aside class="sidebar">
      <div class="workspace-meta"><strong>{{ current.displayName }}</strong><span>{{ title(current.role) }} · {{ title(current.plan) }}</span></div>
      <nav aria-label="Workspace">
        <a v-for="item in sections" :key="item" :href="'/workspaces/' + current.id + '/' + item" :aria-current="section === item ? 'page' : undefined"
          @click.prevent="navigate('/workspaces/' + current.id + '/' + item)">{{ title(item) }}</a>
        <a v-if="person?.platform.length" href="/platform" @click.prevent="navigate('/platform')">Platform console</a>
      </nav>
    </aside>
    <main id="main" ref="main" tabindex="-1" class="content">
      <div class="section-heading">
        <h1>{{ title(section) }}</h1>
        <a v-if="section === 'overview' && sections.includes('conversations')" class="text-action" :href="'/workspaces/' + current.id + '/conversations'" @click.prevent="navigate('/workspaces/' + current.id + '/conversations')">Open conversations <span aria-hidden="true">→</span></a>
      </div>
      <p v-if="error" class="alert" role="alert">{{ error }} <button class="secondary" @click="route()">Retry</button></p>
      <p v-if="notice" class="notice" role="status">{{ notice }}</p>
      <p v-if="loadingSection" role="status">Loading {{ section }}…</p>
      <template v-else-if="section === 'overview' || section === 'analytics'">
        <dl v-if="!error" class="metrics">
          <div><dt>Total conversations</dt><dd>{{ total }}</dd></div>
          <div v-for="item in statusTotals" :key="item.status"><dt>{{ title(item.status) }}</dt><dd :class="{ 'metric-open': item.status === 'open' && item.count }">{{ item.count }}</dd></div>
        </dl>
        <section v-if="!error" class="queue-load" aria-labelledby="queue-counts">
          <h2 id="queue-counts">Queue workload</h2>
          <table v-if="queues.length">
            <thead><tr><th scope="col">Queue</th><th scope="col" class="numeric">Conversations</th></tr></thead>
            <tbody><tr v-for="queue in queues" :key="queue.name">
              <td>{{ queue.name }}</td>
              <td class="numeric"><span class="queue-value"><meter aria-hidden="true" min="0" :max="largestQueue" :value="queue.count"></meter><strong>{{ queue.count }}</strong></span></td>
            </tr></tbody>
          </table>
          <p v-else class="empty-row">No conversations are available.</p>
        </section>
      </template>
      <template v-else-if="section === 'conversations'">
        <p class="subtitle">{{ records.length }} {{ current.role === 'agent' ? 'assigned' : 'visible' }}</p>
        <div v-if="records.length" class="table-wrap"><table class="conversation-table">
          <thead><tr><th scope="col">Conversation</th><th scope="col" class="queue-column">Queue</th><th scope="col">Status</th><th v-if="current.role === 'admin'" scope="col">Assignee</th></tr></thead>
          <tbody><tr v-for="record in records" :key="record.id">
            <td><strong>{{ record.subject }}</strong><br><small class="mono">{{ record.id.slice(0,8) }}</small><small class="queue-mobile">{{ record.queue }}</small></td><td class="queue-column">{{ record.queue }}</td>
            <td><select v-if="current.permissions.includes('update')" :aria-label="'Status for ' + record.id.slice(0,8)" :value="record.status" :disabled="busy" @change="saveStatus($event,record)">
              <option v-for="status in ['open','pending','closed']" :key="status" :value="status">{{ title(status) }}</option>
            </select><span v-else>{{ title(record.status) }}</span></td>
            <td v-if="current.role === 'admin'">
              <select :aria-label="'Assignee for ' + record.id.slice(0,8)" :value="record.assignedUserId ?? ''" :disabled="busy" @change="saveAssignment($event,record)">
                <option value="">Unassigned</option>
                <option v-for="member in members" :key="member.id" :value="member.id">{{ member.subject }}</option>
              </select>
            </td>
          </tr></tbody>
        </table></div>
        <p v-else-if="!error" class="panel">No conversations are available.</p>
      </template>
      <template v-else-if="section === 'exports'">
        <p class="subtitle">Download conversation totals as CSV.</p>
        <div class="actions"><button :disabled="busy" @click="requestExport">Request report</button><button class="secondary" @click="route()">Refresh</button></div>
        <ul v-if="reports.length" class="panel list"><li v-for="report in reports" :key="report.id">
          <span>Report {{ report.id.slice(0,8) }} · {{ title(report.status) }}</span>
          <a v-if="report.status === 'ready'" :href="path('exports/' + report.id + '/download')" download>Download CSV</a>
        </li></ul>
        <p v-else-if="!error" class="panel">No reports requested.</p>
      </template>
      <template v-else-if="section === 'members'">
        <p class="subtitle">Invite members and manage workspace access. Plan limit: {{ current.seats }} active members.</p>
        <form class="panel inline-form" @input="dirty = true" @submit.prevent="saveSettings">
          <label>Workspace name<input v-model="workspaceName" maxlength="100" required></label>
          <button class="secondary" :disabled="busy">Save name</button>
        </form>
        <form class="panel inline-form" @input="dirty = true" @submit.prevent="issueInvite(false)">
          <label>Demo username<input v-model="memberForm.invitee" required></label>
          <label>Role<select v-model="memberForm.role"><option v-for="role in ['admin','supervisor','agent','viewer']" :key="role" :value="role">{{ title(role) }}</option></select></label>
          <button :disabled="busy">Create invitation</button>
          <label v-if="invitationToken">Invitation token<input readonly :value="invitationToken"></label>
        </form>
        <ul class="panel list"><li v-for="member in members" :key="member.id">
          <form class="inline-form" @input="dirty = true" @submit.prevent="changeMember(member,$event)">
            <strong>{{ member.subject }}</strong>
            <label>Role<select name="role" :value="member.role"><option v-for="role in ['admin','supervisor','agent','viewer']" :key="role" :value="role">{{ title(role) }}</option></select></label>
            <label class="check"><input name="active" type="checkbox" :checked="member.active" :disabled="!member.active"> Active</label>
            <button class="secondary" :disabled="busy || !member.active">Save access</button>
          </form>
        </li></ul>
      </template>
    </main>
  </div>

  <main v-else id="main" ref="main" tabindex="-1" class="standalone" :class="{ narrow: view === 'login' }">
    <p v-if="view === 'loading'" role="status">Loading workspace…</p>
    <template v-if="view === 'login'">
      <h1>Sign in</h1><p class="subtitle">Use a local demo account to open your workspace.</p>
      <form class="panel stack" @submit.prevent="login">
        <label>Username<input v-model="signIn.user" autocomplete="username" required maxlength="100"></label>
        <label>Password<input v-model="signIn.password" autocomplete="current-password" type="password" required maxlength="256"></label>
        <button :disabled="busy">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
      </form>
    </template>
    <template v-if="view === 'select' || view === 'error'">
      <h1>{{ view === 'error' ? 'Workspace unavailable' : 'Your workspaces' }}</h1>
      <ul v-if="workspaces.length" class="panel list">
        <li v-for="item in workspaces" :key="item.id"><a :href="'/workspaces/' + item.id + '/overview'" @click.prevent="navigate('/workspaces/' + item.id + '/overview')">{{ item.displayName }}</a>
          <span>{{ item.available ? title(item.role) : 'Pending or suspended' }}</span></li>
      </ul>
      <p v-else-if="view === 'select'" class="subtitle">You have no workspace memberships.</p>
      <div v-if="view === 'error'" class="actions"><button class="secondary" @click="route()">Retry</button><a href="/?choose=1" @click.prevent="navigate('/?choose=1')">Workspace selection</a></div>
      <a v-if="person?.platform.length" href="/platform" @click.prevent="navigate('/platform')">Open platform console</a>
      <form v-if="person" class="panel inline-form" @input="dirty = true" @submit.prevent="acceptInvite">
        <label>Invitation token<input v-model="invitation" required></label><button :disabled="busy">Accept invitation</button>
      </form>
    </template>
    <template v-if="view === 'platform'">
      <h1>Platform console</h1>
      <div v-if="person?.platform.includes('provisioner')" class="platform-grid">
        <form class="panel stack" @input="dirty = true" @submit.prevent="createTenant">
          <h2>Create workspace</h2><label>Name<input v-model="provisionForm.name" required maxlength="100"></label>
          <label>Slug<input v-model="provisionForm.slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="64"></label>
          <button :disabled="busy">Create workspace</button>
        </form>
        <form class="panel stack" @input="dirty = true" @submit.prevent="issueInvite(true)">
          <h2>Invite first administrator</h2><label>Workspace ID<input v-model="bootstrapForm.tenant" required></label>
          <label>Demo username<input v-model="bootstrapForm.invitee" required></label><button :disabled="busy">Create invitation</button>
          <label v-if="invitationToken">Invitation token<input readonly :value="invitationToken"></label>
          <button v-if="bootstrapId" class="secondary" :disabled="busy" type="button" @click="cancelInvitation">Cancel invitation</button>
        </form>
      </div>
      <template v-if="person?.platform.includes('subscription_admin')">
        <h2>Subscriptions</h2>
        <ul class="panel list"><li v-for="item in catalog" :key="item.id">
          <form class="inline-form" @input="dirty = true" @submit.prevent="changeSubscription(item,$event)">
            <strong>{{ item.displayName }}</strong>
            <label>Plan<select name="plan" :value="item.plan ?? 'starter'"><option v-for="plan in ['starter','professional','enterprise']" :key="plan" :value="plan">{{ title(plan) }}</option></select></label>
            <label>Status<select name="status" :value="item.status ?? 'active'"><option value="active">Active</option><option value="suspended">Suspended</option></select></label>
            <button class="secondary" :disabled="busy">Save subscription</button>
          </form>
        </li></ul>
      </template>
      <template v-if="person?.platform.includes('platform_admin')">
        <h2>Platform grants</h2>
        <form class="panel inline-form" @input="dirty = true" @submit.prevent="changeGrant">
          <label>Demo username<input v-model="grantForm.user" required></label>
          <label>Grant<select v-model="grantForm.role"><option value="provisioner">Tenant Provisioner</option><option value="subscription_admin">Subscription Administrator</option><option value="platform_admin">Platform Administrator</option></select></label>
          <label class="check"><input v-model="grantForm.active" type="checkbox"> Active</label>
          <button :disabled="busy">Save grant</button>
        </form>
        <ul class="panel list"><li v-for="grant in grants" :key="grant.subject + grant.role">
          <strong>{{ grant.subject }}</strong><span>{{ grant.role.replaceAll('_',' ') }} · {{ grant.active ? 'Active' : 'Inactive' }}</span>
        </li></ul>
      </template>
      <a href="/?choose=1" @click.prevent="navigate('/?choose=1')">Workspace selection</a>
    </template>
    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
  </main>
</template>
