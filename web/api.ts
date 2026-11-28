export type Identity = { id: string; subject: string; platform: string[] };
export type Workspace = { id: string; displayName: string; role: string; available: boolean };
export type Context = Workspace & { plan: string; modules: string[]; permissions: string[]; seats: number };
export type Conversation = { id: string; status: string; queue: string; subject: string; openedAt: string; assignedUserId: string | null };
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
