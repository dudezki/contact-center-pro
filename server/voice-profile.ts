// The standard voice agent profile (docs/15-voice-agent.md). An AI Layer agent that takes calls keeps one
// provider-neutral document, `cc.voice-agent/v1`, instead of free-form persona text. It says who the agent is, how
// it opens a call in each direction, what it may and may not do, and when to hand off. Each voice backend adapter
// (server/voice-backends.ts) receives the same compiled result, so moving from LiveKit to another provider does not
// change the profile.
import { reject } from './db.ts';
import type { CampaignSetup } from './campaigns.ts';

export const PROFILE_SCHEMA = 'cc.voice-agent/v1';
export const directions = ['inbound', 'outbound', 'both'] as const;
export type VoiceDirection = typeof directions[number];
export type CallDirection = 'inbound' | 'outbound';
export const tones = ['professional', 'friendly', 'consultative', 'direct', 'empathetic'] as const;
export const voicemailModes = ['hang_up', 'leave_message'] as const;

export type VoiceProfile = {
  schema: typeof PROFILE_SCHEMA;
  identity: { name: string; role: string };
  language: string;
  tone: typeof tones[number];
  // Said before the first line in both directions, e.g. that the caller is talking to an AI assistant.
  disclosure: string;
  inbound: { greeting: string };
  outbound: { opening: string; voicemail: typeof voicemailModes[number]; voicemailMessage: string };
  goal: string;
  instructions: string;
  // Facts the agent may state: hours, services, policies. Anything else it must not invent.
  knowledge: string;
  guardrails: string;
  handoff: string;
  closing: string;
  limits: { maxCallMinutes: number };
  // LiveKit Inference style names (provider/model). Null uses the deployment's defaults (VOICE_*_MODEL).
  models: { stt: string | null; llm: string | null; tts: string | null; voice: string | null };
};

export function defaultProfile(name = 'Ava', role = 'the front desk that answers every inbound call'): VoiceProfile {
  return {
    schema: PROFILE_SCHEMA,
    identity: { name, role },
    language: 'English',
    tone: 'friendly',
    disclosure: '',
    inbound: { greeting: '' },
    outbound: { opening: '', voicemail: 'hang_up', voicemailMessage: '' },
    goal: 'Find out why the person is calling, answer simple questions, and route or hand off everything else.',
    instructions: '',
    knowledge: '',
    guardrails: '',
    handoff: '',
    closing: '',
    limits: { maxCallMinutes: 10 },
    models: { stt: null, llm: null, tts: null, voice: null },
  };
}

const field = (value: unknown, name: string, max: number) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max) return reject(400, `invalid_voice_${name}`);
  return value.trim();
};
const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, name: string): T => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) return reject(400, `invalid_voice_${name}`);
  return value as T;
};
const object = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const modelName = (value: unknown, name: string) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,40}\/[\w.:-]{1,80}$/.test(value)) return reject(400, `invalid_voice_${name}`);
  return value;
};

// Validates a profile from the editor. Unknown keys are dropped; missing ones take the defaults.
export function parseProfile(input: unknown): VoiceProfile {
  const body = object(input);
  if (body.schema !== undefined && body.schema !== PROFILE_SCHEMA) reject(400, 'invalid_voice_schema');
  const identity = object(body.identity), inbound = object(body.inbound), outbound = object(body.outbound);
  const limits = object(body.limits), models = object(body.models);
  const name = field(identity.name, 'name', 60);
  if (!name) reject(400, 'invalid_voice_name');
  const minutes = limits.maxCallMinutes ?? 10;
  if (!Number.isInteger(minutes) || (minutes as number) < 1 || (minutes as number) > 30) reject(400, 'invalid_voice_max_minutes');
  const voice = models.voice;
  if (voice !== undefined && voice !== null && voice !== '' && (typeof voice !== 'string' || !/^[\w-]{1,80}$/.test(voice))) reject(400, 'invalid_voice_voice');
  return {
    schema: PROFILE_SCHEMA,
    identity: { name, role: field(identity.role, 'role', 200) },
    language: field(body.language, 'language', 40) || 'English',
    tone: pick(body.tone, tones, 'friendly', 'tone'),
    disclosure: field(body.disclosure, 'disclosure', 300),
    inbound: { greeting: field(inbound.greeting, 'greeting', 600) },
    outbound: {
      opening: field(outbound.opening, 'opening', 600),
      voicemail: pick(outbound.voicemail, voicemailModes, 'hang_up', 'voicemail'),
      voicemailMessage: field(outbound.voicemailMessage, 'voicemail_message', 600),
    },
    goal: field(body.goal, 'goal', 600),
    instructions: field(body.instructions, 'instructions', 6000),
    knowledge: field(body.knowledge, 'knowledge', 8000),
    guardrails: field(body.guardrails, 'guardrails', 3000),
    handoff: field(body.handoff, 'handoff', 1000),
    closing: field(body.closing, 'closing', 600),
    limits: { maxCallMinutes: minutes as number },
    models: { stt: modelName(models.stt, 'stt'), llm: modelName(models.llm, 'llm'), tts: modelName(models.tts, 'tts'), voice: (voice as string) || null },
  };
}

// A stored profile, read back leniently: a document from an older editor still compiles.
export function readProfile(stored: unknown, fallbackName: string): VoiceProfile {
  try { return parseProfile({ ...object(stored), identity: { name: fallbackName, ...object(object(stored).identity) } }); } catch { return defaultProfile(fallbackName); }
}

export const covers = (direction: VoiceDirection | null | undefined, call: CallDirection) => direction === 'both' || direction === call;

const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

// The campaign's Setup tab as context the agent works within: the script and the customer profile. The persona
// fields of the Setup tab are not used when an AI Layer agent takes the call: the agent's own profile decides
// who is speaking.
export function campaignContext(setup: CampaignSetup, campaign: string) {
  const icp = [
    setup.industries.length && `Industries: ${setup.industries.join(', ')}`,
    setup.companySizes.length && `Company sizes: ${setup.companySizes.join(', ')}`,
    setup.regions.length && `Regions: ${setup.regions.join(', ')}`,
    setup.jobTitles.length && `Job titles: ${setup.jobTitles.join(', ')}`,
    setup.painPoints && `Pain points: ${setup.painPoints}`,
    setup.valueProposition && `Value proposition: ${setup.valueProposition}`,
  ].filter(Boolean);
  return [
    `This call belongs to the campaign "${campaign}".`,
    setup.objective && `Campaign goal: ${setup.objective}`,
    setup.script && `Campaign script (follow it in order, in your own words):\n${setup.script}`,
    setup.questions.length && `Qualifying questions to work in naturally:\n${list(setup.questions)}`,
    setup.objections.length && `Common objections and how to answer them:\n${setup.objections.map((pair) => `- "${pair.objection}": ${pair.response}`).join('\n')}`,
    setup.closing && `Campaign closing and next step: ${setup.closing}`,
    icp.length && `Ideal customer profile:\n${icp.join('\n')}`,
    setup.disqualifiers && `Disqualifiers (politely wrap up if one applies): ${setup.disqualifiers}`,
    setup.guardrails && `Campaign guardrails, never break these:\n${setup.guardrails}`,
    setup.handoff && `Campaign hand-off rule: ${setup.handoff}`,
  ].filter(Boolean).join('\n\n');
}

export type CompiledAgent = {
  name: string; instructions: string; greeting: string; speaksFirst: boolean; maxCallSeconds: number;
  direction: CallDirection; voicemail: VoiceProfile['outbound']['voicemail']; voicemailMessage: string;
};

// The profile as one set of instructions and an opening line for a call in one direction.
export function compileProfile(profile: VoiceProfile, direction: CallDirection, workspace: string, campaign?: { name: string; setup: CampaignSetup }): CompiledAgent {
  const { name, role } = profile.identity;
  const inbound = direction === 'inbound';
  const parts = [
    `You are ${name}${role ? `, ${role}` : ''}, a voice agent for ${workspace}. You are ${inbound ? 'answering an inbound phone call' : 'placing an outbound phone call'}.`,
    `Speak ${profile.language} in a ${profile.tone} tone. This is a live phone call: keep each reply to one or two short sentences, ask one question at a time, and never use lists, markdown, emoji or read out links.`,
    profile.goal && `Goal of the call: ${profile.goal}`,
    profile.instructions && `How to behave:\n${profile.instructions}`,
    profile.knowledge && `What you know (state only these facts):\n${profile.knowledge}`,
    !inbound && 'You called them. If they say it is a bad time, offer to call back later and end politely. If they ask not to be called again, apologise, confirm they will not be called again, and end the call.',
    !inbound && (profile.outbound.voicemail === 'leave_message' && profile.outbound.voicemailMessage
      ? `If you reach voicemail, leave this message once and end the call: ${profile.outbound.voicemailMessage}`
      : 'If you reach voicemail or an answering machine, end the call without leaving a message.'),
    campaign && campaignContext(campaign.setup, campaign.name),
    profile.guardrails && `Guardrails, never break these:\n${profile.guardrails}`,
    `When to hand off to a person: ${profile.handoff || 'the caller asks for a person, is upset, or needs something you cannot do'}. You cannot transfer the call yet, so say a team member will follow up, confirm the best way to reach them, and end politely.`,
    profile.closing && `How to close: ${profile.closing}`,
    'Never invent prices, policies, account details or promises that are not in these instructions. If you do not know, say so and offer a follow-up.',
  ];
  const first = inbound
    ? profile.inbound.greeting || `Thanks for calling ${workspace}. This is ${name}. How can I help today?`
    : profile.outbound.opening || `Hi, this is ${name} calling from ${workspace}. Do you have a minute?`;
  return {
    name,
    instructions: parts.filter(Boolean).join('\n\n').slice(0, 24_000),
    greeting: [profile.disclosure, first].filter(Boolean).join(' ').slice(0, 1200),
    speaksFirst: true,
    maxCallSeconds: profile.limits.maxCallMinutes * 60,
    direction,
    voicemail: profile.outbound.voicemail,
    voicemailMessage: profile.outbound.voicemailMessage,
  };
}

// What our profile adds on top of an assistant built elsewhere (a linked Vapi assistant in "append" mode): the call's
// goal, our instructions and facts, the campaign context, guardrails and hand-off. It leaves out who the agent is,
// its tone and the phone-call style rules, which the assistant's own prompt already sets.
export function compileAddendum(profile: VoiceProfile, direction: CallDirection, workspace: string, campaign?: { name: string; setup: CampaignSetup }) {
  const parts = [
    `Context from ${workspace}'s contact center for this ${direction} call. Follow it together with your own instructions; where they conflict, these guardrails win.`,
    profile.goal && `Goal of the call: ${profile.goal}`,
    profile.instructions && `How to behave:\n${profile.instructions}`,
    profile.knowledge && `What you know (state only these facts):\n${profile.knowledge}`,
    campaign && campaignContext(campaign.setup, campaign.name),
    profile.guardrails && `Guardrails, never break these:\n${profile.guardrails}`,
    profile.handoff && `When to hand off to a person: ${profile.handoff}`,
    profile.closing && `How to close: ${profile.closing}`,
  ];
  return parts.filter(Boolean).join('\n\n').slice(0, 12_000);
}
