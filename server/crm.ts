// CRM: contacts (people), prospect lists built from them, and leads.
// People are personal data: only CRM roles read them, every write is audited, and other modules
// (calls, campaigns) see a masked number instead of the phone.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';

const segments = ['consumer', 'small_business', 'enterprise'] as const;
const openLead = "('new', 'contacted', 'qualified')";
const leadStatuses = ['new', 'contacted', 'qualified', 'converted', 'lost'] as const;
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

async function names(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1`, [tenant]);
  return new Map(rows.map((row) => [row.id as string, row.subject as string]));
}

export async function contacts(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const owners = await names(db, tenant);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT p.id, p.slug, p.full_name AS name, p.phone, p.email, p.company, p.title, p.segment,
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

export async function createContact(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const name = text(body.name, 120);
  const phone = text(body.phone, 30);
  if (!name) reject(400, 'invalid_name');
  if (!phone || !/^\+?[\d\s().-]{7,30}$/.test(phone) || phone.replace(/\D/g, '').length < 7) reject(400, 'invalid_phone');
  const email = text(body.email, 254);
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) reject(400, 'invalid_email');
  const segment = body.segment ?? 'consumer';
  if (typeof segment !== 'string' || !(segments as readonly string[]).includes(segment)) reject(400, 'invalid_segment');
  await enterTenant(db, tenant);
  const { rows: [duplicate] } = await db.query(`SELECT 1 FROM dashboard.people
    WHERE tenant_id = $1 AND regexp_replace(phone, '\\D', '', 'g') = regexp_replace($2, '\\D', '', 'g')`, [tenant, phone]);
  if (duplicate) reject(409, 'person_exists');
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.people (tenant_id, full_name, phone, email, company, title, segment, owner_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [tenant, name, phone, email, text(body.company, 120), text(body.title, 120), segment, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'person.create', correlation, row.id);
  return { id: row.id as string };
}

// Quick edit and the calling preference. Every field is optional, but at least one must be sent; each is
// validated like createContact. Changing the name keeps the slug, so existing links still work.
export async function updateContact(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  // Column names come from this fixed list, never from the request.
  const changes: [string, unknown][] = [];
  if ('name' in body) {
    const name = text(body.name, 120);
    if (!name) reject(400, 'invalid_name');
    changes.push(['full_name', name]);
  }
  let phone: string | null = null;
  if ('phone' in body) {
    phone = text(body.phone, 30);
    if (!phone || !/^\+?[\d\s().-]{7,30}$/.test(phone) || phone.replace(/\D/g, '').length < 7) reject(400, 'invalid_phone');
    changes.push(['phone', phone]);
  }
  if ('email' in body) {
    const email = text(body.email, 254);
    if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) reject(400, 'invalid_email');
    changes.push(['email', email]);
  }
  if ('company' in body) changes.push(['company', text(body.company, 120)]);
  if ('title' in body) changes.push(['title', text(body.title, 120)]);
  if ('segment' in body) {
    if (typeof body.segment !== 'string' || !(segments as readonly string[]).includes(body.segment)) reject(400, 'invalid_segment');
    changes.push(['segment', body.segment]);
  }
  const callable = 'doNotCall' in body;
  if (callable && typeof body.doNotCall !== 'boolean') reject(400, 'invalid_contact');
  if (callable) changes.push(['do_not_call', body.doNotCall]);
  if (!changes.length) reject(400, 'invalid_contact');
  await enterTenant(db, tenant);
  if (phone) {
    const { rows: [duplicate] } = await db.query(`SELECT 1 FROM dashboard.people WHERE tenant_id = $1 AND id <> $2
      AND regexp_replace(phone, '\\D', '', 'g') = regexp_replace($3, '\\D', '', 'g')`, [tenant, id, phone]);
    if (duplicate) reject(409, 'person_exists');
  }
  const sets = changes.map(([column], index) => `${column} = $${index + 3}`).join(', ');
  const { rows: [row] } = await db.query(`UPDATE dashboard.people SET ${sets}, updated_at = now()
    WHERE tenant_id = $1 AND id = $2 RETURNING do_not_call AS "doNotCall"`, [tenant, id, ...changes.map(([, value]) => value)]);
  if (!row) reject(404, 'person_not_found');
  // Do not call takes effect at once: the person leaves every campaign that has not dialed them yet.
  if (callable && body.doNotCall) {
    await db.query(`UPDATE dashboard.campaign_contacts SET status = 'skipped', updated_at = now()
      WHERE tenant_id = $1 AND person_id = $2 AND status = 'pending'`, [tenant, id]);
  }
  await enterControl(db);
  if (callable) await audit(db, actor.id, tenant, body.doNotCall ? 'person.do_not_call' : 'person.callable', correlation, id);
  if (changes.length > (callable ? 1 : 0)) await audit(db, actor.id, tenant, 'person.update', correlation, id);
  return { id, doNotCall: row.doNotCall as boolean };
}

export async function prospecting(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const owners = await names(db, tenant);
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
  const { rows: prospects } = await db.query(`SELECT p.id, p.full_name AS name, p.company, p.title, p.segment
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
  const owners = await names(db, tenant);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT l.id, l.slug, l.status, l.source, l.created_at AS "createdAt", l.updated_at AS "updatedAt",
      l.owner_id AS "ownerId", p.id AS "personId", p.slug AS "personSlug", p.full_name AS name, p.company, p.title, p.segment,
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

export async function createLead(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const person = uuid(body.personId);
  await enterTenant(db, tenant);
  const { rowCount: found } = await db.query('SELECT 1 FROM dashboard.people WHERE tenant_id = $1 AND id = $2', [tenant, person]);
  if (!found) reject(404, 'person_not_found');
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.leads (tenant_id, person_id, source, owner_id)
    VALUES ($1, $2, 'manual', $3) ON CONFLICT (tenant_id, person_id) WHERE status IN ${openLead} DO NOTHING RETURNING id`,
    [tenant, person, actor.id]);
  if (!row) reject(409, 'lead_open');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'lead.create', correlation, row.id);
  return { id: row.id as string };
}

// Moves an open lead along and/or hands it to another owner. Owners are active members who can work the CRM.
export async function updateLead(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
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
  await enterTenant(db, tenant);
  const { rows: [lead] } = await db.query('SELECT status FROM dashboard.leads WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenant, id]);
  if (!lead) reject(404, 'lead_not_found');
  // Converted and lost are final; a new conversation starts a new lead.
  if (lead.status === 'converted' || lead.status === 'lost') reject(409, 'lead_closed');
  const next = (status as string | undefined) ?? lead.status as string;
  await db.query(`UPDATE dashboard.leads SET status = $3,
      owner_id = CASE WHEN $5 THEN $6::uuid ELSE coalesce(owner_id, $4) END, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
    [tenant, id, next, actor.id, reassign, owner]);
  await enterControl(db);
  if (status !== undefined) await audit(db, actor.id, tenant, 'lead.' + status, correlation, id);
  if (reassign) await audit(db, actor.id, tenant, 'lead.assign', correlation, id);
  return { id, status: next };
}
