// A workspace's industries: the pick-list behind a contact's Industry (migration 042, docs/09-quick-view.md).
// A contact's industry must be on its workspace's list, so the same industry is spelled one way. Names match
// case-insensitively and with spacing collapsed, and the list's spelling is what gets stored. Admins and managers
// (crm_manage) add to the list; nobody renames or removes entries here, so a stored value never loses its entry.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context } from './policy.ts';

export const maxIndustries = 200;

// Trimmed, single-spaced and starting with a capital like the standard list ("Kite surfing schools"), at most 80
// characters; null for an empty value. Only the first letter changes, so names like "IT services" keep their case.
export function industryName(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return reject(400, 'invalid_industry');
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) return null;
  return name.length > 80 ? reject(400, 'invalid_industry') : name[0]!.toLocaleUpperCase('en') + name.slice(1);
}

// The workspace's industries in alphabetical order. Call it inside the tenant.
export async function industryNames(db: Client, tenant: string) {
  const { rows } = await db.query<{ name: string }>('SELECT name FROM dashboard.industries WHERE tenant_id = $1 ORDER BY lower(name)', [tenant]);
  return rows.map((row) => row.name);
}

// The list's spelling of a name, or undefined when the workspace has no such industry. Call it inside the tenant.
export async function listedIndustry(db: Client, tenant: string, name: string) {
  const { rows: [row] } = await db.query<{ name: string }>('SELECT name FROM dashboard.industries WHERE tenant_id = $1 AND lower(name) = lower($2)',
    [tenant, name]);
  return row?.name;
}

// The list's spelling of a name, adding it first when the workspace does not have it yet. Used by applied enrichment,
// whose providers name industries their own way. Call it inside the tenant.
export async function ensureIndustry(db: Client, tenant: string, name: string, by: string) {
  await db.query(`INSERT INTO dashboard.industries (tenant_id, name, created_by) VALUES ($1, $2, $3)
    ON CONFLICT (tenant_id, lower(name)) DO NOTHING`, [tenant, name, by]);
  return (await listedIndustry(db, tenant, name))!;
}

// POST /industries { name }: adds an industry, or returns the one the workspace already has under that name in any
// case. Either way the answer carries the list's spelling, which is what a contact should be set to.
export async function createIndustry(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const name = industryName(body.name) ?? reject(400, 'invalid_industry');
  await enterTenant(db, tenant);
  // The workspace's row is locked by context(), so two adds at once cannot both pass the limit.
  const existing = await listedIndustry(db, tenant, name);
  if (existing) return { name: existing, created: false };
  const { rows: [{ count }] } = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM dashboard.industries WHERE tenant_id = $1', [tenant]);
  if (count >= maxIndustries) reject(409, 'industry_limit');
  const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO dashboard.industries (tenant_id, name, created_by)
    VALUES ($1, $2, $3) RETURNING id`, [tenant, name, actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'industry.create', correlation, row!.id);
  return { name, created: true };
}
