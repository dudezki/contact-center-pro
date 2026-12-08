// Companies (migration 043, docs/24-companies.md): a workspace's organisations and their links to contacts.
// A contact can belong to several companies; one of them is its primary company, which lists and leads show as the
// contact's company. Leads, calls, conversations, campaigns and prospect lists reach a company through its
// contacts. Anyone with the CRM permission reads companies; admins and managers (crm_manage) change them.
// The company page itself is assembled in details.ts, beside the contact page.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { assertUnlocked, holdForApproval } from './approvals.ts';
import { register, slugLink, values, type Field, type Gate } from './approval-registry.ts';
import { memberNames } from './names.ts';
import { industryName, industryNames, listedIndustry } from './industries.ts';
import { firms, fitTargets, scoreFit, targetInfo } from './icp.ts';
import { photoUrl } from './record-photos.ts';

const openLead = "('new', 'contacted', 'mql', 'qualified')";
export const companySizes = ['1-10', '11-50', '51-200', '201-1000', '1001+'];
const websitePattern = /^https?:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/\S*)?$/;
const linkedinPattern = /^https:\/\/([a-z]+\.)?linkedin\.com\/company\/[A-Za-z0-9_%-]+\/?$/;
// The company's own pages on each network, as links people open from the list and the company page.
export const facebookPattern = /^https:\/\/(www\.|m\.)?facebook\.com\/[A-Za-z0-9_.%-]+\/?$/;
export const instagramPattern = /^https:\/\/(www\.)?instagram\.com\/[A-Za-z0-9_.]+\/?$/;
export const youtubePattern = /^https:\/\/(www\.)?youtube\.com\/(@[A-Za-z0-9_.-]+|channel\/[A-Za-z0-9_-]+|c\/[A-Za-z0-9_.-]+)\/?$/;
export const xPattern = /^https:\/\/(www\.)?(x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/?$/;

// A person's primary company, as a subquery on a people row aliased `alias` (its name, or another column).
export const primaryCompanySql = (alias: string, column: 'name' | 'slug' = 'name') => `(SELECT c.${column}
  FROM dashboard.company_contacts k JOIN dashboard.companies c ON (c.tenant_id, c.id) = (k.tenant_id, k.company_id)
  WHERE (k.tenant_id, k.person_id) = (${alias}.tenant_id, ${alias}.id) AND k.is_primary)`;

// Trimmed and single-spaced, 1 to 120 characters; null for an empty value.
export function companyName(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return reject(400, 'invalid_company');
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) return null;
  return name.length > 120 ? reject(400, 'invalid_company') : name;
}
const optional = (max: number, pattern?: RegExp, code = 'invalid_company') => (value: unknown) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return reject(400, code);
  const result = value.trim();
  if (result.length > max) reject(400, code);
  return !result ? null : !pattern || pattern.test(result) ? result : reject(400, code);
};
// Request key → [column, validator]. Column names come from this fixed list, never from the request. An industry
// is checked against the workspace's list once inside the tenant.
const editable: Record<string, [string, (value: unknown) => unknown]> = {
  name: ['name', (value) => companyName(value) ?? reject(400, 'invalid_company')],
  industry: ['industry', industryName],
  companySize: ['company_size', (value) => value === null || value === '' ? null
    : typeof value === 'string' && companySizes.includes(value) ? value : reject(400, 'invalid_company_size')],
  website: ['website', optional(200, websitePattern, 'invalid_website')],
  linkedinUrl: ['linkedin_url', optional(200, linkedinPattern, 'invalid_company_linkedin')],
  location: ['location', optional(120, undefined, 'invalid_location')],
  facebookUrl: ['facebook_url', optional(200, facebookPattern, 'invalid_company_facebook')],
  instagramUrl: ['instagram_url', optional(200, instagramPattern, 'invalid_company_instagram')],
  youtubeUrl: ['youtube_url', optional(200, youtubePattern, 'invalid_company_youtube')],
  xUrl: ['x_url', optional(200, xPattern, 'invalid_company_x')]
};
const stored = (value: unknown) => value === null || value === undefined ? null : String(value);
// Validated [column, value] pairs back in request-key form, the names approval rules use (server/approvals.ts).
const proposedOf = (pairs: [string, unknown][]) => Object.fromEntries(Object.entries(editable).flatMap(([key, [column]]) => {
  const pair = pairs.find(([name]) => name === column);
  return pair ? [[key, pair[1]]] : [];
}));
async function checkIndustry(db: Client, tenant: string, changes: [string, unknown][]) {
  const industry = changes.find(([column]) => column === 'industry');
  if (industry?.[1]) industry[1] = await listedIndustry(db, tenant, industry[1] as string) ?? reject(400, 'unknown_industry');
}
const duplicate = (error: unknown) => (error as { code?: string }).code === '23505' && /companies_name/.test((error as { constraint?: string }).constraint ?? '')
  ? reject(409, 'company_exists') : Promise.reject(error);

// The company with this name in the workspace (any case and spacing), adding it when there is none. Call it inside
// the tenant.
export async function companyByName(db: Client, tenant: string, name: string, by: string | null) {
  const { rows: [added] } = await db.query<{ id: string; slug: string; name: string }>(`INSERT INTO dashboard.companies (tenant_id, name, created_by)
    VALUES ($1, $2, $3) ON CONFLICT (tenant_id, lower(name)) DO NOTHING RETURNING id, slug, name`, [tenant, name, by]);
  if (added) return { ...added, created: true };
  const { rows: [found] } = await db.query<{ id: string; slug: string; name: string }>(`SELECT id, slug, name FROM dashboard.companies
    WHERE tenant_id = $1 AND lower(name) = lower($2)`, [tenant, name]);
  return { ...found!, created: false };
}

// The id of a contact's primary company, or undefined. Call it inside the tenant.
export async function primaryCompanyId(db: Client, tenant: string, person: string) {
  const { rows: [row] } = await db.query<{ id: string }>(`SELECT company_id AS id FROM dashboard.company_contacts
    WHERE tenant_id = $1 AND person_id = $2 AND is_primary`, [tenant, person]);
  return row?.id;
}

// Sets a contact's primary company by name, adding the company when the workspace has none by that name; null
// removes the primary link. The old primary link is replaced, so the contact no longer belongs to that company; its
// other companies stay. Answers the old and new names for the contact's field history. Call it inside the tenant.
export async function setPrimaryCompany(db: Client, tenant: string, person: string, name: string | null, by: string) {
  const { rows: [old] } = await db.query<{ id: string; name: string }>(`SELECT c.id, c.name FROM dashboard.company_contacts k
    JOIN dashboard.companies c ON (c.tenant_id, c.id) = (k.tenant_id, k.company_id)
    WHERE k.tenant_id = $1 AND k.person_id = $2 AND k.is_primary`, [tenant, person]);
  const company = name ? await companyByName(db, tenant, name, by) : undefined;
  if (old && old.id !== company?.id) {
    await db.query('DELETE FROM dashboard.company_contacts WHERE tenant_id = $1 AND company_id = $2 AND person_id = $3', [tenant, old.id, person]);
  }
  if (company && old?.id !== company.id) {
    await db.query(`INSERT INTO dashboard.company_contacts (tenant_id, company_id, person_id, is_primary, created_by) VALUES ($1, $2, $3, true, $4)
      ON CONFLICT (tenant_id, company_id, person_id) DO UPDATE SET is_primary = true`, [tenant, company.id, person, by]);
  }
  // Cleared: another company the contact belongs to takes over, as when the link is removed on the company page.
  if (!company && old) await promoteOldest(db, tenant, person);
  return { from: old?.name ?? null, to: company?.name ?? null };
}

// Makes the contact's longest-held remaining company its primary one (none when it has no other).
async function promoteOldest(db: Client, tenant: string, person: string) {
  await db.query(`UPDATE dashboard.company_contacts SET is_primary = true WHERE (tenant_id, company_id, person_id) =
    (SELECT tenant_id, company_id, person_id FROM dashboard.company_contacts WHERE tenant_id = $1 AND person_id = $2 ORDER BY created_at, company_id LIMIT 1)`,
    [tenant, person]);
}

// The Companies list. Each company is scored against one ideal customer profile, `fit`: a workspace profile
// ("icp:<id>") or a campaign's ("campaign:<id>"); without one, the first workspace profile, else the first campaign.
export async function companies(db: Client, tenant: string, actor: Actor, fit?: string | null) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  const canManage = workspace.permissions.includes('crm_manage');
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT c.id, c.slug, c.name, c.industry, c.company_size AS "companySize", c.website, c.location,
      c.linkedin_url AS "linkedinUrl", c.facebook_url AS "facebookUrl", c.instagram_url AS "instagramUrl", c.youtube_url AS "youtubeUrl",
      c.x_url AS "xUrl", c.photo_hash AS "photoHash", c.enriched_at AS "enrichedAt", c.created_at AS "createdAt",
      (SELECT count(*)::int FROM dashboard.company_contacts k WHERE (k.tenant_id, k.company_id) = (c.tenant_id, c.id)) AS contacts,
      (SELECT count(*)::int FROM dashboard.leads l JOIN dashboard.company_contacts k ON (k.tenant_id, k.person_id) = (l.tenant_id, l.person_id)
        WHERE (k.tenant_id, k.company_id) = (c.tenant_id, c.id) AND l.status IN ${openLead}) AS "openLeads"
    FROM dashboard.companies c WHERE c.tenant_id = $1 ORDER BY lower(c.name) LIMIT 1000`, [tenant]);
  const targets = await fitTargets(db, tenant);
  const target = targets.find((item) => item.key === fit) ?? targets[0];
  const facts = target ? new Map((await firms(db, tenant)).map((firm) => [firm.id, firm])) : undefined;
  return {
    canManage,
    industries: canManage ? await industryNames(db, tenant) : [],
    fitTargets: targets.map(targetInfo),
    fitFor: target?.key ?? null,
    companies: rows.map(({ photoHash, ...row }) => {
      const firm = facts?.get(row.id);
      return { ...row, photo: photoUrl(tenant, 'companies', row.id, photoHash), fit: target && firm ? scoreFit(target, firm) : null };
    })
  };
}

export async function createCompany(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'crm_manage');
  if (!('name' in body)) reject(400, 'invalid_company');
  const values: [string, unknown][] = Object.entries(editable).filter(([key]) => key in body).map(([key, [column, check]]) => [column, check(body[key])]);
  await enterTenant(db, tenant);
  await checkIndustry(db, tenant, values);
  const held = await holdForApproval(db, tenant, actor, { entity: 'crm.company', action: 'create', body, label: String(values.find(([column]) => column === 'name')?.[1] ?? ''),
    proposed: proposedOf(values) }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const columns = values.map(([column]) => column);
  const { rows: [row] } = await db.query<{ id: string; slug: string; name: string }>(`INSERT INTO dashboard.companies (tenant_id, created_by, ${columns.join(', ')})
    VALUES ($1, $2, ${columns.map((_, index) => '$' + (index + 3)).join(', ')}) RETURNING id, slug, name`,
    [tenant, actor.id, ...values.map(([, value]) => value)]).catch(duplicate);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'company.create', correlation, row!.id);
  return row!;
}

// Inline edits on the company page. Every field is optional but at least one must be sent; sending null or ''
// clears an optional field (the name cannot be cleared). Renaming keeps the slug, so links still work. Each field
// that changed is recorded in company_field_changes, in the same transaction.
export async function updateCompany(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string, gate?: Gate) {
  await context(db, tenant, actor.id, 'crm_manage');
  const changes: [string, unknown][] = Object.entries(editable).filter(([key]) => key in body).map(([key, [column, check]]) => [column, check(body[key])]);
  if (!changes.length) reject(400, 'invalid_company');
  await enterTenant(db, tenant);
  await checkIndustry(db, tenant, changes);
  const held = await holdForApproval(db, tenant, actor, { entity: 'crm.company', action: 'update', id, body, proposed: proposedOf(changes) }, correlation, gate);
  if (held) return held;
  await enterTenant(db, tenant);
  const { rows: [before] } = await db.query(`SELECT ${changes.map(([column]) => column).join(', ')} FROM dashboard.companies
    WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenant, id]);
  if (!before) reject(404, 'company_not_found');
  await db.query(`UPDATE dashboard.companies SET ${changes.map(([column], index) => `${column} = $${index + 3}`).join(', ')}, updated_at = now()
    WHERE tenant_id = $1 AND id = $2`, [tenant, id, ...changes.map(([, value]) => value)]).catch(duplicate);
  const changed = changes.filter(([column, value]) => stored(before[column]) !== stored(value));
  if (changed.length) {
    await db.query(`INSERT INTO dashboard.company_field_changes (tenant_id, company_id, field, old_value, new_value, changed_by, correlation_id)
      SELECT $1, $2, c.field, c.old_value, c.new_value, $3, $4 FROM unnest($5::text[], $6::text[], $7::text[]) AS c(field, old_value, new_value)`,
      [tenant, id, actor.id, correlation, changed.map(([column]) => column), changed.map(([column]) => stored(before[column])), changed.map(([, value]) => stored(value))]);
  }
  await enterControl(db);
  await audit(db, actor.id, tenant, 'company.update', correlation, id);
  return { id, changed: changed.length };
}

// A company's field history, newest first, in the shape the contact page's field history uses.
export async function companyHistory(db: Client, tenant: string, actor: Actor, id: string) {
  await context(db, tenant, actor.id, 'crm');
  const owners = await memberNames(db, tenant);
  await enterTenant(db, tenant);
  const { rowCount } = await db.query('SELECT 1 FROM dashboard.companies WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!rowCount) reject(404, 'company_not_found');
  const { rows } = await db.query(`SELECT field, old_value AS "from", new_value AS "to", changed_by AS "byId", created_at AS at
    FROM dashboard.company_field_changes WHERE tenant_id = $1 AND company_id = $2 ORDER BY created_at DESC, id DESC LIMIT 300`, [tenant, id]);
  return { changes: rows.map(({ byId, ...row }) => ({ ...row, by: owners.get(byId) ?? 'Former member', source: 'edit', provider: null })) };
}

// Links a contact to a company. With primary (or when the contact has no primary company yet) the company becomes
// the contact's primary one; linking again just changes that flag.
export async function linkContact(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const person = uuid(body.personId);
  if (body.primary !== undefined && typeof body.primary !== 'boolean') reject(400, 'invalid_company_link');
  await enterTenant(db, tenant);
  const { rowCount: company } = await db.query('SELECT 1 FROM dashboard.companies WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!company) reject(404, 'company_not_found');
  const { rowCount: known } = await db.query('SELECT 1 FROM dashboard.people WHERE tenant_id = $1 AND id = $2', [tenant, person]);
  if (!known) reject(400, 'invalid_people');
  // Linking moves the contact's company: refused while a change to either waits for approval.
  await assertUnlocked(db, tenant, 'company', id);
  await assertUnlocked(db, tenant, 'contact', person);
  const current = await primaryCompanyId(db, tenant, person);
  const primary = body.primary === true || !current || current === id;
  if (primary && current && current !== id) {
    await db.query('UPDATE dashboard.company_contacts SET is_primary = false WHERE tenant_id = $1 AND person_id = $2 AND is_primary', [tenant, person]);
  }
  await db.query(`INSERT INTO dashboard.company_contacts (tenant_id, company_id, person_id, is_primary, created_by) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (tenant_id, company_id, person_id) DO UPDATE SET is_primary = EXCLUDED.is_primary`, [tenant, id, person, primary, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'company.link', correlation, id);
  return { primary };
}

// Removes a contact from a company. When that was the contact's primary company, its oldest other company becomes
// primary, so a contact with companies always has one.
export async function unlinkContact(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const person = uuid(body.personId);
  await assertUnlocked(db, tenant, 'company', id);
  await assertUnlocked(db, tenant, 'contact', person);
  await enterTenant(db, tenant);
  const { rows: [removed] } = await db.query<{ primary: boolean }>(`DELETE FROM dashboard.company_contacts
    WHERE tenant_id = $1 AND company_id = $2 AND person_id = $3 RETURNING is_primary AS primary`, [tenant, id, person]);
  if (!removed) reject(404, 'company_link_not_found');
  if (removed.primary) await promoteOldest(db, tenant, person);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'company.unlink', correlation, id);
  return { ok: true };
}

// What this module offers to approval rules (server/approval-registry.ts, docs/27-approvals.md).
const companyFields: Field[] = [
  { key: 'name', label: 'Name' }, { key: 'industry', label: 'Industry' }, { key: 'companySize', label: 'Company size' },
  { key: 'website', label: 'Website' }, { key: 'location', label: 'Location' }, { key: 'linkedinUrl', label: 'LinkedIn' },
  { key: 'facebookUrl', label: 'Facebook' }, { key: 'instagramUrl', label: 'Instagram' }, { key: 'youtubeUrl', label: 'YouTube' }, { key: 'xUrl', label: 'X' }
];
register(
  {
    entity: 'crm.company', version: 1, module: 'CRM', label: 'Company', actions: ['create', 'update'], fields: companyFields, readAction: 'crm', lock: 'company',
    link: slugLink('companies', 'companies'),
    async current(db, tenant, id) {
      await enterTenant(db, tenant);
      const { rows: [row] } = await db.query(`SELECT name, industry, company_size AS "companySize", website, location, linkedin_url AS "linkedinUrl",
          facebook_url AS "facebookUrl", instagram_url AS "instagramUrl", youtube_url AS "youtubeUrl", x_url AS "xUrl"
        FROM dashboard.companies WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
      return row ? { label: row.name, values: values(row, companyFields.map((field) => field.key)) } : null;
    },
    apply: (db, tenant, actor, action, id, body, correlation, gate) => action === 'create'
      ? createCompany(db, tenant, actor, body, correlation, gate) : updateCompany(db, tenant, actor, id!, body, correlation, gate)
  }
);
