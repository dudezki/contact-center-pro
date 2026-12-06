<script setup lang="ts">
// Direct messages, full page: the people you talk with on the left, the open chat on the right. On a phone only one
// side shows at a time. The chat lives at /workspaces/:workspace/messages/:member-slug; slugs are names, not access.
// Day to day, chats open in windows from the header's chat button (web/ChatList.vue, web/ChatWindows.vue); this page
// keeps direct links and bookmarks working and gives a roomier view.
import { computed, ref } from 'vue';
import ChatComposer from './ChatComposer.vue';
import ChatThread from './ChatThread.vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import { dms, isOnline, isTyping } from './dms';
import { initials, roleNames, tone, useChat, when } from './chat';
import { typingLabel } from './typing';

const props = defineProps<{ tenant: string; slug: string }>();
const emit = defineEmits<{ navigate: [url: string] }>();

const log = ref<HTMLElement>();
const input = ref<InstanceType<typeof ChatComposer>>();
const { chat, problem, draft, sending, send: post } = useChat(() => props.tenant, () => props.slug, () => true, log);
const typing = computed(() => isTyping(props.slug));
// Said to screen readers by a polite live region; the header shows "typing…" under the name.
const typingText = computed(() => typing.value && chat.value ? typingLabel([chat.value.person.name]) : '');
const queueUrl = () => `/workspaces/${props.tenant}/calls`;

const url = (slug: string) => `/workspaces/${props.tenant}/messages/${slug}`;
const startOptions = computed<SelectOption[]>(() => dms.people.map((item) => ({ value: item.slug, label: item.name, detail: roleNames[item.role] ?? item.role, avatar: item.name })));

async function send(share?: string) { await post(share ? { queueId: share } : undefined); input.value?.focus(); }
</script>

<template>
  <div class="dm bleed" :class="{ 'dm-chatting': !!slug }">
    <section class="dm-list" aria-label="Chats">
      <div class="dm-start">
        <UiSelect label="Message someone" model-value="" placeholder="Message someone…" :options="startOptions" @change="(value) => emit('navigate', url(value))" />
      </div>
      <ul v-if="dms.threads.length">
        <li v-for="row in dms.threads" :key="row.person.slug ?? row.person.name">
          <a v-if="row.person.slug" class="dm-row" :href="url(row.person.slug)" :aria-current="row.person.slug === slug ? 'page' : undefined"
            @click.prevent="emit('navigate', url(row.person.slug))">
            <span class="avatar chat-avatar" :class="'tone-' + tone(row.person.name)" aria-hidden="true">{{ initials(row.person.name) }}<i v-if="isOnline(row.person.id)" class="presence"></i></span>
            <span class="dm-row-text">
              <span class="dm-row-top"><span class="dm-name">{{ row.person.name }}</span><time :datetime="row.last.createdAt">{{ when(row.last.createdAt) }}</time></span>
              <span class="dm-preview">{{ row.last.mine ? 'You: ' : '' }}{{ row.last.body }}</span>
            </span>
            <span v-if="row.unread" class="dm-unread" :aria-label="row.unread + ' unread'">{{ row.unread }}</span>
          </a>
        </li>
      </ul>
      <p v-else class="dm-empty">No chats yet. Pick someone above to start one.</p>
    </section>

    <section class="dm-chat" :aria-label="chat ? 'Chat with ' + chat.person.name : 'Chat'">
      <p class="sr-only" aria-live="polite">{{ typingText }}</p>
      <template v-if="slug">
        <header class="dm-head">
          <a class="dm-back" :href="'/workspaces/' + tenant + '/messages'" aria-label="All chats" @click.prevent="emit('navigate', '/workspaces/' + tenant + '/messages')"><Icon name="back" /></a>
          <template v-if="chat">
            <span class="avatar chat-avatar" :class="'tone-' + tone(chat.person.name)" aria-hidden="true">{{ initials(chat.person.name) }}<i v-if="isOnline(chat.person.id)" class="presence"></i></span>
            <div><h2>{{ chat.person.name }}</h2><p v-if="typing" class="dm-typing">typing…</p><p v-else>{{ roleNames[chat.person.role] ?? chat.person.role }}{{ chat.person.active ? isOnline(chat.person.id) ? ' · Online' : '' : ' · no longer in this workspace' }}</p></div>
          </template>
        </header>
        <div v-if="chat?.messages.length || typing" ref="log" class="dm-log">
          <ChatThread :messages="chat?.messages ?? []" :me="dms.me" :other-name="chat?.person.name ?? ''" :typing="typing"
            :label="'Chat with ' + (chat?.person.name ?? '')" :queue-url="queueUrl" @navigate="(url) => emit('navigate', url)" />
        </div>
        <p v-else-if="chat" class="dm-empty">Say hello to {{ chat.person.name }}.</p>
        <div v-else-if="!problem" class="skeleton" role="status"><span class="sr-only">Loading the chat…</span><i></i><i></i></div>
        <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
        <div v-if="chat?.person.active" class="dm-compose">
          <ChatComposer ref="input" v-model="draft" id="dm-input" :slug="slug" :name="chat.person.name" :sending="sending" @send="send()" @share="send" />
        </div>
      </template>
      <p v-else class="dm-empty dm-pick">Choose a chat, or message someone new.</p>
    </section>
  </div>
</template>
