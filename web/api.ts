export type Identity = { id: string; subject: string; platform: string[] };
export type Workspace = { id: string; displayName: string; role: string; available: boolean };
export type Context = Workspace & { plan: string; modules: string[]; planModules: string[]; permissions: string[]; seats: number };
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
export type Scores = { greeting: number; accuracy: number; compliance: number; empathy: number; resolution: number };
export type Evaluation = Scores & { id: string; conversationId: string; subject: string; queue: string; channel: string;
  agentId: string; agent: string; reviewer: string; score: number; notes: string; createdAt: string };
export type Reviewable = { id: string; subject: string; queue: string; channel: string; agentId: string; agent: string; handleSeconds: number | null; openedAt: string };
export type AgentPerformance = { id: string; subject: string; state: string; handled: number; closed: number; handleSeconds: number | null; score: number | null; evaluations: number };
export type Count = { status: string; count: number };
export type Report = { id: string; status: string };
export type Member = { id: string; subject: string; role: string; active: boolean };
export type Grant = { subject: string; role: string; active: boolean };
export type Catalog = { id: string; displayName: string; plan: string | null; status: string | null; revision: number };

const messages: Record<string,string> = {
  authentication_required: 'Your session expired. Sign in again to continue.',
  invalid_credentials: 'Check your demo username and password.',
  workspace_not_found: 'This workspace is unavailable to your account.',
  workspace_unavailable: 'This workspace is pending or suspended. Contact your administrator for access.',
  forbidden: 'Your role or plan does not allow this action.',
  too_many_attempts: 'Too many sign-in attempts. Wait a minute and try again.',
  stale_revision: 'The subscription changed. Refresh the catalog and try again.',
  final_admin: 'Keep at least one active administrator.',
  seat_limit: 'The workspace has reached its seat limit.',
  slug_taken: 'That workspace slug is already in use.',
  already_evaluated: 'Someone already scored this conversation.',
  not_ready_for_review: 'Only closed, assigned conversations can be scored.',
  invalid_scores: 'Score every criterion from 1 to 5.',
  invalid_state: 'Choose a valid status.',
  call_not_live: 'That call has already ended.',
  already_barged: 'Another manager has already joined this call.',
  not_barged: 'You are not on this call.',
  call_not_found: 'That call is no longer on the floor.',
  invitation_not_found: 'This invitation has expired, was used already, or belongs to another account.'
};
export class ApiError extends Error {
  constructor(status: number, code: string) {
    super(messages[code] ?? 'The action could not be completed.');
    this.status = status;
  }
  readonly status: number;
}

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
  return response.json() as Promise<T>;
}
