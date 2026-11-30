<script setup lang="ts">
// Campaign setup tab: the call script every agent follows, the persona an AI agent speaks as, and the ideal
// customer profile (ICP) the campaign targets. The campaign's manager and admins edit it here; everyone else who
// works the campaign reads it as their call guide. The server checks the role, the campaign and every value again
// on save (saveCampaignSetup in server/campaigns.ts) and refuses a save over someone else's newer version.
import { computed, ref, watch } from 'vue';
import TagInput from './TagInput.vue';
import UiSelect from './UiSelect.vue';
import CampaignVoiceAgent from './CampaignVoice.vue';
import type { Campaign, CampaignSetup, CampaignVoice } from './api';

const props = defineProps<{ tenant: string; campaign: string; campaignName: string; setup: CampaignSetup; canEdit: boolean; agentMode: Campaign['agentMode'];
  aiAgent: string | null; direction: 'inbound' | 'outbound'; busy: boolean; voice: CampaignVoice }>();
const emit = defineEmits<{ save: [body: Record<string, unknown>]; dirty: [value: boolean]; voice: [voice: CampaignVoice]; navigate: [url: string]; drawer: [open: boolean] }>();

type Form = Omit<CampaignSetup, 'updatedBy' | 'updatedAt'>;
const copy = (setup: CampaignSetup): Form => {
  const { updatedBy: _by, updatedAt: _at, ...rest } = setup;
  return { ...rest, questions: [...rest.questions], objections: rest.objections.map((pair) => ({ ...pair })),
    industries: [...rest.industries], companySizes: [...rest.companySizes], regions: [...rest.regions], jobTitles: [...rest.jobTitles] };
};
const form = ref<Form>(copy(props.setup));
// A newer saved version replaces the form; background refreshes of the same version leave edits alone.
watch(() => props.setup.version, () => { form.value = copy(props.setup); });
const touched = computed(() => JSON.stringify(form.value) !== JSON.stringify(copy(props.setup)));
watch(touched, (value) => emit('dirty', value));

const usesAi = computed(() => props.agentMode !== 'human');
const tones = [
  { value: 'professional', label: 'Professional', detail: 'Clear, courteous and efficient' },
  { value: 'friendly', label: 'Friendly', detail: 'Warm and conversational' },
  { value: 'consultative', label: 'Consultative', detail: 'Asks first, then recommends' },
  { value: 'direct', label: 'Direct', detail: 'Short and to the point' },
  { value: 'empathetic', label: 'Empathetic', detail: 'Patient, for sensitive calls' }
];
const toneLabel = computed(() => tones.find((tone) => tone.value === props.setup.personaTone)?.label ?? props.setup.personaTone);
const sizes = ['1-10', '11-50', '51-200', '201-1000', '1001-5000', '5000+'] as const;
const sizeLabel = (size: string) => size === '5000+' ? '5,000+' : size.replace('1001-5000', '1,001-5,000').replace('201-1000', '201-1,000') + ' staff';
const toggleSize = (size: string) => {
  const list = form.value.companySizes;
  form.value.companySizes = list.includes(size) ? list.filter((item) => item !== size) : sizes.filter((item) => item === size || list.includes(item));
};

const addQuestion = () => { if (form.value.questions.length < 12) form.value.questions.push(''); };
const addObjection = () => { if (form.value.objections.length < 12) form.value.objections.push({ objection: '', response: '' }); };
const incomplete = computed(() => form.value.objections.some((pair) => !pair.objection.trim() !== !pair.response.trim()));

const empty = computed(() => !props.setup.version);
const when = (value: string | null) => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
const paragraphs = (value: string) => value.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);

function submit() {
  if (incomplete.value) return;
  emit('save', { ...form.value, questions: form.value.questions.map((item) => item.trim()).filter(Boolean),
    objections: form.value.objections.filter((pair) => pair.objection.trim() || pair.response.trim()) });
}
function discard() { form.value = copy(props.setup); }
</script>

<template>
  <form v-if="canEdit" class="setup" @submit.prevent="submit">
    <section class="setup-block" aria-labelledby="setup-script">
      <div class="block-head"><h2 id="setup-script">Goal and script</h2><span>What every agent on this campaign says and aims for</span></div>
      <label>Campaign objective<input v-model="form.objective" maxlength="500" placeholder="Book a renewal call with the account owner before the plan lapses"></label>
      <label>Opening line<textarea v-model="form.opening" rows="2" maxlength="1000" placeholder="Hi, this is {agent} from Northstar. Is now a good moment for a quick question about your plan?"></textarea></label>
      <label>Call script<textarea v-model="form.script" class="tall" rows="8" maxlength="8000" placeholder="Step by step: confirm who you are speaking to, the reason for the call, the offer, the next step."></textarea>
        <span class="hint">{{ form.script.length.toLocaleString() }} of 8,000 characters. Leave a blank line between steps.</span></label>
      <fieldset>
        <legend>Qualifying questions</legend>
        <ol v-if="form.questions.length" class="setup-rows">
          <li v-for="(_, index) in form.questions" :key="index"><input v-model="form.questions[index]" maxlength="200" :aria-label="'Question ' + (index + 1)" placeholder="Who decides on renewals at your company?">
            <button type="button" class="ghost small" :aria-label="'Remove question ' + (index + 1)" @click="form.questions.splice(index, 1)">Remove</button></li>
        </ol>
        <button v-if="form.questions.length < 12" type="button" class="ghost small" @click="addQuestion">Add question</button>
      </fieldset>
      <fieldset>
        <legend>Objection handling</legend>
        <div v-for="(pair, index) in form.objections" :key="index" class="objection">
          <label>If the caller says<input v-model="pair.objection" maxlength="300" placeholder="We are happy with our current provider."></label>
          <label>Answer with<textarea v-model="pair.response" rows="2" maxlength="1000" placeholder="Acknowledge, then ask what they would change if they could."></textarea></label>
          <button type="button" class="ghost small" :aria-label="'Remove objection ' + (index + 1)" @click="form.objections.splice(index, 1)">Remove</button>
        </div>
        <p v-if="incomplete" class="hint warn" role="alert">Each objection needs both what the caller says and the answer.</p>
        <button v-if="form.objections.length < 12" type="button" class="ghost small" @click="addObjection">Add objection</button>
      </fieldset>
      <div class="setup-pair">
        <label>Closing and next step<textarea v-model="form.closing" rows="3" maxlength="1000" placeholder="Offer two times for a follow-up and confirm the email for the invite."></textarea></label>
        <label>Required disclosure<textarea v-model="form.disclosure" rows="3" maxlength="1000" placeholder="This call may be recorded for quality and training."></textarea></label>
      </div>
    </section>

    <section class="setup-block" aria-labelledby="setup-persona">
      <div class="block-head"><h2 id="setup-persona">AI persona</h2><span>{{ usesAi ? (aiAgent ? `How ${aiAgent} speaks on this campaign` : 'How the AI agent speaks on this campaign') : 'Not used: this campaign has human agents only' }}</span></div>
      <p v-if="!usesAi" class="hint">The persona applies when AI {{ direction === 'inbound' ? 'answers' : 'dials' }}. Anything saved here is kept if the campaign switches to AI or blended later.</p>
      <template v-else>
        <CampaignVoiceAgent :tenant="tenant" :campaign="campaign" :campaign-name="campaignName" :direction="direction" :voice="voice" :unsaved="touched"
          :persona="setup.personaName || aiAgent || 'the AI agent'" :can-simulate="canEdit" @changed="(value) => emit('voice', value)"
          @navigate="(url) => emit('navigate', url)" @drawer="(open) => emit('drawer', open)" />
        <div class="setup-trio">
          <label>Persona name<input v-model="form.personaName" maxlength="60" placeholder="Ava"></label>
          <label>Tone<UiSelect v-model="form.personaTone" label="Tone" :options="tones" /></label>
          <label>Language<input v-model="form.personaLanguage" maxlength="40" placeholder="English"></label>
        </div>
        <label>Persona instructions<textarea v-model="form.personaInstructions" class="tall" rows="5" maxlength="4000" placeholder="Who the agent is, what it knows about the offer, how it keeps the call moving."></textarea></label>
        <div class="setup-pair">
          <label>Guardrails<textarea v-model="form.guardrails" rows="3" maxlength="2000" placeholder="Never quote prices not in the script. Never ask for card numbers."></textarea></label>
          <label>Hand off to a human when<textarea v-model="form.handoff" rows="3" maxlength="1000" placeholder="The caller asks for a person, is upset, or wants to cancel."></textarea></label>
        </div>
      </template>
    </section>

    <section class="setup-block" aria-labelledby="setup-icp">
      <div class="block-head"><h2 id="setup-icp">Ideal customer profile</h2><span>Who this campaign is for</span></div>
      <div class="setup-trio">
        <label>Industries<TagInput v-model="form.industries" label="Industries" placeholder="Healthcare, Retail…" /></label>
        <label>Regions<TagInput v-model="form.regions" label="Regions" placeholder="North America…" /></label>
        <label>Job titles<TagInput v-model="form.jobTitles" label="Job titles" placeholder="Operations manager…" /></label>
      </div>
      <fieldset>
        <legend>Company size</legend>
        <div class="filters size-pick" role="group" aria-label="Company size">
          <button v-for="size in sizes" :key="size" type="button" class="filter" :aria-pressed="form.companySizes.includes(size)" @click="toggleSize(size)">{{ sizeLabel(size) }}</button>
        </div>
      </fieldset>
      <div class="setup-trio">
        <label>Pain points<textarea v-model="form.painPoints" rows="4" maxlength="2000" placeholder="Long hold times, missed renewals, manual follow-up."></textarea></label>
        <label>Value proposition<textarea v-model="form.valueProposition" rows="4" maxlength="2000" placeholder="What this campaign offers them and why it matters now."></textarea></label>
        <label>Disqualifiers<textarea v-model="form.disqualifiers" rows="4" maxlength="1000" placeholder="Under contract elsewhere until next year; fewer than 5 seats."></textarea></label>
      </div>
    </section>

    <div class="setup-actions">
      <button class="primary" :disabled="busy || incomplete">Save setup</button>
      <button v-if="touched" class="ghost" type="button" :disabled="busy" @click="discard">Discard changes</button>
      <span class="hint">{{ setup.version ? `Last saved by ${setup.updatedBy} · ${when(setup.updatedAt)}` : 'Not saved yet' }}</span>
    </div>
  </form>

  <div v-else class="setup">
    <p v-if="empty" class="empty">The campaign manager has not set up a script or profile for this campaign yet.</p>
    <template v-else>
      <section class="setup-block" aria-labelledby="guide-script">
        <div class="block-head"><h2 id="guide-script">Call guide</h2><span>Updated by {{ setup.updatedBy }} · {{ when(setup.updatedAt) }}</span></div>
        <dl class="facts">
          <div v-if="setup.objective" class="wide"><dt>Objective</dt><dd>{{ setup.objective }}</dd></div>
          <div v-if="setup.opening" class="wide"><dt>Opening line</dt><dd class="said">{{ setup.opening }}</dd></div>
        </dl>
        <div v-if="setup.script" class="script-read"><p v-for="(part, index) in paragraphs(setup.script)" :key="index">{{ part }}</p></div>
        <div v-if="setup.questions.length"><h3>Qualifying questions</h3><ol class="read-list"><li v-for="item in setup.questions" :key="item">{{ item }}</li></ol></div>
        <div v-if="setup.objections.length"><h3>Objection handling</h3>
          <dl class="objections-read"><div v-for="pair in setup.objections" :key="pair.objection"><dt>“{{ pair.objection }}”</dt><dd>{{ pair.response }}</dd></div></dl></div>
        <dl class="facts">
          <div v-if="setup.closing"><dt>Closing and next step</dt><dd>{{ setup.closing }}</dd></div>
          <div v-if="setup.disclosure"><dt>Required disclosure</dt><dd class="said">{{ setup.disclosure }}</dd></div>
        </dl>
      </section>
      <section v-if="usesAi && (setup.personaName || setup.personaInstructions || setup.guardrails || setup.handoff)" class="setup-block" aria-labelledby="guide-persona">
        <div class="block-head"><h2 id="guide-persona">AI persona</h2><span>{{ aiAgent ?? 'AI agent' }}</span></div>
        <dl class="facts">
          <div v-if="setup.personaName"><dt>Name</dt><dd>{{ setup.personaName }}</dd></div>
          <div><dt>Tone</dt><dd>{{ toneLabel }}</dd></div>
          <div><dt>Language</dt><dd>{{ setup.personaLanguage }}</dd></div>
          <div v-if="setup.personaInstructions" class="wide"><dt>Instructions</dt><dd class="pre">{{ setup.personaInstructions }}</dd></div>
          <div v-if="setup.guardrails"><dt>Guardrails</dt><dd class="pre">{{ setup.guardrails }}</dd></div>
          <div v-if="setup.handoff"><dt>Hands off to a human when</dt><dd>{{ setup.handoff }}</dd></div>
        </dl>
      </section>
      <section class="setup-block" aria-labelledby="guide-icp">
        <div class="block-head"><h2 id="guide-icp">Ideal customer profile</h2></div>
        <dl class="facts">
          <div><dt>Industries</dt><dd><span v-for="item in setup.industries" :key="item" class="queue-tag">{{ item }}</span><span v-if="!setup.industries.length" class="muted">Any</span></dd></div>
          <div><dt>Company size</dt><dd><span v-for="item in setup.companySizes" :key="item" class="queue-tag">{{ sizeLabel(item) }}</span><span v-if="!setup.companySizes.length" class="muted">Any</span></dd></div>
          <div><dt>Regions</dt><dd><span v-for="item in setup.regions" :key="item" class="queue-tag">{{ item }}</span><span v-if="!setup.regions.length" class="muted">Any</span></dd></div>
          <div><dt>Job titles</dt><dd><span v-for="item in setup.jobTitles" :key="item" class="queue-tag">{{ item }}</span><span v-if="!setup.jobTitles.length" class="muted">Any</span></dd></div>
          <div v-if="setup.painPoints"><dt>Pain points</dt><dd class="pre">{{ setup.painPoints }}</dd></div>
          <div v-if="setup.valueProposition"><dt>Value proposition</dt><dd class="pre">{{ setup.valueProposition }}</dd></div>
          <div v-if="setup.disqualifiers"><dt>Disqualifiers</dt><dd class="pre">{{ setup.disqualifiers }}</dd></div>
        </dl>
      </section>
    </template>
  </div>
</template>
