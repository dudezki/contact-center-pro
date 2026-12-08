// CRM: contacts (people), prospect lists built from them, and leads.
// People are personal data: only CRM roles read them, every write is audited, and other modules
// (calls, campaigns) see a masked number instead of the phone.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { holdForApproval } from './approvals.ts';
import { register, slugLink, values, type Field, type Gate } from './approval-registry.ts';
import { history as enrichmentHistory } from './enrichment.ts';
import { memberNames } from './names.ts';
import { companyName, facebookPattern, instagramPattern, primaryCompanySql, setPrimaryCompany, xPattern, youtubePattern } from './companies.ts';

const segments = ['consumer', 'small_business', 'enterprise'] as const;
const openLead = "('new', 'contacted', 'mql', 'qualified')";
// mql is the marketing-qualified stage; qualified is the sales-qualified (SQL) stage.
const leadStatuses = ['new', 'contacted', 'mql', 'qualified', 'converted', 'lost'] as const;
export const maskSql = (column: string) => `'•••-•••-' || right(regexp_replace(${column}, '\\D', '', 'g'), 4)`;
const maxListSize = 300;
// Roles that hold the CRM permission (policy.ts), and so may own contacts and leads.
export const crmRoles = ['admin', 'manager', 'supervisor'];

const text = (value: unknown, max: number) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return reject(400, 'invalid_contact');
  const trimmed = value.trim();
  if (trimmed.length > max) reject(400, 'invalid_contact');
  return trimmed || null;
};


export async function contacts(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const owners = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT p.id, p.slug, p.full_name AS name, p.phone, p.email, ${primaryCompanySql('p')} AS company, p.title, p.segment,
      p.do_not_call AS "doNotCall", p.source, p.owner_id AS "ownerId", p.created_at AS "createdAt",
      l.status AS "leadStatus",
      (SELECT count(*)::int FROM dashboard.prospect_list_members m WHERE (m.tenant_id, m.person_id) = (p.tenant_id, p.id)) AS lists,
      (SELECT max(k.updated_at) FROM dashboard.campaign_contacts k WHERE (k.tenant_id, k.person_id) = (p.tenant_id, p.id) AND k.attempts > 0) AS "lastCalled"
    FROM dashboard.people p
    LEFT JOIN dashboard.leads l ON (l.tenant_id, l.person_id) = (p.tenant_id, p.id) AND l.status IN ${openLead}
    WHERE p.tenant_id = $1 ORDER BY p.full_name LIMIT 1000`, [tenant]);
  return {
    canManage: workspace.permissions.includes('crm_manage'),
    people: rows.map(({ ownerId, ...row }) => ({ ...row, owner: ownerId ? owners.get(ownerId) ?? null : null }))
  };
}

export async function createContact(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'crm_manage');
  const name = text(body.name, 120);
  const phone = text(body.phone, 30);
  if (!name) reject(400, 'invalid_name');
  if (!phone || !/^\+?[\d\s().-]{7,30}$/.test(phone) || phone.replace(/\D/g, '').length < 7) reject(400, 'invalid_phone');
  const email = text(body.email, 254);
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) reject(400, 'invalid_email');
  const segment = body.segment ?? 'consumer';
  if (typeof segment !== 'string' || !(segments as readonly string[]).includes(segment)) reject(400, 'invalid_segment');
  const company = companyName(body.company);
  // A rule may hold new contacts for approval (server/approvals.ts); then nothing is written yet.
  const held = await holdForApproval(db, tenant, actor, { entity: 'crm.contact', action: 'create', body, label: name!,
    proposed: { name, phone, email, title: text(body.title, 120), segment, company } }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const { rows: [duplicate] } = await db.query(`SELECT 1 FROM dashboard.people
    WHERE tenant_id = $1 AND regexp_replace(phone, '\\D', '', 'g') = regexp_replace($2, '\\D', '', 'g')`, [tenant, phone]);
  if (duplicate) reject(409, 'person_exists');
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.people (tenant_id, full_name, phone, email, title, segment, owner_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [tenant, name, phone, email, text(body.title, 120), segment, actor.id]);
  // The company named here becomes the contact's primary company, added to the workspace's companies if new.
  if (company) await setPrimaryCompany(db, tenant, row.id, company, actor.id);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'person.create', correlation, row.id);
  return { id: row.id as string };
}

// Quick edit, inline edits on the contact page and the calling preference. Every field is optional, but at least
// one must be sent; each is validated like createContact (the enrichment fields like their database checks).
// Sending null or '' clears an optional field; name, phone, segment and the calling preference cannot be cleared.
// Changing the name keeps the slug, so existing links still work. Each field that actually changed is recorded in
// contact_field_changes with its old and new value, in the same transaction as the update.
const linkedinPattern = /^https:\/\/([a-z]+\.)?linkedin\.com\/in\/[A-Za-z0-9_%-]+\/?$/;
const validPhone = (phone: string | null) => !!phone && /^\+?[\d\s().-]{7,30}$/.test(phone) && phone.replace(/\D/g, '').length >= 7;
const optional = (max: number, pattern?: RegExp, code = 'invalid_contact') => (value: unknown) => {
  const result = text(value, max);
  return !result || !pattern || pattern.test(result) ? result : reject(400, code);
};
// Request key → [column, validator]. Column names come from this fixed list, never from the request. The company
// is not a column: `company` names the contact's primary company (companies.ts). Industry, company size and website
// belong to the company now and are edited on its page.
const editable: Record<string, [string, (value: unknown) => unknown]> = {
  name: ['full_name', (value) => text(value, 120) ?? reject(400, 'invalid_name')],
  phone: ['phone', (value) => { const phone = text(value, 30); return validPhone(phone) ? phone : reject(400, 'invalid_phone'); }],
  email: ['email', optional(254, /^[^\s@]+@[^\s@]+$/, 'invalid_email')],
  title: ['title', optional(120)],
  segment: ['segment', (value) => typeof value === 'string' && (segments as readonly string[]).includes(value) ? value : reject(400, 'invalid_segment')],
  doNotCall: ['do_not_call', (value) => typeof value === 'boolean' ? value : reject(400, 'invalid_contact')],
  location: ['location', optional(120)],
  linkedinUrl: ['linkedin_url', optional(200, linkedinPattern, 'invalid_linkedin')],
  // A contact's own pages, in the same shapes as a company's (companies.ts).
  facebookUrl: ['facebook_url', optional(200, facebookPattern, 'invalid_facebook')],
  instagramUrl: ['instagram_url', optional(200, instagramPattern, 'invalid_instagram')],
  youtubeUrl: ['youtube_url', optional(200, youtubePattern, 'invalid_youtube')],
  xUrl: ['x_url', optional(200, xPattern, 'invalid_x')]
};
const stored = (value: unknown) => value === null || value === undefined ? null : String(value);

export async function updateContact(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'crm_manage');
  const changes: [string, unknown][] = Object.entries(editable).filter(([key]) => key in body)
    .map(([key, [column, check]]) => [column, check(body[key])]);
  const companyChange = 'company' in body;
  const company = companyChange ? companyName(body.company) : null;
  if (!changes.length && !companyChange) reject(400, 'invalid_contact');
  const phone = changes.find(([column]) => column === 'phone')?.[1] as string | undefined;
  const callable = 'doNotCall' in body;
  // Held for approval when a rule covers this edit, and refused while an earlier change waits (server/approvals.ts).
  const proposed: Record<string, unknown> = Object.fromEntries(Object.keys(editable).filter((key) => key in body)
    .map((key) => [key, changes.find(([column]) => column === editable[key]![0])![1]]));
  if (companyChange) proposed.company = company;
  const held = await holdForApproval(db, tenant, actor, { entity: 'crm.contact', action: 'update', id, body, proposed }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  // The values before the change, locked so two edits at once record a consistent history.
  const { rows: [before] } = await db.query(`SELECT id${changes.map(([column]) => ', ' + column).join('')} FROM dashboard.people
    WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, id]);
  if (!before) reject(404, 'person_not_found');
  if (phone) {
    const { rows: [duplicate] } = await db.query(`SELECT 1 FROM dashboard.people WHERE tenant_id = $1 AND id <> $2
      AND regexp_replace(phone, '\\D', '', 'g') = regexp_replace($3, '\\D', '', 'g')`, [tenant, id, phone]);
    if (duplicate) reject(409, 'person_exists');
  }
  const sets = changes.map(([column], index) => `${column} = $${index + 3}, `).join('');
  const { rows: [row] } = await db.query(`UPDATE dashboard.people SET ${sets}updated_at = now()
    WHERE tenant_id = $1 AND id = $2 RETURNING do_not_call AS "doNotCall"`, [tenant, id, ...changes.map(([, value]) => value)]);
  const changed: [string, unknown][] = changes.filter(([column, value]) => stored(before[column]) !== stored(value))
    .map(([column, value]) => [column, value]);
  const fromValue = new Map(changed.map(([column]) => [column, stored(before[column])]));
  if (companyChange) {
    const moved = await setPrimaryCompany(db, tenant, id, company, actor.id);
    if (moved.from !== moved.to) { changed.push(['company', moved.to]); fromValue.set('company', moved.from); }
  }
  if (changed.length) {
    await db.query(`INSERT INTO dashboard.contact_field_changes (tenant_id, person_id, field, old_value, new_value, changed_by, correlation_id)
      SELECT $1, $2, c.field, c.old_value, c.new_value, $3, $4 FROM unnest($5::text[], $6::text[], $7::text[]) AS c(field, old_value, new_value)`,
      [tenant, id, actor.id, correlation, changed.map(([column]) => column), changed.map(([column]) => fromValue.get(column) ?? null), changed.map(([, value]) => stored(value))]);
  }
  // Do not call takes effect at once: the person leaves every campaign that has not dialed them yet.
  if (callable && body.doNotCall) {
    await db.query(`UPDATE dashboard.campaign_contacts SET status = 'skipped', updated_at = now()
      WHERE tenant_id = $1 AND person_id = $2 AND status = 'pending'`, [tenant, id]);
  }
  await enterControl(db);
  if (callable) await audit(db, actor.id, tenant, body.doNotCall ? 'person.do_not_call' : 'person.callable', correlation, id);
  if (changes.length > (callable ? 1 : 0) || companyChange) await audit(db, actor.id, tenant, 'person.update', correlation, id);
  return { id, doNotCall: row.doNotCall as boolean, changed: changed.length };
}

// One contact's field history, newest first: edits from contact_field_changes and applied enrichment, which keeps
// its own record. Anyone who can open the contact (the CRM permission) can read it, like the contact itself.
export async function contactHistory(db: Client, tenant: string, actor: Actor, id: string) {
  await context(db, tenant, actor.id, 'crm');
  const owners = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const { rowCount } = await db.query('SELECT 1 FROM dashboard.people WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!rowCount) reject(404, 'person_not_found');
  const { rows: edits } = await db.query(`SELECT field, old_value AS "from", new_value AS "to", changed_by AS "byId", created_at AS at
    FROM dashboard.contact_field_changes WHERE tenant_id = $1 AND person_id = $2 ORDER BY created_at DESC, id DESC LIMIT 300`, [tenant, id]);
  const enriched = await enrichmentHistory(db, tenant, id);
  const changes = [
    ...edits.map((row) => ({ ...row, source: 'edit' as const, provider: null })),
    ...enriched.map((row) => ({ field: row.field, from: row.from, to: row.to, byId: row.byId, at: row.at, source: 'enrichment' as const, provider: row.source }))
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return { changes: changes.map(({ byId, ...row }) => ({ ...row, by: byId ? owners.get(byId) ?? 'Former member' : null })) };
}

export async function prospecting(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const owners = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const { rows: lists } = await db.query(`SELECT l.id, l.name, l.created_by AS "createdBy", l.created_at AS "createdAt",
      count(m.person_id)::int AS people,
      count(m.person_id) FILTER (WHERE NOT p.do_not_call)::int AS callable,
      count(m.person_id) FILTER (WHERE o.id IS NOT NULL)::int AS leads,
      (SELECT count(*)::int FROM dashboard.campaigns c WHERE (c.tenant_id, c.prospect_list_id) = (l.tenant_id, l.id)) AS campaigns
    FROM dashboard.prospect_lists l
    LEFT JOIN dashboard.prospect_list_members m ON (m.tenant_id, m.list_id) = (l.tenant_id, l.id)
    LEFT JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
    LEFT JOIN dashboard.leads o ON (o.tenant_id, o.person_id) = (p.tenant_id, p.id) AND o.status IN ${openLead}
    WHERE l.tenant_id = $1 GROUP BY l.tenant_id, l.id ORDER BY l.created_at DESC`, [tenant]);
  // Prospects: callable people who have no open lead yet.
  const { rows: prospects } = await db.query(`SELECT p.id, p.full_name AS name, ${primaryCompanySql('p')} AS company, p.title, p.segment
    FROM dashboard.people p WHERE p.tenant_id = $1 AND NOT p.do_not_call
      AND NOT EXISTS (SELECT FROM dashboard.leads l WHERE (l.tenant_id, l.person_id) = (p.tenant_id, p.id) AND l.status IN ${openLead})
    ORDER BY p.full_name LIMIT 1000`, [tenant]);
  return {
    canManage: workspace.permissions.includes('crm_manage'),
    lists: lists.map(({ createdBy, ...row }) => ({ ...row, createdBy: owners.get(createdBy) ?? 'Former member' })),
    prospects
  };
}

export async function createList(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const name = text(body.name, 80);
  if (!name) reject(400, 'invalid_name');
  if (!Array.isArray(body.personIds) || !body.personIds.length || body.personIds.length > maxListSize) reject(400, 'invalid_people');
  const ids = [...new Set((body.personIds as unknown[]).map(uuid))];
  await enterTenant(db, tenant);
  const { rows: [{ found }] } = await db.query(`SELECT count(*)::int AS found FROM dashboard.people
    WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenant, ids]);
  if (found !== ids.length) reject(400, 'invalid_people');
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.prospect_lists (tenant_id, name, created_by)
    VALUES ($1, $2, $3) RETURNING id`, [tenant, name, actor.id]);
  await db.query(`INSERT INTO dashboard.prospect_list_members (tenant_id, list_id, person_id)
    SELECT $1, $2, unnest($3::uuid[])`, [tenant, row.id, ids]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'prospect_list.create', correlation, row.id);
  return { id: row.id as string, people: ids.length };
}

// Turns every callable person on a list who has no open lead into a new lead.
export async function generateLeads(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  await enterTenant(db, tenant);
  const { rowCount: listFound } = await db.query('SELECT 1 FROM dashboard.prospect_lists WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!listFound) reject(404, 'list_not_found');
  const { rowCount } = await db.query(`INSERT INTO dashboard.leads (tenant_id, person_id, source, owner_id)
    SELECT m.tenant_id, m.person_id, 'prospecting', $3 FROM dashboard.prospect_list_members m
    JOIN dashboard.people p ON (p.tenant_id, p.id) = (m.tenant_id, m.person_id)
    WHERE m.tenant_id = $1 AND m.list_id = $2 AND NOT p.do_not_call
    ON CONFLICT (tenant_id, person_id) WHERE status IN ${openLead} DO NOTHING`, [tenant, id, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'lead.generate', correlation, id);
  return { created: rowCount ?? 0 };
}

export async function leads(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const owners = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT l.id, l.slug, l.status, l.source, l.created_at AS "createdAt", l.updated_at AS "updatedAt",
      l.owner_id AS "ownerId", p.id AS "personId", p.slug AS "personSlug", p.full_name AS name, ${primaryCompanySql('p')} AS company, p.title, p.segment,
      ${maskSql('p.phone')} AS phone, c.name AS campaign
    FROM dashboard.leads l
    JOIN dashboard.people p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id)
    LEFT JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (l.tenant_id, l.campaign_id)
    WHERE l.tenant_id = $1
    ORDER BY l.status IN ('converted', 'lost'), l.updated_at DESC LIMIT 1000`, [tenant]);
  return {
    canManage: workspace.permissions.includes('crm_manage'),
    leads: rows.map(({ ownerId, ...row }) => ({ ...row, owner: ownerId ? owners.get(ownerId) ?? null : null }))
  };
}

export async function createLead(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'crm_manage');
  const person = uuid(body.personId);
  await enterTenant(db, tenant);
  const { rows: [found] } = await db.query('SELECT full_name AS name FROM dashboard.people WHERE tenant_id = $1 AND id = $2', [tenant, person]);
  if (!found) reject(404, 'person_not_found');
  const held = await holdForApproval(db, tenant, actor, { entity: 'crm.lead', action: 'create', body, label: `${found.name} (lead)`,
    proposed: { contact: found.name } }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.leads (tenant_id, person_id, source, owner_id)
    VALUES ($1, $2, 'manual', $3) ON CONFLICT (tenant_id, person_id) WHERE status IN ${openLead} DO NOTHING RETURNING id`,
    [tenant, person, actor.id]);
  if (!row) reject(409, 'lead_open');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'lead.create', correlation, row.id);
  return { id: row.id as string };
}

// Moves an open lead along and/or hands it to another owner. Owners are active members who can work the CRM.
export async function updateLead(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'crm_manage');
  const status = body.status;
  const reassign = 'ownerId' in body;
  if (status === undefined && !reassign) reject(400, 'invalid_status');
  if (status !== undefined && (typeof status !== 'string' || !(leadStatuses as readonly string[]).includes(status))) reject(400, 'invalid_status');
  const owner = reassign && body.ownerId !== null ? uuid(body.ownerId) : null;
  if (owner) {
    const { rows: [member] } = await db.query('SELECT role FROM dashboard.memberships WHERE tenant_id = $1 AND user_id = $2 AND active', [tenant, owner]);
    if (!member || !crmRoles.includes(member.role)) reject(400, 'invalid_owner');
  }
  const proposed: Record<string, unknown> = status === undefined ? {} : { status };
  if (reassign) proposed.ownerId = owner;
  const held = await holdForApproval(db, tenant, actor, { entity: 'crm.lead', action: 'update', id, body, proposed }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const { rows: [lead] } = await db.query('SELECT status FROM dashboard.leads WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenant, id]);
  if (!lead) reject(404, 'lead_not_found');
  // Converted and lost are final; a new conversation starts a new lead.
  if (lead.status === 'converted' || lead.status === 'lost') reject(409, 'lead_closed');
  const next = (status as string | undefined) ?? lead.status as string;
  await db.query(`UPDATE dashboard.leads SET status = $3,
      owner_id = CASE WHEN $5 THEN $6::uuid ELSE coalesce(owner_id, $4) END, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
    [tenant, id, next, actor.id, reassign, owner]);
  // MQL, SQL and Won are recorded once per lead and credited to the agent who last spoke with the person (migration 035).
  if (status !== undefined) await db.query('SELECT dashboard.record_lead_stages($1, $2, $3, $4, now())', [tenant, id, next, actor.id]);
  await enterControl(db);
  if (status !== undefined) await audit(db, actor.id, tenant, 'lead.' + status, correlation, id);
  if (reassign) await audit(db, actor.id, tenant, 'lead.assign', correlation, id);
  return { id, status: next };
}

// What this module offers to approval rules (server/approval-registry.ts, docs/27-approvals.md).
const contactFields: Field[] = [
  { key: 'name', label: 'Name' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' }, { key: 'title', label: 'Job title' },
  { key: 'segment', label: 'Segment' }, { key: 'doNotCall', label: 'Do not call', format: 'boolean' }, { key: 'company', label: 'Company' },
  { key: 'location', label: 'Location' }, { key: 'linkedinUrl', label: 'LinkedIn' }, { key: 'facebookUrl', label: 'Facebook' },
  { key: 'instagramUrl', label: 'Instagram' }, { key: 'youtubeUrl', label: 'YouTube' }, { key: 'xUrl', label: 'X' }
];
register(
  {
    entity: 'crm.contact', version: 1, module: 'CRM', label: 'Contact', actions: ['create', 'update'], fields: contactFields, readAction: 'crm', lock: 'contact',
    link: slugLink('contacts', 'people'),
    async current(db, tenant, id) {
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query(`SELECT p.full_name AS name, p.phone, p.email, p.title, p.segment, p.do_not_call AS "doNotCall",
          ${primaryCompanySql('p')} AS company, p.location, p.linkedin_url AS "linkedinUrl", p.facebook_url AS "facebookUrl",
          p.instagram_url AS "instagramUrl", p.youtube_url AS "youtubeUrl", p.x_url AS "xUrl"
        FROM dashboard.people p WHERE p.tenant_id = $1 AND p.id = $2`, [tenant, id]);
      return row ? { label: row.name, values: values(row, contactFields.map((field) => field.key)) } : null;
    },
    apply: (db, tenant, actor, action, id, body, correlation, gate) => action === 'create'
      ? createContact(db, tenant, actor, body, correlation, gate) : updateContact(db, tenant, actor, id!, body, correlation, gate)
  },
  {
    entity: 'crm.lead', version: 1, module: 'CRM', label: 'Lead', actions: ['create', 'update'], readAction: 'crm', lock: 'lead',
    link: slugLink('leads', 'leads'),
    fields: [{ key: 'status', label: 'Stage' }, { key: 'ownerId', label: 'Owner', format: 'member' }],
    async current(db, tenant, id) {
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query(`SELECT l.status, l.owner_id AS "ownerId", p.full_name AS name FROM dashboard.leads l
        JOIN dashboard.people p ON (p.tenant_id, p.id) = (l.tenant_id, l.person_id) WHERE l.tenant_id = $1 AND l.id = $2`, [tenant, id]);
      return row ? { label: `${row.name} (lead)`, values: values(row, ['status', 'ownerId']) } : null;
    },
    apply: (db, tenant, actor, action, id, body, correlation, gate) => action === 'create'
      ? createLead(db, tenant, actor, body, correlation, gate) : updateLead(db, tenant, actor, id!, body, correlation, gate)
  }
);
