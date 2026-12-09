<script setup lang="ts">
// Search in the top bar (docs/UI-STANDARDS.md, "Top bar"; adapted from the top nav spec). The field opens a search
// dialog, as does Cmd/Ctrl+K anywhere. It finds pages (the sidebar sections this person has) and records: contacts,
// leads, campaigns and members, read when the dialog opens from the same list APIs the pages use, so the server's
// role, plan and workspace checks decide what can be found. Up and Down move, Enter opens, Escape closes.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import Icon from './Icon.vue';
import { api, type CampaignBoard, type Lead, type Member, type Person } from './api';

export type SearchPage = { key: string; label: string; href: string; icon: string; group?: string };
type Hit = { id: string; label: string; detail: string; href: string; icon: string; group: string };

const props = defineProps<{ tenant: string; sections: string[]; pages: SearchPage[]; url: (section: string, slug: string) => string }>();
const emit = defineEmits<{ navigate: [href: string] }>();

const open = ref(false);
const query = ref('');
const active = ref(0);
const loading = ref(false);
const records = ref<Hit[]>([]);
const input = ref<HTMLInputElement>();
const trigger = ref<HTMLButtonElement>();
const listId = useId();
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
let loadedFor = '';
let controller: AbortController | undefined;

async function load() {
  if (loadedFor === props.tenant) return;
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  const base = `/api/tenants/${props.tenant}/`;
  const has = (section: string) => props.sections.includes(section);
  loading.value = true;
  const hits: Hit[] = [];
  // Each list is optional: a failure (or a role without it) leaves that group out.
  const [contacts, leads, board, members] = await Promise.all([
    has('contacts') ? api<{ people: Person[] }>(base + 'contacts', 'GET', {}, signal).catch(() => null) : null,
    has('leads') ? api<{ leads: Lead[] }>(base + 'leads', 'GET', {}, signal).catch(() => null) : null,
    has('campaigns') ? api<CampaignBoard>(base + 'campaigns', 'GET', {}, signal).catch(() => null) : null,
    has('members') ? api<Member[]>(base + 'members', 'GET', {}, signal).catch(() => null) : null,
  ]);
  if (signal.aborted) return;
  for (const item of contacts?.people ?? []) hits.push({ id: 'c' + item.id, label: item.name, detail: [item.company, item.phone].filter(Boolean).join(' · '), href: props.url('contacts', item.slug), icon: 'contacts', group: 'Contacts' });
  for (const item of leads?.leads ?? []) hits.push({ id: 'l' + item.id, label: item.name, detail: ['Lead', item.status, item.company].filter(Boolean).join(' · '), href: props.url('leads', item.slug), icon: 'leads', group: 'Leads' });
  for (const item of board?.campaigns ?? []) hits.push({ id: 'k' + item.id, label: item.name, detail: [item.direction === 'inbound' ? 'Inbound' : 'Outbound', item.status, item.queue].join(' · '), href: props.url('campaigns', item.slug), icon: 'campaigns', group: 'Campaigns' });
  for (const item of members ?? []) if (item.slug) hits.push({ id: 'm' + item.id, label: item.name, detail: item.role + (item.active ? '' : ' · inactive'), href: props.url('members', item.slug), icon: 'members', group: 'Members' });
  records.value = hits;
  loadedFor = props.tenant;
  loading.value = false;
}

const normalized = computed(() => query.value.trim().toLowerCase());
const matches = (text: string) => text.toLowerCase().includes(normalized.value);
// Pages first, then up to five of each kind of record; with no query, the pages alone.
const results = computed<Hit[]>(() => {
  const pages = props.pages.filter((page) => !normalized.value || matches(page.label) || matches(page.group ?? ''))
    .slice(0, normalized.value ? 6 : 10).map((page) => ({ id: 'p' + page.key, label: page.label, detail: page.group ?? '', href: page.href, icon: page.icon, group: 'Pages' }));
  if (!normalized.value) return pages;
  const counts: Record<string, number> = {};
  const found = records.value.filter((hit) => (matches(hit.label) || matches(hit.detail)) && (counts[hit.group] = (counts[hit.group] ?? 0) + 1) <= 5);
  return [...pages, ...found];
});
const groups = computed(() => {
  const out: { name: string; items: { hit: Hit; index: number }[] }[] = [];
  results.value.forEach((hit, index) => {
    const last = out.at(-1);
    if (last?.name === hit.group) last.items.push({ hit, index }); else out.push({ name: hit.group, items: [{ hit, index }] });
  });
  return out;
});
watch(query, () => { active.value = 0; });
watch(() => props.tenant, () => { loadedFor = ''; records.value = []; });

async function show() {
  open.value = true;
  query.value = '';
  active.value = 0;
  await nextTick();
  input.value?.focus();
  void load().finally(() => { loading.value = false; });
}
function close(refocus = true) {
  open.value = false;
  if (refocus) nextTick(() => trigger.value?.focus());
}
function go(hit: Hit | undefined) {
  if (!hit) return;
  close(false);
  emit('navigate', hit.href);
}
function onKey(event: KeyboardEvent) {
  const count = results.value.length;
  if (event.key === 'ArrowDown') { active.value = count ? (active.value + 1) % count : 0; scrollActive(); }
  else if (event.key === 'ArrowUp') { active.value = count ? (active.value - 1 + count) % count : 0; scrollActive(); }
  else if (event.key === 'Enter') go(results.value[active.value]);
  else if (event.key === 'Escape') close();
  else return;
  event.preventDefault();
}
function scrollActive() {
  nextTick(() => document.getElementById(`${listId}-${active.value}`)?.scrollIntoView({ block: 'nearest' }));
}
function global(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (open.value) close(); else void show();
  }
}
onMounted(() => document.addEventListener('keydown', global));
onBeforeUnmount(() => { document.removeEventListener('keydown', global); controller?.abort(); });
</script>

<template>
  <!-- An icon in the header's action row; the dialog it opens is the search field. -->
  <button ref="trigger" type="button" class="ghost icon-button search-trigger" aria-haspopup="dialog" :aria-expanded="open" :data-tip="'Search ' + (mac ? '⌘' : 'Ctrl ') + 'K'" @click="show">
    <Icon name="view" /><span class="sr-only">Search pages and records ({{ mac ? 'Command' : 'Control' }} K)</span>
  </button>
  <Teleport to="body">
    <Transition name="search-fade">
      <div v-if="open" class="search-layer" @pointerdown.self="close()">
        <div class="search-dialog" role="dialog" aria-modal="true" aria-label="Search">
          <div class="search-field">
            <Icon name="view" />
            <input ref="input" v-model="query" type="search" role="combobox" aria-autocomplete="list" :aria-controls="listId" aria-expanded="true"
              :aria-activedescendant="results.length ? `${listId}-${active}` : undefined" placeholder="Search pages, contacts, leads, campaigns…" autocomplete="off" spellcheck="false" @keydown="onKey">
            <kbd class="search-key" aria-hidden="true">Esc</kbd>
          </div>
          <div :id="listId" class="search-results" role="listbox" aria-label="Results">
            <template v-for="group in groups" :key="group.name">
              <p class="search-group" role="presentation">{{ group.name }}</p>
              <div v-for="{ hit, index } in group.items" :id="`${listId}-${index}`" :key="hit.id" class="search-hit" role="option" :aria-selected="index === active"
                @pointermove="active = index" @click="go(hit)">
                <span class="search-hit-icon" aria-hidden="true"><Icon :name="hit.icon" /></span>
                <span class="search-hit-text"><span class="search-hit-label">{{ hit.label }}</span><span v-if="hit.detail" class="search-hit-detail">{{ hit.detail }}</span></span>
                <Icon v-if="index === active" name="arrow" class="search-hit-go" />
              </div>
            </template>
            <p v-if="!results.length" class="search-empty">{{ loading ? 'Searching…' : 'Nothing matches “' + query.trim() + '”.' }}</p>
            <p v-else-if="loading && normalized" class="search-empty">Looking through records…</p>
          </div>
          <p class="search-foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>Esc</kbd> close</span></p>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
