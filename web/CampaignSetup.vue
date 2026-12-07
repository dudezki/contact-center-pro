<script setup lang="ts">
// Campaign setup tab: the call script every agent follows, the campaign's knowledge (the client account it works:
// company, products and pricing, policies and FAQs, rules, documents), the assistant that takes its AI calls,
// and the ideal customer profile (ICP) the campaign targets. The campaign's manager and admins edit it here; everyone else who
// works the campaign reads it as their call guide. The server checks the role, the campaign and every value again
// on save (saveCampaignSetup in server/campaigns.ts) and refuses a save over someone else's newer version.
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';
import QuickView from './QuickView.vue';
import TagInput from './TagInput.vue';
import UiSelect from './UiSelect.vue';
import CampaignVoiceAgent from './CampaignVoice.vue';
import CampaignMatches from './CampaignMatches.vue';
import { api, ApiError, speakingAgent, type Campaign, type CampaignSetup, type CampaignVoice, type KnowledgeDocument } from './api';
import { toast } from './toasts';
import { confirmAction } from './confirm';

const props = defineProps<{ tenant: string; campaign: string; campaignName: string; setup: CampaignSetup; canEdit: boolean; agentMode: Campaign['agentMode'];
  aiAgent: string | null; direction: 'inbound' | 'outbound'; busy: boolean; voice: CampaignVoice }>();
const emit = defineEmits<{ save: [body: Record<string, unknown>]; dirty: [value: boolean]; voice: [voice: CampaignVoice]; navigate: [url: string]; drawer: [open: boolean] }>();

type Form = Omit<CampaignSetup, 'updatedBy' | 'updatedAt'>;
const copy = (setup: CampaignSetup): Form => {
  const { updatedBy: _by, updatedAt: _at, ...rest } = setup;
  return { ...rest, questions: [...rest.questions], objections: rest.objections.map((pair) => ({ ...pair })),
    industries: [...rest.industries], companySizes: [...rest.companySizes], regions: [...rest.regions], jobTitles: [...rest.jobTitles],
    knowledge: { ...rest.knowledge, faqs: rest.knowledge.faqs.map((pair) => ({ ...pair })) }, documents: [] };
};
const form = ref<Form>(copy(props.setup));
// A newer saved version replaces the form; background refreshes of the same version leave edits alone.
watch(() => props.setup.version, () => { form.value = copy(props.setup); });
const touched = computed(() => JSON.stringify(form.value) !== JSON.stringify(copy(props.setup)));
// Documents are not part of the form: they upload and delete on their own (server/campaign-docs.ts).
const documents = ref<KnowledgeDocument[]>([...props.setup.documents]);
watch(() => props.setup.documents, (next) => { documents.value = [...next]; });
watch(touched, (value) => emit('dirty', value));

const usesAi = computed(() => props.agentMode !== 'human');
// The assistant that speaks on this campaign, if any (as in CampaignVoice.vue). It speaks from its own voice
// profile, so the campaign persona fields are not used and fold away.
const speaking = computed(() => speakingAgent(props.voice));
// Knowledge groups open in the shared drawer from their summary card (no fold-out sections); App.vue makes the page
// behind it inert while it is open.
type Group = 'company' | 'offer' | 'policies' | 'rules' | 'documents';
const groups: { key: Group; title: string; icon: string; blurb: string }[] = [
  { key: 'company', title: 'Company', icon: 'tenants', blurb: 'Who the client is: name, website, hours, contact.' },
  { key: 'offer', title: 'Products and pricing', icon: 'campaigns', blurb: 'What they sell, and the prices agents may quote.' },
  { key: 'policies', title: 'Policies and FAQs', icon: 'note', blurb: 'Refunds, shipping, cancellations, common questions.' },
  { key: 'rules', title: 'Rules', icon: 'lock', blurb: 'What agents always do, never do, and when to hand off.' },
  { key: 'documents', title: 'Documents', icon: 'attach', blurb: 'PDF, TXT, MD or CSV files about the account.' },
];
const open = ref<Group | null>(null);
// Find matches: companies already in the CRM that fit the saved profile (web/CampaignMatches.vue). Outbound only,
// since inbound campaigns have no contact list.
const matching = ref(false);
const matchOpener = ref<HTMLElement | null>(null);
watch(matching, (value) => emit('drawer', value));
function openMatches(event: Event) { matchOpener.value = event.currentTarget as HTMLElement; matching.value = true; }
function closeMatches() { matching.value = false; requestAnimationFrame(() => matchOpener.value?.focus({ preventScroll: true })); }
const savedProfile = computed(() => !!(props.setup.industries.length || props.setup.companySizes.length || props.setup.regions.length || props.setup.jobTitles.length));
const opener = ref<HTMLElement | null>(null);
watch(open, (value, previous) => { if (!!value !== !!previous) emit('drawer', !!value); });
function openGroup(group: Group, event: Event) {
  opener.value = event.currentTarget as HTMLElement;
  open.value = group;
}
function closeGroup() {
  open.value = null;
  requestAnimationFrame(() => opener.value?.focus({ preventScroll: true }));
}
const groupTitle = computed(() => groups.find((item) => item.key === open.value)?.title ?? '');
const k = computed(() => form.value.knowledge);
// One line on each card: what is filled in so far.
function summary(group: Group) {
  const filled = (values: string[]) => values.filter((value) => value.trim()).length;
  if (group === 'company') return k.value.companyName || (filled([k.value.website, k.value.description, k.value.hours, k.value.contact]) ? 'Details added' : 'Not filled in');
  if (group === 'offer') return [k.value.products && 'Products', k.value.pricing && 'Pricing'].filter(Boolean).join(' · ') || 'Not filled in';
  if (group === 'policies') return [k.value.policies && 'Policies', k.value.faqs.length && `${k.value.faqs.length} FAQ${k.value.faqs.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ') || 'Not filled in';
  if (group === 'rules') { const set = filled([k.value.rulesDo, form.value.guardrails, form.value.handoff]); return set ? `${set} of 3 set` : 'Not filled in'; }
  return documents.value.length ? `${documents.value.length} of 10 files` : 'No files yet';
}
const addFaq = () => { if (k.value.faqs.length < 30) k.value.faqs.push({ question: '', answer: '' }); };
const faqIncomplete = computed(() => k.value.faqs.some((pair) => !pair.question.trim() !== !pair.answer.trim()));
const badWebsite = computed(() => !!k.value.website.trim() && !/^https?:\/\/\S+$/i.test(k.value.website.trim()));

// Documents: upload straight away (the raw file, its name in a header), remove with a confirm.
const picker = ref<HTMLInputElement>();
const uploading = ref(false);
const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const kind = (type: string) => ({ 'application/pdf': 'PDF', 'text/plain': 'Text', 'text/markdown': 'Markdown', 'text/csv': 'CSV' } as Record<string, string>)[type] ?? type;
const docBase = () => `/api/tenants/${props.tenant}/campaigns/${props.campaign}/documents`;
async function upload() {
  const files = [...(picker.value?.files ?? [])];
  if (picker.value) picker.value.value = '';
  uploading.value = true;
  try {
    for (const file of files) {
      const response = await fetch(docBase(), { method: 'POST', body: file,
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-Dashboard-Action': '1' } });
      const body = await response.json().catch(() => ({})) as KnowledgeDocument & { code?: string };
      if (!response.ok) throw new ApiError(response.status, body.code ?? '');
      documents.value = [...documents.value, body];
    }
    if (files.length) toast.success(files.length === 1 ? `${files[0]!.name} added.` : `${files.length} documents added.`);
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); }
  finally { uploading.value = false; }
}
async function removeDocument(doc: KnowledgeDocument) {
  if (!(await confirmAction({ title: `Remove ${doc.name}?`, body: 'Agents stop using it on new calls. To use it again, upload it again.',
    confirmLabel: 'Remove document', danger: true, typeToConfirm: doc.name, matchCase: false }))) return;
  try {
    await api(`${docBase()}/${doc.id}`, 'DELETE');
    documents.value = documents.value.filter((item) => item.id !== doc.id);
    toast.success(`${doc.name} removed.`);
  } catch (reason) { toast.error(reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.'); }
}
const sizes = ['1-10', '11-50', '51-200', '201-1000', '1001-5000', '5000+'] as const;
const sizeLabel = (size: string) => size === '5000+' ? '5,000+' : size.replace('1001-5000', '1,001-5,000').replace('201-1000', '201-1,000') + ' staff';
const toggleSize = (size: string) => {
  const list = form.value.companySizes;
  form.value.companySizes = list.includes(size) ? list.filter((item) => item !== size) : sizes.filter((item) => item === size || list.includes(item));
};

const addQuestion = () => { if (form.value.questions.length < 12) form.value.questions.push(''); };
const addObjection = () => { if (form.value.objections.length < 12) form.value.objections.push({ objection: '', response: '' }); };
const incomplete = computed(() => form.value.objections.some((pair) => !pair.objection.trim() !== !pair.response.trim()) || faqIncomplete.value || badWebsite.value);

const empty = computed(() => !props.setup.version && !props.setup.documents.length);
const hasKnowledge = computed(() => Object.entries(props.setup.knowledge).some(([key, value]) => key === 'faqs' ? (value as unknown[]).length : !!value)
  || !!props.setup.guardrails || !!props.setup.handoff || props.setup.documents.length > 0);
const when = (value: string | null) => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
const paragraphs = (value: string) => value.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);

function submit() {
  if (incomplete.value) return;
  const { documents: _documents, ...fields } = form.value;
  emit('save', { ...fields, questions: form.value.questions.map((item) => item.trim()).filter(Boolean),
    objections: form.value.objections.filter((pair) => pair.objection.trim() || pair.response.trim()),
    knowledge: { ...form.value.knowledge, faqs: form.value.knowledge.faqs.filter((pair) => pair.question.trim() || pair.answer.trim()) } });
}
function discard() { form.value = copy(props.setup); }
</script>

<template>
  <!-- Edit view: one section per concern, its title and purpose on the left and its fields on an aligned grid on
       the right (6 columns: full, half or third rows). Save stays pinned at the bottom. -->
  <form v-if="canEdit" class="setup campaign-setup" @submit.prevent="submit">
    <section class="cs-section" aria-labelledby="setup-script">
      <header class="cs-head"><h2 id="setup-script">Goal and script</h2><p>What every agent on this campaign says and aims for.</p></header>
      <div class="cs-fields">
        <label class="cs-full">Campaign objective<input v-model="form.objective" maxlength="500" placeholder="Book a renewal call with the account owner before the plan lapses"></label>
        <label class="cs-half">Opening line<textarea v-model="form.opening" rows="3" maxlength="1000" placeholder="Hi, this is {agent} from Northstar. Is now a good moment for a quick question about your plan?"></textarea></label>
        <label class="cs-half">Closing and next step<textarea v-model="form.closing" rows="3" maxlength="1000" placeholder="Offer two times for a follow-up and confirm the email for the invite."></textarea></label>
        <label class="cs-full">Call script<textarea v-model="form.script" rows="7" maxlength="8000" placeholder="Step by step: confirm who you are speaking to, the reason for the call, the offer, the next step."></textarea>
          <span class="hint">{{ form.script.length.toLocaleString() }} of 8,000 characters. Leave a blank line between steps.</span></label>
        <label class="cs-full">Required disclosure<input v-model="form.disclosure" maxlength="1000" placeholder="This call may be recorded for quality and training."></label>
      </div>
    </section>

    <section class="cs-section" aria-labelledby="setup-qualify">
      <header class="cs-head"><h2 id="setup-qualify">Questions and objections</h2><p>How agents qualify the caller and answer pushback.</p></header>
      <div class="cs-fields">
        <fieldset class="cs-full cs-list">
          <legend class="sr-only">Qualifying questions</legend>
          <div class="cs-list-head"><span class="cs-list-title" aria-hidden="true">Qualifying questions</span>
            <button v-if="form.questions.length < 12" type="button" class="ghost small" @click="addQuestion"><Icon name="plus" />Add question</button></div>
          <ol v-if="form.questions.length" class="cs-rows">
            <li v-for="(_, index) in form.questions" :key="index"><span class="cs-index" aria-hidden="true">{{ index + 1 }}</span>
              <input v-model="form.questions[index]" maxlength="200" :aria-label="'Question ' + (index + 1)" placeholder="Who decides on renewals at your company?">
              <button type="button" class="ghost icon-button" :aria-label="'Remove question ' + (index + 1)" data-tip="Remove" @click="form.questions.splice(index, 1)"><Icon name="close" /></button></li>
          </ol>
          <p v-else class="hint">No questions yet.</p>
        </fieldset>
        <fieldset class="cs-full cs-list">
          <legend class="sr-only">Objection handling</legend>
          <div class="cs-list-head"><span class="cs-list-title" aria-hidden="true">Objection handling</span>
            <button v-if="form.objections.length < 12" type="button" class="ghost small" @click="addObjection"><Icon name="plus" />Add objection</button></div>
          <ol v-if="form.objections.length" class="cs-rows cs-objections">
            <li v-for="(pair, index) in form.objections" :key="index"><span class="cs-index" aria-hidden="true">{{ index + 1 }}</span>
              <label>If the caller says<input v-model="pair.objection" maxlength="300" placeholder="We are happy with our current provider."></label>
              <label>Answer with<input v-model="pair.response" maxlength="1000" placeholder="Acknowledge, then ask what they would change if they could."></label>
              <button type="button" class="ghost icon-button" :aria-label="'Remove objection ' + (index + 1)" data-tip="Remove" @click="form.objections.splice(index, 1)"><Icon name="close" /></button></li>
          </ol>
          <p v-else class="hint">No objections yet.</p>
          <p v-if="incomplete" class="hint warn" role="alert">Each objection needs both what the caller says and the answer.</p>
        </fieldset>
      </div>
    </section>

    <!-- Knowledge: what AI agents know about the client account. Each group is a summary card; Edit opens its fields
         in the shared drawer. Agents get all of it, with the script and customer profile, on calls and simulations. -->
    <section class="cs-section" aria-labelledby="setup-knowledge">
      <header class="cs-head"><h2 id="setup-knowledge">Knowledge</h2><p>What agents know about the client this campaign works for. AI agents get it on every call and simulation.</p></header>
      <ul class="cs-fields cs-knowledge" aria-label="Knowledge">
        <li v-for="group in groups" :key="group.key" class="cs-half cs-knowledge-card">
          <span class="avatar-picker-avatar tone-0" aria-hidden="true"><Icon :name="group.icon" /></span>
          <div class="cs-knowledge-text"><strong>{{ group.title }}</strong><span>{{ summary(group.key) }}</span></div>
          <button type="button" class="ghost small" :aria-label="(group.key === 'documents' ? 'Manage ' : 'Edit ') + group.title" @click="openGroup(group.key, $event)">
            <Icon :name="group.key === 'documents' ? 'attach' : 'edit'" />{{ group.key === 'documents' ? 'Manage' : 'Edit' }}</button>
        </li>
      </ul>
    </section>

    <section class="cs-section" aria-labelledby="setup-agent">
      <header class="cs-head"><h2 id="setup-agent">AI agent</h2>
        <p>{{ usesAi ? 'The assistant that takes this campaign’s AI calls, with the script and knowledge above as context.' : 'Not used: this campaign has human agents only.' }}</p></header>
      <div class="cs-fields">
        <p v-if="!usesAi" class="hint cs-full">Pick an agent here when the campaign switches to AI or blended.</p>
        <CampaignVoiceAgent v-else class="cs-full" :tenant="tenant" :campaign="campaign" :campaign-name="campaignName" :direction="direction" :voice="voice" :unsaved="touched"
          @changed="(value) => emit('voice', value)" @navigate="(url) => emit('navigate', url)" @drawer="(open) => emit('drawer', open)" />
      </div>
    </section>

    <section class="cs-section" aria-labelledby="setup-icp">
      <header class="cs-head cs-head-action"><div><h2 id="setup-icp">Ideal customer profile</h2>
        <p>{{ form.knowledge.companyName.trim() ? `The customers ${form.knowledge.companyName.trim()} wants: who this campaign calls.` : 'Who this campaign is for.' }}</p></div>
        <button v-if="direction === 'outbound'" class="ghost small" type="button" :disabled="!savedProfile" :title="savedProfile ? undefined : 'Save a profile first'" @click="openMatches"><Icon name="target" />Find matches</button></header>
      <div class="cs-fields">
        <label class="cs-third">Industries<TagInput v-model="form.industries" label="Industries" placeholder="Healthcare, Retail…" /></label>
        <label class="cs-third">Regions<TagInput v-model="form.regions" label="Regions" placeholder="North America…" /></label>
        <label class="cs-third">Job titles<TagInput v-model="form.jobTitles" label="Job titles" placeholder="Operations manager…" /></label>
        <fieldset class="cs-full">
          <legend>Company size</legend>
          <div class="cs-chips" role="group" aria-label="Company size">
            <button v-for="size in sizes" :key="size" type="button" class="cs-chip" :aria-pressed="form.companySizes.includes(size)" @click="toggleSize(size)">{{ sizeLabel(size) }}</button>
          </div>
        </fieldset>
        <label class="cs-third">Pain points<textarea v-model="form.painPoints" rows="3" maxlength="2000" placeholder="Long hold times, missed renewals, manual follow-up."></textarea></label>
        <label class="cs-third">Value proposition<textarea v-model="form.valueProposition" rows="3" maxlength="2000" placeholder="What this campaign offers them and why it matters now."></textarea></label>
        <label class="cs-third">Disqualifiers<textarea v-model="form.disqualifiers" rows="3" maxlength="1000" placeholder="Under contract elsewhere until next year; fewer than 5 seats."></textarea></label>
      </div>
    </section>

    <Teleport to="body">
      <Transition name="slide">
        <div v-if="matching" class="panel-layer">
          <CampaignMatches :tenant="tenant" :campaign="campaign" :campaign-name="campaignName" @close="closeMatches" @navigate="(url) => { matching = false; emit('navigate', url); }" />
        </div>
      </Transition>
    </Teleport>
    <Teleport to="body">
      <Transition name="slide">
        <div v-if="open" class="panel-layer">
          <QuickView :title="groupTitle" @close="closeGroup">
            <template #eyebrow>Knowledge · {{ campaignName }}</template>
            <div v-if="open === 'company'" class="side-form">
              <label>Company name<input v-model="form.knowledge.companyName" maxlength="120" placeholder="Northstar Telecom"></label>
              <label>Website<input v-model="form.knowledge.website" type="url" maxlength="200" placeholder="https://northstar.example"></label>
              <p v-if="badWebsite" class="hint warn">Start the website with https:// or http://.</p>
              <label>Industry<input v-model="form.knowledge.industry" maxlength="80" placeholder="Telecommunications"></label>
              <label>About the company<textarea v-model="form.knowledge.description" rows="4" maxlength="2000" placeholder="What they do, who their customers are, what makes them different."></textarea></label>
              <label>Business hours<input v-model="form.knowledge.hours" maxlength="300" placeholder="Mon–Fri 8am–8pm ET, Sat 9am–1pm"></label>
              <label>Support contact<input v-model="form.knowledge.contact" maxlength="300" placeholder="support@northstar.example, 1-800-555-0100"></label>
            </div>
            <div v-else-if="open === 'offer'" class="side-form">
              <label>Products and services<textarea v-model="form.knowledge.products" rows="7" maxlength="4000" placeholder="Each plan or product, what it includes and who it suits."></textarea></label>
              <label>Pricing<textarea v-model="form.knowledge.pricing" rows="6" maxlength="4000" placeholder="Prices, discounts and terms agents may quote. Agents quote only what is written here."></textarea></label>
            </div>
            <div v-else-if="open === 'policies'" class="side-form">
              <label>Policies<textarea v-model="form.knowledge.policies" rows="7" maxlength="6000" placeholder="Refunds, cancellations, shipping, warranty, privacy."></textarea></label>
              <fieldset class="cs-list">
                <legend class="sr-only">Frequently asked questions</legend>
                <div class="cs-list-head"><span class="cs-list-title" aria-hidden="true">Frequently asked questions</span>
                  <button v-if="form.knowledge.faqs.length < 30" type="button" class="ghost small" @click="addFaq"><Icon name="plus" />Add question</button></div>
                <ol v-if="form.knowledge.faqs.length" class="cs-rows cs-faqs">
                  <li v-for="(pair, index) in form.knowledge.faqs" :key="index">
                    <label>Question<input v-model="pair.question" maxlength="300" placeholder="Can I keep my number?"></label>
                    <label>Answer<textarea v-model="pair.answer" rows="2" maxlength="1500" placeholder="Yes. Porting takes one to three business days."></textarea></label>
                    <button type="button" class="ghost icon-button" :aria-label="'Remove question ' + (index + 1)" data-tip="Remove" @click="form.knowledge.faqs.splice(index, 1)"><Icon name="close" /></button>
                  </li>
                </ol>
                <p v-else class="hint">No questions yet.</p>
                <p v-if="faqIncomplete" class="hint warn" role="alert">Each question needs an answer.</p>
              </fieldset>
            </div>
            <div v-else-if="open === 'rules'" class="side-form">
              <label>Always do<textarea v-model="form.knowledge.rulesDo" rows="4" maxlength="2000" placeholder="Confirm the caller’s name. Offer the callback window before ending."></textarea></label>
              <label>Never do<textarea v-model="form.guardrails" rows="4" maxlength="2000" placeholder="Never quote prices not in Pricing. Never ask for card numbers."></textarea></label>
              <label>Hand off to a human when<textarea v-model="form.handoff" rows="3" maxlength="1000" placeholder="The caller asks for a person, is upset, or wants to cancel."></textarea></label>
            </div>
            <div v-else class="side-form">
              <p class="hint">Agents read the text of these files on every call and simulation. Up to 10 files, 4 MB each: PDF (with selectable text), TXT, MD or CSV. Long files reach the agent only in part, so keep them focused.</p>
              <ul v-if="documents.length" class="cs-docs">
                <li v-for="doc in documents" :key="doc.id">
                  <span class="avatar-picker-avatar tone-2" aria-hidden="true"><Icon name="note" /></span>
                  <div class="cs-knowledge-text"><a :href="`${docBase()}/${doc.id}`" download>{{ doc.name }}</a>
                    <span>{{ kind(doc.type) }} · {{ size(doc.size) }}<template v-if="doc.pages"> · {{ doc.pages }} {{ doc.pages === 1 ? 'page' : 'pages' }}</template></span></div>
                  <button type="button" class="ghost icon-button" :aria-label="'Remove ' + doc.name" data-tip="Remove" @click="removeDocument(doc)"><Icon name="close" /></button>
                </li>
              </ul>
              <p v-else class="hint">No files yet.</p>
              <input ref="picker" type="file" class="sr-only" accept=".pdf,.txt,.md,.csv,application/pdf,text/plain,text/markdown,text/csv" multiple tabindex="-1" aria-hidden="true" @change="upload">
              <button type="button" class="ghost" :disabled="uploading || documents.length >= 10" @click="picker?.click()"><Icon name="plus" />{{ uploading ? 'Uploading…' : 'Upload files' }}</button>
            </div>
            <template #footer>
              <template v-if="open === 'documents'">
                <span class="hint foot-note">Files save as soon as they upload.</span>
                <span class="foot-spacer"></span>
                <button class="primary" type="button" @click="closeGroup">Done</button>
              </template>
              <template v-else>
                <span class="hint foot-note">{{ touched ? 'Unsaved changes' : 'Saved with the campaign setup' }}</span>
                <span class="foot-spacer"></span>
                <button class="ghost" type="button" @click="closeGroup">Done</button>
                <button class="primary" type="button" :disabled="busy || incomplete || !touched" @click="submit(); closeGroup()">Save setup</button>
              </template>
            </template>
          </QuickView>
        </div>
      </Transition>
    </Teleport>

    <div class="setup-actions cs-actions">
      <span class="hint">{{ touched ? 'Unsaved changes' : setup.version ? `Last saved by ${setup.updatedBy} · ${when(setup.updatedAt)}` : 'Not saved yet' }}</span>
      <button v-if="touched" class="ghost" type="button" :disabled="busy" @click="discard">Discard changes</button>
      <button class="primary" :disabled="busy || incomplete">Save setup</button>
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
      <section v-if="hasKnowledge" class="setup-block" aria-labelledby="guide-knowledge">
        <div class="block-head"><h2 id="guide-knowledge">Knowledge</h2><span>{{ setup.knowledge.companyName || 'The client account' }}</span></div>
        <dl class="facts">
          <div v-if="setup.knowledge.companyName"><dt>Company</dt><dd>{{ setup.knowledge.companyName }}<template v-if="setup.knowledge.industry"> · {{ setup.knowledge.industry }}</template></dd></div>
          <div v-if="setup.knowledge.website"><dt>Website</dt><dd><a :href="setup.knowledge.website" target="_blank" rel="noopener noreferrer">{{ setup.knowledge.website }}</a></dd></div>
          <div v-if="setup.knowledge.hours"><dt>Business hours</dt><dd>{{ setup.knowledge.hours }}</dd></div>
          <div v-if="setup.knowledge.contact"><dt>Support contact</dt><dd>{{ setup.knowledge.contact }}</dd></div>
          <div v-if="setup.knowledge.description" class="wide"><dt>About</dt><dd class="pre">{{ setup.knowledge.description }}</dd></div>
          <div v-if="setup.knowledge.products" class="wide"><dt>Products and services</dt><dd class="pre">{{ setup.knowledge.products }}</dd></div>
          <div v-if="setup.knowledge.pricing" class="wide"><dt>Pricing</dt><dd class="pre">{{ setup.knowledge.pricing }}</dd></div>
          <div v-if="setup.knowledge.policies" class="wide"><dt>Policies</dt><dd class="pre">{{ setup.knowledge.policies }}</dd></div>
          <div v-if="setup.knowledge.rulesDo"><dt>Always do</dt><dd class="pre">{{ setup.knowledge.rulesDo }}</dd></div>
          <div v-if="setup.guardrails"><dt>Never do</dt><dd class="pre">{{ setup.guardrails }}</dd></div>
          <div v-if="setup.handoff"><dt>Hand off to a human when</dt><dd>{{ setup.handoff }}</dd></div>
        </dl>
        <div v-if="setup.knowledge.faqs.length"><h3>Frequently asked questions</h3>
          <dl class="objections-read"><div v-for="pair in setup.knowledge.faqs" :key="pair.question"><dt>{{ pair.question }}</dt><dd>{{ pair.answer }}</dd></div></dl></div>
        <div v-if="setup.documents.length"><h3>Documents</h3>
          <ul class="read-list"><li v-for="doc in setup.documents" :key="doc.id"><a :href="`${docBase()}/${doc.id}`" download>{{ doc.name }}</a> <span class="muted">· {{ kind(doc.type) }} · {{ size(doc.size) }}</span></li></ul></div>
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
