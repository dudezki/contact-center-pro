// Contact enrichment (docs/10-enrichment.md). A manager selects contacts and a data provider; the server looks
// them up and stores a preview: for each contact and field, the value now and the value found. The manager
// accepts fields one by one, and applying writes only accepted fields whose value has not changed since the
// preview. Applied proposals are the contact's enrichment history.
//
// Providers:
//   data_hub  the platform's own reference directory (dashboard.data_hub_people). It holds no tenant's data.
//   apollo    Apollo.io, configured per tenant. Sandbox mode returns sample data without a call; live mode calls
//             Apollo with the tenant's own key, which is stored sealed (secrets.ts) and never leaves the server.
// Only a contact's name, email and company are sent to an external provider: never the phone, notes or owner.
import { createHash } from 'node:crypto';
import { audit, enterControl, enterTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';
import { open, seal, secretStorage } from './secrets.ts';
import { ensureIndustry, industryName } from './industries.ts';
import { companyName, primaryCompanySql, setPrimaryCompany } from './companies.ts';

export const fields = ['email', 'company', 'title', 'location', 'industry', 'company_size', 'linkedin_url', 'website'] as const;
type Field = (typeof fields)[number];
type Found = { confidence: number; values: Partial<Record<Field, string>> };
type Subject = { id: string; slug: string; name: string } & Record<Field, string | null>;

const providers = {
  data_hub: { label: 'Data Hub', kind: 'native', description: 'The contact center’s own verified business directory.' },
  apollo: { label: 'Apollo', kind: 'external', description: 'Apollo.io people and company data, with your own Apollo API key.' }
} as const;
type Provider = keyof typeof providers;
const isProvider = (value: unknown): value is Provider => typeof value === 'string' && Object.hasOwn(providers, value);
const maxPeople = 100;
const previewMinutes = 30;
const sizes = ['1-10', '11-50', '51-200', '201-1000', '1001+'] as const;
const keyContext = (tenant: string, provider: string) => `${tenant}:enrichment:${provider}`;

// Values from any provider pass through these before they are stored, so they always fit the people table.
const clean = (value: unknown, max: number) => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text && text.length <= max ? text : undefined;
};
const bucket = (count: number) => count <= 10 ? '1-10' : count <= 50 ? '11-50' : count <= 200 ? '51-200' : count <= 1000 ? '201-1000' : '1001+';
const sanitize: Record<Field, (value: unknown) => string | undefined> = {
  email: (value) => {
    const email = clean(value, 254)?.toLowerCase();
    return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !email.includes('not_unlocked') ? email : undefined;
  },
  company: (value) => clean(value, 120),
  title: (value) => clean(value, 120),
  location: (value) => clean(value, 120),
  industry: (value) => clean(value, 80),
  company_size: (value) => typeof value === 'number' && value > 0 ? bucket(value)
    : (sizes as readonly string[]).includes(String(value)) ? String(value) : undefined,
  linkedin_url: (value) => {
    const url = clean(value, 200)?.replace(/^http:\/\//, 'https://').replace(/[?#].*$/, '');
    return url && /^https:\/\/([a-z]+\.)?linkedin\.com\/in\/[A-Za-z0-9_%-]+\/?$/.test(url) ? url : undefined;
  },
  website: (value) => {
    let url = clean(value, 200);
    if (url && !/^https?:\/\//.test(url)) url = 'https://' + url;
    return url && /^https?:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/\S*)?$/.test(url) ? url : undefined;
  }
};
function found(raw: Partial<Record<Field, unknown>>, confidence: number): Found | undefined {
  const values: Partial<Record<Field, string>> = {};
  for (const field of fields) {
    const value = sanitize[field](raw[field]);
    if (value !== undefined) values[field] = value;
  }
  return Object.keys(values).length ? { confidence, values } : undefined;
}

// Data Hub: an email match first, then the same name at the same company.
async function dataHub(db: Client, people: Subject[]) {
  const results = new Map<string, Found>();
  const { rows } = await db.query(`SELECT lower(email) AS key, email, company, title, location, industry, company_size, linkedin_url, website
    FROM dashboard.data_hub_people WHERE lower(email) = ANY($1::text[])`, [people.map((p) => p.email?.toLowerCase()).filter(Boolean)]);
  const byEmail = new Map(rows.map((row) => [row.key as string, row]));
  const rest = people.filter((p) => !p.email || !byEmail.has(p.email.toLowerCase()));
  const { rows: named } = await db.query(`SELECT lower(h.full_name) || '|' || lower(h.company) AS key, h.email, h.company, h.title, h.location,
      h.industry, h.company_size, h.linkedin_url, h.website
    FROM dashboard.data_hub_people h JOIN unnest($1::text[], $2::text[]) AS q(name, company)
      ON lower(h.full_name) = lower(q.name) AND lower(h.company) = lower(q.company)`,
    [rest.map((p) => p.name), rest.map((p) => p.company ?? '')]);
  const byName = new Map(named.map((row) => [row.key as string, row]));
  for (const person of people) {
    const email = person.email && byEmail.get(person.email.toLowerCase());
    const row = email ?? byName.get(`${person.name.toLowerCase()}|${(person.company ?? '').toLowerCase()}`);
    const result = row && found(row, email ? 0.95 : 0.8);
    if (result) results.set(person.id, result);
  }
  return results;
}

// Apollo sandbox: stable sample values derived from the contact, so the flow can be tried without a key.
// Results are labeled as sample data everywhere they appear and in the history.
function apolloSandbox(people: Subject[]) {
  const results = new Map<string, Found>();
  const cities = ['Austin, Texas, United States', 'Denver, Colorado, United States', 'Toronto, Ontario, Canada', 'Chicago, Illinois, United States', 'Manila, Metro Manila, Philippines', 'Seattle, Washington, United States'];
  const industries = ['Health care', 'Logistics and supply chain', 'Food and beverages', 'Health, wellness and fitness', 'Transportation', 'Retail'];
  const titles = ['Operations manager', 'Head of procurement', 'General manager', 'IT manager', 'Customer success lead'];
  for (const person of people) {
    const hash = createHash('sha256').update(person.id + person.name).digest();
    if (hash[0] % 4 === 0) continue;
    const handle = person.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const firm = person.company?.toLowerCase().replace(/[^a-z0-9]+/g, '') ?? '';
    const result = found({
      title: person.company ? titles[hash[1] % titles.length] : undefined,
      location: cities[hash[2] % cities.length],
      linkedin_url: `https://www.linkedin.com/in/${handle}-${hash.readUInt16BE(3).toString(16)}`,
      industry: person.company ? industries[hash[5] % industries.length] : undefined,
      company_size: person.company ? sizes[hash[6] % sizes.length] : undefined,
      website: firm ? `https://www.${firm}.example` : undefined
    }, 0.6 + (hash[7] % 30) / 100);
    if (result) results.set(person.id, result);
  }
  return results;
}

// Apollo live: People bulk match (up to 10 people per request). Called outside any database transaction.
async function apolloLive(people: Subject[], key: string) {
  const results = new Map<string, Found>();
  const base = process.env.APOLLO_BASE_URL ?? 'https://api.apollo.io';
  for (let start = 0; start < people.length; start += 10) {
    const batch = people.slice(start, start + 10);
    const details = batch.map((p) => {
      const [first, ...last] = p.name.split(' ');
      return { first_name: first, last_name: last.join(' ') || undefined, name: p.name, email: p.email ?? undefined, organization_name: p.company ?? undefined };
    });
    let response: Response;
    try {
      response = await fetch(`${base}/api/v1/people/bulk_match?reveal_personal_emails=false&reveal_phone_number=false`, {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json', 'cache-control': 'no-cache', 'x-api-key': key },
        body: JSON.stringify({ details })
      });
    } catch {
      return reject(502, 'source_unavailable');
    }
    if (response.status === 401 || response.status === 403) reject(409, 'source_key_rejected');
    if (response.status === 429) reject(429, 'source_rate_limited');
    if (!response.ok) reject(502, 'source_unavailable');
    const body = await response.json().catch(() => ({})) as { matches?: (Record<string, unknown> | null)[] };
    for (const [index, match] of (Array.isArray(body.matches) ? body.matches : []).entries()) {
      if (!match || typeof match !== 'object' || !batch[index]) continue;
      const org = (match.organization && typeof match.organization === 'object' ? match.organization : {}) as Record<string, unknown>;
      const place = [match.city, match.state, match.country].filter((part) => typeof part === 'string' && part).join(', ');
      const result = found({
        email: match.email, title: match.title, linkedin_url: match.linkedin_url, location: place || undefined,
        company: org.name, industry: typeof org.industry === 'string' ? org.industry[0]?.toUpperCase() + org.industry.slice(1) : undefined,
        company_size: org.estimated_num_employees, website: org.website_url ?? org.primary_domain
      }, 0.85);
      if (result) results.set(batch[index].id, result);
    }
  }
  return results;
}

type SourceRow = { provider: string; enabled: boolean; mode: 'sandbox' | 'live'; has_key: boolean; key_hint: string | null; updated_at: string | null };
async function sourceRows(db: Client, tenant: string) {
  const { rows } = await db.query<SourceRow>(`SELECT provider, enabled, mode, has_key, key_hint, updated_at
    FROM dashboard.enrichment_sources WHERE tenant_id = $1`, [tenant]);
  return (Object.keys(providers) as Provider[]).map((provider) => {
    const row = rows.find((item) => item.provider === provider);
    const native = provider === 'data_hub';
    return {
      provider, ...providers[provider],
      enabled: native || Boolean(row?.enabled),
      mode: native ? 'native' : row?.mode ?? 'sandbox',
      hasKey: Boolean(row?.has_key), keyHint: row?.key_hint ?? null, updatedAt: row?.updated_at ?? null
    };
  });
}

// GET enrichment/sources: what a CRM manager can pick, and what an admin can configure. Never a key.
export async function sources(db: Client, tenant: string, actor: Actor) {
  // CRM readers see what is available; admins see it in settings even on a plan without the CRM.
  const workspace = await context(db, tenant, actor.id);
  if (!workspace.permissions.includes('crm') && !workspace.permissions.includes('members')) reject(403, 'forbidden');
  await enterTenant(db, tenant);
  return {
    canEnrich: workspace.permissions.includes('crm_manage'),
    canConfigure: workspace.permissions.includes('members'),
    secretStorage: secretStorage(),
    sources: await sourceRows(db, tenant)
  };
}

// PUT enrichment/sources/:provider, admins only. The API key is write-only: omit it to keep the stored key,
// send '' to remove it. Live mode needs a stored key; removing the key returns the source to sandbox.
export async function configureSource(db: Client, tenant: string, actor: Actor, provider: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'members');
  if (provider === 'data_hub') reject(400, 'source_not_configurable');
  if (!isProvider(provider)) reject(404, 'source_not_found');
  if ('enabled' in body && typeof body.enabled !== 'boolean') reject(400, 'invalid_source');
  if ('mode' in body && body.mode !== 'sandbox' && body.mode !== 'live') reject(400, 'invalid_source');
  const key = body.apiKey;
  if (key !== undefined && (typeof key !== 'string' || (key !== '' && !/^[\x21-\x7e]{8,200}$/.test(key)))) reject(400, 'invalid_api_key');
  const sealed = typeof key === 'string' && key ? seal(key, keyContext(tenant, provider)) : null;
  await enterTenant(db, tenant);
  await db.query(`INSERT INTO dashboard.enrichment_sources (tenant_id, provider, updated_by) VALUES ($1, $2, $3)
    ON CONFLICT (tenant_id, provider) DO NOTHING`, [tenant, provider, actor.id]);
  const { rows: [current] } = await db.query<SourceRow>(`SELECT enabled, mode, has_key FROM dashboard.enrichment_sources
    WHERE tenant_id = $1 AND provider = $2 FOR UPDATE`, [tenant, provider]);
  const hasKey = key === undefined ? current.has_key : Boolean(sealed);
  const mode = key === '' ? 'sandbox' : (body.mode as string | undefined) ?? current.mode;
  if (mode === 'live' && !hasKey) reject(409, 'source_key_required');
  const enabled = (body.enabled as boolean | undefined) ?? current.enabled;
  // The mode changes after the key, so the row never holds live mode without a key.
  if (key !== undefined) {
    if (!sealed) await db.query(`UPDATE dashboard.enrichment_sources SET mode = 'sandbox' WHERE tenant_id = $1 AND provider = $2`, [tenant, provider]);
    await db.query(`UPDATE dashboard.enrichment_sources SET secret = $3, key_hint = $4 WHERE tenant_id = $1 AND provider = $2`,
      [tenant, provider, sealed, sealed ? (key as string).replace(/[^A-Za-z0-9_-]/g, '').slice(-4) || null : null]);
  }
  await db.query(`UPDATE dashboard.enrichment_sources SET enabled = $3, mode = $4, updated_by = $5, updated_at = now()
    WHERE tenant_id = $1 AND provider = $2`, [tenant, provider, enabled, mode, actor.id]);
  const view = (await sourceRows(db, tenant)).find((item) => item.provider === provider)!;
  await enterControl(db);
  await audit(db, actor.id, tenant, key === undefined ? 'enrichment_source.update' : key ? 'enrichment_source.key_set' : 'enrichment_source.key_removed', correlation);
  return view;
}

// Company, industry, size and website are the contact's primary company's (migration 043, docs/24-companies.md);
// the rest are the contact's own.
const subjectSql = `SELECT p.id, p.slug, p.full_name AS name, p.email, c.name AS company, p.title, p.location, c.industry, c.company_size,
    p.linkedin_url, c.website
  FROM dashboard.people p
  LEFT JOIN dashboard.company_contacts k ON (k.tenant_id, k.person_id) = (p.tenant_id, p.id) AND k.is_primary
  LEFT JOIN dashboard.companies c ON (c.tenant_id, c.id) = (k.tenant_id, k.company_id)
  WHERE p.tenant_id = $1 AND p.id = ANY($2::uuid[]) ORDER BY p.full_name`;
const companyFields = new Set<Field>(['industry', 'company_size', 'website']);

// POST enrichment/runs: look the contacts up and store the preview. No transaction is held while an external
// provider is called; the caller is authorized again before the preview is saved.
export async function preview(tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  const provider = body.provider;
  if (!isProvider(provider)) return reject(400, 'invalid_source');
  if (!Array.isArray(body.personIds) || !body.personIds.length || body.personIds.length > maxPeople) reject(400, 'invalid_enrichment_people');
  const ids = [...new Set((body.personIds as unknown[]).map(uuid))];
  type Lookup = { people: Subject[]; mode: 'native' | 'sandbox' | 'live'; results?: Map<string, Found>; key?: string };
  const first = await transaction(async (db): Promise<Lookup> => {
    await context(db, tenant, actor.id, 'crm_manage');
    await enterTenant(db, tenant);
    const { rows: people } = await db.query<Subject>(subjectSql, [tenant, ids]);
    if (people.length !== ids.length) reject(400, 'invalid_enrichment_people');
    if (provider === 'data_hub') return { people, mode: 'native', results: await dataHub(db, people) };
    const source = (await sourceRows(db, tenant)).find((item) => item.provider === provider)!;
    if (!source.enabled) reject(409, 'source_disabled');
    if (source.mode === 'sandbox') return { people, mode: 'sandbox', results: apolloSandbox(people) };
    const { rows: [row] } = await db.query('SELECT dashboard.enrichment_secret($1) AS secret', [provider]);
    if (!row?.secret) reject(409, 'source_key_required');
    return { people, mode: 'live', key: open(row.secret, keyContext(tenant, provider)) };
  });
  const results = first.key !== undefined ? await apolloLive(first.people, first.key) : first.results ?? new Map<string, Found>();
  return transaction(async (db) => {
    await context(db, tenant, actor.id, 'crm_manage');
    await enterTenant(db, tenant);
    const proposals = first.people.flatMap((person) => {
      const result = results.get(person.id);
      return result ? fields.filter((field) => result.values[field] !== undefined && result.values[field] !== person[field])
        .map((field) => ({ person: person.id, field, current: person[field], proposed: result.values[field]!, confidence: result.confidence })) : [];
    });
    const matched = new Set(proposals.map((item) => item.person)).size;
    const { rows: [run] } = await db.query(`INSERT INTO dashboard.enrichment_runs (tenant_id, provider, mode, requested_by, people, matched)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [tenant, provider, first.mode, actor.id, first.people.length, matched]);
    if (proposals.length) {
      await db.query(`INSERT INTO dashboard.enrichment_proposals (tenant_id, run_id, person_id, field, current_value, proposed_value, confidence)
        SELECT $1, $2, * FROM unnest($3::uuid[], $4::text[], $5::text[], $6::text[], $7::numeric[])`,
        [tenant, run.id, proposals.map((p) => p.person), proposals.map((p) => p.field), proposals.map((p) => p.current),
         proposals.map((p) => p.proposed), proposals.map((p) => p.confidence)]);
    }
    await enterControl(db);
    await audit(db, actor.id, tenant, 'enrichment.preview', correlation, run.id);
    await enterTenant(db, tenant);
    return runView(db, tenant, actor, run.id);
  });
}

async function runView(db: Client, tenant: string, actor: Actor, id: string) {
  const { rows: [run] } = await db.query(`SELECT id, provider, mode, status, people, matched, applied, created_at AS "createdAt",
      created_at + make_interval(mins => ${previewMinutes}) AS "expiresAt", applied_at AS "appliedAt"
    FROM dashboard.enrichment_runs WHERE tenant_id = $1 AND id = $2 AND requested_by = $3`, [tenant, id, actor.id]);
  if (!run) reject(404, 'run_not_found');
  const { rows } = await db.query(`SELECT p.id, p.slug, p.full_name AS name, x.field, x.current_value AS current, x.proposed_value AS proposed,
      x.confidence::float AS confidence, x.decision
    FROM dashboard.enrichment_proposals x JOIN dashboard.people p ON (p.tenant_id, p.id) = (x.tenant_id, x.person_id)
    WHERE x.tenant_id = $1 AND x.run_id = $2 ORDER BY p.full_name, array_position($3::text[], x.field)`, [tenant, id, fields]);
  const contacts = new Map<string, { id: string; slug: string; name: string; fields: unknown[] }>();
  for (const { id: person, slug, name, ...field } of rows) {
    if (!contacts.has(person)) contacts.set(person, { id: person, slug, name, fields: [] });
    contacts.get(person)!.fields.push(field);
  }
  return { ...run, label: providers[run.provider as Provider].label, contacts: [...contacts.values()] };
}

// POST enrichment/runs/:id/apply with { accept: [{ personId, field }] }. Accepted fields are written only where
// the contact still holds the value the preview saw (otherwise "stale"); the rest are kept as they are.
export async function apply(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  if (!Array.isArray(body.accept) || body.accept.length > maxPeople * fields.length) reject(400, 'invalid_selection');
  const accepted = new Set((body.accept as unknown[]).map((item) => {
    const pick = item as { personId?: unknown; field?: unknown };
    if (!item || typeof item !== 'object' || !(fields as readonly unknown[]).includes(pick.field)) reject(400, 'invalid_selection');
    return uuid(pick.personId) + '|' + pick.field;
  }));
  await enterTenant(db, tenant);
  const { rows: [run] } = await db.query(`SELECT status, created_at < now() - make_interval(mins => ${previewMinutes}) AS expired
    FROM dashboard.enrichment_runs WHERE tenant_id = $1 AND id = $2 AND requested_by = $3 FOR UPDATE`, [tenant, id, actor.id]);
  if (!run) reject(404, 'run_not_found');
  if (run.status === 'applied') reject(409, 'run_applied');
  if (run.expired) reject(409, 'preview_expired');
  const { rows: proposals } = await db.query<{ person: string; field: Field; current: string | null; proposed: string }>(
    `SELECT person_id AS person, field, current_value AS current, proposed_value AS proposed
     FROM dashboard.enrichment_proposals WHERE tenant_id = $1 AND run_id = $2`, [tenant, id]);
  const known = new Set(proposals.map((item) => item.person + '|' + item.field));
  if ([...accepted].some((key) => !known.has(key))) reject(400, 'invalid_selection');
  const changed = new Set<string>();
  const companies = new Set<string>();
  const counts = { applied: 0, kept: 0, stale: 0 };
  // A contact waiting on an approval takes no other change (server/approvals.ts): its picks count as stale.
  const { rows: lockedRows } = await db.query<{ id: string }>(`SELECT record_id AS id FROM dashboard.approval_requests
    WHERE tenant_id = $1 AND record_kind = 'contact' AND status = 'pending' AND record_id = ANY($2::uuid[])`,
    [tenant, [...new Set(proposals.map((item) => item.person))]]);
  const locked = new Set(lockedRows.map((row) => row.id));
  // A contact's company goes first, so its industry, size and website land on the company it was just linked to.
  proposals.sort((a, b) => Number(b.field === 'company') - Number(a.field === 'company'));
  for (const item of proposals) {
    let decision: 'applied' | 'kept' | 'stale' = 'kept';
    if (accepted.has(item.person + '|' + item.field) && locked.has(item.person)) decision = 'stale';
    else if (accepted.has(item.person + '|' + item.field)) {
      decision = await applyField(db, tenant, actor.id, item, correlation, companies) ? 'applied' : 'stale';
      if (decision === 'applied') changed.add(item.person);
    }
    counts[decision]++;
    await db.query(`UPDATE dashboard.enrichment_proposals SET decision = $5
      WHERE tenant_id = $1 AND run_id = $2 AND person_id = $3 AND field = $4`, [tenant, id, item.person, item.field, decision]);
  }
  await db.query(`UPDATE dashboard.enrichment_runs SET status = 'applied', applied = $3, applied_at = now()
    WHERE tenant_id = $1 AND id = $2`, [tenant, id, counts.applied]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'enrichment.apply', correlation, id);
  for (const person of changed) await audit(db, actor.id, tenant, 'person.enrich', correlation, person);
  for (const company of companies) await audit(db, actor.id, tenant, 'company.enrich', correlation, company);
  return { ...counts, people: changed.size };
}

// Writes one accepted field when the contact (or its primary company) still holds the value the preview saw, and
// says whether it did. Column names come from the fixed field list, never from the request.
async function applyField(db: Client, tenant: string, by: string, item: { person: string; field: Field; current: string | null; proposed: string },
  correlation: string, companies: Set<string>) {
  if (item.field === 'company') {
    const { rows: [now] } = await db.query<{ name: string | null }>(`SELECT ${primaryCompanySql('p')} AS name FROM dashboard.people p
      WHERE tenant_id = $1 AND id = $2`, [tenant, item.person]);
    if (!now || (now.name ?? null) !== item.current) return false;
    await setPrimaryCompany(db, tenant, item.person, companyName(item.proposed), by);
    await db.query('UPDATE dashboard.people SET enriched_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2', [tenant, item.person]);
    return true;
  }
  // An industry is stored in the workspace list's spelling, adding it to the list when the list lacks it.
  const proposed = item.field === 'industry' ? await ensureIndustry(db, tenant, industryName(item.proposed) ?? item.proposed, by) : item.proposed;
  if (!companyFields.has(item.field)) {
    const { rowCount } = await db.query(`UPDATE dashboard.people SET ${item.field} = $3, enriched_at = now(), updated_at = now()
      WHERE tenant_id = $1 AND id = $2 AND ${item.field} IS NOT DISTINCT FROM $4`, [tenant, item.person, proposed, item.current]);
    return Boolean(rowCount);
  }
  // Company details go to the contact's primary company; a contact without one has nowhere to put them. Several
  // contacts of one company may bring the same value in one run: once the first has set it, the rest count as applied.
  const { rows: [company] } = await db.query<{ id: string; old: string | null }>(`SELECT c.id, c.${item.field} AS old
    FROM dashboard.company_contacts k JOIN dashboard.companies c ON (c.tenant_id, c.id) = (k.tenant_id, k.company_id)
    WHERE k.tenant_id = $1 AND k.person_id = $2 AND k.is_primary FOR UPDATE OF c`, [tenant, item.person]);
  if (!company || (company.old !== item.current && company.old !== proposed)) return false;
  if (company.old !== proposed) {
    await db.query(`UPDATE dashboard.companies SET ${item.field} = $3, enriched_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenant, company.id, proposed]);
    await db.query(`INSERT INTO dashboard.company_field_changes (tenant_id, company_id, field, old_value, new_value, changed_by, correlation_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [tenant, company.id, item.field, company.old, proposed, by, correlation]);
  }
  companies.add(company.id);
  return true;
}

// A contact's applied enrichment, newest first, for the profile page.
export async function history(db: Client, tenant: string, person: string) {
  const { rows } = await db.query(`SELECT x.field, x.current_value AS "from", x.proposed_value AS "to", r.provider, r.mode,
      r.requested_by AS "byId", r.applied_at AS at
    FROM dashboard.enrichment_proposals x JOIN dashboard.enrichment_runs r ON (r.tenant_id, r.id) = (x.tenant_id, x.run_id)
    WHERE x.tenant_id = $1 AND x.person_id = $2 AND x.decision = 'applied' ORDER BY r.applied_at DESC, x.field LIMIT 50`, [tenant, person]);
  return rows.map((row) => ({ ...row, source: providers[row.provider as Provider]?.label ?? row.provider }));
}
