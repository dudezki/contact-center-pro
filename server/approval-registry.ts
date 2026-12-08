// The kinds of record an approval rule can cover (docs/27-approvals.md, "Covering a module"). The approval engine in
// server/approvals.ts knows no module: each feature module registers its own records here, next to the code that owns
// their tables, so a change to a module's tables or request bodies is made in that module alone.
//
// An entry names one kind of record, the actions its handlers hold, the fields an update rule may name, the permission
// an approver needs to read it, how to read its current values (for the snapshot and the conflict check) and how to
// apply a held change: by calling the module's own handler as the requester, so validation, field history and audit
// stay where they are.
//
// `version` is the shape of the request body the entry's handlers accept. Bump it when that shape changes (a field is
// renamed, a value changes meaning): requests held under an older version are then closed as stale when approved,
// instead of being applied in a shape the handler no longer reads. Adding an optional field needs no bump.
//
// A module can also register a request kind (registerKind): a request it opens itself that always needs a decision,
// such as an HR leave or a time-record correction. The engine runs its steps, locks and notifications; the module
// says what happens on approval and on rejection, and who approves when no workspace rule names a profile.
//
// This file imports no feature module, so modules can register at load time without an import cycle.
import { enterTenant, type Actor, type Client } from './db.ts';
import type { Action } from './policy.ts';
import { norm, type ApprovalAction } from './approval-logic.ts';

export type Gate = { approved?: string };
export type FieldFormat = 'text' | 'member' | 'boolean' | 'list';
export type Field = { key: string; label: string; format?: FieldFormat };
export type Current = { label: string; values: Record<string, string | null> };
export type Entry = {
  entity: string;
  module: string;
  label: string;
  version: number;
  actions: ApprovalAction[];
  fields: Field[];
  readAction: Action;
  lock: string;
  // The record's label and its values in request-key form, normalized (approval-logic norm); null when it is gone.
  // Each sets its own role; callers re-enter the one they need.
  current(db: Client, tenant: string, id: string): Promise<Current | null>;
  // The record's page in the app ("contacts/ana-cruz"), for links from the inbox; null when it has none.
  link?(db: Client, tenant: string, id: string): Promise<string | null>;
  apply(db: Client, tenant: string, actor: Actor, action: ApprovalAction, id: string | null, body: Record<string, unknown>, correlation: string, gate: Gate): Promise<unknown>;
  // Set for a request kind (registerKind): the module's own hooks, used instead of re-running a handler.
  kind?: KindHooks;
};

// A request of a registered kind, as its hooks see it. `data` is what the module passed to submitRequest.
export type KindRequest = {
  id: string; tenant: string; entity: string; recordId: string | null; recordLabel: string;
  requestedBy: string; subjectUser: string; data: Record<string, unknown>;
  // Who closed it and why: the final approver, or the person who rejected or cancelled it, with their reason.
  decidedBy: string; reason: string | null; correlation: string;
};
export type KindHooks = {
  // Runs once, when the final step approves, in the approver's transaction with the tenant role entered (the hook may
  // switch roles). Throwing an HttpError closes the request as failed with that code, and rolls back what it wrote.
  apply(db: Client, request: KindRequest): Promise<unknown>;
  // Runs when the request closes without applying: rejected at any step, or cancelled. Same transaction and role.
  reject?(db: Client, request: KindRequest & { outcome: 'rejected' | 'cancelled' }): Promise<void>;
  // Who approves when no active workspace rule covers this kind: one step, any one of them approves. The requester
  // and the person the request is about are always left out; with nobody left, the workspace's admins approve.
  // Without this hook, the admins approve.
  defaultApprovers?(db: Client, tenant: string, subjectUser: string): Promise<string[]>;
};
export type Kind = KindHooks & {
  entity: string; module: string; label: string; version?: number;
  // The permission an admin needs to see the kind in Settings → Approvals, and the lock kind for its record (when the
  // request is about one record, such as a time record: only one request for it can wait at a time).
  readAction: Action; lock: string;
  // Labels for the keys of submitRequest's `details`, shown to approvers as what is asked.
  fields?: Field[];
  link?(db: Client, tenant: string, id: string): Promise<string | null>;
};

const entries = new Map<string, Entry>();

export function register(...items: Entry[]) {
  for (const item of items) {
    if (!/^[a-z]+\.[a-z_]+$/.test(item.entity)) throw new Error('approval_entity_invalid:' + item.entity);
    if (entries.has(item.entity)) throw new Error('approval_entity_registered_twice:' + item.entity);
    if (!Number.isInteger(item.version) || item.version < 1) throw new Error('approval_entity_version:' + item.entity);
    if (new Set(item.fields.map((field) => field.key)).size !== item.fields.length) throw new Error('approval_entity_fields:' + item.entity);
    entries.set(item.entity, item);
  }
}

// Registers a request kind. Rules can route it to a profile like any record ("Add" in Settings → Approvals); with no
// active rule its defaultApprovers decide it. Open one with submitRequest (server/approvals.ts).
export function registerKind(kind: Kind) {
  const { apply, reject, defaultApprovers, entity, module, label, version, readAction, lock, fields, link } = kind;
  register({
    entity, module, label, version: version ?? 1, actions: ['create'], fields: fields ?? [], readAction, lock, link,
    current: async () => null,
    apply: async () => { throw new Error('approval_kind_has_no_handler:' + entity); },
    kind: { apply, reject, defaultApprovers }
  });
}

export const entry = (entity: string) => entries.get(entity);
export const registered = () => [...entries.values()];

// A request or rule whose entity is no longer registered (a module dropped it). It reads as gone, so a request for it
// closes instead of applying, and its rules are shown as no longer in use.
export const removed = (entity: string): Entry => ({
  entity, module: '', label: entity, version: 0, actions: [], fields: [], readAction: 'approvals', lock: '',
  current: async () => null, apply: async () => { throw new Error('approval_entity_removed'); }
});
export const entryOf = (entity: string) => entries.get(entity) ?? removed(entity);

// A page link from one row's slug, for Entry.link. Table and column names come from the entry, never a request.
export const slugLink = (section: string, table: string) => async (db: Client, tenant: string, id: string) => {
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`SELECT slug FROM dashboard.${table} WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
  return row?.slug ? `${section}/${row.slug}` : null;
};

// A record's values in request-key form, for Entry.current.
export const values = (row: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map((key) => [key, norm(row[key])]));
