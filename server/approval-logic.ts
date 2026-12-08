// The rule-matching and step arithmetic of the approval workflow (docs/27-approvals.md), kept free of the database
// so it can be unit tested (tests/approvals-logic.test.ts). server/approvals.ts does the reading and writing.

export type ApprovalAction = 'create' | 'update' | 'delete';
export type Rule = { id: string; action: ApprovalAction; field: string | null; flowId: string | null };
export type FlowStep = { name: string; mode: 'any' | 'all'; groupId: string | null; userId: string | null };

// One value as it is compared and stored in a request's snapshot: empty is null, lists and objects are JSON with
// their keys sorted (a record read back from the database may list keys in another order), the rest a string.
export function norm(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'object') return stable(value);
  return String(value);
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stable((value as Record<string, unknown>)[key])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}

// The fields of an update whose proposed value differs from the record's current one.
export function changedFields(proposed: Record<string, unknown>, current: Record<string, string | null>) {
  return Object.keys(proposed).filter((key) => norm(proposed[key]) !== (current[key] ?? null));
}

// The active rules a change matches: for an update, a rule without a field matches any real change and a field rule
// matches when that field changes; creates and deletes match rules without a field. More general rules come first.
export function matchRules(rules: Rule[], action: ApprovalAction, changed: string[]) {
  return rules.filter((rule) => rule.action === action && (action !== 'update'
    ? rule.field === null
    : changed.length > 0 && (rule.field === null || changed.includes(rule.field))))
    .sort((a, b) => Number(a.field !== null) - Number(b.field !== null));
}

// The flows a change goes through, in the order of the rules that matched, each flow once. A rule without a flow
// uses the workspace default; with no default either, `null` stands for the built-in step (the workspace's admins).
export function flowsFor(matched: Rule[], defaultFlow: string | null) {
  const flows: (string | null)[] = [];
  for (const rule of matched) {
    const flow = rule.flowId ?? defaultFlow;
    if (!flows.includes(flow)) flows.push(flow);
  }
  return flows;
}

// Whether a step is done: `any` needs one approval, `all` an approval from every approver it was given.
export function stepComplete(mode: 'any' | 'all', approvers: string[], approvals: string[]) {
  const approved = new Set(approvals.filter((user) => approvers.includes(user)));
  return mode === 'any' ? approved.size > 0 : approvers.length > 0 && approvers.every((user) => approved.has(user));
}

// The people who may decide a step: the step's candidates who are eligible, never the requester. With none, the
// workspace's admins (again without the requester) stand in, so a change cannot be held with nobody to decide it.
export function eligibleApprovers(candidates: string[], eligible: Set<string>, admins: string[], requester: string) {
  const chosen = [...new Set(candidates)].filter((user) => user !== requester && eligible.has(user));
  if (chosen.length) return chosen;
  return [...new Set(admins)].filter((user) => user !== requester);
}
