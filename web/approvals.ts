// Approvals on the client (server/approvals.ts, docs/27-approvals.md): the shapes the API returns, the sidebar's
// "waiting on you" count, and what the person who saved sees when a save is held for approval.
//
// A held save reaches its caller as a HeldError from api() (web/api.ts), so every save site already treats the value
// as not saved. This module adds the one message about it, and tells open record pages to re-read their lock.
import { reactive } from 'vue';
import { api, ApiError, heldListeners, type HeldError } from './api';
import { toast } from './toasts';

export type ApprovalAction = 'create' | 'update' | 'delete';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'stale' | 'failed';
export type CatalogEntry = { entity: string; module: string; label: string; actions: ApprovalAction[]; fields: { key: string; label: string }[]; always: boolean };
export type ApprovalStep = { name: string; mode: 'any' | 'all'; groupId: string | null; userId: string | null; approver: string };
export type ApprovalProfileRow = { id: string; name: string; isDefault: boolean; description: string; owner: string | null; ruleCount: number; steps: ApprovalStep[] };
export type ApprovalGroup = { id: string; name: string; description: string; memberIds: string[]; members: string[] };
export type ApprovalRule = { id: string; entity: string; action: ApprovalAction; field: string | null; flowId: string | null; active: boolean;
  module: string; entityLabel: string; fieldLabels: string[]; orphaned: boolean };
export type ApprovalSettings = { catalog: CatalogEntry[]; people: { id: string; name: string; role: string }[]; groups: ApprovalGroup[];
  flows: ApprovalProfileRow[]; rules: ApprovalRule[] };
export type ApprovalRow = { id: string; entity: string; action: ApprovalAction; recordLabel: string; fields: string[]; status: ApprovalStatus;
  currentStep: number; stepCount: number; stepName: string | null; requestedBy: string; requestedAt: string; decidedAt: string | null;
  module: string; entityLabel: string; fieldLabels: string[]; reason?: string | null };
export type ApprovalList = { canManage: boolean; toReview: number; requests: ApprovalRow[] };
export type ApprovalDetail = {
  id: string; entity: string; action: ApprovalAction; module: string; entityLabel: string; recordLabel: string; recordId: string | null;
  resultId: string | null; status: ApprovalStatus; currentStep: number; stepCount: number; requestedBy: string; requestedAt: string;
  youAsked: boolean; subject: string | null; youAreSubject: boolean; profiles: string[];
  decidedBy: string | null; decidedAt: string | null; reason: string | null; error: string | null; link: string | null;
  changes: { field: string; label: string; before: string | null; current: string | null; proposed: string | null }[];
  // The record no longer holds what the request saw (it will close as not applied when approved).
  changedSince: boolean;
  steps: { position: number; name: string; mode: 'any' | 'all'; status: 'waiting' | 'active' | 'approved' | 'rejected'; profile: string | null;
    approvers: { name: string; decision: 'approve' | 'reject' | null; reason: string | null; at: string | null; you: boolean }[] }[];
  canDecide: boolean; canCancel: boolean;
};
export type ApprovalProfile = {
  canManage: boolean;
  profile: { id: string; name: string; isDefault: boolean; description: string; reason: string; context: string; ownerId: string | null; owner: string | null;
    createdBy: string | null; createdAt: string; updatedBy: string | null; updatedAt: string };
  steps: { position: number; name: string; mode: 'any' | 'all'; kind: 'group' | 'person'; groupId: string | null; userId: string | null; approver: string; people: string[] }[];
  usedBy: (Omit<ApprovalRule, 'flowId'>)[];
  summary: { waiting: number; approved: number; rejected: number; other: number; medianSeconds: number | null };
  requests: ApprovalRow[];
  updates: { actor: string; summary: string; at: string }[];
};
export type LockState = { locked: boolean; requestId: string | null; mine: boolean };

export const actionLabels: Record<ApprovalAction, string> = { create: 'Add', update: 'Edit', delete: 'Delete' };
export const statusLabels: Record<ApprovalStatus, string> = {
  pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled', stale: 'Not applied', failed: 'Not applied'
};
// The .status class each state wears (docs/UI-STANDARDS.md).
export const statusTone: Record<ApprovalStatus, string> = {
  pending: 'is-pending', approved: 'is-closed', rejected: 'is-open', cancelled: 'is-canceled', stale: 'is-canceled', failed: 'is-open'
};

// What a request asks, in a short line: "Change Do not call", "Delete Incentive quote".
export function changeTitle(row: Pick<ApprovalRow, 'action' | 'entityLabel' | 'fieldLabels'>) {
  if (row.action === 'create') return `Add ${row.entityLabel.toLowerCase()}`;
  if (row.action === 'delete') return `Delete ${row.entityLabel.toLowerCase()}`;
  return row.fieldLabels.length ? `Change ${row.fieldLabels.slice(0, 2).join(', ')}${row.fieldLabels.length > 2 ? ` +${row.fieldLabels.length - 2}` : ''}` : `Edit ${row.entityLabel.toLowerCase()}`;
}

// The message an API failure shows (web/api.ts maps known codes to text).
export const failure = (error: unknown) => error instanceof ApiError ? error.message : 'Connection interrupted. Try again.';

export function duration(seconds: number | null) {
  if (seconds === null) return '—';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86_400 * 2) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86_400)} d`;
}

// The sidebar count, and a counter record pages watch to re-read their lock after a held save or a live signal.
export const approvalState = reactive({ tenant: '', toReview: 0, changed: 0 });

export async function refreshApprovals(tenant: string) {
  approvalState.changed++;
  if (!tenant) return;
  try {
    const { toReview } = await api<{ toReview: number }>(`/api/tenants/${tenant}/approvals/summary`);
    if (approvalState.tenant === tenant) approvalState.toReview = toReview;
  } catch { /* the count is a hint; the inbox itself reports errors */ }
}

export function followApprovals(tenant: string) {
  approvalState.tenant = tenant;
  approvalState.toReview = 0;
  void refreshApprovals(tenant);
}

// HR requests (leave, corrections, overtime) are requests, not changes to a record.
const fieldWords = (held: HeldError) => held.approval.entity.startsWith('hr.') ? 'Your request' : held.approval.fields.length ? 'Your change' : held.approval.action === 'create' ? 'The new record' : held.approval.action === 'delete' ? 'The deletion' : 'Your change';

heldListeners.add((held) => {
  const steps = held.approval.steps > 1 ? ` It has ${held.approval.steps} approval steps.` : '';
  toast.info(`${fieldWords(held)} was sent for approval and applies once it is approved.${steps}`);
  void refreshApprovals(approvalState.tenant);
});
