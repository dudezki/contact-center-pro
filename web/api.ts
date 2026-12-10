import type { CallSampleKey } from './callSamples';
// subject is the sign-in name; name is what the person is called (show name, see docs/UI-STANDARDS.md).
export type Identity = { id: string; subject: string; name: string; platform: string[]; firstName?: string | null; fullName?: string | null; avatarUrl?: string | null };
export type Workspace = { id: string; displayName: string; role: string; available: boolean; trialEnded?: boolean };
export type Context = Workspace & { plan: string; modules: string[]; planModules: string[]; permissions: string[]; seats: number; trialEndsAt: string | null };
export type Conversation = { id: string; status: string; queue: string; subject: string; openedAt: string; assignedUserId: string | null; channel?: string };
export type CallAgent = { id: string; name: string; kind: 'human' | 'ai'; detail: string; state: string; since: string | null };
export type Call = { id: string; direction: 'inbound' | 'outbound'; status: string; kind: 'human' | 'ai' | null; agent: string | null;
  queue: string; customer: string; createdAt: string; answeredAt: string | null; endedAt: string | null;
  bargedBy: string | null; barging: boolean; canBarge: boolean };
export type CallQueue = { name: string; waiting: number; active: number; longestWait: number; answered: number; withinTarget: number; abandoned: number; averageWait: number | null };
export type CallFloor = {
  serverTime: string; me: { state: string; since: string | null; onCall: boolean } | null;
  agents: CallAgent[]; calls: Call[]; queues: CallQueue[];
  totals: { inbound: number; outbound: number; answered: number; ai: number; abandoned: number; inboundAnswered: number; withinTarget: number; averageTalk: number | null };
};
export type BargeView = {
  serverTime: string;
  call: { id: string; direction: 'inbound' | 'outbound'; status: string; kind: 'human' | 'ai' | null; agent: string; customer: string;
    queue: string; createdAt: string; answeredAt: string | null; endedAt: string | null; bargedAt: string | null; live: boolean; voice?: boolean };
  transcript: { speaker: 'caller' | 'agent'; text: string; at: string }[];
};
export type Scores = { greeting: number; accuracy: number; compliance: number; empathy: number; resolution: number };
export type Evaluation = Scores & { id: string; conversationId: string; subject: string; queue: string; channel: string;
  agentId: string; agent: string; reviewer: string; score: number; notes: string; createdAt: string ;
  clips?: { id: string; label: string; startMs: number; endMs: number }[] };
export type QualityEvidence = {
  recording: CallSampleKey | null;
  transcript: { speaker: 'caller' | 'agent'; text: string; at: string }[];
};
export type Reviewable = { id: string; subject: string; queue: string; channel: string; agentId: string; agent: string; handleSeconds: number | null; openedAt: string;
  hasRecording: boolean; hasTranscript: boolean };
export type Campaign = {
  id: string; slug: string; name: string; direction: 'inbound' | 'outbound'; status: 'draft' | 'active' | 'paused' | 'completed';
  agentMode: 'ai' | 'human' | 'blended'; number: string | null; pacing: number | null; queueId: string; queue: string;
  aiAgent: string | null; prospectList: string | null; createdBy: string; createdAt: string; manager: string; agents: number; teams: string[]; canEdit: boolean;
  contacts: number; pending: number; dialing: number; connected: number; noAnswer: number;
  calls: number; live: number; answered: number; abandoned: number; ai: number; avgWait: number | null; avgTalk: number | null;
  // Calls ringing or connected now, and when the longest of them started (web/campaign-live.ts).
  onCall: number; onCallSince: string | null; agentNames: string[];
};
export type CampaignBoard = { canManage: boolean; serverTime: string; campaigns: Campaign[]; queues: { id: string; name: string }[]; aiAgents: { id: string; name: string; purpose: string }[]; prospectLists: { id: string; name: string; callable: number }[] };
export type PersonRef = { id: string; name: string };
export type CampaignContact = { id: string; personId: string; personSlug: string; name: string; company: string | null; phone: string; status: string; attempts: number; updatedAt: string; leadStatus: LeadStatus | null };
export type CampaignDetail = {
  campaign: { id: string; slug: string; name: string; direction: 'inbound' | 'outbound'; status: Campaign['status']; agentMode: Campaign['agentMode']; number: string | null; pacing: number | null;
    queue: string; aiAgent: string | null; prospectList: string | null; createdAt: string; manager: PersonRef; managerId: string };
  canEdit: boolean; canChangeManager: boolean; agents: PersonRef[]; teams: string[]; contacts: CampaignContact[]; setup: CampaignSetup;
  voice: CampaignVoice;
  // members are names in the same order as memberIds.
  options: { managers: (PersonRef & { role: 'admin' | 'manager' })[]; agents: PersonRef[]; teams: { id: string; name: string; memberIds: string[]; members: string[] }[] };
};
// Which voice assistant takes a campaign's calls (server/voice.ts). agentId null: the Gatekeeper (inbound) or
// the campaign's own Setup persona.
export type CampaignVoice = {
  agentId: string | null; gatekeeper: { id: string; name: string; slug: string } | null;
  // Each agent as a card in the picker: its persona name, voice adapter and model.
  options: { id: string; name: string; slug: string; active: boolean; persona: string; adapter: 'livekit' | 'vapi'; model: string | null; avatar: string | null; nickname: string | null }[];
  phoneTest: boolean; trunk: boolean; backend: string;
  simulationProvider: 'livekit' | 'vapi';
};
// The assistant that speaks on a campaign's AI calls: the one picked on it if still active, otherwise the
// Gatekeeper (inbound). Null when the campaign's own Setup persona answers. Shared by the header, Setup and voice section.
export function speakingAgent(voice: CampaignVoice) {
  const chosen = voice.options.find((item) => item.id === voice.agentId);
  return chosen?.active ? chosen : voice.gatekeeper;
}
export type VoiceDirection = 'inbound' | 'outbound' | 'both';
// The standard voice agent profile, cc.voice-agent/v1 (server/voice-profile.ts).
export type VoiceProfile = {
  talkProvider: 'workspace' | 'livekit' | 'vapi';
  schema: 'cc.voice-agent/v1'; identity: { name: string; role: string }; language: string; tone: 'professional' | 'friendly' | 'consultative' | 'direct' | 'empathetic';
  disclosure: string; inbound: { greeting: string }; outbound: { opening: string; voicemail: 'hang_up' | 'leave_message'; voicemailMessage: string };
  goal: string; instructions: string; knowledge: string; guardrails: string; handoff: string; closing: string;
  limits: { maxCallMinutes: number }; models: { stt: string | null; llm: string | null; tts: string | null; voice: string | null };
};
export type CompiledVoiceAgent = { name: string; instructions: string; greeting: string; maxCallSeconds: number };
export type AgentVoiceView = {
  adapters?: { vapi: boolean; livekit: 'workspace' | 'platform' | null };
  direction: VoiceDirection | null; profile: VoiceProfile; version: number; gatekeeper: boolean;
  campaigns: { id: string; slug: string; name: string; direction: 'inbound' | 'outbound' }[];
  preview: { inbound: CompiledVoiceAgent; outbound: CompiledVoiceAgent };
  defaults: { stt: string; llm: string; tts: string; voice: string }; ready: boolean; backend: string; vapiBridge: boolean;
};
export type VoiceSettingsView = {
  backend: string; inboundAgentId: string | null; outboundTrunk: string | null; liveKit: boolean; ready: boolean; agentName: string;
  vapiBridge: boolean;
  liveKitSource: 'workspace' | 'platform' | null;
  worker: { agentName: string | null; credential: boolean; hint: string | null; seenAt: string | null; workspaceId: string; image: string };
  backends: { key: string; label: string; supported: boolean; detail: string }[];
  agents: { id: string; slug: string; name: string; direction: VoiceDirection | null; active: boolean }[];
  created?: { id: string; slug: string };
};
// How a campaign is worked: the agent script, the AI persona and the ideal customer profile. Version 0 means never saved.
export type CampaignSetup = {
  objective: string; opening: string; script: string; questions: string[]; objections: { objection: string; response: string }[];
  closing: string; disclosure: string;
  // guardrails ("Never do") and handoff are part of the knowledge's Rules. Campaigns have no persona of their own.
  guardrails: string; handoff: string;
  industries: string[]; companySizes: string[]; regions: string[]; jobTitles: string[];
  painPoints: string; valueProposition: string; disqualifiers: string;
  knowledge: CampaignKnowledge; documents: KnowledgeDocument[];
  version: number; updatedBy: string | null; updatedAt: string | null;
};
// What AI agents know about the client account a campaign works (server/campaigns.ts).
export type CampaignKnowledge = {
  companyName: string; website: string; industry: string; description: string; hours: string; contact: string;
  products: string; pricing: string; policies: string; rulesDo: string; faqs: { question: string; answer: string }[];
};
export type KnowledgeDocument = { id: string; name: string; type: string; size: number; pages: number | null; uploadedAt: string };
export type Segment = 'consumer' | 'small_business' | 'enterprise';
export type LeadStatus = 'new' | 'contacted' | 'mql' | 'qualified' | 'converted' | 'lost';
export type Person = {
  id: string; slug: string; name: string; phone: string; email: string | null; company: string | null; title: string | null; segment: Segment;
  doNotCall: boolean; source: string; owner: string | null; createdAt: string; leadStatus: LeadStatus | null; lists: number; lastCalled: string | null;
};
export type ProspectList = { id: string; name: string; createdBy: string; createdAt: string; people: number; callable: number; leads: number; campaigns: number };
export type Prospect = { id: string; name: string; company: string | null; title: string | null; segment: Segment };
export type Lead = {
  id: string; slug: string; status: LeadStatus; source: string; createdAt: string; updatedAt: string; owner: string | null;
  personId: string; personSlug: string; name: string; company: string | null; title: string | null; segment: Segment; phone: string; campaign: string | null;
};
export type AgentPerformance = { id: string; name: string; state: string; handled: number; closed: number; handleSeconds: number | null; score: number | null; evaluations: number };
export type Count = { status: string; count: number };
export type Report = { id: string; status: string };
export type Member = { id: string; subject: string; name: string; slug?: string; role: string; active: boolean };

// Settings, Integrations (admins only). Keys are write-only: responses carry only the last four characters.
// Any key in the platform's Model providers registry (anthropic, openai, google, azure-openai, ollama, ...).
export type LlmProvider = string;
export type LlmIntegration = {
  provider: LlmProvider; label: string; keyRequired: boolean; customEndpoint: boolean; models: string[] | null; suggestedModel: string; available: boolean;
  configured: boolean; model: string | null; endpoint: string | null; hasKey: boolean; keyHint: string | null;
  active: boolean; updatedAt: string | null; updatedBy: string | null;
  // extraModels: further models people may pick (providers that take any model name). canList: the server can list
  // the models it offers (Ollama).
  extraModels: string[]; canList: boolean;
  // agentChat: this provider can run assistant chats (Ollama). useAs: how this workspace uses it there.
  agentChat: boolean; useAs: 'default' | 'fallback' | null;
};
export type IntegrationsView = {
  secretStorage: boolean; localEndpoints: boolean; active: LlmProvider | 'platform';
  platform: { available: boolean; label: string; model: string };
  providers: LlmIntegration[];
};
// Data providers for contact enrichment, served by the enrichment module.
export type DataSource = {
  provider: string; label: string; kind: 'native' | 'external'; enabled: boolean; mode: 'sandbox' | 'live';
  hasKey: boolean; keyHint: string | null; updatedAt: string | null;
};
export type DataSourcesView = { canConfigure: boolean; secretStorage: boolean; sources: DataSource[] };
// Telephony providers (server/telephony.ts). Secret fields come back only as their last four characters.
export type TelephonyField = { key: string; label: string; secret: boolean; required: boolean; placeholder: string | null; hint: string | null; value: string | null; hint4: string | null };
export type TelephonyProviderView = {
  provider: string; label: string; kind: 'carrier' | 'voice_agent' | 'sandbox'; summary: string; capabilities: string[];
  fields: TelephonyField[]; webhook: { scheme: string; setup: string };
  configured: boolean; status: 'untested' | 'connected' | 'failed' | null; problem: string | null;
  testedAt: string | null; syncedAt: string | null; updatedAt: string | null; updatedBy: string | null;
  webhookUrl: string | null; numbers: number;
};
export type TelephonyNumber = { id: string; provider: string; e164: string; label: string | null; capabilities: string[]; queueId: string | null; campaignId: string | null; syncedAt: string };
export type TelephonyEvent = { id: string; provider: string; receivedAt: string; outcome: 'accepted' | 'rejected'; reason: string | null; type: string | null; callRef: string | null; direction: 'inbound' | 'outbound' | null; from: string | null; to: string | null; status: string | null };
export type TelephonyView = {
  secretStorage: boolean; providers: TelephonyProviderView[]; numbers: TelephonyNumber[]; events: TelephonyEvent[];
  targets: { queues: { id: string; name: string }[]; campaigns: { id: string; name: string; direction: 'inbound' | 'outbound'; status: string }[] };
};
// Assistants (server/agents.ts). Instructions and usage come back only for admins.
// An agent's ordered model list; a null model uses the model saved for that provider. The first that answers is used.
export type AgentModel = { provider: LlmProvider; model: string | null };
export type AiAgent = {
  id: string; slug: string; name: string; purpose: string; instructions?: string; tools: string[]; allowedRoles: string[];
  canDelegate: boolean; models: AgentModel[]; active: boolean; version: number; updatedAt: string;
  yourTools: string[]; usage?: { runs: number; tokens: number };
  // The agent's picture (server/agent-avatars.ts), or null for initials; and the short name people call it by.
  avatar: string | null; nickname: string | null;
  // Phone calls: the saved voice direction (null when voice is off) and whether it is the workspace Gatekeeper.
  voice: { direction: 'inbound' | 'outbound' | 'both' | null; gatekeeper: boolean; vapiAssistantName: string | null };
};
export type AiLayerView = {
  canManage: boolean;
  catalog: { name: string; label: string; description: string; yours: boolean }[];
  roles: string[];
  providers: { provider: LlmProvider; label: string; model: string; models: string[] | null; choices?: string[] }[];
  limits: { dailyTokenCap: number; usedToday: number | null };
  command: { runs: number; tokens: number } | null;
  // Last 30 days, admins only.
  usage: { byModel: ModelUsage[]; byPerson: { id: string; name: string | null; questions: number; tokens: number }[] } | null;
  agents: AiAgent[];
  hasGatekeeper: boolean;
};
// One agent hand-off inside a Command Center answer: a sub-thread of the chat.
export type Handoff = {
  id: string; parent: string | null; agent: string; agentName: string; task: string;
  status: 'done' | 'failed'; reply: string; sources: string[]; tokens: number; durationMs: number;
  // "Provider · model" that answered, and any that failed first and were skipped.
  model?: string; skipped?: string[];
};
export type ModelUsage = { provider: string; model: string; runs: number; input: number; output: number; workspaces?: number };

// Platform console, Model providers (server/providers.ts). Platform admins only.
export type ProviderDefinition = Record<string, unknown> & { format: string; endpoint: 'fixed' | 'tenant'; models: string[] | null; suggestedModel: string; keyRequired: boolean };
export type ModelProvider = { key: string; label: string; active: boolean; version: number; definition: ProviderDefinition; versions: number; workspaces: number };
export type ProviderVersion = { version: number; definition: ProviderDefinition; note: string; createdAt: string; createdBy: string | null };
export type PlatformUsage = {
  workspaces: { tenantId: string; workspace: string; runs: number; input: number; output: number }[];
  models: ModelUsage[]; days: { day: string; runs: number; tokens: number }[];
};

// Quick view: profile pages opened by slug, and drawers for summarized rows opened by id.
export type EnrichmentField = 'email' | 'company' | 'title' | 'location' | 'industry' | 'company_size' | 'linkedin_url' | 'website';
export type EnrichmentSources = {
  canEnrich: boolean; canConfigure: boolean; secretStorage: boolean;
  sources: { provider: string; label: string; kind: 'native' | 'external'; description: string; enabled: boolean;
    mode: 'native' | 'sandbox' | 'live'; hasKey: boolean; keyHint: string | null; updatedAt: string | null }[];
};
export type EnrichmentRun = {
  id: string; provider: string; label: string; mode: 'native' | 'sandbox' | 'live'; status: 'previewed' | 'applied';
  people: number; matched: number; applied: number | null; createdAt: string; expiresAt: string; appliedAt: string | null;
  contacts: { id: string; slug: string; name: string;
    fields: { field: EnrichmentField; current: string | null; proposed: string; confidence: number; decision: string }[] }[];
};
export type ContactProfile = {
  canManage: boolean;
  // The contact's companies, primary first (docs/24-companies.md); `person.company` is the primary one's name.
  companies: { id: string; slug: string; name: string; industry: string | null; companySize: string | null; website: string | null; primary: boolean }[];
  // Every company in the workspace, for people who can edit the contact; empty otherwise.
  companyOptions: { id: string; name: string }[];
  person: { id: string; slug: string; name: string; phone: string; email: string | null; company: string | null; title: string | null; segment: Segment;
    doNotCall: boolean; source: string; owner: string | null; createdAt: string; updatedAt: string;
    location: string | null; linkedinUrl: string | null; enrichedAt: string | null;
    facebookUrl: string | null; instagramUrl: string | null; youtubeUrl: string | null; xUrl: string | null; photo: string | null };
  enrichment: { field: EnrichmentField; from: string | null; to: string; source: string; mode: 'native' | 'sandbox' | 'live'; by: string | null; at: string }[];
  leads: { id: string; slug: string; status: LeadStatus; source: string; campaign: string | null; owner: string | null; createdAt: string; updatedAt: string }[];
  campaigns: { name: string; slug: string; direction: 'inbound' | 'outbound'; campaignStatus: Campaign['status']; status: string; attempts: number; updatedAt: string }[];
  lists: { id: string; name: string }[];
  canNote: boolean;
  activity: ContactActivity[];
  talk: TalkingPoints | null;
};
// Companies (server/companies.ts, docs/24-companies.md).
// Ideal-customer fit (server/icp.ts): a company scored 0 to 100 against a workspace profile or a campaign's profile.
export type FitBand = 'strong' | 'partial' | 'off' | 'unknown';
export type FitFactor = { key: 'industry' | 'size' | 'region' | 'title'; status: 'match' | 'miss' | 'unknown'; value: string | null };
export type Fit = { score: number | null; band: FitBand; factors: FitFactor[] };
export type FitTarget = { key: string; kind: 'workspace' | 'campaign'; label: string; client: string | null };
export type CompanyWeb = { website: string | null; linkedinUrl: string | null; facebookUrl: string | null; instagramUrl: string | null;
  youtubeUrl: string | null; xUrl: string | null };
export type CompanyRow = CompanyWeb & { id: string; slug: string; name: string; industry: string | null; companySize: string | null;
  location: string | null; enrichedAt: string | null; createdAt: string; contacts: number; openLeads: number; fit: Fit | null; photo: string | null };
export type CompanyList = { canManage: boolean; industries: string[]; fitTargets: FitTarget[]; fitFor: string | null; companies: CompanyRow[] };
export type CompanyField = 'name' | 'industry' | 'company_size' | 'website' | 'linkedin_url' | 'location' | 'facebook_url' | 'instagram_url' | 'youtube_url' | 'x_url';
// A workspace's own ideal customer profile (docs/24-companies.md, "Ideal customers").
export type IcpProfile = { id: string; name: string; description: string; industries: string[]; companySizes: string[]; regions: string[];
  jobTitles: string[]; painPoints: string; valueProposition: string; talkTrack: string; disqualifiers: string; updatedAt: string;
  strong: number; partial: number };
export type IcpList = { canManage: boolean; sizes: string[]; profiles: IcpProfile[] };
// How to talk to a contact: from their campaign's profile, else the workspace profile their company fits best.
export type TalkingPoints = { source: 'campaign' | 'workspace'; name: string; slug: string | null; client: string | null; company: string | null;
  role: string | null; fit: Fit | null; painPoints: string; valueProposition: string; talkTrack: string; disqualifiers: string;
  objections: { objection: string; response: string }[] };
// A campaign's matches among the workspace's companies (GET campaigns/:id/matches).
export type CampaignMatches = { client: string | null; hasProfile: boolean;
  companies: (Fit & { id: string; slug: string; name: string; industry: string | null; companySize: string | null; location: string | null;
    people: { id: string; slug: string; name: string; title: string | null; match: boolean }[] })[] };
export type CompanyProfile = {
  canManage: boolean; canCampaign: boolean; industries: string[];
  company: CompanyWeb & { id: string; slug: string; name: string; industry: string | null; companySize: string | null;
    location: string | null; createdBy: string | null; createdAt: string; updatedAt: string; photo: string | null };
  // Every workspace profile and live campaign profile this company was scored against, best first.
  fits: (FitTarget & Fit)[];
  contacts: { id: string; slug: string; name: string; title: string | null; email: string | null; doNotCall: boolean; primary: boolean; leadStatus: LeadStatus | null }[];
  leads: { id: string; slug: string; status: LeadStatus; source: string; name: string; owner: string | null; createdAt: string; updatedAt: string }[];
  campaigns: { name: string; slug: string; direction: 'inbound' | 'outbound'; campaignStatus: Campaign['status']; people: number; reached: number; updatedAt: string }[];
  lists: { id: string; name: string; people: number }[];
  activity: ContactActivity[];
  // People who could be linked, for managers: every contact with their primary company's name.
  people: { id: string; name: string; company: string | null }[];
};
export type ContactField = 'full_name' | 'phone' | 'email' | 'company' | 'title' | 'segment' | 'do_not_call' | EnrichmentField
  | 'facebook_url' | 'instagram_url' | 'youtube_url' | 'x_url';
export type ContactFieldChange = { field: ContactField; from: string | null; to: string | null; source: 'edit' | 'enrichment'; provider: string | null; by: string | null; at: string };
export type ContactActivity = {
  kind: 'note' | 'call' | 'conversation' | 'campaign' | 'lead' | 'created'; id: string; at: string; title: string;
  detail: string | null; by: string | null; status: string | null; body?: string; score?: number | null;
  call?: { direction: 'inbound' | 'outbound'; agentKind: 'human' | 'ai' | null; talkSeconds: number | null }; slug?: string | null;
};
export type LeadProfile = {
  canManage: boolean;
  lead: { id: string; slug: string; status: LeadStatus; source: string; ownerId: string | null; owner: string | null; createdAt: string; updatedAt: string; campaign: string | null; campaignSlug: string | null;
    personSlug: string; name: string; company: string | null; companySlug: string | null; title: string | null; segment: Segment; doNotCall: boolean; phone: string };
  history: { slug: string; status: LeadStatus; source: string; createdAt: string; updatedAt: string }[];
  owners: PersonRef[];
};
export type SlugRef = { name: string; slug: string | null };
export type MemberProfile = {
  member: { id: string; subject: string; name: string; slug: string; role: string; active: boolean; you: boolean };
  reportsTo: SlugRef | null; reports: { name: string; slug: string; role: string; active: boolean }[]; teams: string[];
  campaigns: { name: string; slug: string; direction: 'inbound' | 'outbound'; status: Campaign['status']; manages: boolean }[];
  work: { assigned: number; open: number; pending: number; closed: number; handleSeconds: number | null };
  quality: { evaluations: number; score: number | null };
  aiAgents: { name: string; purpose: string }[];
  person: { name: string | null; email: string | null; phone: string | null; avatarUrl: string | null; title: string | null; department: string | null;
    location: string | null; startDate: string | null; registeredAt: string | null; editedAt: string | null };
  lastActiveAt: string | null;
  // kind call: title is the direction, body the customer, detail the status. conversation: title the subject, body the
  // channel, detail the status. scorecard: title received|given, body the notes, by the other person. change: title the
  // field, body the new value, detail the old one, by who changed it. run: title the run name, body its type, detail its status.
  activity: { kind: 'call' | 'conversation' | 'scorecard' | 'change' | 'run'; id: string; at: string; title: string | null; body: string | null;
    detail: string | null; seconds: number | null; score: number | null; by: string | null }[];
  activityCounts: Record<'call' | 'conversation' | 'scorecard' | 'change' | 'run', number>;
};
export type ConversationDetail = Conversation & { handleSeconds: number | null; assignee: string | null;
  evaluation: (Scores & { score: number; notes: string; reviewer: string | null; createdAt: string }) | null };
export type CallDetail = { serverTime: string; id: string; direction: 'inbound' | 'outbound'; status: string; kind: 'human' | 'ai' | null; customer: string; queue: string;
  campaign: string | null; campaignSlug: string | null; createdAt: string; answeredAt: string | null; endedAt: string | null; bargedAt: string | null;
  waitSeconds: number | null; talkSeconds: number | null; agent: string | null; agentDetail: string | null; bargedBy: string | null };
export type ListDetail = { id: string; name: string; createdBy: string | null; createdAt: string;
  people: { slug: string; name: string; company: string | null; segment: Segment; doNotCall: boolean; leadStatus: LeadStatus | null }[];
  campaigns: { name: string; slug: string; status: Campaign['status'] }[] };
export type AgentDetail = { id: string; name: string; slug: string | null; reportsTo: string | null; teams: string[];
  channels: { channel: string; handled: number; closed: number; handleSeconds: number | null }[];
  scorecards: { id: string; subject: string; score: number; createdAt: string }[] };
export type Grant = { subject: string; name: string; role: string; active: boolean };
export type Catalog = { id: string; displayName: string; plan: string | null; status: string | null; revision: number };

const messages: Record<string,string> = {
  approval_pending: 'Sent for approval.',
  // Approvals (server/approvals.ts, docs/27-approvals.md)
  record_locked: 'This record is locked while a change to it waits for approval.',
  no_approver: 'Nobody can approve this change yet. Ask an admin to check the approval profile.',
  self_approval: 'You asked for this change, so someone else has to approve it.',
  not_approver: 'This step is waiting on other approvers.',
  already_decided: 'You have already decided this step.',
  approval_closed: 'This request has already been decided or cancelled.',
  approval_flow_too_long: 'This change would need more than 30 approval steps. Ask an admin to simplify the profiles.',
  group_in_use: 'A profile uses this group. Take it out of the profile first.',
  flow_in_use: 'Rules use this profile. Point them at another profile first.',
  rule_exists: 'A rule for that record, action and field already exists.',
  group_exists: 'A group with that name already exists.',
  flow_exists: 'A profile with that name already exists.',
  invalid_profile_owner: 'Pick an active member as the owner.',
  invalid_steps: 'Each step needs a name and one approver group or person.',
  // Global dialer (server/dialer.ts)
  insufficient_credit: 'Not enough credit for this call. Ask an admin to add credit.',
  international_not_allowed: 'International calls are not turned on for you.',
  country_not_allowed: 'You are not allowed to call that country.',
  caller_id_not_assigned: 'Pick one of your caller IDs.',
  call_in_progress: 'You are already on a call.',
  invalid_destination: 'That is not a number that can be dialed.',
  dialer_not_enabled: 'The dialer is not turned on for you.',
  dialer_not_in_plan: 'The dialer needs the Call center module in this workspace’s plan.',
  balance_below_zero: 'That adjustment would take the balance below zero.',
  invalid_amount: 'Enter an amount with up to four decimals, other than zero.',
  invalid_rate: 'Rates are per minute, from 0 to 100, with up to four decimals.',
  invalid_prefix: 'A rate needs a calling code or prefix of up to 7 digits.',
  invalid_currency: 'Use a three-letter currency code such as USD.',
  invalid_allowance: 'The monthly allowance is an amount with up to four decimals.',
  invalid_caller_ids: 'Caller IDs must be voice numbers synced in Settings, Integrations, Telephony.',
  // Telephony (server/telephony.ts)
  telephony_provider_not_found: 'That telephony provider is not set up in this workspace.',
  telephony_credentials_unreadable: 'The saved credentials can no longer be read. Enter them again.',
  invalid_campaign: 'Choose one of this workspace’s campaigns.',
  livekit_not_connected: 'Connect LiveKit in Settings → Integrations first.',
  voice_not_configured: 'Voice calls are not set up on this deployment yet (VOICE_AGENT_SECRET is missing).',
  campaign_has_no_ai: 'This campaign uses human agents only, so there is no AI agent to call.',
  too_many_test_calls: 'You already have two test calls open. Hang up one first.',
  too_many_phone_tests: 'You have used today’s ten phone test calls. Try again tomorrow or use the browser test.',
  voice_backend_unsupported: 'That voice backend has no adapter yet. Use LiveKit for now.',
  vapi_webhook_needs_public_origin: 'Vapi needs a public HTTPS callback. Configure VAPI_WEBHOOK_ORIGIN for this server, then try again.',
  vapi_not_connected: 'Connect Vapi first: Settings → Integrations → Telephony, Vapi row (private API key and webhook secret).',
  vapi_auth_failed: 'Vapi refused the private API key. Check it in Settings → Integrations → Telephony.',
  vapi_unreachable: 'Vapi did not answer. Try again in a moment.',
  vapi_failed: 'Vapi could not do that. Check the assistant and number in your Vapi dashboard, then try again.',
  vapi_assistant_not_found: 'That assistant is not in your Vapi account any more. Pick another one.',
  invalid_vapi_assistant: 'Pick an assistant from the list.',
  invalid_vapi_number: 'Pick one of your synced Vapi numbers.',
  vapi_assistant_missing: 'This campaign’s voice agent has no linked Vapi assistant. Link one on its assistant page (Voice).',
  vapi_number_missing: 'No Vapi number to call from. Assign one to this campaign, or pick a default in Telephony → Voice calls.',
  vapi_browser_unavailable: 'Browser calls through Vapi are not available yet. Use “Call my phone” on an outbound campaign to try a Vapi assistant.',
  invalid_voice_backend: 'Choose one of the listed voice backends.',
  invalid_outbound_trunk: 'Enter the SIP outbound trunk ID from LiveKit (for example ST_abc123).',
  invalid_voice_agent: 'Choose one of this workspace’s assistants.',
  voice_agent_wrong_direction: 'That agent does not take calls in this direction. Change its voice direction on its assistant page.',
  voice_agent_in_use: 'A campaign uses this agent in that direction. Pick another agent for the campaign first.',
  gatekeeper_needs_inbound: 'This agent is the Gatekeeper, so it must answer inbound calls. Choose another Gatekeeper first.',
  gatekeeper_exists: 'This workspace already has a Gatekeeper.',
  voice_agent_unavailable: 'No voice agent can take this call. Check the agent’s voice direction and that it is on.',
  outbound_trunk_missing: 'Add a SIP outbound trunk in Assistants → Voice agents first.',
  invalid_agent_name: 'Use letters, numbers, dashes or underscores for the agent name (up to 64).',
  campaign_not_outbound: 'Phone test calls are for outbound campaigns.',
  number_do_not_call: 'That number is marked do-not-call in the CRM.',
  invalid_test_phone: 'Enter the number in international format, for example +1 555 010 2030.',
  phone_not_answered: 'The phone was not answered.',
  voice_dial_failed: 'The call could not be placed. Check the SIP outbound trunk in LiveKit.',
  invalid_turns: 'The conversation could not be sent. Start the simulation again.',
  invalid_page: 'The page could not be read. Reload it and ask again.',
  invalid_channel: 'A campaign is simulated as a call. Open the assistant itself to try it in chat.',
  ai_budget_exhausted: 'Today’s AI token budget is used up. Try again tomorrow or raise the cap.',
  agent_changed: 'Someone saved this agent while you were editing. Reload to see their changes.',
  invalid_voice_name: 'Give the agent a name to introduce itself with.',
  invalid_voice_max_minutes: 'The longest call must be between 1 and 30 minutes.',
  authentication_required: 'Your session expired. Sign in again to continue.',
  invalid_credentials: 'Check your email or demo username, and your password.',
  trial_ended: 'This workspace’s 14-day trial has ended. Its data is kept for 30 days: talk to sales to keep using it.',
  invalid_account_email: 'Enter a valid email address.',
  weak_password: 'Use a password of at least 12 characters.',
  terms_required: 'Agree to the terms to continue.',
  invalid_plan: 'Choose Basic or Pro to start a trial.',
  link_invalid: 'This link has expired or was already used. Ask for a new one.',
  account_exists: 'An account with this email already exists. Sign in, or reset your password.',
  email_unavailable: 'Email is not set up on this server yet, so we cannot send the link.',
  email_failed: 'We could not send the email. Try again in a minute.',
  workspace_not_found: 'This workspace is unavailable to your account.',
  workspace_unavailable: 'This workspace is pending or suspended. Contact your administrator for access.',
  forbidden: 'Your role or plan does not allow this action.',
  too_many_attempts: 'Too many attempts. Wait a few minutes and try again.',
  demo_capacity: 'All demo places are in use right now. Try again in an hour, when the oldest demo ends.',
  stale_revision: 'The subscription changed. Refresh the catalog and try again.',
  final_admin: 'Keep at least one active administrator.',
  seat_limit: 'The workspace has reached its seat limit.',
  slug_taken: 'That workspace slug is already in use.',
  already_evaluated: 'Someone already scored this conversation.',
  not_ready_for_review: 'Only closed, assigned conversations can be scored.',
  invalid_scores: 'Score every criterion from 1 to 5.',
  invalid_state: 'Choose a valid status.',
  call_not_live: 'That call has already ended.',
  call_has_no_audio: 'This is a simulated call, so there is no audio to join.',
  already_barged: 'Another manager has already joined this call.',
  not_barged: 'You are not on this call.',
  call_not_found: 'That call is no longer on the floor.',
  invalid_name: 'Enter a name: up to 80 characters for a campaign, 120 for a contact.',
  invalid_number: 'Enter the phone number callers dial, using digits, spaces, brackets or dashes.',
  invalid_pacing: 'Set between 1 and 20 lines.',
  invalid_prospect_list: 'Choose a prospect list.',
  invalid_phone: 'Enter a phone number of at least 7 digits, using digits, spaces, brackets or dashes.',
  invalid_email: 'Enter a valid email address or leave it empty.',
  invalid_linkedin: 'Enter a LinkedIn profile address, like https://www.linkedin.com/in/name.',
  invalid_website: 'Enter a full website address, like https://example.com.',
  invalid_industry: 'Enter an industry of up to 80 characters.',
  unknown_industry: 'Choose an industry from the list, or add it first.',
  industry_limit: 'This workspace has 200 industries, the most it can have. Choose one from the list.',
  invalid_company: 'Enter a company name of up to 120 characters.',
  company_exists: 'This workspace already has a company with that name.',
  invalid_company_linkedin: 'Enter a LinkedIn company page, like https://www.linkedin.com/company/name.',
  invalid_company_size: 'Choose a company size.',
  invalid_company_facebook: 'Enter a Facebook page, like https://www.facebook.com/name.',
  invalid_company_instagram: 'Enter an Instagram profile, like https://www.instagram.com/name.',
  invalid_company_youtube: 'Enter a YouTube channel, like https://www.youtube.com/@name.',
  invalid_company_x: 'Enter an X profile, like https://x.com/name.',
  invalid_facebook: 'Enter a Facebook profile, like https://www.facebook.com/name.',
  invalid_instagram: 'Enter an Instagram profile, like https://www.instagram.com/name.',
  invalid_youtube: 'Enter a YouTube channel, like https://www.youtube.com/@name.',
  invalid_x: 'Enter an X profile, like https://x.com/name.',
  photo_not_found: 'That photo is no longer there.',
  invalid_icp_name: 'Name the profile in up to 80 characters.',
  invalid_icp: 'Check the profile: up to 20 items in each list, 60 characters each, and the text fields within their limits.',
  invalid_icp_size: 'Choose company sizes from the list.',
  icp_exists: 'This workspace already has a profile with that name.',
  icp_not_found: 'That profile no longer exists.',
  invalid_location: 'Enter a location of up to 120 characters.',
  invalid_company_link: 'Choose whether this is the contact’s primary company.',
  company_not_found: 'That company no longer exists.',
  company_link_not_found: 'That contact is no longer linked to this company.',
  invalid_contact: 'Check the contact details and try again.',
  invalid_note: 'Write a note of up to 2,000 characters.',
  invalid_segment: 'Choose a segment.',
  invalid_people: 'Choose between 1 and 300 people for the list.',
  person_exists: 'A contact with this phone number already exists.',
  person_not_found: 'That contact no longer exists.',
  list_not_found: 'That prospect list no longer exists.',
  lead_open: 'This person already has an open lead.',
  lead_closed: 'Converted and lost leads are final. Create a new lead instead.',
  lead_not_found: 'That lead no longer exists.',
  invalid_queue: 'Choose a queue.',
  invalid_ai_agent: 'Choose an active AI agent.',
  invalid_transition: 'This campaign cannot move to that status.',
  no_contacts: 'This campaign has no contacts left to dial.',
  queue_in_use: 'Another live inbound campaign already uses this queue. Pause it first.',
  campaign_not_found: 'That campaign no longer exists.',
  campaign_running: 'Pause or complete the campaign before archiving it.',
  not_found: 'Nothing exists at this address. It may have been typed wrong.',
  invalid_owner: 'Choose an active admin, manager or supervisor as the owner.',
  reinvite_required: 'Members without access come back through a new invitation.',
  invalid_membership: 'Choose a role.',
  member_not_found: 'That member is not in this workspace.',
  invalid_message: 'Write a message of up to 2,000 characters.',
  member_inactive: 'This person no longer has access to the workspace, so they cannot get messages.',
  agent_not_found: 'That agent is no longer active in this workspace.',
  conversation_not_found: 'That conversation is not available to you.',
  not_campaign_manager: 'Only this campaign’s manager or an admin can change it.',
  invalid_manager: 'Choose an active manager or admin.',
  invalid_agents: 'Choose active agents from this workspace.',
  invalid_teams: 'Choose teams from this workspace.',
  inbound_has_no_contacts: 'Inbound campaigns receive calls, so they have no contact list.',
  database_not_configured: 'This deployment has no database yet. Add a Postgres database to the project and redeploy.',
  database_unreachable: 'The dashboard cannot reach its database. Check the database host, then retry.',
  database_login_failed: 'The database rejected the dashboard login. Redeploy so the build can update it.',
  database_database_not_found: 'The configured database does not exist.',
  database_not_migrated_or_not_runtime_login: 'The database has not been set up yet. Redeploy so the build can apply the migrations.',
  database_unavailable: 'The dashboard cannot use its database right now. Retry in a moment.',
  setup_changed: 'Someone saved this campaign’s setup after you opened it. Copy your changes, reload the page and apply them again.',
  invalid_objections: 'Each objection needs what the caller says and the answer, up to 12.',
  invalid_script: 'The call script can be up to 8,000 characters.',
  team_exists: 'A team with that name already exists.',
  // Attendance, DTR and pay periods (server/attendance.ts, docs/28)
  already_clocked_in: 'You are already clocked in.',
  not_clocked_in: 'You are not clocked in.',
  already_on_break: 'You are already on a break.',
  not_on_break: 'You are not on a break.',
  shift_overlaps: 'That overlaps another block on this person’s schedule, counting overnight shifts.',
  invalid_shift: 'Pick a start and an end that differ. An end before the start runs past midnight.',
  invalid_break: 'A break is from 0 to 180 minutes.',
  invalid_weekdays: 'Pick at least one weekday.',
  invalid_template: 'Pick a shift template.',
  template_exists: 'A template with that name already exists. Pick another name.',
  invalid_date: 'Pick a valid date. Schedules can start from a month back up to a year ahead.',
  template_in_use: 'People work this template now or from a later date. Assign them another template first.',
  template_inactive: 'That template is inactive. Make it active first, or pick another.',
  invalid_template_policy: 'Check the template: department code, variant, hours, break and policy.',
  invalid_department: 'Use a department code of 2 to 5 letters or digits, such as HR or OPS.',
  invalid_variant: 'Use a variant from 0 to 99.',
  invalid_late_after: 'Late after must be 0 to 120 minutes.',
  invalid_absent_after: 'Absent after must be 15 minutes to 24 hours, and not shorter than Late after.',
  invalid_assignees: 'Pick at least one active person.',
  invalid_override: 'Pick another template, custom hours or a rest day.',
  // The organisation chart (server/org.ts).
  org_cycle: 'A unit can’t sit under its own branch. Pick a parent outside it.',
  org_level_order: 'A unit sits on a deeper level than the unit it reports to, or on the same level when that level nests.',
  org_level_in_use: 'Units sit on that level, or the change would put a unit above the one it reports to. Move them first.',
  org_head_loop: 'That would make two heads report to each other. Pick another head, or place one of them elsewhere.',
  org_too_deep: 'The chart can be at most 50 units deep.',
  org_unit_exists: 'Another unit already uses that code. Pick another code.',
  org_in_use: 'Something still points at this. Move it first.',
  invalid_org_change: 'Check the unit: name, code and expected people.',
  org_confirmed: 'The organisation is confirmed, so its layout is fixed. You can still rename and add levels and move people.',
  invalid_layout: 'Pick one of the layouts.',
  invalid_level_name: 'Give the level a name of up to 40 characters.',
  invalid_level: 'Check the level.',
  too_many_levels: 'A chart can have up to 10 levels.',
  level_not_found: 'That level is gone. Reload the page.',
  invalid_unit_name: 'Give the unit a name of up to 60 characters.',
  invalid_unit_code: 'Use a code of 1 to 5 letters or digits, such as OPS.',
  invalid_about: 'Keep the description under 600 characters.',
  invalid_expected_people: 'Expected people is a whole number from 0.',
  invalid_unit: 'Check the unit.',
  invalid_parent: 'Pick the unit this one reports to.',
  invalid_head: 'Pick an active member as the head, or leave the post vacant.',
  invalid_start_date: 'Pick a valid start date.',
  unit_not_found: 'That unit is gone. It may have been removed.',
  unit_required: 'The top unit and General always stay.',
  unit_has_units: 'Units still report to this one. Move or remove them first.',
  unit_has_people: 'People sit in this unit now or from a later date. Move them first.',
  assignment_not_found: 'That assignment no longer exists.',
  assignment_started: 'That assignment has started. Assign another template from a later date instead.',
  override_not_found: 'That day override no longer exists.',
  team_not_found: 'That team no longer exists.',
  template_not_found: 'That shift template no longer exists.',
  period_locked: 'That day is in a locked pay period. Reopen the period first.',
  period_not_ended: 'A pay period can be locked only after its last day.',
  lock_in_order: 'Lock pay periods in order: the earliest open period goes first.',
  reopen_in_order: 'Only the most recently locked pay period can be reopened.',
  pending_requests: 'Corrections or leave in this period still wait for a decision.',
  entries_open: 'Someone is still clocked in inside this period.',
  reason_required: 'Say why the record should change.',
  own_request: 'Someone else has to decide your own requests.',
  too_many_pending: 'You have 20 requests waiting. Wait for a decision first.',
  entry_open: 'That entry is still running. Clock out first.',
  entry_overlaps: 'That time overlaps another entry on the record.',
  entry_gone: 'That entry has changed since the request. Ask for a new correction.',
  still_on_clock: 'They are still on the clock that day. Decide once they clock out.',
  no_overtime: 'There is no overtime on that day.',
  request_decided: 'Someone has already decided this request.',
  leave_overlaps: 'You already have leave requested for some of those days.',
  allowance_exceeded: 'That is more days than are left of this year’s allowance.',
  invalid_span: 'The end must come after the start, within 24 hours, near the work date.',
  invalid_timezone: 'Pick a time zone from the list, for example Asia/Manila.',
  invalid_night_window: 'The night window needs a start and an end that differ.',
  invalid_premium: 'Premiums are fractions: 0.10 is 10%.',
  invalid_pay_rate: 'An hourly rate is a number from 0 up.',
  invalid_grace: 'A grace period is from 0 to 60 minutes.',
  invalid_ot_minimum: 'The overtime minimum is from 0 to 240 minutes.',
  invalid_allowances: 'Leave allowances are whole days from 0 to 60.',
  assistant_unavailable: 'The assistant is not set up on this deployment yet.',
  assistant_misconfigured: 'The assistant’s provider rejected its API key. An administrator can check it in Settings, Integrations.',
  assistant_model_unavailable: 'The provider doesn’t offer that model. Pick another one, or an administrator can check the model name in Settings, Integrations (Find models lists the exact names).',
  assistant_rate_limited: 'That’s a lot of questions in a minute. Wait a moment and ask again.',
  assistant_busy: 'The assistant is busy right now. Try again in a moment.',
  invalid_model_choice: 'Choose a model from the list.',
  avatar_too_large: 'That picture is too large. Try a smaller image.',
  avatar_type_not_allowed: 'Use a PNG, JPEG or WebP picture.',
  avatar_empty: 'That picture is empty.',
  invalid_nickname: 'A nickname starts with a letter and has up to 30 letters, spaces, apostrophes, dots or hyphens.',
  nickname_taken: 'Another agent in this workspace already has that nickname.',
  voice_agent_required: 'Pick the assistant that takes this campaign’s calls first (Setup, AI agent).',
  invalid_knowledge: 'One of the knowledge fields is too long.',
  invalid_faqs: 'Each FAQ needs a question and an answer, up to 30.',
  document_too_large: 'That file is over 4 MB.',
  document_empty: 'That file is empty.',
  document_type_not_allowed: 'Upload a PDF, TXT, MD or CSV file.',
  document_unreadable: 'That PDF could not be read.',
  document_has_no_text: 'That PDF has no selectable text (a scan?). Upload a text version.',
  document_already_added: 'That file is already added.',
  too_many_documents: 'A campaign can have up to 10 documents. Remove one first.',
  document_not_found: 'That document is gone. Reload the page.',
  model_not_available: 'That model is no longer connected to this workspace. Pick another one.',
  dictation_unavailable: 'Dictation needs an OpenAI connection in Settings, Integrations.',
  dictation_misconfigured: 'The OpenAI connection could not transcribe. A workspace admin can check it in Settings, Integrations.',
  dictation_busy: 'Dictation is busy right now. Try again in a moment.',
  dictation_failed: 'The recording could not be transcribed. Try again.',
  dictation_rate_limited: 'Too many recordings in a minute. Wait a moment and try again.',
  audio_too_large: 'That recording is too long. Keep it under two minutes.',
  audio_empty: 'Nothing was recorded. Try again.',
  audio_type_not_allowed: 'This browser records in a format that cannot be transcribed.',
  assistant_failed: 'The assistant could not answer just now. Try again.',
  file_too_large: 'That file is over 4 MB. Attach a smaller file or a screenshot of the part that matters.',
  file_empty: 'That file is empty.',
  file_type_not_allowed: 'That kind of file can’t be attached. Use an image (PNG, JPEG, WebP, GIF), a PDF, or a text, CSV, Markdown or JSON file.',
  file_quota_reached: 'Your attachments are using all of your 40 MB of space. Delete older chats with attachments, or wait for them to expire after 30 days.',
  workspace_file_quota_reached: 'This workspace has used all of its attachment space. Older attachments expire after 30 days.',
  upload_rate_limited: 'That’s a lot of uploads in a minute. Wait a moment and try again.',
  file_not_found: 'An attached file is no longer available. Remove it and attach it again.',
  chat_not_found: 'That chat is no longer saved. It may have been deleted.',
  invalid_messages: 'That message is too long. Shorten it or start a new chat.',
  invitation_not_found: 'This invitation has expired, was used already, or belongs to another account.',
  secret_storage_unavailable: 'This server cannot store API keys yet. Set INTEGRATIONS_SECRET in its environment and redeploy.',
  api_key_required: 'Enter the API key for this provider.',
  invalid_api_key: 'Paste the API key exactly as the provider shows it, without spaces.',
  invalid_model: 'Enter the model name as the provider spells it.',
  invalid_endpoint: 'Enter the server address, for example https://ollama.example.com.',
  invalid_use_as: 'Choose how assistants use this provider.',
  endpoint_https_required: 'The server address must start with https://.',
  endpoint_unresolvable: 'That server address could not be found.',
  endpoint_not_public: 'The server address must be reachable on the public internet, not a private or local network.',
  integration_not_found: 'That provider is not set up for this workspace.',
  integration_not_configured: 'Set up this provider before using it for the assistant.',
  integration_key_unreadable: 'The saved key can no longer be read on this server. Enter it again.',
  assistant_key_unreadable: 'The assistant’s saved API key can no longer be read. An administrator needs to enter it again.',
  invalid_provider: 'Choose a provider.',
  invalid_models: 'Each model can be listed once, up to four, and must be one the provider offers.',
  provider_not_configured: 'Set up that provider in Settings, Integrations first.',
  invalid_provider_key: 'Use lowercase letters, digits and hyphens for the key.',
  invalid_label: 'Enter a label of up to 60 characters.',
  provider_changed: 'Someone else changed this provider. Reload to see their version.',
  provider_not_found: 'That provider is not in the registry.',
  version_not_found: 'That version does not exist.',
  invalid_source: 'Choose a data provider.',
  invalid_enrichment_people: 'Choose between 1 and 100 contacts to enrich.',
  source_disabled: 'That data provider is turned off for this workspace.',
  source_not_found: 'That data provider is not available.',
  source_not_configurable: 'Data Hub is built in and needs no setup.',
  source_key_required: 'Add the provider’s API key before switching to live mode.',
  source_key_rejected: 'The provider rejected this workspace’s API key. An admin needs to update it in Settings.',
  source_key_unreadable: 'The stored API key can no longer be read. An admin needs to enter it again in Settings.',
  source_rate_limited: 'The provider is limiting requests right now. Try again in a minute.',
  source_unavailable: 'The provider did not respond. Try again shortly, or use Data Hub.',
  invalid_selection: 'Choose fields from this preview.',
  run_not_found: 'That preview is no longer available. Look the contacts up again.',
  run_applied: 'These results were already applied.',
  preview_expired: 'This preview is more than 30 minutes old. Look the contacts up again.'
};
export class ApiError extends Error {
  constructor(status: number, code: string) {
    const field = /^invalid_definition_(.+)$/.exec(code)?.[1];
    super(messages[code] ?? (field ? `The definition's "${field}" field is not valid.` : `The action could not be completed (${code || `HTTP ${status}`}).`));
    this.status = status;
    this.code = code;
  }
  readonly status: number;
  readonly code: string;
}

// A save an approval rule held (202, server/approvals.ts): it was sent for approval, not applied. api() throws it so
// every caller treats the value as not saved, exactly like a failed save; toast.error stays quiet for it because
// api() has already said what happened (web/approvals.ts).
export type HeldApproval = { id: string; entity: string; action: 'create' | 'update' | 'delete'; steps: number; fields: string[] };
export class HeldError extends ApiError {
  readonly approval: HeldApproval;
  constructor(approval: HeldApproval) {
    super(202, 'approval_pending');
    this.approval = approval;
  }
}
export const heldListeners = new Set<(held: HeldError) => void>();

export async function api<T>(path: string, method = 'GET', body = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method, signal,
    ...(method === 'GET' ? {} : {
      headers: { 'Content-Type': 'application/json', 'X-Dashboard-Action': '1' },
      body: JSON.stringify(body)
    })
  });
  if (!response.ok) {
    const { code } = await response.json().catch(() => ({ code: '' }));
    throw new ApiError(response.status, code);
  }
  if (response.status === 202) {
    const { approval } = await response.json();
    const held = new HeldError(approval);
    for (const listener of heldListeners) listener(held);
    throw held;
  }
  return response.json() as Promise<T>;
}

export type TextStreamEvent = { type: 'text'; text: string } | { type: 'discard' };
type StreamEvent = TextStreamEvent | { type: 'done'; result: unknown } | { type: 'error'; code?: string; status?: number };

export async function streamApi<T>(path: string, body: Record<string, unknown>, signal: AbortSignal,
  onEvent: (event: TextStreamEvent) => void | Promise<void>): Promise<T> {
  const response = await fetch(path, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson', 'X-Dashboard-Action': '1' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const { code } = await response.json().catch(() => ({ code: '' }));
    throw new ApiError(response.status, code);
  }
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new ApiError(502, 'assistant_failed');
  let buffer = '';
  let result: T | undefined;
  let completed = false;
  const consume = async (line: string) => {
    if (!line.trim()) return;
    let event: StreamEvent;
    try { event = JSON.parse(line) as StreamEvent; } catch { throw new ApiError(502, 'assistant_failed'); }
    if (event.type === 'text' && typeof event.text === 'string') await onEvent(event);
    else if (event.type === 'discard') await onEvent(event);
    else if (event.type === 'done') { result = event.result as T; completed = true; }
    else if (event.type === 'error') throw new ApiError(event.status ?? 500, event.code ?? 'assistant_failed');
    else throw new ApiError(502, 'assistant_failed');
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    let end = buffer.indexOf('\n');
    while (end >= 0) {
      await consume(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf('\n');
    }
  }
  await consume(buffer);
  if (!completed || result === undefined) throw new ApiError(502, 'assistant_failed');
  return result;
}

// One run in the unified AI and platform log (server/traces.ts), as System Logs and an agent's Logs tab show it.
export type LogRun = {
  id: string; traceId: string; parentId: string | null; type: 'chain' | 'agent' | 'llm' | 'tool' | 'voice' | 'event'; name: string;
  status: 'running' | 'success' | 'error'; error: string | null; startedAt: string; endedAt: string | null; source: string;
  agentId: string | null; actorId: string | null; provider: string | null; model: string | null;
  inputTokens: number | null; outputTokens: number | null; input: string | null; output: string | null; tags: string[];
  metadata: Record<string, unknown>; steps?: number; tokens?: number;
  agent?: { name: string; slug: string } | null; by?: { name: string; slug: string } | null;
};

// Avatar uploads: the picture is cropped to a centred square and scaled to 256×256 in the browser, as WebP (or PNG
// where the browser cannot encode WebP), then sent as the raw body. The server checks type and size again.
export const uploadAgentAvatar = async (tenant: string, agent: string, file: File) =>
  (await uploadPicture(`/api/tenants/${tenant}/ai-agents/${agent}/avatar`, file)).avatar ?? null;
// Company and contact photos (server/record-photos.ts), the same way.
export const uploadRecordPhoto = async (tenant: string, kind: 'companies' | 'contacts', id: string, file: File) =>
  (await uploadPicture(`/api/tenants/${tenant}/${kind}/${id}/photo`, file)).photo ?? null;
async function uploadPicture(url: string, file: File): Promise<{ avatar?: string | null; photo?: string | null }> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') throw new ApiError(415, 'avatar_type_not_allowed');
  const bitmap = await createImageBitmap(file).catch(() => { throw new ApiError(415, 'avatar_type_not_allowed'); });
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  bitmap.close();
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86));
  let blob = await encode('image/webp');
  if (!blob || blob.type !== 'image/webp') blob = await encode('image/png');
  if (!blob) throw new ApiError(415, 'avatar_type_not_allowed');
  const response = await fetch(url, { method: 'POST', body: blob,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Dashboard-Action': '1' } });
  const body = await response.json().catch(() => ({})) as { avatar?: string | null; photo?: string | null; code?: string };
  if (!response.ok) throw new ApiError(response.status, body.code ?? '');
  return body;
}
