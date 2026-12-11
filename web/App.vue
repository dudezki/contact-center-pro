<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import SignIn from './SignIn.vue';
import Home from './Home.vue';
import Signup from './Signup.vue';
import AccountFlow from './AccountFlow.vue';
import Icon from './Icon.vue';
import UiSelect, { type SelectOption } from './UiSelect.vue';
import CommandCenter from './CommandCenter.vue';
import AssistantDock from './AssistantDock.vue';
import ThemeToggle from './ThemeToggle.vue';
import UserMenu, { type TimeStatus } from './UserMenu.vue';
import WorkspaceSwitcher from './WorkspaceSwitcher.vue';
import Toasts from './Toasts.vue';
import ConfirmDialog from './ConfirmDialog.vue';
import { clearToasts, toast } from './toasts';
import { confirmAction, confirmDiscard } from './confirm';
import { assistant, openAssistant, resetAssistant } from './assistant';
import BargePanel from './BargePanel.vue';
import QuickDetails, { type QuickTarget } from './QuickDetails.vue';
import QualityReview from './QualityReview.vue';
import CallRecords from './CallRecords.vue';
import { base64, type Clip } from './clips';
import QuickEdit, { type EditTarget } from './QuickEdit.vue';
import QuickView from './QuickView.vue';
import ContactPage from './ContactPage.vue';
import CompanyPage from './CompanyPage.vue';
import Companies from './Companies.vue';
import EnrichPanel from './EnrichPanel.vue';
import LeadPage from './LeadPage.vue';
import MemberPage from './MemberPage.vue';
import Hr from './Hr.vue';
import Attendance from './Attendance.vue';
import Payroll from './Payroll.vue';
import CampaignSetup from './CampaignSetup.vue';
import Integrations from './Integrations.vue';
import SystemLogs from './SystemLogs.vue';
import ApprovalsInbox from './ApprovalsInbox.vue';
import ApprovalSettings from './ApprovalSettings.vue';
import ApprovalProfile from './ApprovalProfile.vue';
import ScheduleTemplates from './ScheduleTemplates.vue';
import MyTimeChip from './MyTimeChip.vue';
import ScheduleTemplateProfile from './ScheduleTemplateProfile.vue';
import ApprovalRequest from './ApprovalRequest.vue';
import { approvalState, followApprovals, refreshApprovals } from './approvals';
import BrandLogo from './BrandLogo.vue';
import brandMark from '../assets/images/web/favicon-180.png';
import { vOverlayScroll } from './overlay-scroll';
import RailFlyout, { type FlyoutItem } from './RailFlyout.vue';
import NewCampaignMenu from './NewCampaignMenu.vue';
import UiSwitch from './UiSwitch.vue';
import TablePager from './TablePager.vue';
import CommandSearch, { type SearchPage } from './CommandSearch.vue';
import { initials as personInitials, tone as personTone } from './chat';
import { campaignChannels, type CampaignChannel } from './campaign-channels';
import CampaignHead from './CampaignHead.vue';
import AgentSimulator from './AgentSimulator.vue';
import StaffAvatars from './StaffAvatars.vue';
import AgentAvatar from './AgentAvatar.vue';
import LiveIndicator from './LiveIndicator.vue';
import RowMenu, { type RowAction } from './RowMenu.vue';
import { filterCounts, isLive as campaignIsLive, listFilters, liveChip, liveSummary, toggleAction, visibleRows, type ListFilter } from './campaign-live';
import CampaignTeam from './CampaignTeam.vue';
import { integrationTabs, isIntegrationTab, type IntegrationTab } from './integrationTabs';
import AiLayer from './AiLayer.vue';
import AgentPage from './AgentPage.vue';
import ModelProviders from './ModelProviders.vue';
import PlatformUsage from './PlatformUsage.vue';
import NotificationBell from './NotificationBell.vue';
import Dialer from './Dialer.vue';
import DialerAdmin from './DialerAdmin.vue';
import Finance from './Finance.vue';
import { channel, connect, disconnect, isLive, listen, live, onResume, projectFloor, reauthorize, shareFloor, startPulse, stopPulse } from './realtime';
import { follow, unfollow } from './notifications';
import Messages from './Messages.vue';
import Analytics from './Analytics.vue';
import { dms, followDms, openChat, unfollowDms } from './dms';
import ChatList from './ChatList.vue';
import ChatWindows from './ChatWindows.vue';
import { api, ApiError, speakingAgent, type AgentPerformance, type CallFloor, type Campaign, type CampaignBoard, type CampaignDetail, type Lead, type LeadStatus, type Person, type Prospect, type ProspectList, type Segment, type Catalog, type Context, type Conversation, type Evaluation, type Grant, type Identity, type Member, type Report, type Reviewable, type Scores, type Workspace } from './api';

const person = ref<Identity>();
const workspaces = ref<Workspace[]>([]);
const current = ref<Context>();
const section = ref('');
const workspaceId = ref('');
const view = ref<'loading'|'home'|'signup'|'account'|'login'|'select'|'workspace'|'platform'|'error'>('loading');
const signupPlan = ref('basic');
// Email links and password recovery (web/AccountFlow.vue), public like the sign-up page.
const accountPages = { '/verify': 'verify', '/forgot-password': 'forgot', '/reset-password': 'reset' } as const;
const accountMode = ref<(typeof accountPages)[keyof typeof accountPages]>('verify');
// Set when the open workspace refused because its self-serve trial ended (server/policy.ts).
const trialEnded = ref(false);
const error = ref('');
const busy = ref(false);
const workspaceName = ref('');
const records = ref<Conversation[]>([]);
const reports = ref<Report[]>([]);
const members = ref<Member[]>([]);
const catalog = ref<Catalog[]>([]);
const grants = ref<Grant[]>([]);
// Platform staff get their own pages under /platform, each shown only to the grant that uses it. The server
// still checks every grant on every request; hiding a link is only a convenience.
type PlatformPage = 'command' | 'workspaces' | 'subscriptions' | 'grants' | 'models' | 'usage';
const platformPage = ref<PlatformPage>('command');
const platformGrantFor: Record<Exclude<PlatformPage, 'command'>, string> = { workspaces: 'provisioner', subscriptions: 'subscription_admin', grants: 'platform_admin', models: 'platform_admin', usage: 'platform_admin' };
const platformPages = computed<PlatformPage[]>(() => person.value?.platform.length
  ? ['command', ...(['workspaces', 'subscriptions', 'grants', 'models', 'usage'] as const).filter((page) => person.value!.platform.includes(platformGrantFor[page]))] : []);
const platformPageLabels: Record<PlatformPage, string> = { command: 'Command Center', workspaces: 'Workspaces', subscriptions: 'Subscriptions', grants: 'Platform grants', models: 'Model providers', usage: 'AI usage' };
const platformIcons: Record<PlatformPage, string> = { command: 'command', workspaces: 'tenants', subscriptions: 'plan', grants: 'members', models: 'ai', usage: 'analytics' };
const platformUrl = (page: PlatformPage) => page === 'command' ? '/platform' : '/platform/' + page;
// Sign-in lands on the Command Center of the workspace this person used last on this browser, otherwise their
// first available workspace. Only the opaque workspace id is stored, keyed by the account.
const platformPageNotes: Record<PlatformPage, string> = {
  command: 'Platform figures for your grants. Platform actions never grant access to a workspace\'s data.',
  workspaces: 'Create a workspace and invite its first administrator.',
  subscriptions: 'Assign plans and suspend or restore workspaces.',
  grants: 'Grant and revoke platform roles.',
  models: 'The language model platforms workspaces can use, as versioned JSON definitions. A change applies to every workspace on its next request.',
  usage: 'Language model tokens across every workspace for the last 30 days. Counts only; no questions or answers.'
};
const subscriptionKpis = computed(() => [
  { label: 'Workspaces', value: catalog.value.length, note: 'on the platform' },
  { label: 'Active', value: catalog.value.filter((item) => item.status === 'active').length, note: 'subscriptions' },
  { label: 'Suspended', value: catalog.value.filter((item) => item.status === 'suspended').length, note: 'no workspace access' },
  { label: 'Enterprise', value: catalog.value.filter((item) => item.plan === 'enterprise').length, note: 'on the top plan' }
]);
const grantKpis = computed(() => [
  { label: 'Active grants', value: grants.value.filter((item) => item.active).length, note: 'in effect' },
  { label: 'Inactive', value: grants.value.filter((item) => !item.active).length, note: 'revoked grants' },
  { label: 'Staff', value: new Set(grants.value.filter((item) => item.active).map((item) => item.subject)).size, note: 'people with a grant' },
  { label: 'Admins', value: grants.value.filter((item) => item.active && item.role === 'platform_admin').length, note: 'platform administrators' }
]);
const needsAttention = computed(() => catalog.value.filter((item) => item.status !== 'active'));
const lastWorkspaceKey = (id: string) => 'cc:last-workspace:' + id;
function readLastWorkspace(id: string) { try { return localStorage.getItem(lastWorkspaceKey(id)) ?? ''; } catch { return ''; } }
function rememberWorkspace(id: string, tenant: string) { try { localStorage.setItem(lastWorkspaceKey(id), tenant); } catch { /* storage unavailable */ } }
const floor = ref<CallFloor>();
const evaluations = ref<Evaluation[]>([]);
const reviewables = ref<Reviewable[]>([]);
const team = ref<AgentPerformance[]>([]);
const board = ref<CampaignBoard>();
const creating = ref(false);
const blankCampaign = () => ({ name: '', direction: 'inbound' as 'inbound' | 'outbound', queueId: '', agentMode: 'blended' as Campaign['agentMode'], number: '', aiAgentId: '', pacing: 3, prospectListId: '' });
const campaignForm = ref(blankCampaign());
// CRM
const people = ref<Person[]>([]);
const prospectLists = ref<ProspectList[]>([]);
const prospects = ref<Prospect[]>([]);
const leadRows = ref<Lead[]>([]);
const crmCanManage = ref(false);
const crmSearch = ref('');
const segmentFilter = ref<'all' | Segment>('all');
// Contacts list filters (inline, under the segment tabs) and its page; all client-side over the loaded people.
const contactOwner = ref('');
const contactLead = ref('');
const contactCalling = ref('');
const contactPage = ref(1);
const contactPageSize = 25;
const leadFilter = ref<'open' | LeadStatus>('open');
const blankContact = () => ({ name: '', phone: '', email: '', company: '', title: '', segment: 'consumer' as Segment });
const contactForm = ref(blankContact());
const listForm = ref({ name: '', picked: [] as string[] });
const scoring = ref<Reviewable>();
const now = ref(Date.now());
let clockOffset = 0;
const grantForm = ref({ user: '', role: 'provisioner', active: true });
const dirty = ref(false);
let lastRoute = location.pathname + location.search;
let accessTimer: number | undefined;
let checkingAccess = false;
let signingOut = false;
const main = ref<HTMLElement>();
const pending = ref<AbortController>();
const loadingSection = ref(false);
// Analytics names the scope it is showing ("Your teams and campaigns", …) for the page subtitle.
const analyticsScope = ref('');
const signIn = ref({ user: '', password: '' });
const invitation = ref('');
const memberForm = ref({ invitee: '', role: 'agent' });
const provisionForm = ref({ name: '', slug: '' });
const exportRequests = new Map<string, string>();
let provisioningRequest: { payload: string; key: string } | undefined;
const bootstrapForm = ref({ tenant: '', invitee: '' });
const invitationToken = ref('');
const bootstrapId = ref('');
// The CRM module opens four pages; every other module is one page.
// The Call dashboard module also opens Call records (the CDR).
// The overview module opens no page of its own any more: it is the base workspace permission behind the Command
// Center, whose live figures (and Analytics) replaced the old Overview page. /overview redirects (retiredPage below).
const moduleSections: Record<string, string[]> = { overview: [], crm: ['contacts', 'companies', 'prospecting', 'leads'], calls: ['calls', 'call-records'] };
const sectionOrder = ['command', 'agents', 'messages', 'time-clock', 'conversations', 'analytics', 'exports', 'contacts', 'companies', 'prospecting', 'leads', 'campaigns', 'calls', 'call-records', 'quality', 'performance', 'points', 'quotes', 'rules', 'directory', 'teams', 'schedule', 'schedule-templates', 'attendance', 'pay-periods', 'hr-rules', 'members', 'approvals', 'general', 'integrations', 'approval-rules', 'approval-profiles', 'system-logs'];
// The Command Center is every workspace's landing page; it needs only the overview permission.
// Whole days left in a self-serve trial, counting today; null for a workspace that is not on a trial.
const trialDays = computed(() => current.value?.trialEndsAt
  ? Math.max(1, Math.ceil((Date.parse(current.value.trialEndsAt) - Date.now()) / 86_400_000)) : null);
const sections = computed(() => [
  // Assistants are on every plan: everyone sees the agents they may use, and admins set them up.
  ...(current.value?.modules.includes('overview') ? ['command', 'agents'] : []),
  // Every member can message the people in their workspace.
  ...(current.value ? ['messages'] : []),
  ...(current.value?.modules ?? []).flatMap((module) => moduleSections[module] ?? [module]),
  // Finance users and admins: agents' qualifying points, incentive quotes and the point rules (web/Finance.vue).
  ...(current.value?.permissions.includes('finance') ? ['points', 'quotes', 'rules'] : []),
  ...(current.value?.permissions.includes('members') ? ['members'] : []),
  // HR basics (web/Hr.vue): the directory, team signing and the weekly schedule.
  ...(current.value?.permissions.includes('hr') ? [...hrSections, 'schedule-templates'] : []),
  // Attendance (web/Attendance.vue, web/Payroll.vue, docs/28): everyone's own clock, the floor for leads and HR,
  // pay periods for payroll, and the labor rules for HR.
  ...(current.value?.permissions.includes('timeclock') ? ['time-clock'] : []),
  ...(current.value?.permissions.includes('attendance') ? ['attendance'] : []),
  ...(current.value?.permissions.includes('payroll') ? ['pay-periods'] : []),
  ...(current.value?.permissions.includes('hr') ? ['hr-rules'] : []),
  // Tenant admins configure their own workspace under Settings.
  ...(current.value?.permissions.includes('settings') ? ['general', 'integrations', 'system-logs'] : []),
  // Approvals (web/ApprovalsInbox.vue): everyone's inbox; admins set rules and approval profiles up under Settings.
  ...(current.value?.permissions.includes('approvals') ? ['approvals'] : []),
  ...(current.value?.permissions.includes('approvals_manage') ? ['approval-rules', 'approval-profiles'] : [])
].sort((a, b) => sectionOrder.indexOf(a) - sectionOrder.indexOf(b)));
const hrSections = ['directory', 'teams', 'schedule'];
const attendanceSections = ['time-clock', 'attendance'];
const payrollSections = ['pay-periods', 'hr-rules'];
// Records with a full profile open their own page at /workspaces/:workspace/:section/:slug, for example
// /contacts/ana-cruz. Campaigns render here; contacts, leads and members have their own page components.
const itemId = ref('');
// Settings, Integrations has one tab per category at /integrations/:tab; the bare address opens the first.
const integrationTab = ref<IntegrationTab>('assistant');
const integrationSubtitle = computed(() => integrationTabs.find((tab) => tab.key === integrationTab.value)?.subtitle);
// Campaigns has two lists, /campaigns/inbound and /campaigns/outbound; a campaign opens at /campaigns/:slug, and the
// server never gives a campaign one of those two words as its slug (migration 036). The bare /campaigns opens the
// list this browser showed last, or Outbound.
type CampaignDirection = 'inbound' | 'outbound';
const campaignView = ref<CampaignDirection | ''>('');
const campaignListKey = 'cc:campaign-list';
const isDirection = (value: unknown): value is CampaignDirection => value === 'inbound' || value === 'outbound';
function lastCampaignList(): CampaignDirection {
  try { const saved = localStorage.getItem(campaignListKey); return isDirection(saved) ? saved : 'outbound'; } catch { return 'outbound'; }
}
const campaignListUrl = (direction: CampaignDirection) => '/workspaces/' + workspaceId.value + '/campaigns/' + direction;
// The third path segment is a record slug on detail pages, or the tab on Integrations; anything else is not a page.
function readPage(match: RegExpExecArray | null) {
  let part = match?.[3]?.toLowerCase();
  campaignView.value = '';
  if (section.value === 'campaigns' && !part) {
    const remembered = lastCampaignList();
    part = remembered;
    lastRoute = campaignListUrl(remembered);
    history.replaceState(history.state, '', lastRoute);
  }
  if (section.value === 'campaigns' && isDirection(part)) {
    campaignView.value = part;
    try { localStorage.setItem(campaignListKey, part); } catch { /* remembered for this page view only */ }
    part = undefined;
  }
  itemId.value = detailSections.includes(section.value) ? part ?? '' : '';
  if (section.value === 'integrations') integrationTab.value = isIntegrationTab(part) ? part : 'assistant';
  return !part || !!itemId.value || (section.value === 'integrations' && isIntegrationTab(part));
}
const detailSections = ['directory', 'pay-periods', 'schedule-templates', 'campaigns', 'contacts', 'companies', 'leads', 'members', 'messages', 'agents', 'quotes', 'approvals', 'approval-profiles', 'approval-rules'];
const profile = computed(() => !!itemId.value && ['contacts', 'companies', 'leads', 'members', 'agents', 'approval-profiles', 'approvals'].includes(section.value));
const crumb = ref('');
const settingsDrawer = ref(false);
const detail = ref<CampaignDetail>();
const campaignTab = ref<'overview' | 'setup' | 'contacts' | 'team'>('overview');
const teamForm = ref({ managerId: '', agentIds: [] as string[], teamIds: [] as string[] });
const newTeam = ref({ open: false, name: '', memberIds: [] as string[] });
const contactPick = ref<string[]>([]);
const addTarget = ref('');
const title = (value: string) => value ? value[0].toUpperCase() + value.slice(1) : '';
const path = (part: string) => `/api/tenants/${workspaceId.value}/${part}`;
const describe = (reason: unknown) => reason instanceof ApiError ? reason.message : 'Connection interrupted. Try again.';

function resetContent() {
  bargeOpen.value = ''; quick.value = undefined; edit.value = undefined; enriching.value = undefined; crumb.value = '';
  records.value = []; reports.value = []; members.value = [];
  floor.value = undefined; board.value = undefined; creating.value = false; detail.value = undefined; listSim.value = undefined; campaignTab.value = 'overview';
  newTeam.value = { open: false, name: '', memberIds: [] }; contactPick.value = []; addTarget.value = '';
  people.value = []; prospectLists.value = []; prospects.value = []; leadRows.value = []; crmCanManage.value = false;
  crmSearch.value = ''; segmentFilter.value = 'all'; contactOwner.value = ''; contactLead.value = ''; contactCalling.value = ''; contactPage.value = 1; leadFilter.value = 'open'; listForm.value = { name: '', picked: [] }; evaluations.value = []; reviewables.value = []; resetQualityFilters(); qualityTab.value = ''; team.value = []; scoring.value = undefined;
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
    resetAssistant();
    view.value = 'login';
  }
  error.value = describe(reason);
}

async function loadSection(controller: AbortController) {
  const signal = controller.signal;
  const selected = section.value;
  const target = path(selected);
  try {
    // Profile pages load their own record.
    if (profile.value) return;
    // Analytics loads its own figures (web/Analytics.vue).
    if (selected === 'conversations') {
      const data = await api<Conversation[]>(target, 'GET', {}, signal);
      const assignees = current.value?.permissions.includes('assign')
        ? await api<Member[]>(path('members'), 'GET', {}, signal) : [];
      if (!signal.aborted) { records.value = data; members.value = assignees.filter((member) => member.active); }
    } else if (selected === 'exports') {
      const data = await api<Report[]>(target, 'GET', {}, signal);
      if (!signal.aborted) reports.value = data;
    } else if (selected === 'calls') {
      const data = await api<CallFloor>(target, 'GET', {}, signal);
      if (!signal.aborted) { floor.value = data; clockOffset = Date.parse(data.serverTime) - Date.now(); }
    } else if (selected === 'contacts') {
      const data = await api<{ canManage: boolean; people: Person[] }>(target, 'GET', {}, signal);
      const boardData = current.value?.permissions.includes('campaign_manage') ? await api<CampaignBoard>(path('campaigns?direction=outbound'), 'GET', {}, signal) : undefined;
      if (!signal.aborted) { people.value = data.people; crmCanManage.value = data.canManage; board.value = boardData; }
    } else if (selected === 'prospecting') {
      const data = await api<{ canManage: boolean; lists: ProspectList[]; prospects: Prospect[] }>(target, 'GET', {}, signal);
      if (!signal.aborted) { prospectLists.value = data.lists; prospects.value = data.prospects; crmCanManage.value = data.canManage; }
    } else if (selected === 'leads') {
      const data = await api<{ canManage: boolean; leads: Lead[] }>(target, 'GET', {}, signal);
      if (!signal.aborted) { leadRows.value = data.leads; crmCanManage.value = data.canManage; }
    } else if (selected === 'campaigns') {
      // A list page reads only its direction; a campaign's page reads every campaign for its own figures.
      const data = await api<CampaignBoard>(campaignView.value ? target + '?direction=' + campaignView.value : target, 'GET', {}, signal);
      // Links from before slugs used the campaign id: resolve it and replace the address with the slug.
      const legacy = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(itemId.value) ? data.campaigns.find((item) => item.id === itemId.value) : undefined;
      if (legacy && !signal.aborted) {
        itemId.value = legacy.slug;
        lastRoute = campaignUrl(legacy.slug);
        history.replaceState(null, '', lastRoute);
      }
      const one = itemId.value ? await api<CampaignDetail>(path('campaigns/' + itemId.value), 'GET', {}, signal) : undefined;
      if (!signal.aborted) {
        board.value = data; clockOffset = Date.parse(data.serverTime) - Date.now(); detail.value = one;
        if (one && !dirty.value) teamForm.value = { managerId: one.campaign.managerId, agentIds: one.agents.map((agent) => agent.id), teamIds: [...one.teams] };
      }
      // Adding contacts picks people from the CRM.
      if (one?.canEdit && one.campaign.direction === 'outbound' && current.value?.permissions.includes('crm')) {
        const book = await api<{ people: Person[] }>(path('contacts'), 'GET', {}, signal);
        if (!signal.aborted) people.value = book.people;
      }
    } else if (selected === 'quality') {
      const data = await api<{ evaluations: Evaluation[]; pending: Reviewable[] }>(target, 'GET', {}, signal);
      if (!signal.aborted) { evaluations.value = data.evaluations; reviewables.value = data.pending; }
    } else if (selected === 'performance') {
      const data = await api<AgentPerformance[]>(target, 'GET', {}, signal);
      if (!signal.aborted) team.value = data;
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

// The Overview page was folded into Analytics and the Command Center (docs/25-analytics.md). Old links and bookmarks
// to /overview land on Analytics when the role and plan have it, otherwise on the Command Center.
function retiredPage() {
  if (section.value !== 'overview' || !current.value) return;
  section.value = sections.value.includes('analytics') ? 'analytics' : 'command';
  lastRoute = `/workspaces/${current.value.id}/${section.value}`;
  history.replaceState(history.state, '', lastRoute);
}

async function route(moveFocus = false) {
  const previous = view.value;
  // The sign-up page is public and needs no session, so it opens without asking the API (web/Signup.vue).
  if (location.pathname === '/signup') {
    pending.value?.abort();
    signupPlan.value = new URLSearchParams(location.search).get('plan') ?? 'basic';
    lastRoute = location.pathname + location.search;
    error.value = '';
    view.value = 'signup';
    scrollTo(0, 0);
    return;
  }
  const accountPage = accountPages[location.pathname as keyof typeof accountPages];
  if (accountPage) {
    pending.value?.abort();
    accountMode.value = accountPage;
    lastRoute = location.pathname;
    error.value = '';
    view.value = 'account';
    scrollTo(0, 0);
    return;
  }
  trialEnded.value = false;
  // Assistants moved from /ai to /agents (agent profiles at /agents/:slug); old links land on the new address.
  const moved = /^(\/workspaces\/[a-f\d-]{36})\/ai(\/[a-z\d-]{1,100})?$/i.exec(location.pathname);
  if (moved) history.replaceState(history.state, '', `${moved[1]}/agents${moved[2] ?? ''}${location.search}`);
  // /login is the sign-in form for visitors; with a session it behaves like the bare address and opens the app.
  const routePath = location.pathname === '/login' ? '/' : location.pathname;
  const match = /^\/workspaces\/([a-f\d-]{36})(?:\/([a-z]+(?:-[a-z]+)*)(?:\/([a-z\d-]{1,100}))?)?$/i.exec(routePath);
  // Moving between pages of the open workspace keeps the shell (sidebar and top bar) mounted; only the
  // content area changes. The workspace context is still re-read, so plan and role changes apply.
  const soft = previous === 'workspace' && !!current.value && match?.[1]?.toLowerCase() === current.value.id && !location.search;
  pending.value?.abort();
  const controller = new AbortController();
  pending.value = controller;
  if (!soft) current.value = undefined;
  loadingSection.value = false;
  error.value = ''; resetContent();
  // Platform pages keep their shell too, so only the content changes between them.
  const platformSoft = previous === 'platform' && /^\/platform(?:\/[a-z]+)?$/.test(routePath);
  if (!soft && !platformSoft) view.value = 'loading';
  dirty.value = false;
  lastRoute = location.pathname + location.search;
  catalog.value = []; grants.value = [];
  try {
    const signal = controller.signal;
    if (soft) {
      const from = section.value;
      section.value = match?.[2] ?? 'command';
      const known = readPage(match);
      // Switching Integrations tabs keeps the page (and what it loaded) on screen instead of a skeleton.
      loadingSection.value = !(from === 'integrations' && section.value === 'integrations');
      const data = await api<Context>(path('context'),'GET',{},signal);
      if (signal.aborted) return;
      current.value = data;
      workspaceName.value = data.displayName;
      retiredPage();
      if (!sections.value.includes(section.value) || !known) {
        view.value = 'error';
        error.value = 'Your role or plan does not allow this page.';
        return;
      }
      await loadSection(controller);
      return;
    }
    const [identity, memberships] = await Promise.all([
      api<Identity>('/api/me','GET',{},signal), api<Workspace[]>('/api/me/tenants','GET',{},signal)
    ]);
    if (signal.aborted) return;
    person.value = identity; workspaces.value = memberships;
    if (location.pathname === '/login') { history.replaceState(null,'','/'); lastRoute = '/'; }
    const platformMatch = /^\/platform(?:\/([a-z]+))?$/.exec(routePath);
    // Sign-in and the bare address open a Command Center: the remembered or first available workspace's,
    // or the platform's for staff who belong to no workspace. ?choose=1 still shows the workspace list.
    let landing: Workspace | undefined;
    if (routePath === '/' && !location.search) {
      const available = memberships.filter((item) => item.available);
      const remembered = readLastWorkspace(identity.id);
      landing = available.find((item) => item.id === remembered) ?? available[0];
      if (!landing && identity.platform.length) {
        lastRoute = '/platform';
        history.replaceState(null,'',lastRoute);
      }
    }
    const platformRoute = !!identity.platform.length && (!!platformMatch || (routePath === '/' && !location.search && !landing));
    if (platformRoute) {
      const page = (platformMatch?.[1] ?? 'command') as PlatformPage;
      if (!platformPages.value.includes(page)) {
        view.value = 'error';
        error.value = 'Your platform role does not allow this page.';
        return;
      }
      platformPage.value = page;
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
      const direct = landing;
      if (direct) {
        lastRoute = `/workspaces/${direct.id}/command`;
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
        section.value = match?.[2] ?? 'command';
        const known = readPage(match);
        retiredPage();
        if (!sections.value.includes(section.value) || !known) {
          view.value = 'error';
          error.value = 'Your role or plan does not allow this page.';
          return;
        }
        view.value = 'workspace';
        rememberWorkspace(identity.id, data.id);
        loadingSection.value = true;
        await loadSection(controller);
      }
    }
  } catch (reason) {
    if (!controller.signal.aborted) {
      view.value = 'error';
      showError(reason);
      trialEnded.value = reason instanceof ApiError && reason.code === 'trial_ended';
      // A missing session on first load or right after sign-out is the normal signed-out state, not an expiry.
      if (reason instanceof ApiError && reason.status === 401 && (signingOut || previous === 'loading' || previous === 'login' || previous === 'home' || previous === 'signup' || previous === 'account')) error.value = '';
      // Signed-out visitors at the bare address see the public home page; every other address asks them to sign in.
      if (reason instanceof ApiError && reason.status === 401 && location.pathname === '/') { view.value = 'home'; error.value = ''; }
    }
  } finally {
    signingOut = false;
    if (!controller.signal.aborted) {
      loadingSection.value = false;
      // New page: start at the top, and keep the sticky header from covering the heading.
      if (moveFocus) { await nextTick(); main.value?.closest('.stage')?.scrollTo(0, 0); main.value?.focus({ preventScroll: true }); }
    }
  }
}

async function canLeave() {
  return !dirty.value || await confirmDiscard();
}

async function navigate(destination: string) {
  closeDrawer(false);
  if (!(await canLeave())) return;
  history.pushState(null,'',destination);
  void route(true);
}

// Links to a chat (from the bell) open its chat window over the current page instead of leaving it.
function openLink(destination: string) {
  const chat = current.value && destination.match(new RegExp('^/workspaces/' + current.value.id + '/messages/([^/?#]+)$'));
  if (chat) { openChat(decodeURIComponent(chat[1]!)); return; }
  navigate(destination);
}

async function run(work: () => Promise<void>) {
  if (busy.value) return;
  const controller = pending.value;
  busy.value = true; error.value = '';
  try { await work(); }
  catch (reason) {
    if (controller !== pending.value) return;
    // Action feedback is a toast. Sign-in mistakes stay on the sign-in form, and an expired session goes back to it.
    if (view.value === 'login' || (reason instanceof ApiError && reason.status === 401)) showError(reason);
    else toast.error(describe(reason));
  }
  finally { busy.value = false; }
}

async function login() {
  await run(async () => {
    await api('/api/sign-in','POST',signIn.value);
    showPlanAgain();
    signIn.value.password = '';
    await route(true);
  });
}

async function logout() {
  await run(async () => {
    if (!(await canLeave())) return;
    await api('/api/sign-out','POST');
    clearToasts();
    showPlanAgain();
    signingOut = true;
    resetAssistant();
    exportRequests.clear();
    dirty.value = false;
    navigate('/login');
  });
}

async function acceptInvite() {
  await run(async () => {
    const result = await api<{ tenantId: string }>('/api/invitations/accept','POST',{ token: invitation.value });
    invitation.value = ''; dirty.value = false;
    navigate(`/workspaces/${result.tenantId}/command`);
  });
}

async function saveStatus(status: string, record: Conversation) {
  const controller = pending.value;
  await run(async () => {
    const result = await api<Conversation>(path('conversations/' + record.id),'PATCH',{ status });
    if (controller === pending.value) { record.status = result.status; toast.success('Conversation updated.'); }
  });
}

async function saveAssignment(value: string, record: Conversation) {
  const controller = pending.value;
  const assignedUserId = value || null;
  await run(async () => {
    const result = await api<Conversation>(path('conversations/' + record.id),'PATCH',{ assignedUserId });
    if (controller === pending.value) { record.assignedUserId = result.assignedUserId; toast.success('Assignment updated.'); }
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
      toast.success('Report queued. Refresh to check when it is ready.');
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
      toast.success('Invitation created. Share the token with the intended demo account.');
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
      toast.success('Workspace created. Invite its administrator.');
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
    if (controller === pending.value) { dirty.value = false; catalog.value = response; toast.success('Subscription updated.'); }
  });
}

async function saveSettings() {
  const controller = pending.value;
  await run(async () => {
    await api(path('settings'),'PATCH',{ name: workspaceName.value });
    if (controller === pending.value) {
      dirty.value = false;
      await route();
      toast.success('Workspace name saved.');
    }
  });
}

async function changeMember(member: Member, event: Event) {
  const values = new FormData(event.target as HTMLFormElement);
  const active = values.get('active') === 'on';
  // Deactivating someone signs them out of this workspace: they type their sign-in name to confirm.
  if (member.active && !active && !(await confirmAction({ title: `Remove ${member.name} from this workspace?`,
    body: 'They lose access right away and their seat is freed. Their history stays. You can turn them back on later.',
    confirmLabel: 'Remove access', danger: true, typeToConfirm: member.subject }))) return;
  const controller = pending.value;
  await run(async () => {
    await api(path('members/' + member.id),'PATCH',{ role: values.get('role'), active });
    if (controller && controller === pending.value) {
      dirty.value = false;
      toast.success(member.active && !active ? `${member.name} no longer has access.` : `${member.name}’s access saved.`);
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
      invitationToken.value = ''; bootstrapId.value = ''; toast.success('Invitation canceled.');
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
      if (controller === pending.value) { grants.value = result; toast.success('Grant saved.'); }
    }
  });
}

async function setMyState(state: string) {
  const controller = pending.value;
  await run(async () => {
    await api(path('calls/state'), 'PUT', { state });
    if (controller && controller === pending.value) { await loadSection(controller); toast.success(`Status set to ${stateLabels[state]}.`); }
  });
}

// Barge joins a live call as a third party. The server only allows the agent's own manager or the AI agent's owner.
// Joining opens a slide-out panel with the call's status and live transcript; the rest of the page is inert while it is open.
const bargeOpen = ref('');
// The drawer (QuickView) returns focus to whatever opened it when it closes.
function openBarge(id: string) {
  quick.value = undefined;
  bargeOpen.value = id;
}
function closeBarge() {
  bargeOpen.value = '';
}

// Quick view: the magnifier in a table's control column. Summarized rows (conversations, calls, queues,
// scorecards, prospect lists, agent performance) open in the slide-out drawer; records with a profile link to it.
const quick = ref<QuickTarget>();
function openQuick(target: QuickTarget) { bargeOpen.value = ''; quick.value = target; }
function closeQuick() { quick.value = undefined; }
function quickNavigate(url: string) { closeQuick(); navigate(url); }
// Quick edit: the pencil beside the magnifier, shown only to roles that may change the record. It opens the
// same drawer with a short form; the server re-checks the role and validates every value.
const edit = ref<EditTarget>();
const profileRevision = ref(0);
function openEdit(target: EditTarget) { bargeOpen.value = ''; quick.value = undefined; edit.value = target; }
// Enrichment: the Enrich action above the contacts table (and on a contact's page) opens the drawer for the
// chosen contacts. Only CRM managers see it; the server checks again.
const enriching = ref<{ id: string; name: string }[]>();
function openEnrich(people: { id: string; name: string }[]) { bargeOpen.value = ''; quick.value = undefined; edit.value = undefined; enriching.value = people; }
async function enrichApplied(message: string) {
  enriching.value = undefined;
  contactPick.value = [];
  await editSaved(message);
}
function enrichNavigate(url: string) { enriching.value = undefined; navigate(url); }
const allContactsPicked = computed(() => pagedPeople.value.length > 0 && pagedPeople.value.every((item) => contactPick.value.includes(item.id)));
function togglePickContacts() {
  const ids = pagedPeople.value.map((item) => item.id);
  contactPick.value = allContactsPicked.value ? contactPick.value.filter((id) => !ids.includes(id)) : [...new Set([...contactPick.value, ...ids])].slice(0, 100);
}
const pickedPeople = computed(() => people.value.filter((item) => contactPick.value.includes(item.id)).map(({ id, name }) => ({ id, name })));
async function editSaved(message: string) {
  edit.value = undefined;
  const controller = pending.value;
  if (profile.value) profileRevision.value++;
  else if (controller) await loadSection(controller);
  if (controller === pending.value) toast.success(message);
}
const quickQueue = computed(() => {
  if (quick.value?.kind !== 'queue' || !floor.value) return undefined;
  const name = quick.value.id;
  const stats = floor.value.queues.find((item) => item.name === name);
  return stats ? { stats, calls: floor.value.calls.filter((item) => item.queue === name) } : undefined;
});
const quickEvaluation = computed(() => quick.value?.kind === 'evaluation' ? evaluations.value.find((item) => item.id === quick.value!.id) : undefined);
const quickAgent = computed(() => quick.value?.kind === 'agent' ? team.value.find((item) => item.id === quick.value!.id) : undefined);
const pageUrl = (part: string, slug = '') => '/workspaces/' + current.value?.id + '/' + part + (slug ? '/' + slug : '');
async function bargeCall(call: { id: string; agent: string | null }, join: boolean) {
  const controller = pending.value;
  await run(async () => {
    await api(path('calls/' + call.id + '/barge'), join ? 'POST' : 'DELETE');
    // A fresh live token includes the call's transcript channel, which only the person on the call may hear.
    if (join) { await reauthorize(); openBarge(call.id); }
    else if (bargeOpen.value === call.id) closeBarge();
    if (controller && controller === pending.value) {
      await loadSection(controller);
      toast.success(join ? `You joined the call with ${call.agent}.` : 'You left the call.');
    }
  });
}

function startScoring(item: Reviewable) {
  scoring.value = item;
}

async function closeScoring() {
  if (!busy.value && await canLeave()) {
    scoring.value = undefined;
    dirty.value = false;
  }
}

async function submitScore(scores: Scores, notes: string, clips: Clip[]) {
  const item = scoring.value;
  const controller = pending.value;
  if (!item) return;
  await run(async () => {
    try {
      // Clips are cut in the browser (web/clips.ts) and saved with the scorecard in one request.
      const attached = await Promise.all(clips.map(async (clip) => ({
        label: clip.label, startMs: Math.round(clip.start * 1000), endMs: Math.round(clip.start * 1000) + Math.round((clip.end - clip.start) * 1000),
        data: await base64(clip.blob),
      })));
      await api(path('quality'), 'POST', { conversationId: item.id, scores, notes, clips: attached });
    } catch (reason) {
      if (controller !== pending.value) return;
      if (reason instanceof ApiError && reason.status === 401) showError(reason);
      else toast.error(describe(reason));
      return;
    }
    if (controller && controller === pending.value) {
      scoring.value = undefined; dirty.value = false;
      await loadSection(controller);
      toast.success(`Scorecard saved for ${item.agent}.`);
    }
  });
}

// CRM
const segmentLabels: Record<Segment, string> = { consumer: 'Consumer', small_business: 'Small business', enterprise: 'Enterprise' };
const leadLabels: Record<LeadStatus, string> = { new: 'New', contacted: 'Contacted', mql: 'MQL', qualified: 'SQL', converted: 'Converted', lost: 'Lost' };
const leadSources: Record<string, string> = { outbound_campaign: 'Outbound campaign', inbound_call: 'Inbound call', prospecting: 'Prospecting', manual: 'Added by hand' };
const openLeads: LeadStatus[] = ['new', 'contacted', 'mql', 'qualified'];
const matches = (item: { name: string; company: string | null; segment: Segment }) => {
  const query = crmSearch.value.trim().toLowerCase();
  return (segmentFilter.value === 'all' || item.segment === segmentFilter.value) &&
    (!query || item.name.toLowerCase().includes(query) || (item.company ?? '').toLowerCase().includes(query));
};
const shownPeople = computed(() => people.value.filter((item) => matches(item)
  && (!contactOwner.value || (item.owner ?? '') === contactOwner.value)
  && (!contactLead.value || (contactLead.value === 'none' ? !item.leadStatus : item.leadStatus === contactLead.value))
  && (!contactCalling.value || (contactCalling.value === 'dnc') === item.doNotCall)));
const pagedPeople = computed(() => shownPeople.value.slice((contactPage.value - 1) * contactPageSize, contactPage.value * contactPageSize));
watch([crmSearch, segmentFilter, contactOwner, contactLead, contactCalling], () => { contactPage.value = 1; });
const segmentCounts = computed(() => {
  const counts: Record<string, number> = { all: people.value.length };
  for (const item of people.value) counts[item.segment] = (counts[item.segment] ?? 0) + 1;
  return counts;
});
const ownerFilterOptions = computed(() => [{ value: '', label: 'Anyone' },
  ...[...new Set(people.value.map((item) => item.owner).filter((owner): owner is string => !!owner))].sort().map((owner) => ({ value: owner, label: owner, avatar: owner }))]);
const leadFilterOptions = [{ value: '', label: 'Any' }, { value: 'none', label: 'No lead yet' },
  ...(Object.keys(leadLabels) as LeadStatus[]).map((key) => ({ value: key, label: leadLabels[key], dot: 'lead-' + key }))];
const callingFilterOptions = [{ value: '', label: 'Any' }, { value: 'ok', label: 'Callable', dot: 'ink-closed' }, { value: 'dnc', label: 'Do not call', dot: 'ink-open' }];
const shownProspects = computed(() => prospects.value.filter(matches));
const shownLeads = computed(() => leadRows.value.filter((lead) => leadFilter.value === 'open' ? openLeads.includes(lead.status) : lead.status === leadFilter.value));
const leadCounts = computed(() => Object.fromEntries((Object.keys(leadLabels) as LeadStatus[]).map((key) => [key, leadRows.value.filter((lead) => lead.status === key).length])) as Record<LeadStatus, number>);
const allPicked = computed(() => shownProspects.value.length > 0 && shownProspects.value.every((item) => listForm.value.picked.includes(item.id)));
function togglePickAll() {
  const ids = shownProspects.value.map((item) => item.id);
  listForm.value.picked = allPicked.value ? listForm.value.picked.filter((id) => !ids.includes(id)) : [...new Set([...listForm.value.picked, ...ids])];
}
async function crmAction(action: () => Promise<string>) {
  const controller = pending.value;
  await run(async () => {
    const message = await action();
    if (controller && controller === pending.value) { await loadSection(controller); toast.success(message); }
  });
}
const createContact = () => crmAction(async () => {
  const form = contactForm.value;
  await api(path('contacts'), 'POST', form);
  creating.value = false; dirty.value = false; contactForm.value = blankContact();
  return `${form.name} added to contacts.`;
});
const setCallable = (person: Person, value: string) => crmAction(async () => {
  const doNotCall = value === 'dnc';
  await api(path('contacts/' + person.id), 'PATCH', { doNotCall });
  return doNotCall ? `${person.name} is marked do not call and leaves every campaign that has not reached them.` : `${person.name} can be called again.`;
});
const makeLead = (person: Person) => crmAction(async () => {
  await api(path('leads'), 'POST', { personId: person.id });
  return `${person.name} is now a lead.`;
});
const createList = () => crmAction(async () => {
  const form = listForm.value;
  const created = await api<{ people: number }>(path('prospecting'), 'POST', { name: form.name, personIds: form.picked });
  listForm.value = { name: '', picked: [] }; dirty.value = false;
  return `${form.name} saved with ${created.people} people. Use it in an outbound campaign.`;
});
const generateLeads = (list: ProspectList) => crmAction(async () => {
  const result = await api<{ created: number }>(path('prospecting/' + list.id + '/leads'), 'POST');
  return result.created ? `${result.created} new ${result.created === 1 ? 'lead' : 'leads'} from ${list.name}.` : `Everyone callable on ${list.name} already has an open lead.`;
});
const setLeadStatus = (lead: Lead, value: string) => crmAction(async () => {
  const status = value as LeadStatus;
  await api(path('leads/' + lead.id), 'PATCH', { status });
  return `${lead.name} moved to ${leadLabels[status].toLowerCase()}.`;
});

// Campaign page: staffing and contacts.
const campaignUrl = (slug: string) => '/workspaces/' + current.value?.id + '/campaigns/' + slug;
const addableCampaigns = computed(() => (board.value?.campaigns ?? []).filter((item) => item.canEdit && item.direction === 'outbound' && item.status !== 'completed'));
const onCampaign = computed(() => new Set(detail.value?.contacts.map((item) => item.personId) ?? []));
const addablePeople = computed(() => people.value.filter((item) => !item.doNotCall && !onCampaign.value.has(item.id) && matches(item)));
const contactStatus: Record<string, string> = { pending: 'To dial', dialing: 'Dialing', connected: 'Reached', no_answer: 'No answer', skipped: 'Do not call' };
const staffSummary = (item: Campaign) => [...item.teams, ...(item.agents ? [`${item.agents} ${item.agents === 1 ? 'agent' : 'agents'}`] : [])].join(' · ') || 'Any available agent';
const saveTeam = () => crmAction(async () => {
  const id = detail.value!.campaign.id;
  await api(path('campaigns/' + id + '/team'), 'PUT', teamForm.value);
  dirty.value = false;
  return 'Campaign staffing saved.';
});
// Switching tabs drops an unsaved setup or staffing form, so ask first.
async function openCampaignTab(tab: typeof campaignTab.value) {
  if (tab === campaignTab.value || !(await canLeave())) return;
  dirty.value = false;
  if (detail.value) teamForm.value = { managerId: detail.value.campaign.managerId, agentIds: detail.value.agents.map((agent) => agent.id), teamIds: [...detail.value.teams] };
  campaignTab.value = tab;
}
const saveSetup = (body: Record<string, unknown>) => crmAction(async () => {
  const id = detail.value!.campaign.id;
  await api(path('campaigns/' + id + '/setup'), 'PUT', { ...body, version: detail.value!.setup.version });
  dirty.value = false;
  return 'Campaign setup saved. Agents on this campaign see it on the Setup tab.';
});
const discardTeam = () => {
  if (detail.value) teamForm.value = { managerId: detail.value.campaign.managerId, agentIds: detail.value.agents.map((agent) => agent.id), teamIds: [...detail.value.teams] };
  dirty.value = false;
};
// The AI agent named in the Team tab's routing note: the one that speaks on the campaign's calls.
const speakingName = (item: CampaignDetail) => {
  const agent = speakingAgent(item.voice);
  return agent ? item.voice.options.find((option) => option.id === agent.id)?.nickname || agent.name : item.campaign.aiAgent;
};
const createTeamAction = () => crmAction(async () => {
  const form = newTeam.value;
  const created = await api<{ id: string }>(path('teams'), 'POST', { name: form.name, memberIds: form.memberIds });
  teamForm.value.teamIds = [...teamForm.value.teamIds, created.id];
  newTeam.value = { open: false, name: '', memberIds: [] };
  // Unsaved, so the reload that follows keeps the new team picked.
  dirty.value = true;
  return `${form.name} created and selected. Save staffing to assign it.`;
});
const addContactsTo = (campaignId: string, personIds: string[], name: string) => crmAction(async () => {
  const result = await api<{ added: number; skipped: number }>(path('campaigns/' + campaignId + '/contacts'), 'POST', { personIds });
  contactPick.value = [];
  return `${result.added} added to ${name}.` + (result.skipped ? ` ${result.skipped} skipped: already on it or marked do not call.` : '');
});

// Campaigns
const campaignStatus: Record<Campaign['status'], string> = { draft: 'Draft', active: 'Running', paused: 'Paused', completed: 'Completed' };
const modeLabels = {
  inbound: { ai: 'AI agents answer', human: 'Human agents answer', blended: 'AI and human agents answer' },
  outbound: { ai: 'AI dialer', human: 'Human agents dial', blended: 'Humans first, AI overflow' }
} as const;
const inboundCampaigns = computed(() => board.value?.campaigns.filter((item) => item.direction === 'inbound') ?? []);
const outboundCampaigns = computed(() => board.value?.campaigns.filter((item) => item.direction === 'outbound') ?? []);
// The Inbound and Outbound lists: a segmented filter with counts, a search, and the live state of each row
// (web/campaign-live.ts). Timers tick every second from the server's clock; rows change with live updates or the
// five-second refresh.
const campaignFilter = ref<ListFilter>('all');
const campaignSearch = ref('');
watch(campaignView, () => { campaignFilter.value = 'all'; campaignSearch.value = ''; });
const listCampaigns = computed(() => campaignView.value === 'inbound' ? inboundCampaigns.value : outboundCampaigns.value);
const campaignCounts = computed(() => filterCounts(listCampaigns.value));
const shownCampaigns = computed(() => visibleRows(listCampaigns.value, campaignFilter.value, campaignSearch.value));
const serverNow = () => now.value + clockOffset;
const liveCalls = computed(() => liveSummary(listCampaigns.value, campaignView.value === 'outbound' ? 'outbound' : 'inbound', serverNow()));
const staffNames = (item: Campaign) => [...item.agentNames, ...item.teams];
// "Simulate" in a list row opens the simulator drawer over the list (the campaign's page is not opened). It needs the
// campaign's voice setup, so the campaign is read first; a late answer after a workspace switch is dropped.
const listSim = ref<{ detail: CampaignDetail; open: boolean }>();
const listSimAgent = computed(() => {
  const voice = listSim.value?.detail.voice;
  const agent = voice && listSim.value!.detail.campaign.agentMode !== 'human' ? speakingAgent(voice) : null;
  if (!agent) return null;
  const option = voice!.options.find((item) => item.id === agent.id);
  return { id: agent.id, name: option?.nickname || agent.name, avatar: option?.avatar ?? null };
});
async function simulateFromList(item: Campaign) {
  const tenant = workspaceId.value;
  try {
    const one = await api<CampaignDetail>(path('campaigns/' + item.slug));
    if (tenant !== workspaceId.value) return;
    if (!one.canEdit || one.campaign.agentMode === 'human' || !speakingAgent(one.voice)) {
      return toast.info(one.canEdit ? `${item.name} has no AI agent to simulate yet. Pick one on its Setup tab.` : 'You cannot simulate this campaign.');
    }
    listSim.value = { detail: one, open: true };
  } catch (reason) { if (tenant === workspaceId.value) toast.error(describe(reason)); }
}
function campaignActions(item: Campaign): RowAction[] {
  const toggle = toggleAction(item.status);
  return [
    { key: 'view', label: 'View', icon: 'view' },
    ...(item.canEdit && item.agentMode !== 'human' ? [{ key: 'simulate', label: 'Simulate', icon: 'ai' }] : []),
    ...(item.canEdit && toggle ? [{ key: 'toggle', label: toggle.label, icon: toggle.to === 'paused' ? 'pause' : 'play' }] : []),
    ...(item.canEdit && item.status !== 'completed' && item.status !== 'draft' ? [{ key: 'complete', label: 'Mark completed', icon: 'stop' }] : []),
    ...(board.value?.canManage && item.canEdit ? [{ key: 'duplicate', label: 'Duplicate', icon: 'copy' }] : []),
    ...(item.canEdit ? [{ key: 'archive', label: 'Archive', icon: 'archive', danger: true, disabled: item.status === 'active',
      hint: item.status === 'active' ? 'Pause or complete it first.' : undefined }] : [])
  ];
}
async function onCampaignAction(item: Campaign, key: string) {
  if (key === 'view') return navigate(campaignUrl(item.slug));
  if (key === 'simulate') return simulateFromList(item);
  if (key === 'toggle') { const toggle = toggleAction(item.status); if (toggle) await setCampaignStatus(item, toggle.to); return; }
  if (key === 'complete') return completeCampaign(item);
  const controller = pending.value;
  if (key === 'duplicate') {
    await run(async () => {
      const copy = await api<{ name: string }>(path('campaigns/' + item.id + '/duplicate'), 'POST', {});
      if (controller && controller === pending.value) { await loadSection(controller); toast.success(`${copy.name} saved as a draft.`); }
    });
  } else if (key === 'archive') {
    if (!(await confirmAction({ title: `Archive ${item.name}?`, body: 'It leaves this list; its calls and results are kept.',
      confirmLabel: 'Archive', danger: true, typeToConfirm: item.slug }))) return;
    await run(async () => {
      await api(path('campaigns/' + item.id + '/archive'), 'POST', {});
      if (controller && controller === pending.value) { await loadSection(controller); toast.success(`${item.name} archived.`); }
    });
  }
}
const campaignTotals = computed(() => {
  const list = board.value?.campaigns ?? [];
  const inbound = inboundCampaigns.value, outbound = outboundCampaigns.value;
  const attempted = outbound.reduce((sum, item) => sum + item.connected + item.noAnswer, 0);
  const received = inbound.reduce((sum, item) => sum + item.calls - item.live, 0);
  return {
    running: list.filter((item) => item.status === 'active').length,
    live: list.reduce((sum, item) => sum + item.live, 0),
    reached: pct(outbound.reduce((sum, item) => sum + item.connected, 0), attempted), attempted,
    answered: pct(inbound.reduce((sum, item) => sum + item.answered, 0), inbound.reduce((sum, item) => sum + item.calls, 0)),
    received,
    pending: outbound.reduce((sum, item) => sum + item.pending, 0),
    abandoned: pct(inbound.reduce((sum, item) => sum + item.abandoned, 0), inbound.reduce((sum, item) => sum + item.calls, 0))
  };
});
// "Who dials / answers" is two switches over the one agentMode field: AI only, humans only, or both (blended).
// One of the two always stays on, so the field never has no value.
const formUsesAi = computed({
  get: () => campaignForm.value.agentMode !== 'human',
  set: (on: boolean) => { campaignForm.value.agentMode = on ? (formUsesHumans.value ? 'blended' : 'ai') : 'human'; dirty.value = true; }
});
const formUsesHumans = computed({
  get: () => campaignForm.value.agentMode !== 'ai',
  set: (on: boolean) => { campaignForm.value.agentMode = on ? (formUsesAi.value ? 'blended' : 'human') : 'ai'; dirty.value = true; }
});
// New contact and New campaign open their form in the drawer; the page behind is inert until it closes.
const createDrawer = computed(() => creating.value && (section.value === 'contacts' || (section.value === 'campaigns' && !!board.value)));
function cancelCreate() { creating.value = false; dirty.value = false; }
// Inbound has one channel, so its page has a plain button. Outbound's "New campaign" menu lists the channels that reach
// out to people (outbound calls now; email, SMS and social later); only call campaigns can be created so far
// (web/campaign-channels.ts).
const outboundChannels = campaignChannels.filter((item) => item.key !== 'inbound').map((item) => item.key);
function openCampaignForm(channel: CampaignChannel) {
  if (channel !== 'inbound' && channel !== 'outbound') return;
  const direction = channel;
  campaignForm.value = { ...blankCampaign(), direction, agentMode: direction === 'inbound' ? 'blended' : 'ai',
    queueId: board.value?.queues[0]?.id ?? '', aiAgentId: board.value?.aiAgents[0]?.id ?? '', prospectListId: board.value?.prospectLists[0]?.id ?? '' };
  creating.value = true;
}
async function createCampaign() {
  const controller = pending.value;
  const form = campaignForm.value;
  const body = form.direction === 'inbound'
    ? { name: form.name, direction: form.direction, queueId: form.queueId, agentMode: form.agentMode, number: form.number }
    : { name: form.name, direction: form.direction, queueId: form.queueId, agentMode: form.agentMode, pacing: form.pacing,
        prospectListId: form.prospectListId, ...(form.agentMode !== 'human' ? { aiAgentId: form.aiAgentId } : {}) };
  await run(async () => {
    const created = await api<{ contacts: number }>(path('campaigns'), 'POST', body);
    if (controller && controller === pending.value) {
      creating.value = false; dirty.value = false;
      await loadSection(controller);
      toast.success(form.direction === 'inbound'
        ? `${form.name} saved as a draft. Set it to Running to start taking calls on ${form.number}.`
        : `${form.name} saved as a draft with ${created.contacts} contacts. Set it to Running to start dialing.`);
    }
  });
}
// Shared by the list's "⋯" menu and the campaign page's header controls (web/CampaignHead.vue).
const campaignStatusBusy = ref(false);
async function setCampaignStatus(item: { id: string; name: string; status: Campaign['status'] }, value: string) {
  const status = value as Campaign['status'];
  if (status === item.status || campaignStatusBusy.value) return;
  const controller = pending.value;
  campaignStatusBusy.value = true;
  try { await run(async () => {
    await api(path('campaigns/' + item.id), 'PATCH', { status });
    if (controller && controller === pending.value) {
      await loadSection(controller);
      toast.success(`${item.name} is now ${campaignStatus[status].toLowerCase()}.`);
    }
  }); } finally { campaignStatusBusy.value = false; }
}
// Mark completed cannot be undone, so it asks to type the campaign's slug first (web/ConfirmDialog.vue).
async function completeCampaign(item: { id: string; slug: string; name: string; direction: 'inbound' | 'outbound'; status: Campaign['status'] }) {
  if (await confirmAction({ title: `Mark ${item.name} completed?`, body: `It stops ${item.direction === 'inbound' ? 'taking calls' : 'dialing'} and cannot be restarted.`,
    confirmLabel: 'Mark completed', danger: true, typeToConfirm: item.slug })) await setCampaignStatus(item, 'completed');
}
async function onDetailStatus(to: Campaign['status']) {
  const item = detail.value?.campaign;
  if (!item) return;
  if (to === 'completed') await completeCampaign(item); else await setCampaignStatus(item, to);
}

// Without live updates the Call dashboard and Campaigns refresh every five seconds while open; durations tick
// every second. With live updates (web/realtime.ts) they change only when the server says something changed.
let refreshing = false;
async function refreshCalls() {
  if (isLive() || !['calls', 'campaigns'].includes(section.value)) return;
  await reloadSection();
}
// Re-reads the open page unless the person is in the middle of something there.
let missed = false;
async function reloadSection() {
  const controller = pending.value;
  if (refreshing || busy.value || !controller || view.value !== 'workspace' || creating.value) return;
  if (document.hidden) { missed = true; return; }
  refreshing = true;
  try { await loadSection(controller); } finally { refreshing = false; }
}

// Live updates for the open workspace. Signals re-read the page that shows the change, at most every 3 seconds;
// the call floor arrives whole and is applied directly.
let liveStops: (() => void)[] = [];
let liveKey = '';
let reloadTimer: number | undefined;
let lastReload = 0;
function liveReload(pages: string[]) {
  if (!pages.includes(section.value) || reloadTimer) return;
  reloadTimer = window.setTimeout(() => {
    reloadTimer = undefined; lastReload = Date.now();
    void reloadSection();
  }, Math.max(250, 3000 - (Date.now() - lastReload)));
}
function applyFloor(next: CallFloor & { stale?: boolean }) {
  if (next.stale) { liveReload(['calls']); return; }
  shareFloor(next);
  if (section.value !== 'calls' || busy.value || view.value !== 'workspace') return;
  floor.value = next;
  clockOffset = Date.parse(next.serverTime) - Date.now();
}
function stopLive() {
  liveStops.forEach((stop) => stop()); liveStops = []; liveKey = '';
  window.clearTimeout(reloadTimer); reloadTimer = undefined;
  unfollow(); unfollowDms(); disconnect();
  approvalState.tenant = ''; approvalState.toReview = 0;
}
function startLive(workspace: Context, me: Identity) {
  const key = [workspace.id, me.id, workspace.role, workspace.permissions.join()].join('|');
  if (key === liveKey) return;
  liveStops.forEach((stop) => stop()); liveStops = [];
  if (live.tenant !== workspace.id || live.user !== me.id) { unfollow(); unfollowDms(); void connect(workspace.id, me.id); }
  else void reauthorize();
  liveKey = key;
  follow(workspace.id);
  followDms(workspace.id, me.id);
  followApprovals(workspace.id);
  liveStops.push(
    listen(channel.all(), 'context', () => { void reauthorize(); void recheckAccess(); }),
    listen(channel.all(), 'campaigns', () => liveReload(['campaigns'])),
    listen(channel.all(), 'conversations', () => liveReload(['conversations'])),
    listen(channel.all(), 'approvals', () => { void refreshApprovals(approvalState.tenant); }),
    // A request reaching you, or a decision on yours, arrives as a notification.
    listen(channel.user(), 'notification', (note: { kind?: string }) => { if (note.kind?.startsWith('approval_')) void refreshApprovals(approvalState.tenant); }),
    listen(channel.user(), 'exports', () => liveReload(['exports'])),
    onResume(() => { void recheckAccess(); void reloadSection(); }),
  );
  if (workspace.permissions.includes('calls')) {
    liveStops.push(workspace.role === 'agent'
      ? listen(channel.user(), 'floor', applyFloor)
      : listen(channel.floor(), 'floor', (data) => applyFloor(data.stale ? data : projectFloor(data, me.id, workspace.permissions))));
  }
}
watch(() => view.value === 'workspace' && current.value && person.value ? [current.value, person.value] as const : null, (pair) => {
  if (pair) startLive(pair[0], pair[1]); else stopLive();
});
// The demo simulator's pulse runs from one open Call dashboard or Campaigns page per workspace.
watch(() => live.status === 'live' && view.value === 'workspace' && ['calls', 'campaigns'].includes(section.value), (on) => {
  if (on) startPulse(); else stopPulse();
});
const pageVisible = () => { if (!document.hidden && missed) { missed = false; void reloadSection(); } };
let callTimer: number | undefined;
let clockTimer: number | undefined;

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
const modulesInCatalog = ['overview', 'conversations', 'analytics', 'exports', 'crm', 'calls', 'campaigns', 'quality', 'performance'];
const lockedModules = computed(() => modulesInCatalog.filter((item) => current.value && !(current.value.planModules ?? current.value.modules).includes(item)));
// overview is a plan module, not a page: it is the base access that opens the Command Center.
const sectionLabels: Record<string, string> = { overview: 'Command Center', command: 'Command Center', agents: 'Assistants', calls: 'Call dashboard', 'call-records': 'Call records', performance: 'Team performance', crm: 'CRM',
  points: 'Agent points', quotes: 'Incentive quotes', rules: 'Point rules', 'system-logs': 'System Logs', 'approval-rules': 'Approvals', 'approval-profiles': 'Approval profile',
  'time-clock': 'My time', 'pay-periods': 'Pay periods', 'hr-rules': 'HR rules', 'schedule-templates': 'Schedule templates',
  'campaigns/inbound': 'Inbound', 'campaigns/outbound': 'Outbound' };
const label = (value: string) => sectionLabels[value] ?? title(value);
const moduleNames: Record<string, string> = { calls: 'Call dashboard', crm: 'CRM', performance: 'Team performance', exports: 'Reports' };
const roleOptions = ['admin', 'manager', 'supervisor', 'quality', 'finance', 'hr', 'agent', 'viewer'];
const roleLabels: Record<string, string> = { quality: 'Quality analyst', hr: 'HR' };
const roleLabel = (value: string) => roleLabels[value] ?? title(value);
const stateLabels: Record<string, string> = {
  available: 'Available', on_call: 'On a call', wrap_up: 'Wrap-up', break: 'Break', training: 'Training', offline: 'Offline'
};
const callLabels: Record<string, string> = { queued: 'Waiting', ringing: 'Ringing', active: 'Talking', hold: 'On hold', wrap_up: 'Wrap-up' };
const criteria = ['greeting', 'accuracy', 'compliance', 'empathy', 'resolution'] as const;
function clock(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
  const value = Math.max(0, Math.round(seconds));
  const h = Math.floor(value / 3600), m = Math.floor(value % 3600 / 60), sec = value % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(sec).padStart(2, '0');
}
const since = (value: string | null) => value ? (now.value + clockOffset - Date.parse(value)) / 1000 : null;
const pct = (part: number, whole: number) => whole ? Math.round(part / whole * 100) : null;
const floorStats = computed(() => {
  const data = floor.value;
  if (!data) return undefined;
  const waiting = data.calls.filter((call) => call.status === 'queued');
  return {
    talking: data.calls.filter((call) => call.status !== 'queued').length,
    waiting: waiting.length,
    longest: Math.max(0, ...data.queues.map((queue) => queue.longestWait)),
    humans: data.agents.filter((agent) => agent.kind === 'human'),
    bots: data.agents.filter((agent) => agent.kind === 'ai'),
    serviceLevel: pct(data.totals.withinTarget, data.totals.inboundAnswered),
    aiShare: pct(data.totals.ai, data.totals.answered),
    abandonRate: pct(data.totals.abandoned, data.totals.inbound)
  };
});
const scoreAverage = computed(() => evaluations.value.length
  ? Math.round(evaluations.value.reduce((sum, item) => sum + item.score, 0) / evaluations.value.length) : null);
const criterionAverage = (key: typeof criteria[number]) => evaluations.value.length
  ? (evaluations.value.reduce((sum, item) => sum + item[key], 0) / evaluations.value.length).toFixed(1) : '–';
const band = (score: number | null) => score === null ? '' : score >= 85 ? 'is-closed' : score >= 70 ? 'is-pending' : 'is-open';
// Quality lists (docs/08-call-center-modules.md): one list header switches between the review queue and the
// scorecards. Search and chip filters apply to the list shown, paged 25 at a time over rows already loaded. With no
// tab chosen, evaluators start on the queue while it has work in it.
const qualityTab = ref<'' | 'queue' | 'scorecards'>('');
const qualitySearch = ref('');
const qualityAgent = ref('');
const qualityQueue = ref('');
const qualityChannel = ref('');
const qualityScore = ref('');
const qualityPage = ref(1);
const qualityPageSize = 25;
const canEvaluate = computed(() => !!current.value?.permissions.includes('evaluate'));
const qualityView = computed(() => qualityTab.value === 'queue' && canEvaluate.value ? 'queue'
  : qualityTab.value === 'scorecards' ? 'scorecards' : canEvaluate.value && reviewables.value.length ? 'queue' : 'scorecards');
function resetQualityFilters() { qualitySearch.value = ''; qualityAgent.value = ''; qualityQueue.value = ''; qualityChannel.value = ''; qualityScore.value = ''; }
const qualityFiltered = computed(() => !!(qualityAgent.value || qualityQueue.value || qualityChannel.value || (qualityView.value === 'scorecards' && qualityScore.value)));
const qualityMatch = (item: { subject: string; agent: string; queue: string; channel: string }, extra = '') => {
  const words = qualitySearch.value.trim().toLowerCase();
  return (!qualityAgent.value || item.agent === qualityAgent.value) && (!qualityQueue.value || item.queue === qualityQueue.value)
    && (!qualityChannel.value || item.channel === qualityChannel.value)
    && (!words || `${item.subject} ${item.agent} ${item.queue} ${extra}`.toLowerCase().includes(words));
};
const scoreBands: Record<string, (score: number) => boolean> = { good: (score) => score >= 85, fair: (score) => score >= 70 && score < 85, low: (score) => score < 70 };
const shownReviewables = computed(() => reviewables.value.filter((item) => qualityMatch(item)));
const shownEvaluations = computed(() => evaluations.value.filter((item) => qualityMatch(item, `${item.reviewer} ${item.notes}`)
  && (!qualityScore.value || scoreBands[qualityScore.value]?.(item.score) !== false)));
const pagedReviewables = computed(() => shownReviewables.value.slice((qualityPage.value - 1) * qualityPageSize, qualityPage.value * qualityPageSize));
const pagedEvaluations = computed(() => shownEvaluations.value.slice((qualityPage.value - 1) * qualityPageSize, qualityPage.value * qualityPageSize));
watch([qualityView, qualitySearch, qualityAgent, qualityQueue, qualityChannel, qualityScore], () => { qualityPage.value = 1; });
// A page past the end (after scoring the last row of a page) steps back so the list never shows empty.
watch([shownReviewables, shownEvaluations], () => {
  const total = qualityView.value === 'queue' ? shownReviewables.value.length : shownEvaluations.value.length;
  qualityPage.value = Math.min(qualityPage.value, Math.max(1, Math.ceil(total / qualityPageSize)));
});
const distinctOptions = (values: string[], all: string, icon?: (value: string) => string) => [{ value: '', label: all },
  ...[...new Set(values)].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: icon ? title(value) : value, ...(icon ? { icon: icon(value) } : {}) }))];
const qualityAgentOptions = computed(() => distinctOptions([...reviewables.value, ...evaluations.value].map((item) => item.agent), 'All agents'));
const qualityQueueOptions = computed(() => distinctOptions([...reviewables.value, ...evaluations.value].map((item) => item.queue), 'All queues'));
const qualityChannelOptions = computed(() => distinctOptions([...reviewables.value, ...evaluations.value].map((item) => item.channel), 'All channels', (value) => channelIcons[value] ?? 'conversations'));
const scoreOptions = [{ value: '', label: 'All scores' }, { value: 'good', label: '85% and up' }, { value: 'fair', label: '70–84%' }, { value: 'low', label: 'Under 70%' }];
const teamTotals = computed(() => {
  const handled = team.value.reduce((sum, row) => sum + row.handled, 0);
  const closed = team.value.reduce((sum, row) => sum + row.closed, 0);
  const scored = team.value.filter((row) => row.score !== null);
  const timed = team.value.filter((row) => row.handleSeconds !== null);
  return {
    handled, resolution: pct(closed, handled),
    score: scored.length ? Math.round(scored.reduce((sum, row) => sum + (row.score ?? 0), 0) / scored.length) : null,
    handle: timed.length ? timed.reduce((sum, row) => sum + (row.handleSeconds ?? 0), 0) / timed.length : null
  };
});
const visibleRecords = computed(() => filter.value === 'all' ? records.value : records.value.filter((item) => item.status === filter.value));
const recordTotals = computed(() => ({
  all: records.value.length,
  open: records.value.filter((item) => item.status === 'open').length,
  pending: records.value.filter((item) => item.status === 'pending').length,
  closed: records.value.filter((item) => item.status === 'closed').length
}));
const activeSeats = computed(() => members.value.filter((member) => member.active).length);
const monogram = (name: string) => name.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase();
const tone = (id: string) => [...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
// Options for the app's custom selects (UiSelect): icons, avatars, status dots and secondary text.
const workspaceOptions = computed<SelectOption[]>(() => workspaces.value.map((item) => ({
  value: item.id, label: item.displayName, detail: roleLabel(item.role), avatar: item.displayName, tone: tone(item.id) })));
const conversationStatusOptions: SelectOption[] = ['open', 'pending', 'closed'].map((status) => ({ value: status, label: title(status), dot: 'ink-' + status }));
const assigneeOptions = computed<SelectOption[]>(() => [{ value: '', label: 'Unassigned', icon: 'human' },
  ...members.value.map((member) => ({ value: member.id, label: member.name, detail: roleLabel(member.role), avatar: member.name }))]);
const roleSelectOptions: SelectOption[] = roleOptions.map((role) => ({ value: role, label: roleLabel(role) }));
const callableOptions: SelectOption[] = [{ value: 'ok', label: 'Callable', dot: 'ink-closed' }, { value: 'dnc', label: 'Do not call', dot: 'ink-open' }];
const leadStatusOptions = computed<SelectOption[]>(() => Object.entries(leadLabels).map(([key, text]) => ({ value: key, label: text, dot: 'lead-' + key })));
const segmentOptions = computed<SelectOption[]>(() => Object.entries(segmentLabels).map(([key, text]) => ({ value: key, label: text })));
const people_ = (items: { id: string; name: string }[]): SelectOption[] => items.map((item) => ({ value: item.id, label: item.name, avatar: item.name }));
const planOptions: SelectOption[] = ['starter', 'professional', 'enterprise'].map((plan) => ({ value: plan, label: title(plan) }));
const subscriptionStatusOptions: SelectOption[] = [{ value: 'active', label: 'Active', dot: 'ink-closed' }, { value: 'suspended', label: 'Suspended', dot: 'ink-open' }];
const grantOptions: SelectOption[] = [
  { value: 'provisioner', label: 'Tenant Provisioner', detail: 'Creates workspaces and their first invitation' },
  { value: 'subscription_admin', label: 'Subscription Administrator', detail: 'Assigns plans and suspends workspaces' },
  { value: 'platform_admin', label: 'Platform Administrator', detail: 'Grants these platform roles' }];
const assigneeName = (id: string | null) => members.value.find((member) => member.id === id)?.name ?? 'Unassigned';
function ago(value: string) {
  const minutes = Math.round((Date.now() - Date.parse(value)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}
const channelIcons: Record<string, string> = { voice: 'calls', chat: 'conversations', email: 'mail' };
const stamp = (value: string) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '';
const platformLabels: Record<string, string> = {
  provisioner: 'Tenant Provisioner', subscription_admin: 'Subscription Administrator', platform_admin: 'Platform Administrator'
};

// On phones the sidebar becomes a drawer opened from the top bar. While it is open the page behind it is inert,
// so keyboard focus stays in the drawer; it closes on navigation, Escape, a tap outside it, or widening the window.
const narrow = ref(false);
const drawerOpen = ref(false);
const drawer = ref<HTMLElement>();
// The plan card floats over the bottom of the menu, so the menu reaches under it. Its height (plus the rail's gap) is
// published as --plan-overlap on the rail; CSS uses it to pull the menu down and pad its end so the last link can still
// scroll clear of the card. A ResizeObserver tracks the card through the collapse animation and its locked-module list.
const planCard = ref<HTMLElement>();
let planObserver: ResizeObserver | undefined;
function setPlanOverlap(card?: HTMLElement) {
  const rail = drawer.value;
  if (!rail) return;
  const height = card?.offsetHeight ?? 0;
  rail.style.setProperty('--plan-overlap', height ? height + (parseFloat(getComputedStyle(rail).rowGap) || 0) + 'px' : '0px');
}
watch(planCard, (card, previous) => {
  if (previous) planObserver?.unobserve(previous);
  if (card && typeof ResizeObserver !== 'undefined') {
    planObserver ??= new ResizeObserver((entries) => entries.forEach((entry) => setPlanOverlap(entry.target as HTMLElement)));
    planObserver.observe(card);
  }
  setPlanOverlap(card);
});
onBeforeUnmount(() => planObserver?.disconnect());
const menuButton = ref<HTMLButtonElement>();
const narrowQuery = window.matchMedia('(max-width: 900px)');
const syncNarrow = () => { narrow.value = narrowQuery.matches; if (!narrow.value) closeDrawer(false); };
// On wide screens the sidebar collapses to an icon rail from the round button on its border. The choice is a
// per-browser convenience, remembered in localStorage when it is available; phones keep the drawer instead.
const railKey = 'cc:rail-collapsed';
const railCollapsed = ref(readRailCollapsed());
const iconRail = computed(() => railCollapsed.value && !narrow.value);
function readRailCollapsed() { try { return localStorage.getItem(railKey) === '1'; } catch { return false; } }
function setRail(collapsed: boolean) {
  railCollapsed.value = collapsed;
  try { if (collapsed) localStorage.setItem(railKey, '1'); else localStorage.removeItem(railKey); } catch { /* this page view only */ }
}
// In the icon rail a group shows only its icon. Pointing at it opens a flyout menu of its pages beside the rail
// (web/RailFlyout.vue, which nests submenus to any depth); it closes shortly after the pointer leaves both the icon and
// every open panel. A click pins it open until a press outside or Escape; opened from the keyboard, focus moves in.
type Flyout = { key: string; anchor: DOMRect; focus: boolean; pinned: boolean };
const flyout = ref<Flyout | null>(null);
let flyoutOpenTimer = 0;
let flyoutCloseTimer = 0;
const showFlyout = (key: string, target: HTMLElement, options: Partial<Flyout> = {}) =>
  (flyout.value = { key, anchor: target.getBoundingClientRect(), focus: false, pinned: false, ...options });
function toggleGroup(key: string, event: MouseEvent) {
  if (!iconRail.value) { const next = openGroup.value === key ? null : key; setOpenGroup(next); if (next) revealGroup(next); return; }
  clearTimeout(flyoutOpenTimer);
  const keyboard = event.detail === 0;
  if (flyout.value?.key === key && (flyout.value.pinned || keyboard)) { flyout.value = null; return; }
  showFlyout(key, event.currentTarget as HTMLElement, { focus: keyboard, pinned: true });
}
function hoverGroup(key: string, event: PointerEvent) {
  if (!iconRail.value || event.pointerType !== 'mouse') return;
  clearTimeout(flyoutOpenTimer); clearTimeout(flyoutCloseTimer); flyoutCloseTimer = 0;
  if (flyout.value?.key === key) return;
  const target = event.currentTarget as HTMLElement;
  // Open after a short pause, so sweeping across the rail does not flash menus; switch at once when one is open.
  flyoutOpenTimer = window.setTimeout(() => showFlyout(key, target), flyout.value ? 0 : 90);
}
const leaveGroup = () => clearTimeout(flyoutOpenTimer);
// While a hover-opened flyout shows, the pointer leaving the icon and every panel closes it after a grace period,
// long enough to cross the gap between the rail and the menu, or between nested menus.
function trackFlyout(event: PointerEvent) {
  const open = flyout.value;
  if (!open || open.pinned || open.focus || event.pointerType !== 'mouse') return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(`.rail-flyout, .nav-group-toggle[aria-controls="${open.key}-menu"]`)) { clearTimeout(flyoutCloseTimer); flyoutCloseTimer = 0; return; }
  if (!flyoutCloseTimer) flyoutCloseTimer = window.setTimeout(() => { flyoutCloseTimer = 0; if (flyout.value === open) flyout.value = null; }, 280);
}
onMounted(() => document.addEventListener('pointermove', trackFlyout, { passive: true }));
onBeforeUnmount(() => { document.removeEventListener('pointermove', trackFlyout); clearTimeout(flyoutOpenTimer); clearTimeout(flyoutCloseTimer); });
function closeFlyout(refocus: boolean) {
  const key = flyout.value?.key;
  clearTimeout(flyoutCloseTimer); flyoutCloseTimer = 0;
  flyout.value = null;
  if (refocus && key) document.querySelector<HTMLElement>(`.nav-group-toggle[aria-controls="${key}-menu"]`)?.focus();
}
// Pages the top bar search can open: the sidebar's own entries for this person, with their group.
const searchPages = computed<SearchPage[]>(() => {
  if (!current.value) return [];
  const href = (item: string) => '/workspaces/' + current.value!.id + '/' + item;
  const top = sections.value.filter((item) => !grouped.includes(item)).map((item) => ({ key: item, label: label(item), href: href(item), icon: item }));
  const inGroups = visibleGroups.value.flatMap((group) => group.items.map((item) => ({ key: item, label: label(item), href: href(item), icon: group.icon, group: group.label })));
  return [...top, ...inGroups];
});
const flyoutGroup = computed(() => visibleGroups.value.find((group) => group.key === flyout.value?.key));
const flyoutItems = computed<FlyoutItem[]>(() => current.value && flyoutGroup.value
  ? flyoutGroup.value.items.map((item) => ({ key: item, label: label(item), href: '/workspaces/' + current.value!.id + '/' + item, current: navPage.value === item }))
  : []);
watch(iconRail, (on) => { if (!on) flyout.value = null; });
// The sidebar (docs/10-navigation-by-role.md): a few pinned pages, then groups under category labels, arranged by the
// work rather than by module. The sidebar lists only the pages in `sections`, which come from the server's role and
// plan check, so each level sees its own menu; a category shows only when the person has a page in it, and a group
// left with one page renders as a plain link. Campaign items are sub-pages of the one campaigns section
// (section/sub-page), so that group shows when the person may open campaigns at all. Messages has no sidebar entry:
// the chat button in the top bar opens it.
type NavGroup = { key: string; label: string; icon: string; items: string[] };
const navPinned = ['command', 'approvals', 'time-clock'];
const navCategories: { key: string; label: string; groups: NavGroup[] }[] = [
  { key: 'work', label: 'Work', groups: [
    { key: 'floor', label: 'Floor', icon: 'calls', items: ['conversations', 'calls', 'call-records'] },
    { key: 'campaigns', label: 'Campaigns', icon: 'campaigns', items: ['campaigns/inbound', 'campaigns/outbound'] },
    { key: 'customers', label: 'Customers', icon: 'crm', items: ['contacts', 'companies', 'prospecting', 'leads'] },
    { key: 'assistants', label: 'Assistants', icon: 'agents', items: ['agents'] }] },
  { key: 'insights', label: 'Insights', groups: [
    { key: 'reports', label: 'Reports', icon: 'analytics', items: ['analytics', 'quality', 'performance', 'exports'] }] },
  { key: 'people', label: 'People', groups: [
    { key: 'team', label: 'Team', icon: 'members', items: ['members', 'directory', 'teams'] },
    { key: 'time-pay', label: 'Time & pay', icon: 'schedule', items: ['schedule', 'schedule-templates', 'attendance', 'pay-periods', 'hr-rules'] },
    { key: 'incentives', label: 'Incentives', icon: 'finance', items: ['points', 'quotes', 'rules'] }] },
  { key: 'admin', label: 'Admin', groups: [
    { key: 'settings', label: 'Settings', icon: 'settings', items: ['general', 'integrations', 'approval-rules', 'system-logs'] }] }
];
const navSection = (item: string) => item.split('/')[0]!;
// A profile page has no sidebar entry of its own: it belongs to Settings › Approvals.
const grouped = [...navCategories.flatMap((category) => category.groups.flatMap((group) => group.items.map(navSection))), 'approval-profiles'];
const pinnedItems = computed(() => navPinned.filter((item) => sections.value.includes(item)));
const visibleCategories = computed(() => navCategories.map((category) => ({ ...category,
  groups: category.groups.map((group) => ({ ...group, items: group.items.filter((item) => sections.value.includes(navSection(item))) })).filter((group) => group.items.length) }))
  .filter((category) => category.groups.length));
// Groups that open a tree (or, in the icon rail, a flyout); a one-page group is a link and is left out.
const visibleGroups = computed(() => visibleCategories.value.flatMap((category) => category.groups).filter((group) => group.items.length > 1));
// The sidebar entry for the open page: a campaign's own page marks the list of its direction.
const navPage = computed(() => section.value === 'approval-profiles' ? 'approval-rules' : section.value !== 'campaigns' ? section.value
  : campaignView.value ? 'campaigns/' + campaignView.value : detail.value ? 'campaigns/' + detail.value.campaign.direction : section.value);
const holdsCurrent = (group: NavGroup) => group.items.some((item) => item === navPage.value || navSection(item) === section.value);
// Accordion: one group open at a time, remembered per browser like the rail collapse. Opening a page opens its group.
const navOpenKey = 'cc:nav-open';
// My time's status, shared from the header chip (web/MyTimeChip.vue) with the user menu's dot and status row.
const myTime = ref<TimeStatus | null>(null);
const openGroup = ref<string | null>(readNavOpen());
function readNavOpen() { try { return localStorage.getItem(navOpenKey); } catch { return null; } }
function setOpenGroup(key: string | null) {
  openGroup.value = key;
  try { if (key) localStorage.setItem(navOpenKey, key); else localStorage.removeItem(navOpenKey); } catch { /* this page view only */ }
}
// Keyed on a string, not the groups array: `sections` is rebuilt whenever the workspace context refreshes, and reacting
// to that would close the group the person just opened. Only a new page or a different set of groups reopens one.
watch(() => navPage.value + '|' + visibleGroups.value.map((group) => group.key).join(), () => {
  const holder = visibleGroups.value.find(holdsCurrent); if (holder) setOpenGroup(holder.key);
}, { immediate: true });
// Once the opening animation ends, bring the whole group into view, centred, unless it is already fully visible, so a
// click near the top never moves the list.
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function revealGroup(key: string) {
  window.setTimeout(() => {
    const group = document.querySelector<HTMLElement>(`.nav-group[data-group="${key}"]`);
    const list = group?.closest('nav');
    if (!group || !list || openGroup.value !== key) return;
    const box = group.getBoundingClientRect(), view = list.getBoundingClientRect();
    const covered = parseFloat(getComputedStyle(list).scrollPaddingBottom) || 0;
    if (box.top >= view.top && box.bottom <= view.bottom - covered) return;
    group.scrollIntoView({ block: 'center', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
  }, reducedMotion.matches ? 0 : 210);
}
// The plan card is for the people who manage the workspace; other roles cannot change the plan.
const showPlan = computed(() => !!current.value?.permissions.includes('members'));
// The plan card can be closed for the rest of the sign-in; signing in again (or out) brings it back.
const planKey = 'cc:plan-hidden:';
const planHiddenFor = ref<string | null>(readPlanHidden());
const planHidden = computed(() => !!person.value && planHiddenFor.value === person.value.id);
function readPlanHidden() {
  try { return Object.keys(localStorage).find((key) => key.startsWith(planKey))?.slice(planKey.length) ?? null; } catch { return null; }
}
function hidePlan() {
  if (!person.value) return;
  planHiddenFor.value = person.value.id;
  try { localStorage.setItem(planKey + person.value.id, '1'); } catch { /* hidden for this page view only */ }
}
function showPlanAgain() {
  planHiddenFor.value = null;
  try { Object.keys(localStorage).filter((key) => key.startsWith(planKey)).forEach((key) => localStorage.removeItem(key)); } catch { /* nothing stored */ }
}
// Admins have member profiles; find this person's slug in the roster and open it.
async function openOwnProfile() {
  const tenant = current.value?.id;
  await run(async () => {
    const roster = await api<Member[]>(path('members'), 'GET');
    const me = roster.find((member) => member.id === person.value?.id);
    if (me?.slug && tenant === current.value?.id) navigate(pageUrl('members', me.slug));
    else toast.error('Your member profile could not be found.');
  });
}
// The Command Center chat belongs to one workspace: switching workspace or person starts a fresh one.
watch(() => current.value?.id, (id) => { if (id && id !== assistant.tenant) resetAssistant(id); });
// Other pages show the active conversation as a floating chat.
const showDock = computed(() => view.value === 'workspace' && !!current.value && section.value !== 'command'
  && assistant.tenant === current.value.id && (assistant.turns.length > 0 || assistant.thinking || assistant.summoned));
// The header's Assistant button: on the Command Center it goes to the message box, elsewhere it opens the floating chat
// over the page, which the assistant can then explain.
function summonAssistant() {
  if (section.value === 'command') { document.getElementById('assistant-input')?.focus(); return; }
  openAssistant();
}
async function openDrawer() {
  drawerOpen.value = true;
  document.documentElement.classList.add('drawer-lock');
  await nextTick();
  (drawer.value?.querySelector<HTMLElement>('nav a[aria-current]') ?? drawer.value?.querySelector<HTMLElement>('a, button'))?.focus();
}
function closeDrawer(returnFocus = true) {
  if (!drawerOpen.value) return;
  drawerOpen.value = false;
  document.documentElement.classList.remove('drawer-lock');
  if (returnFocus) void nextTick(() => menuButton.value?.focus());
}
const drawerKeydown = (event: KeyboardEvent) => { if (event.key === 'Escape' && drawerOpen.value) { event.preventDefault(); closeDrawer(); } };

// The browser has already moved; with unsaved changes, step back to where we were while the question is open,
// then follow the person's answer.
const historyChanged = async () => {
  // In-page links on the home page (#pricing and so on) change only the hash: nothing to load.
  if (view.value === 'home' && location.pathname === '/' && !location.search) return;
  if (!dirty.value) { void route(true); return; }
  const target = location.pathname + location.search;
  history.pushState(null, '', lastRoute);
  if (!(await confirmDiscard())) return;
  dirty.value = false;
  history.pushState(null, '', target);
  void route(true);
};
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (dirty.value) { event.preventDefault(); event.returnValue = true; }
};
onMounted(() => {
  window.addEventListener('popstate',historyChanged);
  window.addEventListener('beforeunload',beforeUnload);
  document.addEventListener('visibilitychange',recheckAccess);
  // With live updates, access changes arrive as a signal instead.
  accessTimer = window.setInterval(() => { if (!isLive()) void recheckAccess(); }, 8000);
  document.addEventListener('visibilitychange', pageVisible);
  syncNarrow();
  callTimer = window.setInterval(refreshCalls, 5000);
  clockTimer = window.setInterval(() => { if (section.value === 'calls' || (section.value === 'campaigns' && !itemId.value)) now.value = Date.now(); }, 1000);
  narrowQuery.addEventListener('change', syncNarrow);
  document.addEventListener('keydown', drawerKeydown);
  void route();
});
onBeforeUnmount(() => {
  pending.value?.abort();
  window.clearInterval(accessTimer);
  document.removeEventListener('visibilitychange', pageVisible);
  stopLive();
  window.removeEventListener('popstate',historyChanged);
  window.removeEventListener('beforeunload',beforeUnload);
  document.removeEventListener('visibilitychange',recheckAccess);
  narrowQuery.removeEventListener('change', syncNarrow);
  window.clearInterval(callTimer);
  window.clearInterval(clockTimer);
  document.removeEventListener('keydown', drawerKeydown);
  document.documentElement.classList.remove('drawer-lock');
});
</script>


<template>
  <a class="skip" href="#main">Skip to content</a>

  <Home v-if="view === 'home'" @go="navigate" />
  <Signup v-else-if="view === 'signup'" :plan="signupPlan" @go="navigate" />
  <AccountFlow v-else-if="view === 'account'" :key="accountMode" :mode="accountMode" @go="navigate" />
  <SignIn v-else-if="view === 'login'" v-model:user="signIn.user" v-model:password="signIn.password" :busy="busy" :error="error" @submit="login" @go="navigate" />

  <div v-else-if="(view === 'workspace' && current) || view === 'platform'" class="shell" :class="{ 'rail-collapsed': iconRail }" :inert="createDrawer || !!bargeOpen || !!quick || !!edit || !!scoring || settingsDrawer || !!enriching || assistant.historyOpen">
    <Teleport v-if="current" to="body">
      <Transition name="slide">
        <div v-if="scoring && section === 'quality'" class="panel-layer">
          <QualityReview :tenant="current.id" :item="scoring" :criteria="criteria" :busy="busy"
            @dirty="dirty = true" @close="closeScoring" @save="submitScore" />
        </div>
      </Transition>
      <Transition name="slide">
        <div v-if="bargeOpen && section === 'calls'" class="panel-layer">
          <BargePanel :tenant="current.id" :call-id="bargeOpen" :busy="busy" @close="closeBarge"
            @leave="bargeCall({ id: bargeOpen, agent: floor?.calls.find((item) => item.id === bargeOpen)?.agent ?? null }, false)" />
        </div>
      </Transition>
      <Transition name="slide">
        <div v-if="quick" class="panel-layer">
          <QuickDetails :tenant="current.id" :target="quick" :permissions="current.permissions" :queue="quickQueue" :evaluation="quickEvaluation" :agent="quickAgent"
            @close="closeQuick" @navigate="quickNavigate" @open="openQuick" />
        </div>
      </Transition>
      <Transition name="slide">
        <div v-if="edit" class="panel-layer">
          <QuickEdit :tenant="current.id" :target="edit" :permissions="current.permissions" @close="edit = undefined" @saved="editSaved" />
        </div>
      </Transition>
      <Transition name="slide">
        <div v-if="enriching" class="panel-layer">
          <EnrichPanel :tenant="current.id" :people="enriching" @close="enriching = undefined" @applied="enrichApplied" @navigate="enrichNavigate" />
        </div>
      </Transition>
      <!-- Create forms open in the shared drawer (docs/UI-STANDARDS.md): never inline above a list. -->
      <Transition name="slide">
        <div v-if="creating && section === 'contacts'" class="panel-layer">
          <QuickView title="New contact" :problem="error" @close="cancelCreate">
                <form id="contact-create-form" class="side-form create-form" @input="dirty = true" @submit.prevent="createContact">
                  <div class="form-grid">
                    <label>Full name<span class="field-icon"><Icon name="human" /><input v-model="contactForm.name" required maxlength="120" autocomplete="off" placeholder="Ana Cruz"></span></label>
                    <label>Phone<span class="field-icon"><Icon name="calls" /><input v-model="contactForm.phone" required inputmode="tel" maxlength="30" placeholder="+1 (555) 010-0142"></span></label>
                    <label>Email <span class="hint">optional</span><span class="field-icon"><Icon name="mail" /><input v-model="contactForm.email" type="email" maxlength="254" placeholder="name@company.com"></span></label>
                    <label>Company <span class="hint">optional</span><span class="field-icon"><Icon name="tenants" /><input v-model="contactForm.company" maxlength="120"></span></label>
                    <label>Job title <span class="hint">optional</span><span class="field-icon"><Icon name="hr" /><input v-model="contactForm.title" maxlength="120"></span></label>
                    <label>Segment<UiSelect v-model="contactForm.segment" label="Segment" :options="segmentOptions" /></label>
                  </div>
                </form>
            <template #footer>
              <button class="ghost" type="button" @click="cancelCreate">Cancel</button>
              <button class="primary" type="submit" form="contact-create-form" :disabled="busy">Add contact</button>
            </template>
          </QuickView>
        </div>
      </Transition>
      <Transition name="slide">
        <div v-if="creating && section === 'campaigns' && board" class="panel-layer">
          <QuickView title="New campaign" :problem="error" wide @close="cancelCreate">
            <template #eyebrow>{{ campaignChannels.find((item) => item.key === campaignForm.direction)?.label }}</template>
                <form id="campaign-create-form" class="side-form create-form" @input="dirty = true" @submit.prevent="createCampaign">
                  <div class="form-grid">
                    <label>Campaign name<span class="field-icon"><Icon name="campaigns" /><input v-model="campaignForm.name" required maxlength="80" :placeholder="campaignForm.direction === 'inbound' ? 'Billing hotline' : 'Plan renewal reminders'"></span></label>
                    <label>{{ campaignForm.direction === 'inbound' ? 'Queue that answers' : 'Report under queue' }}
                      <UiSelect v-model="campaignForm.queueId" label="Queue" required :options="board.queues.map((queue) => ({ value: queue.id, label: queue.name, icon: 'inbound' }))" /></label>
                    <label v-if="campaignForm.direction === 'inbound'">Number callers dial<span class="field-icon"><Icon name="calls" /><input v-model="campaignForm.number" required inputmode="tel" maxlength="30" placeholder="+1 (555) 010-2400"></span></label>
                    <label v-else>Lines at once<span class="field-icon"><Icon name="outbound" /><input v-model.number="campaignForm.pacing" required type="number" min="1" max="20"></span></label>
                  </div>
                  <fieldset class="switch-group">
                    <legend>{{ campaignForm.direction === 'inbound' ? 'Who answers' : 'Who dials' }}</legend>
                    <UiSwitch v-model="formUsesAi" :label="campaignForm.direction === 'inbound' ? 'AI agents answer' : 'AI agents dial'"
                      :detail="campaignForm.direction === 'inbound' ? 'A voice assistant takes the call.' : 'An assistant places the calls.'"
                      :disabled="formUsesAi && !formUsesHumans" :title="formUsesAi && !formUsesHumans ? 'Turn on human agents first: one of the two must stay on.' : undefined" />
                    <UiSwitch v-model="formUsesHumans" :label="campaignForm.direction === 'inbound' ? 'Human agents answer' : 'Human agents dial'"
                      :detail="campaignForm.direction === 'inbound' ? 'Agents on the queue take calls.' : 'Agents on the campaign team call people.'"
                      :disabled="formUsesHumans && !formUsesAi" :title="formUsesHumans && !formUsesAi ? 'Turn on AI agents first: one of the two must stay on.' : undefined" />
                    <p class="hint switch-summary">{{ modeLabels[campaignForm.direction][campaignForm.agentMode] }}{{ campaignForm.agentMode === 'blended' && campaignForm.direction === 'outbound' ? ': AI places the calls humans cannot take.' : '.' }}</p>
                  </fieldset>
                  <template v-if="campaignForm.direction === 'outbound'">
                    <label v-if="campaignForm.agentMode !== 'human'">AI agent that dials
                      <UiSelect v-model="campaignForm.aiAgentId" label="AI agent" required :options="board.aiAgents.map((bot) => ({ value: bot.id, label: bot.name, detail: bot.purpose, icon: 'ai' }))" /></label>
                    <label>Who to call: a prospect list from the CRM
                      <UiSelect v-model="campaignForm.prospectListId" label="Prospect list" required :options="board.prospectLists.map((item) => ({ value: item.id, label: item.name, detail: item.callable + ' callable', icon: 'prospecting' }))" />
                      <span class="hint">People marked do not call are left out. <a :href="'/workspaces/' + current.id + '/prospecting'" @click.prevent="navigate('/workspaces/' + current.id + '/prospecting')">Build a list in Prospecting</a></span></label>
                  </template>
                </form>
            <template #footer>
              <button class="ghost" type="button" @click="cancelCreate">Cancel</button>
              <button class="primary" type="submit" form="campaign-create-form" :disabled="busy">Save as draft</button>
            </template>
          </QuickView>
        </div>
      </Transition>
    </Teleport>
    <div v-if="narrow && drawerOpen" class="drawer-backdrop" aria-hidden="true" @click="closeDrawer()"></div>
    <aside id="workspace-menu" ref="drawer" class="rail" :class="{ open: drawerOpen }" :inert="narrow && !drawerOpen"
      :role="narrow ? 'dialog' : undefined" :aria-modal="narrow && drawerOpen ? 'true' : undefined" :aria-label="narrow ? 'Menu' : undefined">
      <button v-if="narrow" type="button" class="ghost icon-button drawer-close" aria-label="Close menu" @click="closeDrawer()"><Icon name="close" /></button>
      <a class="wordmark rail-brand" href="/?choose=1" aria-label="Contact Center Pro, choose a workspace" @click.prevent="navigate('/?choose=1')"><BrandLogo /><img class="rail-mark" :src="brandMark" alt="" width="34" height="34" decoding="async"></a>
      <WorkspaceSwitcher v-if="current" :workspaces="workspaces.map((item) => ({ id: item.id, name: item.displayName, role: roleLabel(item.role), tone: tone(item.id) }))" :current-id="current.id"
        @workspace="(id) => navigate('/workspaces/' + id + '/command')" @all="navigate('/?choose=1')" />
      <p v-if="!current" class="rail-scope" :title="iconRail ? 'Platform console' : undefined"><Icon name="platform" /><span class="nav-label">Platform console</span></p>
      <nav v-if="!current" v-overlay-scroll aria-label="Platform">
        <a v-for="page in platformPages" :key="page" :href="platformUrl(page)" :aria-current="view === 'platform' && platformPage === page ? 'page' : undefined"
          @click.prevent="navigate(platformUrl(page))" :title="iconRail ? platformPageLabels[page] : undefined"><Icon :name="platformIcons[page]" /><span class="nav-label">{{ platformPageLabels[page] }}</span></a>
      </nav>
      <nav v-else v-overlay-scroll aria-label="Workspace">
        <a v-for="item in pinnedItems" :key="item" :href="'/workspaces/' + current.id + '/' + item" :aria-current="section === item ? 'page' : undefined"
          @click.prevent="navigate('/workspaces/' + current.id + '/' + item)" :title="iconRail ? label(item) : undefined"><Icon :name="item" /><span class="nav-label">{{ label(item) }}</span><span v-if="item === 'approvals' && approvalState.toReview" class="nav-count" :aria-label="approvalState.toReview + ' waiting on you'">{{ approvalState.toReview > 99 ? '99+' : approvalState.toReview }}</span></a>
        <div v-for="category in visibleCategories" :key="category.key" class="nav-category" role="group" :aria-labelledby="'nav-category-' + category.key">
          <p :id="'nav-category-' + category.key" class="nav-category-label">{{ category.label }}</p>
          <template v-for="group in category.groups" :key="group.key">
          <a v-if="group.items.length === 1" :href="'/workspaces/' + current.id + '/' + group.items[0]" :aria-current="navPage === group.items[0] ? 'page' : undefined"
            @click.prevent="navigate('/workspaces/' + current.id + '/' + group.items[0])" :title="iconRail ? label(group.items[0]!) : undefined"><Icon :name="group.icon" /><span class="nav-label">{{ label(group.items[0]!) }}</span></a>
          <div v-else class="nav-group" :class="{ open: openGroup === group.key }" :data-group="group.key">
            <button type="button" class="nav-group-toggle" :class="{ 'has-current': holdsCurrent(group), 'flyout-open': flyout?.key === group.key }"
              :aria-expanded="iconRail ? flyout?.key === group.key : openGroup === group.key" :aria-controls="group.key + '-menu'" :aria-haspopup="iconRail ? 'menu' : undefined"
              @click="toggleGroup(group.key, $event)" @pointerenter="hoverGroup(group.key, $event)" @pointerleave="leaveGroup">
              <Icon :name="group.icon" /><span class="nav-label">{{ group.label }}</span><span v-if="holdsCurrent(group) && openGroup !== group.key" class="nav-dot" aria-hidden="true"></span><svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 3 7.5 6 4.5 9" /></svg>
            </button>
            <!-- The tree's lines are drawn by CSS on each row (style.css, "Sidebar tree"), so they grow with the open animation. -->
            <div :id="group.key + '-menu'" class="nav-sub-wrap" :inert="iconRail || openGroup !== group.key">
              <div class="nav-sub">
                <a v-for="item in group.items" :key="item" :href="'/workspaces/' + current.id + '/' + item" :aria-current="navPage === item ? 'page' : undefined"
                  @click.prevent="navigate('/workspaces/' + current.id + '/' + item)">{{ label(item) }}</a>
              </div>
            </div>
          </div>
          </template>
        </div>
        <a v-if="person?.platform.length" href="/platform" class="nav-platform" :title="iconRail ? 'Platform console' : undefined" @click.prevent="navigate('/platform')"><Icon name="platform" /><span class="nav-label">Platform console</span></a>
      </nav>
      <div v-if="current && showPlan && !planHidden" ref="planCard" class="plan-card">
        <button class="ghost icon-button plan-close" type="button" aria-label="Hide plan details until next sign-in" title="Hide until next sign-in" @click="hidePlan"><Icon name="close" /></button>
        <p class="plan-name">{{ title(current.plan) }} plan</p>
        <p class="plan-meta">Up to {{ current.seats }} active members</p>
        <ul v-if="lockedModules.length" class="plan-locked" aria-label="Not included in this plan">
          <li v-for="item in lockedModules" :key="item"><Icon name="lock" />{{ label(item) }}</li>
        </ul>
        <p v-else class="plan-meta">Every module is included.</p>
      </div>
      <UserMenu v-if="person" :subject="person.subject" :name="person.name" :first-name="person.firstName" :busy="busy" :can-profile="!!current?.permissions.includes('members')"
        :role="current ? roleLabel(current.role) : null" :status="current && sections.includes('time-clock') ? myTime : null" @time="navigate(pageUrl('time-clock'))"
        :can-settings="!!current?.permissions.includes('settings')" @profile="openOwnProfile" @settings="navigate('/workspaces/' + current!.id + '/general')" @sign-out="logout" />
    </aside>
    <Teleport to="body">
      <RailFlyout v-if="flyout && iconRail && flyoutGroup" :key="flyout.key" :items="flyoutItems" :anchor="flyout.anchor" :title="flyoutGroup.label" :focus-first="flyout.focus"
        @navigate="(href) => { flyout = null; navigate(href); }" @close="closeFlyout" />
    </Teleport>
    <button v-if="!narrow" type="button" class="rail-toggle" aria-controls="workspace-menu" :aria-expanded="!railCollapsed"
      :aria-label="railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'" :title="railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'" @click="setRail(!railCollapsed)">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path class="bar bar-top" d="M4 6h12" /><path class="bar bar-mid" d="M4 10h12" /><path class="bar bar-bottom" d="M4 14h12" /></svg>
    </button>

    <div class="stage" :inert="narrow && drawerOpen">
      <header class="stage-head">
        <button v-if="narrow" ref="menuButton" type="button" class="ghost icon-button menu-button" aria-label="Open menu" aria-controls="workspace-menu"
          :aria-expanded="drawerOpen" @click="openDrawer"><Icon name="menu" /></button>
        <template v-if="!current">
          <p class="crumbs"><span>Platform</span><span aria-hidden="true">/</span><span>{{ platformPageLabels[platformPage] }}</span></p>
          <div class="head-actions"><p class="role-chip"><span class="dot" aria-hidden="true"></span>{{ person?.platform.map((item) => platformLabels[item] ?? item).join(' · ') }}</p></div>
        </template>
        <template v-else>
        <p class="crumbs"><span>{{ current.displayName }}</span><span aria-hidden="true">/</span><span>{{ label(section) }}</span><template v-if="campaignView"><span aria-hidden="true">/</span><span>{{ label('campaigns/' + campaignView) }}</span></template><template v-if="crumb || detail"><span aria-hidden="true" class="hide-sm">/</span><span class="crumb-item hide-sm">{{ detail ? detail.campaign.name : crumb }}</span></template></p>
        <!-- One plain row of icon actions (docs/UI-STANDARDS.md, "Top bar"): search, Assistant, dialer, chats, notifications, and My time last (the theme is in the user menu), at the far right. -->
        <div class="head-actions"><p v-if="trialDays !== null" class="role-chip trial-chip" :title="'Trial ends ' + new Date(current.trialEndsAt!).toLocaleDateString()">Trial · {{ trialDays === 1 ? '1 day' : trialDays + ' days' }} left</p><CommandSearch :key="'search-' + current.id" :tenant="current.id" :sections="sections" :pages="searchPages" :url="pageUrl" @navigate="navigate" /><button type="button" class="ghost icon-button head-assistant" aria-label="Assistant" :aria-expanded="section === 'command' ? undefined : showDock && assistant.dock === 'open'" data-tip="Assistant: ask about anything, or about this page" @click="summonAssistant"><Icon name="ai" /></button><Dialer :key="'dialer-' + current.id" :tenant="current.id" /><ChatList :tenant="current.id" @navigate="navigate" /><NotificationBell @navigate="openLink" /><MyTimeChip v-if="sections.includes('time-clock')" :key="'my-time-' + current.id" :tenant="current.id" :page-url="pageUrl('time-clock')" @navigate="navigate" @status="(status) => myTime = status" /></div>
        </template>
      </header>

      <main v-if="current" id="main" ref="main" tabindex="-1" class="content">
        <Transition name="page" mode="out-in">
        <div :key="section + '/' + (campaignView || itemId)" class="page">
        <CampaignHead v-if="detail && !profile" :tenant="current.id" :detail="detail" :status-label="campaignStatus[detail.campaign.status]"
          :mode-label="modeLabels[detail.campaign.direction][detail.campaign.agentMode] + (detail.campaign.aiAgent ? ` · ${detail.campaign.aiAgent}` : '')"
          :dirty="dirty" :back-url="campaignListUrl(detail.campaign.direction)" @navigate="navigate" @drawer="(open) => settingsDrawer = open" @team="openCampaignTab('team')"
          :status-busy="campaignStatusBusy" @status="onDetailStatus" />
        <div v-else-if="!profile && section !== 'command' && section !== 'companies' && section !== 'schedule-templates' && !hrSections.includes(section) && !attendanceSections.includes(section) && !payrollSections.includes(section)" class="page-head">
          <div>
            <p v-if="detail" class="back"><a :href="campaignListUrl(detail.campaign.direction)" @click.prevent="navigate(campaignListUrl(detail!.campaign.direction))">← {{ label('campaigns/' + detail.campaign.direction) }} campaigns</a></p>
            <h1>{{ detail ? detail.campaign.name : campaignView ? label('campaigns/' + campaignView) + ' campaigns' : label(section) }}</h1>
            <p v-if="section === 'messages'" class="subtitle">Direct messages with the people in this workspace. Only the two of you can read them.</p>
            <p v-else-if="section === 'command'" class="subtitle">Live figures for {{ current.role === 'agent' ? 'your work' : 'the workspace' }}, and an assistant that answers from the data your role can see.</p>
            <p v-else-if="section === 'analytics'" class="subtitle">{{ analyticsScope || 'Figures for what your role covers.' }}</p>
            <p v-else-if="section === 'conversations'" class="subtitle">{{ records.length }} {{ current.role === 'agent' ? 'assigned to you' : 'in this workspace' }}</p>
            <p v-else-if="section === 'exports'" class="subtitle">CSV snapshots of conversation totals. Only you can download the reports you request.</p>
            <p v-else-if="section === 'members'" class="subtitle">Invite people, change roles and remove access, and set who can use the dialer.</p>
            <p v-else-if="section === 'general'" class="subtitle">The workspace name and what its plan includes.</p>
            <p v-else-if="section === 'agents'" class="subtitle">{{ current.permissions.includes('ai_manage') ? 'Agents the Command Center can hand tasks to. They read only what the person asking may see.' : 'Agents the Command Center can hand your questions to. They read only what you can see.' }}</p>
            <p v-else-if="section === 'integrations'" class="subtitle">{{ integrationSubtitle }}</p>
            <p v-else-if="section === 'approvals'" class="subtitle">Changes waiting for your sign-off, and the ones you asked for.</p>
            <p v-else-if="section === 'approval-rules'" class="subtitle">Choose which changes need sign-off before they apply, and who signs off. Anything without a rule applies at once.</p>
            <p v-else-if="section === 'system-logs'" class="subtitle">Every AI run and platform action in this workspace, as traces you can open step by step.</p>
            <p v-else-if="section === 'call-records'" class="subtitle">{{ current.role === 'agent' ? 'A record of every call you handled.' : 'A record of every call: who, when, how long, how it ended and what it cost.' }}</p>
            <p v-else-if="section === 'calls'" class="subtitle">{{ current.role === 'agent' ? 'Your live calls and the state of the floor.' : 'Every live call, agent and queue. ' + (live.status === 'live' ? 'Updates live.' : 'Refreshes every 5 seconds.') }}</p>
            <p v-else-if="section === 'quality'" class="subtitle">{{ current.role === 'agent' ? 'Scorecards from quality reviews of your calls.' : 'Score closed conversations and track quality across the team.' }}</p>
            <p v-else-if="section === 'contacts'" class="subtitle">{{ people.length }} people · {{ people.filter((item) => item.doNotCall).length }} do not call</p>
            <p v-else-if="section === 'prospecting'" class="subtitle">Build lists of people to call. Outbound campaigns dial a list, and a list can turn into leads.</p>
            <p v-else-if="section === 'leads'" class="subtitle">People with buying interest, from campaigns, prospecting and the team.</p>
            <p v-else-if="detail" class="subtitle">{{ detail.campaign.direction === 'inbound' ? 'Inbound' : 'Outbound' }} · {{ detail.campaign.queue }} · managed by {{ detail.campaign.manager.name }}</p>
            <p v-else-if="section === 'campaigns' && current.role === 'agent'" class="subtitle">The {{ campaignView }} campaigns you work, on your own or with your team.</p>
            <p v-else-if="campaignView === 'inbound'" class="subtitle">Published numbers that queue callers for AI or human agents to answer. Nothing is dialed out.</p>
            <p v-else-if="campaignView === 'outbound'" class="subtitle">Contact lists that AI or human agents dial in bulk, at the pace you set.</p>
            <p v-else-if="section === 'performance'" class="subtitle">Volume, resolution, handle time and quality for every agent.</p>
            <p v-else-if="section === 'points'" class="subtitle">Qualifying points each human agent earned in a period, and the incentive they are worth.</p>
            <p v-else-if="section === 'quotes'" class="subtitle">Incentive quotes for human agents. Drafts can be refreshed; approved quotes are final.</p>
            <p v-else-if="section === 'rules'" class="subtitle">How many points each kind of work earns, what a point is worth, and when an agent qualifies.</p>
          </div>
          <div v-if="section === 'contacts' && crmCanManage" class="actions">
            <button class="primary" type="button" @click="creating = true">New contact</button>
          </div>
          <span v-else-if="detail" class="status" :class="'camp-' + detail.campaign.status">{{ campaignStatus[detail.campaign.status] }}</span>
          <div v-else-if="campaignView === 'inbound' && board?.canManage" class="actions">
            <button class="primary" type="button" @click="openCampaignForm('inbound')"><Icon name="plus" />New inbound campaign</button>
          </div>
          <div v-else-if="campaignView === 'outbound' && board?.canManage" class="actions">
            <NewCampaignMenu :channels="outboundChannels" @choose="openCampaignForm" />
          </div>
          <div v-else-if="section === 'exports'" class="actions">
            <button class="ghost" type="button" @click="route()">Refresh</button>
            <button class="primary" type="button" :disabled="busy" @click="requestExport">Request report</button>
          </div>
        </div>

        <p v-if="error" class="alert" role="alert">{{ error }} <button class="ghost small" @click="route()">Retry</button></p>

        <div v-if="loadingSection" class="skeleton" role="status"><span class="sr-only">Loading {{ section }}…</span><i></i><i></i><i></i></div>

        <Hr v-else-if="hrSections.includes(section)" :tenant="current.id" :page="section as 'directory' | 'teams' | 'schedule'" :slug="itemId" @navigate="navigate" @title="(name) => crumb = name" @drawer="(open) => settingsDrawer = open" />
        <Attendance v-else-if="attendanceSections.includes(section)" :tenant="current.id" :page="section as 'time-clock' | 'attendance'" @drawer="(open) => settingsDrawer = open" @navigate="navigate" />
        <ScheduleTemplateProfile v-else-if="section === 'schedule-templates' && itemId" :key="'schedule-template-' + itemId" :tenant="current.id" :slug="itemId" :url="pageUrl" @navigate="navigate" @title="(name) => crumb = name" @drawer="(open) => settingsDrawer = open" />
        <ScheduleTemplates v-else-if="section === 'schedule-templates'" :key="'schedule-templates-' + current.id" :tenant="current.id" :url="pageUrl" @navigate="navigate" @drawer="(open) => settingsDrawer = open" />
        <Payroll v-else-if="payrollSections.includes(section)" :tenant="current.id" :page="section as 'pay-periods' | 'hr-rules'" :slug="itemId" @navigate="navigate" @title="(name) => crumb = name" @drawer="(open) => settingsDrawer = open" />
        <Messages v-else-if="section === 'messages'" :tenant="current.id" :slug="itemId" @navigate="navigate" />
        <CommandCenter v-else-if="section === 'command' && !error" :workspace="current" :first-name="person?.firstName || person?.name || ''" :sections="sections" @navigate="navigate" />

        <ContactPage v-else-if="profile && section === 'contacts'" :key="profileRevision" :tenant="current.id" :slug="itemId" @navigate="navigate" @quick="openQuick" @enrich="openEnrich" @title="(name) => crumb = name" @drawer="(open) => settingsDrawer = open" />
        <CompanyPage v-else-if="profile && section === 'companies'" :key="profileRevision" :tenant="current.id" :slug="itemId" @navigate="navigate" @quick="openQuick" @enrich="openEnrich" @title="(name) => crumb = name" @drawer="(open) => settingsDrawer = open" />
        <Companies v-else-if="section === 'companies'" :tenant="current.id" @navigate="navigate" />
        <LeadPage v-else-if="profile && section === 'leads'" :key="profileRevision" :tenant="current.id" :slug="itemId" @navigate="navigate" @edit="openEdit" @title="(name) => crumb = name" />
        <MemberPage v-else-if="profile && section === 'members'" :key="profileRevision" :tenant="current.id" :slug="itemId" @navigate="navigate" @edit="openEdit" @title="(name) => crumb = name" />

        <Analytics v-else-if="section === 'analytics'" :key="current.id" :tenant="current.id" @scope="(text: string) => analyticsScope = text" />

        <template v-else-if="section === 'conversations'">
          <div v-if="records.length" class="filters" role="group" aria-label="Filter by status">
            <button v-for="key in (['all','open','pending','closed'] as const)" :key="key" type="button" class="filter" :aria-pressed="filter === key" @click="filter = key">
              {{ key === 'all' ? 'All' : title(key) }}<span>{{ recordTotals[key] }}</span>
            </button>
          </div>
          <div v-if="visibleRecords.length" class="table-wrap bleed"><table v-cards class="inbox">
            <thead><tr>
              <th scope="col">Conversation</th><th scope="col">Queue</th><th scope="col" class="hide-sm">Opened</th>
              <th scope="col">Status</th><th v-if="current.permissions.includes('assign')" scope="col">Assignee</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th>
            </tr></thead>
            <tbody><tr v-for="record in visibleRecords" :key="record.id">
              <td><span class="subject">{{ record.subject }}</span><span class="meta"><span class="mono">#{{ record.id.slice(0,8) }}</span><span v-if="record.channel">{{ title(record.channel) }}</span><span class="show-sm">{{ ago(record.openedAt) }}</span></span></td>
              <td><span class="queue-tag">{{ record.queue }}</span></td>
              <td class="hide-sm muted"><time :datetime="record.openedAt" :title="stamp(record.openedAt)">{{ ago(record.openedAt) }}</time></td>
              <td v-if="current.permissions.includes('update')" class="cell-select with-dot" :class="'ink-' + record.status">
                <UiSelect variant="cell" :label="'Status for ' + record.subject" :model-value="record.status" :options="conversationStatusOptions" :disabled="busy" @change="(value) => saveStatus(value, record)" />
              </td>
              <td v-else><span class="status" :class="'is-' + record.status">{{ title(record.status) }}</span></td>
              <td v-if="current.permissions.includes('assign')" class="cell-select">
                <UiSelect variant="cell" :label="'Assignee for ' + record.subject" :title="assigneeName(record.assignedUserId)" :model-value="record.assignedUserId ?? ''" :options="assigneeOptions" :disabled="busy" @change="(value) => saveAssignment(value, record)" />
              </td>
              <td class="view-col"><span class="view-actions"><button v-if="current.permissions.includes('update')" class="view-button" type="button" :aria-label="'Quick edit ' + record.subject" data-tip="Quick edit" @click="openEdit({ kind: 'conversation', id: record.id })"><Icon name="edit" /></button><button class="view-button" type="button" :aria-label="'Quick view of ' + record.subject" data-tip="Quick view" @click="openQuick({ kind: 'conversation', id: record.id })"><Icon name="view" /></button></span></td>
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

        <CallRecords v-else-if="section === 'call-records'" :key="current.id" :tenant="current.id" />
        <template v-else-if="section === 'calls' && floor && floorStats">
          <div v-if="floor.me" class="my-status">
            <div>
              <p class="label-sm">Your status</p>
              <p class="my-state"><span class="state" :class="'st-' + floor.me.state">{{ stateLabels[floor.me.state] }}</span><span class="muted">{{ clock(since(floor.me.since)) }}</span></p>
            </div>
            <div class="filters" role="group" aria-label="Set your status">
              <button v-for="state in ['available','break','training','offline']" :key="state" type="button" class="filter"
                :aria-pressed="floor.me.state === state" :disabled="busy || floor.me.onCall" @click="setMyState(state)">{{ stateLabels[state] }}</button>
            </div>
            <p v-if="floor.me.onCall" class="muted small-text">You can change your status after this call.</p>
          </div>

          <dl class="kpis six">
            <div class="kpi"><dt>Live calls</dt><dd>{{ floorStats.talking }}</dd><span class="kpi-note">{{ floorStats.humans.filter((a) => a.state === 'available').length }} humans free</span></div>
            <div class="kpi" :class="{ 'kpi-open': floorStats.waiting }"><dt>Waiting</dt><dd>{{ floorStats.waiting }}</dd><span class="kpi-note">longest {{ clock(floorStats.longest) }}</span></div>
            <div class="kpi"><dt>Service level</dt><dd>{{ floorStats.serviceLevel ?? '–' }}<small v-if="floorStats.serviceLevel !== null">%</small></dd><span class="kpi-note">answered in 20s</span></div>
            <div class="kpi"><dt>Handled by AI</dt><dd>{{ floorStats.aiShare ?? '–' }}<small v-if="floorStats.aiShare !== null">%</small></dd><span class="kpi-note">{{ floor.totals.ai }} of {{ floor.totals.answered }} answered</span></div>
            <div class="kpi"><dt>Inbound · Outbound</dt><dd>{{ floor.totals.inbound }}<small> · {{ floor.totals.outbound }}</small></dd><span class="kpi-note">last 12 hours</span></div>
            <div class="kpi"><dt>Abandoned</dt><dd>{{ floorStats.abandonRate ?? '–' }}<small v-if="floorStats.abandonRate !== null">%</small></dd><span class="kpi-note">avg talk {{ clock(floor.totals.averageTalk) }}</span></div>
          </dl>

          <div class="block-head section-gap"><h2>{{ current.role === 'agent' ? 'Your live calls' : 'Live calls' }}</h2><span>{{ floor.calls.length }} on the floor</span></div>
          <div v-if="floor.calls.length" class="table-wrap bleed"><table v-cards class="calls-table">
            <thead><tr><th scope="col">Call</th><th scope="col">Queue</th><th scope="col">Agent</th><th scope="col">Status</th><th scope="col" class="numeric">Time</th><th v-if="current.permissions.includes('barge')" scope="col"><span class="sr-only">Barge</span></th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody><tr v-for="call in floor.calls" :key="call.id">
              <td><span class="direction" :class="call.direction"><Icon :name="call.direction" />{{ title(call.direction) }}</span><span class="meta mono">{{ call.customer }}</span></td>
              <td><span class="queue-tag">{{ call.queue }}</span></td>
              <td>
                <span v-if="call.agent" class="agent-cell"><span class="kind" :class="'kind-' + call.kind" role="img" tabindex="0" :aria-label="call.kind === 'ai' ? 'AI agent' : 'Human agent'" :data-tip="call.kind === 'ai' ? 'AI agent' : 'Human agent'"><Icon :name="call.kind ?? 'human'" /></span>{{ call.agent }}</span>
                <span v-else class="muted">In queue</span>
              </td>
              <td><span class="status" :class="'call-' + call.status">{{ callLabels[call.status] ?? title(call.status) }}</span><span v-if="call.bargedBy" class="meta barged"><Icon name="human" />{{ call.barging ? 'You joined' : call.bargedBy + ' joined' }}</span></td>
              <td class="numeric mono">{{ clock(since(call.status === 'queued' ? call.createdAt : call.status === 'wrap_up' ? call.endedAt : call.answeredAt ?? call.createdAt)) }}</td>
              <td v-if="current.permissions.includes('barge')" class="numeric barge-cell">
                <span v-if="call.barging" class="barge-actions">
                  <button class="barge small" type="button" :aria-label="'Open call with ' + call.agent" @click="openBarge(call.id)"><Icon name="calls" />Open</button>
                  <button class="ghost small" type="button" :disabled="busy" @click="bargeCall(call, false)">Leave</button>
                </span>
                <button v-else-if="call.canBarge" class="barge small" type="button" :disabled="busy" :aria-label="'Barge into call with ' + call.agent" @click="bargeCall(call, true)"><Icon name="calls" />Barge</button>
              </td>
              <td class="view-col"><button class="view-button" type="button" :aria-label="'Quick view of the ' + call.direction + ' call from ' + call.customer" data-tip="Quick view" @click="openQuick({ kind: 'call', id: call.id })"><Icon name="view" /></button></td>
            </tr></tbody>
          </table></div>
          <p v-else class="empty">No live calls right now.</p>

          <div class="split">
            <section class="block" aria-labelledby="call-queues">
              <div class="block-head"><h2 id="call-queues">Queues</h2><span>last 12 hours</span></div>
              <div class="table-wrap"><table v-cards class="legend queue-stats">
                <thead><tr><th scope="col">Queue</th><th scope="col" class="numeric">Waiting</th><th scope="col" class="numeric">Longest</th><th scope="col" class="numeric">Live</th><th scope="col" class="numeric">SLA</th><th scope="col" class="numeric">Avg wait</th><th scope="col" class="numeric">Abandoned</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
                <tbody><tr v-for="queue in floor.queues" :key="queue.name">
                  <td>{{ queue.name }}</td>
                  <td class="numeric"><strong :class="{ 'text-signal': queue.waiting }">{{ queue.waiting }}</strong></td>
                  <td class="numeric mono">{{ queue.waiting ? clock(queue.longestWait) : '–' }}</td>
                  <td class="numeric">{{ queue.active }}</td>
                  <td class="numeric">{{ pct(queue.withinTarget, queue.answered) ?? '–' }}{{ queue.answered ? '%' : '' }}</td>
                  <td class="numeric mono">{{ clock(queue.averageWait) }}</td>
                  <td class="numeric">{{ queue.abandoned }}</td>
                  <td class="view-col"><button class="view-button" type="button" :aria-label="'Quick view of the ' + queue.name + ' queue'" data-tip="Quick view" @click="openQuick({ kind: 'queue', id: queue.name })"><Icon name="view" /></button></td>
                </tr></tbody>
              </table></div>
            </section>
            <section class="block" aria-labelledby="call-agents">
              <div class="block-head"><h2 id="call-agents">Agents</h2><span>{{ floorStats.humans.length }} human · {{ floorStats.bots.length }} AI</span></div>
              <ul class="agent-list">
                <li v-for="agent in floor.agents" :key="agent.id">
                  <span class="agent-avatar" :class="'kind-' + agent.kind" aria-hidden="true"><Icon v-if="agent.kind === 'ai'" name="ai" /><template v-else>{{ agent.name.slice(0,1).toUpperCase() }}</template></span>
                  <span class="agent-name"><strong>{{ agent.name }}</strong><span class="muted">{{ agent.kind === 'ai' ? 'AI · ' + agent.detail : 'Human agent' }}</span></span>
                  <span class="state" :class="'st-' + agent.state">{{ stateLabels[agent.state] ?? agent.state }}</span>
                  <span class="mono muted agent-time">{{ agent.since ? clock(since(agent.since)) : '' }}</span>
                </li>
              </ul>
            </section>
          </div>
        </template>

        <template v-else-if="section === 'quality'">
          <dl class="kpis six">
            <div class="kpi"><dt>{{ current.role === 'agent' ? 'Your average' : 'Team average' }}</dt><dd>{{ scoreAverage ?? '–' }}<small v-if="scoreAverage !== null">%</small></dd><span class="kpi-note">{{ evaluations.length }} scorecards</span></div>
            <div v-for="key in criteria" :key="key" class="kpi"><dt>{{ title(key) }}</dt><dd>{{ criterionAverage(key) }}<small>/5</small></dd><span class="kpi-note">average</span></div>
          </dl>

          <!-- List header (docs/UI-STANDARDS.md): the review queue and the scorecards as tabs with counts and a search,
               then chip filters, an edge-to-edge table and the pager. -->
          <div class="list-head bleed section-gap">
            <div class="list-tabs" role="group" aria-label="Quality lists">
              <button v-if="canEvaluate" type="button" class="list-tab" :aria-pressed="qualityView === 'queue'" @click="qualityTab = 'queue'">Ready to score<span class="list-tab-count">{{ shownReviewables.length }}</span></button>
              <button type="button" class="list-tab" :aria-pressed="qualityView === 'scorecards'" @click="qualityTab = 'scorecards'">{{ current.role === 'agent' ? 'Your scorecards' : 'Scorecards' }}<span class="list-tab-count">{{ shownEvaluations.length }}</span></button>
            </div>
            <label class="list-search"><span class="sr-only">Search {{ qualityView === 'queue' ? 'conversations to score' : 'scorecards' }}</span><Icon name="view" />
              <input v-model="qualitySearch" type="search" :placeholder="current.role === 'agent' ? 'Search conversation or queue' : 'Search conversation, agent or queue'"></label>
          </div>
          <div class="list-bar bleed">
            <span v-if="current.role !== 'agent'" class="text-filter"><span class="text-filter-label">Agent</span><UiSelect v-model="qualityAgent" variant="chip" label="Agent" :options="qualityAgentOptions" /></span>
            <span class="text-filter"><span class="text-filter-label">Queue</span><UiSelect v-model="qualityQueue" variant="chip" label="Queue" :options="qualityQueueOptions" /></span>
            <span class="text-filter"><span class="text-filter-label">Channel</span><UiSelect v-model="qualityChannel" variant="chip" label="Channel" :options="qualityChannelOptions" /></span>
            <span v-if="qualityView === 'scorecards'" class="text-filter"><span class="text-filter-label">Score</span><UiSelect v-model="qualityScore" variant="chip" label="Score" :options="scoreOptions" /></span>
            <button v-if="qualityFiltered" class="bulk-action" type="button" @click="qualityAgent = ''; qualityQueue = ''; qualityChannel = ''; qualityScore = ''"><Icon name="close" />Reset</button>
            <span class="hint list-bar-hint">{{ qualityView === 'queue' ? 'Closed conversations without a scorecard' : 'Latest first' }}</span>
          </div>

          <template v-if="qualityView === 'queue'">
            <div v-if="shownReviewables.length" class="table-wrap bleed"><table v-cards class="inbox quality-table">
              <thead><tr>
                <th scope="col">Conversation</th><th scope="col">Agent</th><th scope="col" class="hide-sm">Queue</th><th scope="col">Channel</th>
                <th scope="col" class="hide-sm hide-md">Opened</th><th scope="col" class="numeric">Handle time</th><th scope="col" class="hide-sm hide-md">Evidence</th>
                <th scope="col" class="view-col"><span class="sr-only">Actions</span></th>
              </tr></thead>
              <tbody><tr v-for="item in pagedReviewables" :key="item.id">
                <td class="quality-subject"><span class="subject cell-clip" :title="item.subject">{{ item.subject }}</span><span class="meta"><span class="mono">#{{ item.id.slice(0, 8) }}</span><span class="show-sm">{{ item.queue }}</span></span></td>
                <td><span class="side-agent"><AgentAvatar :name="item.agent" size="xs" /><span class="cell-clip">{{ item.agent }}</span></span></td>
                <td class="hide-sm"><span class="queue-tag">{{ item.queue }}</span></td>
                <td><span class="review-channel"><Icon :name="channelIcons[item.channel] ?? 'conversations'" />{{ title(item.channel) }}</span></td>
                <td class="hide-sm hide-md muted"><time :datetime="item.openedAt" :title="stamp(item.openedAt)">{{ ago(item.openedAt) }}</time></td>
                <td class="numeric"><span class="mono">{{ item.handleSeconds ? clock(item.handleSeconds) : '–' }}</span></td>
                <td class="hide-sm hide-md"><span class="evidence-tags">
                  <span v-if="item.hasRecording" class="status soft-status evidence-on" data-tip="Listen, cut clips and attach them in the drawer">Recording</span>
                  <span v-if="item.hasTranscript" class="status soft-status evidence-on">Transcript</span>
                  <span v-if="!item.hasRecording && !item.hasTranscript" class="muted" data-tip="Score from the conversation details">None</span>
                </span></td>
                <td class="view-col"><span class="view-actions">
                  <button v-if="current.permissions.includes('conversations')" class="view-button" type="button" :aria-label="'Quick view of ' + item.subject" data-tip="Quick view" @click="openQuick({ kind: 'conversation', id: item.id })"><Icon name="view" /></button>
                  <button class="view-button" type="button" :aria-label="'Score ' + item.subject" data-tip="Score" @click="startScoring(item)"><Icon name="quality" /></button>
                </span></td>
              </tr></tbody>
            </table></div>
            <p v-else-if="reviewables.length" class="empty">No conversations match. <button class="link-button" type="button" @click="resetQualityFilters">Clear filters</button></p>
            <p v-else class="empty">Every closed conversation has a scorecard.</p>
            <TablePager v-model:page="qualityPage" :total="shownReviewables.length" :page-size="qualityPageSize" label="Review queue pages" class="bleed" />
          </template>
          <template v-else>
            <div v-if="shownEvaluations.length" class="table-wrap bleed"><table v-cards class="inbox quality-table">
              <thead><tr><th scope="col">Conversation</th><th v-if="current.role !== 'agent'" scope="col">Agent</th><th scope="col" class="hide-sm">Breakdown</th><th scope="col" class="hide-sm">Reviewer</th><th scope="col" class="numeric">Score</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
              <tbody><tr v-for="item in pagedEvaluations" :key="item.id">
                <td class="quality-subject"><span class="subject cell-clip" :title="item.subject">{{ item.subject }}</span><span class="meta" :title="item.notes ? '“' + item.notes + '”' : undefined"><span>{{ item.queue }}</span><span>{{ ago(item.createdAt) }}</span><span v-if="item.notes" class="meta-note">“{{ item.notes }}”</span></span></td>
                <td v-if="current.role !== 'agent'"><span class="side-agent"><AgentAvatar :name="item.agent" size="xs" /><span class="cell-clip">{{ item.agent }}</span></span></td>
                <td class="hide-sm"><span class="breakdown"><span v-for="key in criteria" :key="key" :title="title(key) + ': ' + item[key] + '/5'"><i :style="{ height: item[key] * 20 + '%' }"></i></span></span></td>
                <td class="hide-sm"><span class="side-agent muted"><AgentAvatar :name="item.reviewer" size="xs" /><span class="cell-clip">{{ item.reviewer }}</span></span></td>
                <td class="numeric"><span class="status soft-status" :class="band(item.score)">{{ item.score }}%</span></td>
                <td class="view-col"><button class="view-button" type="button" :aria-label="'Quick view of the scorecard for ' + item.subject" data-tip="Quick view" @click="openQuick({ kind: 'evaluation', id: item.id })"><Icon name="view" /></button></td>
              </tr></tbody>
            </table></div>
            <p v-else-if="evaluations.length" class="empty">No scorecards match. <button class="link-button" type="button" @click="resetQualityFilters">Clear filters</button></p>
            <p v-else class="empty">No scorecards yet.</p>
            <TablePager v-model:page="qualityPage" :total="shownEvaluations.length" :page-size="qualityPageSize" label="Scorecard pages" class="bleed" />
          </template>
        </template>

        <template v-else-if="section === 'contacts'">
          <!-- List header (adapted from the table and contacts specs): segment tabs with counts and search, then a bar
               of inline filters that becomes the bulk-action bar while rows are selected. -->
          <div class="list-head bleed">
            <div class="list-tabs" role="group" aria-label="Segment">
              <button v-for="key in (['all', 'consumer', 'small_business', 'enterprise'] as const)" :key="key" type="button" class="list-tab" :aria-pressed="segmentFilter === key" @click="segmentFilter = key">
                {{ key === 'all' ? 'All contacts' : segmentLabels[key] }}<span class="list-tab-count">{{ segmentCounts[key] ?? 0 }}</span></button>
            </div>
            <label class="list-search"><span class="sr-only">Search contacts</span><Icon name="view" /><input v-model="crmSearch" type="search" placeholder="Search name or company"></label>
          </div>
          <div class="list-bar bleed" :class="{ selecting: contactPick.length }" :role="contactPick.length ? 'region' : undefined" :aria-label="contactPick.length ? 'Selected contacts' : undefined">
            <template v-if="contactPick.length">
              <label class="bulk-count"><input type="checkbox" checked aria-label="Clear selection" @change="contactPick = []"><strong>{{ contactPick.length }}</strong> selected</label>
              <button v-if="crmCanManage" class="bulk-action" type="button" :aria-label="`Enrich ${contactPick.length} selected ${contactPick.length === 1 ? 'contact' : 'contacts'}`" @click="openEnrich(pickedPeople)"><Icon name="enrich" />Enrich</button>
              <template v-if="addableCampaigns.length">
                <span class="bulk-sep" aria-hidden="true"></span>
                <span class="bulk-campaign"><Icon name="outbound" />
                  <UiSelect v-model="addTarget" variant="chip" label="Campaign" placeholder="Add to campaign…" :options="addableCampaigns.map((item) => ({ value: item.id, label: item.name, detail: campaignStatus[item.status], icon: 'outbound' }))" />
                  <button v-if="addTarget" class="bulk-action strong" type="button" :disabled="busy" @click="addContactsTo(addTarget, contactPick, addableCampaigns.find((item) => item.id === addTarget)?.name ?? 'the campaign')">Add</button>
                </span>
              </template>
              <button class="bulk-action push" type="button" @click="contactPick = []"><Icon name="close" />Clear</button>
            </template>
            <template v-else>
              <span class="text-filter"><span class="text-filter-label">Owner</span><UiSelect v-model="contactOwner" variant="chip" label="Owner" :options="ownerFilterOptions" /></span>
              <span class="text-filter"><span class="text-filter-label">Lead</span><UiSelect v-model="contactLead" variant="chip" label="Lead status" :options="leadFilterOptions" /></span>
              <span class="text-filter"><span class="text-filter-label">Calling</span><UiSelect v-model="contactCalling" variant="chip" label="Calling" :options="callingFilterOptions" /></span>
              <button v-if="contactOwner || contactLead || contactCalling" class="bulk-action" type="button" @click="contactOwner = ''; contactLead = ''; contactCalling = ''"><Icon name="close" />Reset</button>
              <span v-if="crmCanManage || addableCampaigns.length" class="hint list-bar-hint hide-sm">Select contacts to {{ crmCanManage ? 'enrich them' : '' }}{{ crmCanManage && addableCampaigns.length ? ' or ' : '' }}{{ addableCampaigns.length ? 'add them to a campaign' : '' }}</span>
            </template>
          </div>
          <div v-if="shownPeople.length" class="table-wrap bleed"><table v-cards class="inbox">
            <thead><tr><th v-if="addableCampaigns.length || crmCanManage" scope="col" class="check-col"><input type="checkbox" :checked="allContactsPicked" :aria-label="allContactsPicked ? 'Clear selection' : 'Select every contact shown'" @change="togglePickContacts"></th><th scope="col">Name</th><th scope="col" class="hide-sm">Phone</th><th scope="col" class="hide-sm hide-md">Segment</th><th scope="col" class="hide-sm hide-md">Owner</th><th scope="col">Lead</th><th scope="col" class="status-col">Calling</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody><tr v-for="item in pagedPeople" :key="item.id" :class="{ inactive: item.doNotCall }">
              <td v-if="addableCampaigns.length || crmCanManage" class="check-col"><input v-model="contactPick" type="checkbox" :value="item.id" :disabled="!crmCanManage && item.doNotCall" :aria-label="'Select ' + item.name"></td>
              <td><span class="person-cell"><span class="avatar row-avatar" :class="'tone-' + personTone(item.name)" aria-hidden="true">{{ personInitials(item.name) }}</span>
                <span class="person-cell-text"><span class="subject">{{ item.name }}</span><span class="meta"><span v-if="item.company">{{ item.company }}</span><span v-if="item.title" class="hide-sm">{{ item.title }}</span><span v-if="item.email" class="hide-sm">{{ item.email }}</span><span class="hide-sm hide-md">Added {{ new Date(item.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) }}</span></span></span></span></td>
              <td class="mono hide-sm nowrap">{{ item.phone }}</td>
              <td class="hide-sm hide-md"><span class="queue-tag">{{ segmentLabels[item.segment] }}</span></td>
              <td class="hide-sm hide-md muted nowrap">{{ item.owner ?? '–' }}</td>
              <td><span v-if="item.leadStatus" class="status" :class="'lead-' + item.leadStatus">{{ leadLabels[item.leadStatus] }}</span>
                <button v-else-if="crmCanManage && !item.doNotCall" class="ghost small" type="button" :disabled="busy" @click="makeLead(item)">Make lead</button>
                <span v-else class="muted">–</span></td>
              <td v-if="crmCanManage" class="cell-select with-dot" :class="item.doNotCall ? 'ink-open' : 'ink-closed'">
                <UiSelect variant="cell" :model-value="item.doNotCall ? 'dnc' : 'ok'" :options="callableOptions" :disabled="busy" :label="'Calling preference for ' + item.name" @change="(value) => setCallable(item, value)" /></td>
              <td v-else><span class="status" :class="item.doNotCall ? 'lead-lost' : 'lead-qualified'">{{ item.doNotCall ? 'Do not call' : 'Callable' }}</span></td>
              <td class="view-col"><span class="view-actions"><button v-if="crmCanManage" class="view-button" type="button" :aria-label="'Quick edit ' + item.name" data-tip="Quick edit" @click="openEdit({ kind: 'contact', slug: item.slug })"><Icon name="edit" /></button><a class="view-button" :href="pageUrl('contacts', item.slug)" :aria-label="'Open contact ' + item.name" data-tip="Open profile" @click.prevent="navigate(pageUrl('contacts', item.slug))"><Icon name="view" /></a></span></td>
            </tr></tbody>
          </table></div>
          <TablePager v-if="shownPeople.length" v-model:page="contactPage" :total="shownPeople.length" :page-size="contactPageSize" label="Contact pages" class="bleed" />
          <p v-else class="empty">{{ people.length ? 'No contacts match.' : 'No contacts yet.' }}</p>
        </template>

        <template v-else-if="section === 'prospecting'">
          <div class="block-head"><h2>Prospect lists</h2><span>{{ prospectLists.length }} lists</span></div>
          <div v-if="prospectLists.length" class="table-wrap bleed"><table v-cards class="inbox">
            <thead><tr><th scope="col">List</th><th scope="col" class="numeric">Callable</th><th scope="col" class="numeric hide-sm">Leads</th><th scope="col" class="numeric hide-sm">Campaigns</th><th v-if="crmCanManage" scope="col"><span class="sr-only">Actions</span></th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody><tr v-for="list in prospectLists" :key="list.id">
              <td><span class="subject">{{ list.name }}</span><span class="meta"><span>{{ list.people }} people</span><span class="hide-sm">{{ list.createdBy }}</span><span>{{ ago(list.createdAt) }}</span></span></td>
              <td class="numeric">{{ list.callable }}</td>
              <td class="numeric hide-sm">{{ list.leads }}</td>
              <td class="numeric hide-sm">{{ list.campaigns }}</td>
              <td v-if="crmCanManage" class="numeric barge-cell"><button class="ghost small" type="button" :disabled="busy" @click="generateLeads(list)">Generate leads</button></td>
              <td class="view-col"><button class="view-button" type="button" :aria-label="'Quick view of list ' + list.name" data-tip="Quick view" @click="openQuick({ kind: 'list', id: list.id })"><Icon name="view" /></button></td>
            </tr></tbody>
          </table></div>
          <p v-else class="empty">No prospect lists yet.</p>

          <template v-if="crmCanManage">
            <div class="block-head section-gap"><h2>Build a list</h2><span>{{ prospects.length }} callable people without an open lead</span></div>
            <form class="list-builder" @submit.prevent="createList">
              <div class="toolbar">
                <label class="search"><span class="sr-only">Search prospects</span><input v-model="crmSearch" type="search" placeholder="Search name or company"></label>
                <div class="filters" role="group" aria-label="Segment">
                  <button v-for="key in (['all', 'consumer', 'small_business', 'enterprise'] as const)" :key="key" type="button" class="filter" :aria-pressed="segmentFilter === key" @click="segmentFilter = key">{{ key === 'all' ? 'All' : segmentLabels[key] }}</button>
                </div>
              </div>
              <div class="table-wrap bleed"><table v-cards class="inbox picker-table">
                <thead><tr><th scope="col" class="check-col"><input type="checkbox" :checked="allPicked" :disabled="!shownProspects.length" aria-label="Select every shown person" @change="togglePickAll"></th><th scope="col">Person</th><th scope="col" class="hide-sm">Segment</th></tr></thead>
                <tbody><tr v-for="item in shownProspects" :key="item.id">
                  <td class="check-col"><input v-model="listForm.picked" type="checkbox" :value="item.id" :aria-label="'Add ' + item.name" @change="dirty = true"></td>
                  <td><span class="subject">{{ item.name }}</span><span class="meta"><span v-if="item.company">{{ item.company }}</span><span v-if="item.title">{{ item.title }}</span></span></td>
                  <td class="hide-sm"><span class="queue-tag">{{ segmentLabels[item.segment] }}</span></td>
                </tr></tbody>
              </table></div>
              <div class="list-save">
                <label>List name<input v-model="listForm.name" required maxlength="80" placeholder="Dental offices, west region" @input="dirty = true"></label>
                <button class="primary" :disabled="busy || !listForm.picked.length || listForm.picked.length > 300">Save list of {{ listForm.picked.length }}</button>
              </div>
            </form>
          </template>
        </template>

        <template v-else-if="section === 'leads'">
          <dl class="kpis">
            <div class="kpi kpi-open"><dt>New</dt><dd>{{ leadCounts.new }}</dd><span class="kpi-note">not contacted yet</span></div>
            <div class="kpi"><dt>Contacted</dt><dd>{{ leadCounts.contacted }}</dd><span class="kpi-note">reached by phone</span></div>
            <div class="kpi"><dt>Qualified</dt><dd>{{ leadCounts.mql + leadCounts.qualified }}</dd><span class="kpi-note">{{ leadCounts.mql }} MQL · {{ leadCounts.qualified }} SQL ready for an offer</span></div>
            <div class="kpi"><dt>Converted</dt><dd>{{ leadCounts.converted }}</dd><span class="kpi-note">{{ leadCounts.converted + leadCounts.lost ? pct(leadCounts.converted, leadCounts.converted + leadCounts.lost) + '% of closed leads' : 'no closed leads yet' }}</span></div>
          </dl>
          <div class="filters section-gap" role="group" aria-label="Lead status">
            <button type="button" class="filter" :aria-pressed="leadFilter === 'open'" @click="leadFilter = 'open'">Open <span>{{ leadCounts.new + leadCounts.contacted + leadCounts.mql + leadCounts.qualified }}</span></button>
            <button v-for="(text, key) in leadLabels" :key="key" type="button" class="filter" :aria-pressed="leadFilter === key" @click="leadFilter = key">{{ text }} <span>{{ leadCounts[key] }}</span></button>
          </div>
          <div v-if="shownLeads.length" class="table-wrap bleed"><table v-cards class="inbox">
            <thead><tr><th scope="col">Person</th><th scope="col" class="hide-sm">Source</th><th scope="col" class="hide-sm">Owner</th><th scope="col" class="hide-sm">Updated</th><th scope="col" class="status-col">Status</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody><tr v-for="lead in shownLeads" :key="lead.id">
              <td><span class="subject">{{ lead.name }}</span><span class="meta"><span v-if="lead.company">{{ lead.company }}</span><span class="mono">{{ lead.phone }}</span></span></td>
              <td class="hide-sm">{{ leadSources[lead.source] ?? lead.source }}<span v-if="lead.campaign" class="meta"><span>{{ lead.campaign }}</span></span></td>
              <td class="hide-sm muted">{{ lead.owner ?? 'Unassigned' }}</td>
              <td class="hide-sm muted">{{ ago(lead.updatedAt) }}</td>
              <td v-if="crmCanManage && openLeads.includes(lead.status)" class="cell-select with-dot" :class="'lead-' + lead.status">
                <UiSelect variant="cell" :model-value="lead.status" :options="leadStatusOptions" :disabled="busy" :label="'Status of lead ' + lead.name" @change="(value) => setLeadStatus(lead, value)" /></td>
              <td v-else><span class="status" :class="'lead-' + lead.status">{{ leadLabels[lead.status] }}</span></td>
              <td class="view-col"><span class="view-actions"><button v-if="crmCanManage && openLeads.includes(lead.status)" class="view-button" type="button" :aria-label="'Quick edit lead ' + lead.name" data-tip="Quick edit" @click="openEdit({ kind: 'lead', slug: lead.slug })"><Icon name="edit" /></button><a class="view-button" :href="pageUrl('leads', lead.slug)" :aria-label="'Open lead ' + lead.name" data-tip="Open profile" @click.prevent="navigate(pageUrl('leads', lead.slug))"><Icon name="view" /></a></span></td>
            </tr></tbody>
          </table></div>
          <p v-else class="empty">No leads here.</p>
        </template>

        <template v-else-if="section === 'campaigns' && board && detail">
          <div class="filters campaign-tabs" role="group" aria-label="Campaign view">
            <button v-for="tab in (['overview', 'setup', 'contacts', 'team'] as const)" :key="tab" type="button" class="filter" :aria-pressed="campaignTab === tab" @click="openCampaignTab(tab)">
              {{ tab === 'overview' ? 'Overview' : tab === 'setup' ? 'Setup' : tab === 'contacts' ? (detail.campaign.direction === 'outbound' ? `Contacts · ${detail.contacts.length}` : 'Contacts') : 'Team' }}</button>
          </div>

          <section class="panel campaign-overview" v-if="campaignTab === 'overview'">
            <template v-for="stats in board.campaigns.filter((item) => item.id === detail!.campaign.id)" :key="stats.id">
              <dl class="kpis campaign-kpis">
                <div class="kpi kpi-open"><dt>Live calls</dt><dd>{{ stats.live }}</dd><span class="kpi-note">{{ detail.campaign.direction === 'outbound' ? `of ${stats.pacing} lines` : 'ringing or talking now' }}</span></div>
                <template v-if="detail.campaign.direction === 'outbound'">
                  <div class="kpi"><dt>Reached</dt><dd>{{ stats.connected }}</dd><span class="kpi-note">{{ stats.connected + stats.noAnswer ? pct(stats.connected, stats.connected + stats.noAnswer) + '% of attempts' : 'no attempts yet' }}</span></div>
                  <div class="kpi"><dt>Left to dial</dt><dd>{{ stats.pending + stats.dialing }}</dd><span class="kpi-note">of {{ stats.contacts }} contacts</span></div>
                </template>
                <template v-else>
                  <div class="kpi"><dt>Answered</dt><dd>{{ stats.answered }}</dd><span class="kpi-note">of {{ stats.calls }} calls</span></div>
                  <div class="kpi"><dt>Avg wait</dt><dd class="mono-num">{{ clock(stats.avgWait) }}</dd><span class="kpi-note">{{ pct(stats.abandoned, stats.calls) ?? 0 }}% abandoned</span></div>
                </template>
                <div class="kpi"><dt>Avg talk</dt><dd class="mono-num">{{ clock(stats.avgTalk) }}</dd><span class="kpi-note">{{ pct(stats.ai, stats.calls) ?? 0 }}% handled by AI</span></div>
              </dl>
            </template>
            <dl class="facts campaign-facts">
              <div><dt>Type</dt><dd>{{ detail.campaign.direction === 'inbound' ? 'Inbound: callers dial in and queue' : 'Outbound: dials contacts in bulk' }}</dd></div>
              <div><dt>{{ detail.campaign.direction === 'inbound' ? 'Who answers' : 'Who dials' }}</dt><dd>{{ modeLabels[detail.campaign.direction][detail.campaign.agentMode] }}<template v-if="detail.campaign.aiAgent"> · {{ detail.campaign.aiAgent }}</template></dd></div>
              <div v-if="detail.campaign.number"><dt>Number</dt><dd class="mono">{{ detail.campaign.number }}</dd></div>
              <div v-if="detail.campaign.prospectList"><dt>Started from list</dt><dd>{{ detail.campaign.prospectList }}</dd></div>
              <div><dt>Queue</dt><dd>{{ detail.campaign.queue }}</dd></div>
              <div><dt>Manager</dt><dd>{{ detail.campaign.manager.name }}</dd></div>
            </dl>
          </section>

          <section class="panel" v-else-if="campaignTab === 'setup'">
            <CampaignSetup :tenant="current.id" :campaign="detail.campaign.id" :campaign-name="detail.campaign.name" :setup="detail.setup" :can-edit="detail.canEdit" :agent-mode="detail.campaign.agentMode" :ai-agent="detail.campaign.aiAgent"
              :direction="detail.campaign.direction" :busy="busy" :voice="detail.voice" @dirty="(value) => dirty = value" @save="saveSetup"
              @voice="(value) => { if (detail) detail.voice = value; }" @navigate="navigate" @drawer="(open) => settingsDrawer = open" />
          </section>

          <section class="panel" v-else-if="campaignTab === 'contacts'">
            <p v-if="detail.campaign.direction === 'inbound'" class="empty">Inbound campaigns receive calls on {{ detail.campaign.number }}, so there is no contact list to dial.</p>
            <template v-else>
              <div v-if="detail.contacts.length" class="table-wrap bleed"><table v-cards class="inbox">
                <thead><tr><th scope="col">Person</th><th scope="col" class="hide-sm">Phone</th><th scope="col">Dialing</th><th scope="col" class="numeric hide-sm">Attempts</th><th scope="col" class="hide-sm">Lead</th><th v-if="current.permissions.includes('crm')" scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
                <tbody><tr v-for="item in detail.contacts" :key="item.id">
                  <td><span class="subject">{{ item.name }}</span><span class="meta"><span v-if="item.company">{{ item.company }}</span></span></td>
                  <td class="mono hide-sm">{{ item.phone }}</td>
                  <td><span class="status" :class="'contact-' + item.status">{{ contactStatus[item.status] ?? item.status }}</span></td>
                  <td class="numeric hide-sm">{{ item.attempts }}</td>
                  <td class="hide-sm"><span v-if="item.leadStatus" class="status" :class="'lead-' + item.leadStatus">{{ leadLabels[item.leadStatus] }}</span><span v-else class="muted">–</span></td>
                  <td v-if="current.permissions.includes('crm')" class="view-col"><a class="view-button" :href="pageUrl('contacts', item.personSlug)" :aria-label="'Open contact ' + item.name" data-tip="Open profile" @click.prevent="navigate(pageUrl('contacts', item.personSlug))"><Icon name="view" /></a></td>
                </tr></tbody>
              </table></div>
              <p v-else class="empty">No contacts on this campaign yet.</p>

              <form v-if="detail.canEdit && detail.campaign.status !== 'completed' && current.permissions.includes('crm')" class="list-builder section-gap" @submit.prevent="addContactsTo(detail.campaign.id, contactPick, detail.campaign.name)">
                <div class="block-head"><h2>Add from CRM contacts</h2><span>{{ addablePeople.length }} callable people not on this campaign</span></div>
                <div class="toolbar">
                  <label class="search"><span class="sr-only">Search contacts</span><input v-model="crmSearch" type="search" placeholder="Search name or company"></label>
                  <button class="primary" :disabled="busy || !contactPick.length || contactPick.length > 300">Add {{ contactPick.length }} to campaign</button>
                </div>
                <div class="table-wrap bleed"><table v-cards class="inbox picker-table">
                  <thead><tr><th scope="col" class="check-col"><span class="sr-only">Add</span></th><th scope="col">Person</th><th scope="col" class="hide-sm">Segment</th><th scope="col" class="hide-sm">Lead</th></tr></thead>
                  <tbody><tr v-for="item in addablePeople" :key="item.id">
                    <td class="check-col"><input v-model="contactPick" type="checkbox" :value="item.id" :aria-label="'Add ' + item.name"></td>
                    <td><span class="subject">{{ item.name }}</span><span class="meta"><span v-if="item.company">{{ item.company }}</span><span v-if="item.title">{{ item.title }}</span></span></td>
                    <td class="hide-sm"><span class="queue-tag">{{ segmentLabels[item.segment] }}</span></td>
                    <td class="hide-sm"><span v-if="item.leadStatus" class="status" :class="'lead-' + item.leadStatus">{{ leadLabels[item.leadStatus] }}</span><span v-else class="muted">–</span></td>
                  </tr></tbody>
                </table></div>
              </form>
            </template>
          </section>

          <section class="panel" v-else>
            <CampaignTeam v-model:form="teamForm" v-model:new-team="newTeam" :detail="detail" :busy="busy" :problem="error"
              :ai-name="detail.campaign.agentMode !== 'human' ? speakingName(detail) : null"
              @save="saveTeam" @discard="discardTeam" @create-team="createTeamAction" @dirty="(value) => dirty = value" @drawer="(open) => settingsDrawer = open" />
          </section>
        </template>

        <template v-else-if="section === 'campaigns' && board">

          <dl class="kpis">
            <div class="kpi"><dt>Running</dt><dd>{{ campaignTotals.running }}</dd><span class="kpi-note">of {{ board.campaigns.length }} {{ campaignView }} campaigns</span></div>
            <div class="kpi kpi-open"><dt class="kpi-live-label"><LiveIndicator :live="liveCalls.calls > 0" size="sm" />Live campaign calls</dt><dd>{{ liveCalls.calls }}</dd><span class="kpi-note">{{ liveCalls.caption }}</span></div>
            <template v-if="campaignView === 'inbound'">
              <div class="kpi"><dt>Answered</dt><dd>{{ campaignTotals.answered ?? '–' }}<small v-if="campaignTotals.answered !== null">%</small></dd><span class="kpi-note">{{ campaignTotals.received }} calls received</span></div>
              <div class="kpi"><dt>Abandoned</dt><dd>{{ campaignTotals.abandoned ?? '–' }}<small v-if="campaignTotals.abandoned !== null">%</small></dd><span class="kpi-note">callers who hung up waiting</span></div>
            </template>
            <template v-else>
              <div class="kpi"><dt>Reached</dt><dd>{{ campaignTotals.reached ?? '–' }}<small v-if="campaignTotals.reached !== null">%</small></dd><span class="kpi-note">{{ campaignTotals.attempted }} dialed</span></div>
              <div class="kpi"><dt>To dial</dt><dd>{{ campaignTotals.pending }}</dd><span class="kpi-note">contacts left to call</span></div>
            </template>
          </dl>

          <!-- List header: a segmented filter with counts and a search; then the table with a leading live column
               (web/campaign-live.ts, docs/10-campaign-setup.md "Live calls in the lists"). -->
          <div v-if="listCampaigns.length" class="list-head bleed section-gap">
            <div class="list-tabs" role="group" :aria-label="'Filter ' + campaignView + ' campaigns'">
              <button v-for="option in listFilters" :key="option.key" type="button" class="list-tab" :aria-pressed="campaignFilter === option.key" @click="campaignFilter = option.key">
                <LiveIndicator v-if="option.key === 'live' && campaignCounts.live" size="sm" label="" />{{ option.label }}<span class="list-tab-count">{{ campaignCounts[option.key] }}</span></button>
            </div>
            <label class="list-search"><span class="sr-only">Search {{ campaignView }} campaigns</span><Icon name="view" />
              <input v-model="campaignSearch" type="search" :placeholder="campaignView === 'inbound' ? 'Search name, number or queue' : 'Search name, queue or dialer'"></label>
          </div>
          <template v-if="campaignView === 'inbound'">
          <div v-if="shownCampaigns.length" class="table-wrap bleed"><table v-cards class="inbox campaigns">
            <thead><tr><th scope="col" class="live-col"><span class="sr-only">Live</span></th><th scope="col">Campaign</th><th scope="col" class="hide-sm">Queue</th><th scope="col" class="hide-sm">Answered by</th><th scope="col" class="numeric">Answered</th><th scope="col" class="numeric hide-sm">Avg wait</th><th scope="col" class="numeric hide-sm">Abandoned</th><th scope="col" class="status-col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
            <tbody><tr v-for="item in shownCampaigns" :key="item.id" :class="{ 'is-live': campaignIsLive(item) }">
              <td class="live-col"><LiveIndicator :live="campaignIsLive(item)" /></td>
              <td><span class="campaign-title"><a class="subject row-link" :href="campaignUrl(item.slug)" @click.prevent="navigate(campaignUrl(item.slug))">{{ item.name }}</a><span v-if="campaignIsLive(item)" class="live-chip">{{ liveChip(item, serverNow()) }}</span></span>
                <span class="meta"><span class="mono">{{ item.number }}</span><span class="hide-sm">{{ item.manager }}</span></span></td>
              <td class="hide-sm"><span class="queue-tag">{{ item.queue }}</span></td>
              <td class="hide-sm"><StaffAvatars :ai="item.agentMode !== 'human'" :humans="item.agentMode !== 'ai'" :names="staffNames(item)" /></td>
              <td class="numeric">{{ item.answered }}<span class="muted"> / {{ item.calls }}</span></td>
              <td class="numeric mono hide-sm">{{ clock(item.avgWait) }}</td>
              <td class="numeric hide-sm">{{ pct(item.abandoned, item.calls) ?? '–' }}{{ item.calls ? '%' : '' }}</td>
              <td><span class="status soft-status" :class="'camp-' + item.status">{{ campaignStatus[item.status] }}</span></td>
              <td class="view-col"><RowMenu :label="'Actions for ' + item.name" :actions="campaignActions(item)" @select="(key) => onCampaignAction(item, key)" /></td>
            </tr></tbody>
          </table></div>
          <p v-else-if="listCampaigns.length" class="empty">No inbound campaigns match. <button class="link-button" type="button" @click="campaignFilter = 'all'; campaignSearch = ''">Show all</button></p>
          <p v-else class="empty section-gap">{{ current.role === 'agent' ? 'You work no inbound campaigns.' : 'No inbound campaigns yet.' }}</p>
          </template>
          <template v-else>
          <div v-if="shownCampaigns.length" class="table-wrap bleed"><table v-cards class="inbox campaigns">
            <thead><tr><th scope="col" class="live-col"><span class="sr-only">Live</span></th><th scope="col">Campaign</th><th scope="col">Progress</th><th scope="col" class="hide-sm">Dialed by</th><th scope="col" class="numeric hide-sm">Lines</th><th scope="col" class="numeric hide-sm">Avg talk</th><th scope="col" class="status-col">Status</th><th scope="col" class="view-col"><span class="sr-only">Actions</span></th></tr></thead>
            <tbody><tr v-for="item in shownCampaigns" :key="item.id" :class="{ 'is-live': campaignIsLive(item) }">
              <td class="live-col"><LiveIndicator :live="campaignIsLive(item)" /></td>
              <td><span class="campaign-title"><a class="subject row-link" :href="campaignUrl(item.slug)" @click.prevent="navigate(campaignUrl(item.slug))">{{ item.name }}</a><span v-if="campaignIsLive(item)" class="live-chip">{{ liveChip(item, serverNow()) }}</span></span>
                <span class="meta"><span>{{ modeLabels.outbound[item.agentMode] }}</span><span class="hide-sm">{{ item.manager }}</span></span></td>
              <td>
                <span class="progress" role="img" :aria-label="`${item.connected} reached, ${item.noAnswer} no answer, ${item.dialing} dialing, ${item.pending} to dial`">
                  <span class="p-connected" :style="{ flexGrow: item.connected }"></span><span class="p-dialing" :style="{ flexGrow: item.dialing }"></span><span class="p-missed" :style="{ flexGrow: item.noAnswer }"></span><span class="p-pending" :style="{ flexGrow: item.pending }"></span>
                </span>
                <span class="meta"><span class="hide-sm">{{ item.connected }} reached</span><span class="hide-sm">{{ item.noAnswer }} no answer</span><span>{{ item.pending + item.dialing }} of {{ item.contacts }} left</span></span>
              </td>
              <td class="hide-sm"><StaffAvatars :ai="item.agentMode !== 'human'" :ai-name="item.aiAgent" :humans="item.agentMode !== 'ai'" :names="staffNames(item)" /></td>
              <td class="numeric hide-sm"><span :class="{ 'lines-busy': item.onCall }">{{ item.onCall }}</span><span class="muted"> / {{ item.pacing }}</span></td>
              <td class="numeric mono hide-sm">{{ clock(item.avgTalk) }}</td>
              <td><span class="status soft-status" :class="'camp-' + item.status">{{ campaignStatus[item.status] }}</span></td>
              <td class="view-col"><RowMenu :label="'Actions for ' + item.name" :actions="campaignActions(item)" @select="(key) => onCampaignAction(item, key)" /></td>
            </tr></tbody>
          </table></div>
          <p v-else-if="listCampaigns.length" class="empty">No outbound campaigns match. <button class="link-button" type="button" @click="campaignFilter = 'all'; campaignSearch = ''">Show all</button></p>
          <p v-else class="empty section-gap">{{ current.role === 'agent' ? 'You work no outbound campaigns.' : 'No outbound campaigns yet.' }}</p>
          </template>
          <!-- Pinned to the bottom of the content while the list scrolls: what the table shows, then the legend. -->
          <footer v-if="listCampaigns.length" class="table-foot bleed">
            <p class="table-foot-status">Showing {{ shownCampaigns.length }} of {{ listCampaigns.length }} {{ campaignView }} campaigns<span> · {{ campaignCounts.live }} live</span><span> · {{ liveCalls.calls }} on call</span></p>
            <p class="table-legend"><span><LiveIndicator size="sm" label="" />Live: a call is ringing or connected now</span><span><LiveIndicator :live="false" size="sm" />Idle</span></p>
          </footer>
        </template>

        <template v-else-if="section === 'performance'">
          <dl class="kpis">
            <div class="kpi"><dt>Handled</dt><dd>{{ teamTotals.handled }}</dd><span class="kpi-note">assigned conversations</span></div>
            <div class="kpi"><dt>Resolution</dt><dd>{{ teamTotals.resolution ?? '–' }}<small v-if="teamTotals.resolution !== null">%</small></dd><span class="kpi-note">closed share</span></div>
            <div class="kpi"><dt>Avg handle time</dt><dd class="mono-num">{{ clock(teamTotals.handle) }}</dd><span class="kpi-note">per closed conversation</span></div>
            <div class="kpi"><dt>Quality</dt><dd>{{ teamTotals.score ?? '–' }}<small v-if="teamTotals.score !== null">%</small></dd><span class="kpi-note">average scorecard</span></div>
          </dl>
          <div class="block-head section-gap"><h2>Agents</h2><span>{{ team.length }} people</span></div>
          <div v-if="team.length" class="table-wrap bleed"><table v-cards class="inbox">
            <thead><tr><th scope="col">Agent</th><th scope="col" class="hide-sm">Now</th><th scope="col" class="numeric">Handled</th><th scope="col" class="numeric hide-sm">Resolution</th><th scope="col" class="numeric hide-sm">Avg handle</th><th scope="col">Quality</th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody><tr v-for="row in team" :key="row.id">
              <td><span class="row-main"><span class="avatar" aria-hidden="true">{{ row.name.slice(0,1).toUpperCase() }}</span><strong>{{ row.name }}</strong></span></td>
              <td class="hide-sm"><span class="state" :class="'st-' + row.state">{{ stateLabels[row.state] ?? row.state }}</span></td>
              <td class="numeric">{{ row.handled }}</td>
              <td class="numeric hide-sm">{{ pct(row.closed, row.handled) ?? '–' }}{{ row.handled ? '%' : '' }}</td>
              <td class="numeric mono hide-sm">{{ clock(row.handleSeconds) }}</td>
              <td><span v-if="row.score !== null" class="quality-cell"><span class="bar-track" aria-hidden="true"><span :class="band(row.score)" :style="{ width: row.score + '%' }"></span></span><span class="status" :class="band(row.score)">{{ row.score }}%</span><span class="muted hide-sm" :title="row.evaluations + ' scorecards'">{{ row.evaluations }}</span></span><span v-else class="muted">Not scored</span></td>
              <td class="view-col"><button class="view-button" type="button" :aria-label="'Quick view of ' + row.name" data-tip="Quick view" @click="openQuick({ kind: 'agent', id: row.id })"><Icon name="view" /></button></td>
            </tr></tbody>
          </table></div>
          <p v-else class="empty">No agents in this workspace yet.</p>
        </template>

        <template v-else-if="section === 'general'">
          <div class="cards settings-cards">
            <form class="card" @input="dirty = true" @submit.prevent="saveSettings">
              <h2>Workspace</h2>
              <label>Workspace name<input v-model="workspaceName" maxlength="100" required></label>
              <button class="ghost" :disabled="busy">Save name</button>
            </form>
          </div>
          <div class="block-head section-gap"><h2>Plan</h2><span>changed by the platform’s subscription team</span></div>
          <dl class="facts">
            <div><dt>Plan</dt><dd>{{ title(current.plan) }}</dd></div>
            <div><dt>Seats</dt><dd>Up to {{ current.seats }} active members</dd></div>
            <div><dt>Modules</dt><dd>{{ current.planModules.map((item) => moduleNames[item] ?? title(item)).join(', ') }}</dd></div>
          </dl>
        </template>

        <AgentPage v-else-if="profile && section === 'agents'" :key="profileRevision" :tenant="current.id" :slug="itemId" @navigate="navigate" @title="(name) => crumb = name" @drawer="(open) => settingsDrawer = open" @dirty="(value) => dirty = value" />
        <AiLayer v-else-if="section === 'agents'" :tenant="current.id" @navigate="navigate" @drawer="(open) => settingsDrawer = open" />
        <Finance v-else-if="section === 'points' || section === 'quotes' || section === 'rules'" :tenant="current.id" :page="section" :item="itemId" @navigate="navigate" @drawer="(open) => settingsDrawer = open" />
        <SystemLogs v-else-if="section === 'system-logs'" :tenant="current.id" @navigate="navigate" />
        <ApprovalRequest v-else-if="profile && section === 'approvals'" :key="'approval-' + itemId" :tenant="current.id" :id="itemId" :url="pageUrl" @navigate="navigate" @title="(name) => crumb = name" />
        <ApprovalsInbox v-else-if="section === 'approvals'" :key="'approvals-' + current.id" :tenant="current.id" :url="pageUrl" @navigate="navigate" />
        <ApprovalSettings v-else-if="section === 'approval-rules'" :key="'approval-rules-' + current.id" :tenant="current.id" :tab="itemId" :url="pageUrl" @navigate="navigate" />
        <ApprovalProfile v-else-if="profile && section === 'approval-profiles'" :key="'approval-profile-' + itemId" :tenant="current.id" :id="itemId" :url="pageUrl" @navigate="navigate" @title="(name) => crumb = name" />
        <Integrations v-else-if="section === 'integrations'" :tenant="current.id" :tab="integrationTab" @navigate="navigate" @drawer="(open) => settingsDrawer = open" />

        <template v-else-if="section === 'members'">
          <div class="seat-meter">
            <p><strong>{{ activeSeats }}</strong> of {{ current.seats }} seats in use</p>
            <span class="bar-track" aria-hidden="true"><span :style="{ width: Math.min(100, activeSeats / current.seats * 100) + '%' }"></span></span>
          </div>
          <div class="cards">
            <form class="card" @input="dirty = true" @submit.prevent="issueInvite(false)">
              <h2>Invite a member</h2>
              <div class="pair">
                <label>Demo username<input v-model="memberForm.invitee" required spellcheck="false"></label>
                <label>Role<UiSelect v-model="memberForm.role" label="Role" :options="roleSelectOptions" /></label>
              </div>
              <button class="primary" :disabled="busy">Create invitation</button>
              <label v-if="invitationToken">Invitation token<input class="mono" readonly :value="invitationToken" @focus="($event.target as HTMLInputElement).select()"></label>
            </form>
          </div>
          <div class="block-head section-gap"><h2 id="member-list">People</h2><span>{{ members.length }} total</span></div>
          <div class="table-wrap bleed"><table v-cards class="inbox members-table" aria-labelledby="member-list">
            <thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col">Access</th><th scope="col"><span class="sr-only">Actions</span></th><th scope="col" class="view-col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody><tr v-for="member in members" :key="member.id" :class="{ inactive: !member.active }">
              <td>
                <form :id="'member-' + member.id" @input="dirty = true" @submit.prevent="changeMember(member,$event)"></form>
                <span class="row-main"><span class="avatar" aria-hidden="true">{{ member.name.slice(0,1).toUpperCase() }}</span><strong>{{ member.name }}</strong><span class="muted mono" title="Sign-in name">{{ member.subject }}</span><span v-if="member.id === person?.id" class="muted">You</span></span>
              </td>
              <td class="cell-select"><UiSelect variant="cell" name="role" :form="'member-' + member.id" :label="'Role for ' + member.name" :default-value="member.role" :options="roleSelectOptions" @change="dirty = true" /></td>
              <td><label class="check"><input name="active" type="checkbox" :form="'member-' + member.id" :checked="member.active" :disabled="!member.active" @change="dirty = true"> Active</label></td>
              <td class="numeric"><button class="ghost small" :form="'member-' + member.id" :disabled="busy || !member.active">Save access</button></td>
              <td class="view-col"><span v-if="member.slug" class="view-actions"><button v-if="member.active" class="view-button" type="button" :aria-label="'Quick edit ' + member.name" data-tip="Quick edit" @click="openEdit({ kind: 'member', slug: member.slug })"><Icon name="edit" /></button><a class="view-button" :href="pageUrl('members', member.slug)" :aria-label="'Open member ' + member.name" data-tip="Open profile" @click.prevent="navigate(pageUrl('members', member.slug!))"><Icon name="view" /></a></span></td>
            </tr></tbody>
          </table></div>
          <DialerAdmin :key="'dialer-admin-' + current.id" :tenant="current.id" @drawer="(open) => settingsDrawer = open" />
        </template>
        </div>
        </Transition>
      </main>
      <main v-else id="main" ref="main" tabindex="-1" class="content">
        <Transition name="page" mode="out-in">
        <div :key="'platform/' + platformPage" class="page">
        <div class="page-head">
          <div><h1>{{ platformPageLabels[platformPage] }}</h1><p class="subtitle">{{ platformPageNotes[platformPage] }}</p></div>
        </div>
        <p v-if="error" class="alert" role="alert">{{ error }} <button class="ghost small" @click="route()">Retry</button></p>

        <template v-if="platformPage === 'command'">
          <template v-if="person?.platform.includes('subscription_admin')">
            <div class="block-head"><h2>Subscriptions</h2><span>{{ catalog.length }} workspaces</span></div>
            <dl class="kpis">
              <div v-for="item in subscriptionKpis" :key="item.label" class="kpi" :class="{ 'kpi-open': item.label === 'Suspended' && item.value }"><dt>{{ item.label }}</dt><dd>{{ item.value }}</dd><span class="kpi-note">{{ item.note }}</span></div>
            </dl>
          </template>
          <template v-if="person?.platform.includes('platform_admin')">
            <div class="block-head section-gap"><h2>Platform access</h2><span>{{ grants.length }} grants</span></div>
            <dl class="kpis">
              <div v-for="item in grantKpis" :key="item.label" class="kpi"><dt>{{ item.label }}</dt><dd>{{ item.value }}</dd><span class="kpi-note">{{ item.note }}</span></div>
            </dl>
          </template>
          <section v-if="person?.platform.includes('subscription_admin') && needsAttention.length" class="block" aria-labelledby="attention">
            <div class="block-head"><h2 id="attention">Needs attention</h2><span>{{ needsAttention.length }} without an active subscription</span></div>
            <ul class="rows">
              <li v-for="item in needsAttention" :key="item.id">
                <span class="row-main"><span class="chip-mono" :class="'tone-' + tone(item.id)" aria-hidden="true">{{ monogram(item.displayName) }}</span><strong>{{ item.displayName }}</strong></span>
                <span class="muted">{{ item.plan ? title(item.plan) : 'No plan' }}</span>
                <span class="status is-canceled">{{ item.status ? title(item.status) : 'No subscription' }}</span>
              </li>
            </ul>
          </section>
          <div class="block-head section-gap"><h2>Your tools</h2><span>{{ platformPages.length - 1 }} available</span></div>
          <ul class="tiles">
            <li v-for="page in platformPages.filter((item) => item !== 'command')" :key="page">
              <a class="tile" :href="platformUrl(page)" @click.prevent="navigate(platformUrl(page))">
                <span class="chip-mono large tool-icon" aria-hidden="true"><Icon :name="platformIcons[page]" /></span>
                <span class="tile-name">{{ platformPageLabels[page] }}</span>
                <span class="tile-meta">{{ platformPageNotes[page] }}</span>
              </a>
            </li>
          </ul>
        </template>

        <template v-else-if="platformPage === 'workspaces'">
          <div class="cards first">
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
        </template>

        <template v-else-if="platformPage === 'subscriptions'">
          <section class="block" aria-labelledby="subscriptions">
            <div class="block-head"><h2 id="subscriptions">All workspaces</h2><span>{{ catalog.length }} workspaces</span></div>
            <div class="table-wrap"><table v-cards class="inbox">
              <thead><tr><th scope="col">Workspace</th><th scope="col">Plan</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
              <tbody><tr v-for="item in catalog" :key="item.id">
                <td>
                  <form :id="'subscription-' + item.id" @input="dirty = true" @submit.prevent="changeSubscription(item,$event)"></form>
                  <span class="row-main"><span class="chip-mono" :class="'tone-' + tone(item.id)" aria-hidden="true">{{ monogram(item.displayName) }}</span><strong>{{ item.displayName }}</strong></span>
                </td>
                <td class="cell-select"><UiSelect variant="cell" name="plan" :form="'subscription-' + item.id" :label="'Plan for ' + item.displayName" :default-value="item.plan ?? 'starter'" :options="planOptions" @change="dirty = true" /></td>
                <td class="cell-select"><UiSelect variant="cell" name="status" :form="'subscription-' + item.id" :label="'Status for ' + item.displayName" :default-value="item.status ?? 'active'" :options="subscriptionStatusOptions" @change="dirty = true" /></td>
                <td class="numeric"><button class="ghost small" :form="'subscription-' + item.id" :disabled="busy">Save subscription</button></td>
              </tr></tbody>
            </table></div>
          </section>
        </template>

        <ModelProviders v-else-if="platformPage === 'models'" @drawer="(open) => settingsDrawer = open" />
        <PlatformUsage v-else-if="platformPage === 'usage'" />
        <template v-else-if="platformPage === 'grants'">
          <section class="block" aria-labelledby="grants">
            <div class="block-head"><h2 id="grants">Current grants</h2><span>{{ grants.length }} grants</span></div>
            <form class="card inline" @input="dirty = true" @submit.prevent="changeGrant">
              <label>Demo username<input v-model="grantForm.user" required spellcheck="false"></label>
              <label>Grant<UiSelect v-model="grantForm.role" label="Grant" :options="grantOptions" /></label>
              <label class="check"><input v-model="grantForm.active" type="checkbox"> Active</label>
              <button class="primary" :disabled="busy">Save grant</button>
            </form>
            <ul class="rows">
              <li v-for="grant in grants" :key="grant.subject + grant.role">
                <span class="row-main"><span class="avatar" aria-hidden="true">{{ grant.name.slice(0,1).toUpperCase() }}</span><strong>{{ grant.name }}</strong><span class="muted mono" title="Sign-in name">{{ grant.subject }}</span></span>
                <span class="muted">{{ platformLabels[grant.role] ?? grant.role }}</span>
                <span class="status" :class="grant.active ? 'is-ready' : 'is-canceled'">{{ grant.active ? 'Active' : 'Inactive' }}</span>
              </li>
            </ul>
          </section>
        </template>
        </div>
        </Transition>
      </main>
      <ChatWindows v-if="view === 'workspace' && current" :tenant="current.id" :dock="showDock ? assistant.dock === 'open' ? 'open' : 'icon' : 'none'" @navigate="navigate" />
      <AssistantDock v-if="showDock && current" :workspace-id="current.id" @navigate="navigate" />
    </div>
  </div>

  <template v-else>
    <header class="top">
      <a class="wordmark" :href="person ? '/?choose=1' : '/'" aria-label="Contact Center Pro" @click.prevent="navigate(person ? '/?choose=1' : '/')"><BrandLogo /></a>
      <div v-if="person" class="top-actions">
        <div v-if="workspaces.length" class="switcher compact">
          <UiSelect variant="switcher" label="Switch workspace" model-value="" placeholder="Choose workspace" :options="workspaceOptions"
            @change="(id) => navigate('/workspaces/' + id + '/command')" />
        </div>
        <span class="muted hide-sm" :title="'Signed in as ' + person.subject">{{ person.name }}</span>
        <button class="ghost" type="button" :disabled="busy" @click="logout">Sign out</button>
        <ThemeToggle />
      </div>
      <ThemeToggle v-else />
    </header>

    <main id="main" ref="main" tabindex="-1" class="standalone">
      <div v-if="view === 'loading'" class="skeleton" role="status"><span class="sr-only">Loading workspace…</span><i></i><i></i><i></i></div>

      <template v-if="view === 'select' || view === 'error'">
        <div class="page-head">
          <div>
            <h1>{{ view === 'error' ? trialEnded ? 'Your trial has ended' : 'Workspace unavailable' : 'Your workspaces' }}</h1>
            <p class="subtitle">{{ view === 'error' ? trialEnded ? 'The workspace and its data are kept for 30 days. Talk to sales to keep using it.' : 'This page is outside what your account can open right now. Choose a workspace you can access.' : workspaces.length ? 'Pick where you are working. Each workspace has its own role, plan and data.' : 'You are not a member of any workspace yet.' }}</p>
          </div>
          <div v-if="view === 'error'" class="actions"><a v-if="trialEnded" class="button-link" href="/signup?plan=enterprise" @click.prevent="navigate('/signup?plan=enterprise')">Talk to sales</a><button class="ghost" @click="route()">Retry</button><a class="text-action" href="/?choose=1" @click.prevent="navigate('/?choose=1')">Workspace selection</a></div>
        </div>
        <ul v-if="workspaces.length" class="tiles">
          <li v-for="item in workspaces" :key="item.id">
            <a class="tile" :class="{ off: !item.available }" :href="'/workspaces/' + item.id + '/command'" @click.prevent="navigate('/workspaces/' + item.id + '/command')">
              <span class="chip-mono large" :class="'tone-' + tone(item.id)" aria-hidden="true">{{ monogram(item.displayName) }}</span>
              <span class="tile-name">{{ item.displayName }}</span>
              <span class="tile-meta">{{ item.available ? title(item.role) : item.trialEnded ? 'Trial ended' : 'Pending or suspended' }}</span>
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


      <p v-if="error && view !== 'loading' && !trialEnded" class="alert" role="alert">{{ error }}</p>
    </main>
  </template>
  <AgentSimulator v-if="current && listSim && listSimAgent" :key="listSim.detail.campaign.id + '/' + listSimAgent.id" :tenant="current.id"
    :campaign-id="listSim.detail.campaign.id" :agent-id="listSimAgent.id" :name="listSimAgent.name" :avatar="listSimAgent.avatar"
    :campaign-name="listSim.detail.campaign.name" :campaign-direction="listSim.detail.campaign.direction" :provider="listSim.detail.voice.simulationProvider"
    :revision="0" :dirty="false" :open="listSim.open" @close="listSim.open = false" @drawer="(open) => settingsDrawer = open" />
  <Toasts />
  <ConfirmDialog />
</template>
