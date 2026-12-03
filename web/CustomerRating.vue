<script setup lang="ts">
// Customer satisfaction (CSAT) for one call or conversation, inside its quick view (server/ratings.ts,
// docs/19-finance-incentives.md). Anyone with Quality access sees the rating; staff with the evaluate permission record
// the score the customer gave (1 to 5, with an optional comment). The server picks the agent it is credited to.
import { onBeforeUnmount, ref, watch } from 'vue';
import { api, ApiError } from './api';
import { toast } from './toasts';

type Rating = { score: number; comment: string; source: 'survey' | 'staff'; createdAt: string };
const props = defineProps<{ tenant: string; kind: 'call' | 'conversation'; id: string }>();

const rating = ref<Rating | null>();
const canRate = ref(false);
const editing = ref(false);
const score = ref(0);
const comment = ref('');
const busy = ref(false);
const problem = ref('');
// A call outside an agent's own work answers 404: the section then stays out of the drawer.
const hidden = ref(false);
let controller = new AbortController();
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';
const stamp = (value: string) => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

async function load() {
  controller.abort(); controller = new AbortController();
  rating.value = undefined; editing.value = false; problem.value = ''; hidden.value = false;
  try {
    const data = await api<{ rating: Rating | null; canRate: boolean }>(`/api/tenants/${props.tenant}/ratings/${props.kind}/${props.id}`, 'GET', {}, controller.signal);
    rating.value = data.rating; canRate.value = data.canRate;
  } catch (reason) {
    if (controller.signal.aborted) return;
    if (reason instanceof ApiError && reason.status === 404) hidden.value = true; else problem.value = describe(reason);
  }
}
function edit() {
  score.value = rating.value?.score ?? 0; comment.value = rating.value?.comment ?? ''; editing.value = true;
}
async function save() {
  if (!score.value) return;
  busy.value = true;
  try {
    const data = await api<{ rating: Omit<Rating, 'source'> }>(`/api/tenants/${props.tenant}/ratings`, 'POST',
      { [props.kind === 'call' ? 'callId' : 'conversationId']: props.id, score: score.value, comment: comment.value });
    rating.value = { ...data.rating, source: 'staff' }; editing.value = false;
    toast.success('Rating saved.');
  } catch (reason) { toast.error(describe(reason)); } finally { busy.value = false; }
}

watch(() => [props.kind, props.id], load, { immediate: true });
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <section v-if="!hidden" class="side-section" aria-labelledby="customer-rating">
    <h3 id="customer-rating">Customer rating</h3>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <form v-if="editing" class="side-form rating-form" @submit.prevent="save">
      <fieldset class="criterion" :disabled="busy">
        <legend>Score the customer gave</legend>
        <div class="filters">
          <label v-for="value in 5" :key="value" class="filter pick" :class="{ chosen: score === value }">
            <input v-model.number="score" class="sr-only" type="radio" name="customer-score" :value="value">{{ value }}
          </label>
        </div>
      </fieldset>
      <label>Comment <span class="hint">optional</span><textarea v-model="comment" maxlength="500" rows="2" :disabled="busy"
        placeholder="What the customer said"></textarea></label>
      <div class="rating-actions">
        <button class="ghost" type="button" :disabled="busy" @click="editing = false">Cancel</button>
        <button class="primary" :disabled="busy || !score">Save rating</button>
      </div>
    </form>
    <template v-else-if="rating !== undefined">
      <p v-if="rating" class="rating-line">
        <span class="status" :class="rating.score >= 4 ? 'is-closed' : rating.score === 3 ? 'is-pending' : 'is-open'">{{ rating.score }}/5</span>
        <span class="muted">{{ rating.source === 'survey' ? 'Survey' : 'Recorded by staff' }} · {{ stamp(rating.createdAt) }}</span>
      </p>
      <p v-if="rating?.comment" class="rating-comment">“{{ rating.comment }}”</p>
      <p v-if="!rating" class="empty">Not rated yet.</p>
      <button v-if="canRate" class="ghost small" type="button" @click="edit">{{ rating ? 'Change rating' : 'Record rating' }}</button>
    </template>
    <div v-else-if="!problem" class="skeleton" role="status"><span class="sr-only">Loading the rating…</span><i></i></div>
  </section>
</template>
