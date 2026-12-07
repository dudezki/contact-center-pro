// Ideal customer profiles (docs/24-companies.md, "Ideal customers"). Two kinds share one shape and one score:
//   workspace profiles  icp_profiles (migration 045): the clients the workspace itself wants;
//   campaign profiles   the ideal customer profile on a campaign's setup (migration 010): the customers of the client
//                       the campaign works for.
// A company is scored 0 to 100 against a profile from its industry, size, place and the job titles of its contacts.
// A factor the profile leaves empty does not count; a factor the company has no data for counts as unknown, not as a
// miss, and a company with too little known data "needs data" instead of a score. Scoring is plain code
// (scoreFit, tested in tests/icp.test.ts); nothing here asks a model.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context } from './policy.ts';
import { editable } from './campaigns.ts';

export type Profile = { industries: string[]; companySizes: string[]; regions: string[]; jobTitles: string[] };
export type Firm = { industry: string | null; companySize: string | null; location: string | null; titles: string[] };
export type FactorKey = 'industry' | 'size' | 'region' | 'title';
export type Factor = { key: FactorKey; status: 'match' | 'miss' | 'unknown'; value: string | null };
export type Band = 'strong' | 'partial' | 'off' | 'unknown';
export type Fit = { score: number | null; band: Band; factors: Factor[] };

// Industry decides most, then size, place and whether the company has someone with a title worth calling.
export const weights: Record<FactorKey, number> = { industry: 40, size: 25, region: 20, title: 15 };
export const strongFrom = 75;
export const partialFrom = 45;
const companySizes = ['1-10', '11-50', '51-200', '201-1000', '1001+'];

// Campaign profiles split the top band in two (1001-5000, 5000+); a company's 1001+ matches either.
const sizeBand = (value: string) => value === '1001-5000' || value === '5000+' ? '1001+' : value;
const compact = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');
const words = (value: string) => new Set(value.toLowerCase().normalize('NFKD').split(/[^a-z0-9]+/).filter((word) => word.length >= 5));
// Loose text match, so "Dental care" matches "Dental", "Hospitals and health care" matches "Healthcare" and "Makati,
// Metro Manila, Philippines" matches "Metro Manila": one contains the other once spacing and case are gone. Job titles
// (byWord) also match when they share a word of five letters or more ("Head of operations" and "Operations lead");
// industries do not, or "Health, wellness and fitness" would match "Hospitals and health care".
export function similar(a: string, b: string, byWord = false) {
  const x = compact(a), y = compact(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  if (!byWord) return false;
  const shared = words(b);
  return [...words(a)].some((word) => shared.has(word));
}

export function scoreFit(profile: Profile, firm: Firm): Fit {
  const factors: Factor[] = [];
  const add = (key: FactorKey, wanted: string[], value: string | null, matches: (value: string) => boolean) => {
    if (!wanted.length) return;
    factors.push({ key, value, status: !value ? 'unknown' : matches(value) ? 'match' : 'miss' });
  };
  add('industry', profile.industries, firm.industry, (value) => profile.industries.some((item) => similar(value, item)));
  add('size', profile.companySizes, firm.companySize, (value) => profile.companySizes.map(sizeBand).includes(sizeBand(value)));
  add('region', profile.regions, firm.location, (value) => profile.regions.some((item) => similar(value, item)));
  const title = firm.titles.find((value) => profile.jobTitles.some((item) => similar(value, item, true))) ?? null;
  if (profile.jobTitles.length) {
    factors.push({ key: 'title', value: title ?? (firm.titles[0] ?? null), status: title ? 'match' : firm.titles.length ? 'miss' : 'unknown' });
  }
  const wanted = factors.reduce((sum, item) => sum + weights[item.key], 0);
  const known = factors.filter((item) => item.status !== 'unknown').reduce((sum, item) => sum + weights[item.key], 0);
  // Less than half of what the profile weighs is known: no score rather than a misleading one.
  if (!wanted || known * 2 < wanted) return { score: null, band: 'unknown', factors };
  const matched = factors.filter((item) => item.status === 'match').reduce((sum, item) => sum + weights[item.key], 0);
  const score = Math.round(100 * matched / known);
  // Industry is what a profile is about: a company in an industry it does not list is off profile, however well the
  // rest matches. The score still shows how close the rest is.
  if (factors.some((item) => item.key === 'industry' && item.status === 'miss')) return { score, band: 'off', factors };
  return { score, band: score >= strongFrom ? 'strong' : score >= partialFrom ? 'partial' : 'off', factors };
}

export const hasCriteria = (profile: Profile) => Boolean(profile.industries.length || profile.companySizes.length
  || profile.regions.length || profile.jobTitles.length);

// ---- Workspace profiles ----------------------------------------------------------------------------------------

const textLimits = { description: 500, painPoints: 2000, valueProposition: 2000, talkTrack: 4000, disqualifiers: 1000 } as const;
const listKeys = ['industries', 'regions', 'jobTitles'] as const;
const profileColumns = `id, name, description, industries, company_sizes AS "companySizes", regions, job_titles AS "jobTitles",
  pain_points AS "painPoints", value_proposition AS "valueProposition", talk_track AS "talkTrack", disqualifiers,
  updated_at AS "updatedAt"`;
export type WorkspaceProfile = Profile & { id: string; name: string; description: string; painPoints: string;
  valueProposition: string; talkTrack: string; disqualifiers: string; updatedAt: string };

function list(value: unknown, code: string) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) return reject(400, code);
  const items = value.map((item) => typeof item === 'string' ? item.trim().replace(/\s+/g, ' ') : reject(400, code));
  if (items.some((item) => !item || item.length > 60)) reject(400, code);
  return [...new Map(items.map((item) => [item.toLowerCase(), item])).values()];
}
function parseProfile(body: Record<string, unknown>) {
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 80) reject(400, 'invalid_icp_name');
  const out: Record<string, unknown> = { name };
  for (const [key, max] of Object.entries(textLimits)) {
    const value = body[key] ?? '';
    if (typeof value !== 'string' || value.trim().length > max) reject(400, 'invalid_icp');
    out[key] = (value as string).trim();
  }
  for (const key of listKeys) out[key] = list(body[key], 'invalid_icp');
  const sizes = list(body.companySizes, 'invalid_icp_size');
  if (sizes.some((size) => !companySizes.includes(size))) reject(400, 'invalid_icp_size');
  out.companySizes = sizes;
  return out as Omit<WorkspaceProfile, 'id' | 'updatedAt'>;
}
const duplicate = (error: unknown) => (error as { code?: string }).code === '23505' ? reject(409, 'icp_exists') : Promise.reject(error);

export async function workspaceProfiles(db: Client, tenant: string) {
  return (await db.query<WorkspaceProfile>(`SELECT ${profileColumns} FROM dashboard.icp_profiles WHERE tenant_id = $1 ORDER BY lower(name)`, [tenant])).rows;
}

// A company's facts for scoring, with the titles of its contacts. Call it inside the tenant.
export async function firms(db: Client, tenant: string, company?: string) {
  const { rows } = await db.query<Firm & { id: string }>(`SELECT c.id, c.industry, c.company_size AS "companySize", c.location,
      coalesce((SELECT array_agg(p.title) FROM dashboard.company_contacts k JOIN dashboard.people p ON (p.tenant_id, p.id) = (k.tenant_id, k.person_id)
        WHERE (k.tenant_id, k.company_id) = (c.tenant_id, c.id) AND p.title IS NOT NULL), '{}') AS titles
    FROM dashboard.companies c WHERE c.tenant_id = $1 AND ($2::uuid IS NULL OR c.id = $2) LIMIT 1000`, [tenant, company ?? null]);
  return rows;
}

// The Ideal customers tab: the workspace's profiles, each with how many companies fit it.
export async function icpProfiles(db: Client, tenant: string, actor: Actor) {
  const workspace = await context(db, tenant, actor.id, 'crm');
  await enterTenant(db, tenant);
  const profiles = await workspaceProfiles(db, tenant);
  const all = await firms(db, tenant);
  return {
    canManage: workspace.permissions.includes('crm_manage'),
    sizes: companySizes,
    profiles: profiles.map((profile) => {
      const bands = all.map((firm) => scoreFit(profile, firm).band);
      return { ...profile, strong: bands.filter((band) => band === 'strong').length, partial: bands.filter((band) => band === 'partial').length };
    })
  };
}

export async function createIcpProfile(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const p = parseProfile(body);
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO dashboard.icp_profiles (tenant_id, name, description, industries,
      company_sizes, regions, job_titles, pain_points, value_proposition, talk_track, disqualifiers, created_by, updated_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) RETURNING id`,
    [tenant, p.name, p.description, p.industries, p.companySizes, p.regions, p.jobTitles, p.painPoints, p.valueProposition,
      p.talkTrack, p.disqualifiers, actor.id]).catch(duplicate);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'icp.create', correlation, row!.id);
  return { id: row!.id };
}

export async function updateIcpProfile(db: Client, tenant: string, actor: Actor, id: string, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  const p = parseProfile(body);
  await enterTenant(db, tenant);
  const { rowCount } = await db.query(`UPDATE dashboard.icp_profiles SET name = $3, description = $4, industries = $5, company_sizes = $6,
      regions = $7, job_titles = $8, pain_points = $9, value_proposition = $10, talk_track = $11, disqualifiers = $12,
      updated_by = $13, updated_at = now()
    WHERE tenant_id = $1 AND id = $2`, [tenant, id, p.name, p.description, p.industries, p.companySizes, p.regions, p.jobTitles,
    p.painPoints, p.valueProposition, p.talkTrack, p.disqualifiers, actor.id]).catch(duplicate);
  if (!rowCount) reject(404, 'icp_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'icp.update', correlation, id);
  return { id };
}

export async function deleteIcpProfile(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'crm_manage');
  await enterTenant(db, tenant);
  const { rowCount } = await db.query('DELETE FROM dashboard.icp_profiles WHERE tenant_id = $1 AND id = $2', [tenant, id]);
  if (!rowCount) reject(404, 'icp_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'icp.delete', correlation, id);
  return { deleted: true };
}

// ---- What a company can be scored against -----------------------------------------------------------------------

export type Target = Profile & { key: string; kind: 'workspace' | 'campaign'; label: string; client: string | null };

// Every workspace profile, then every campaign that is not archived or completed and has an ideal customer profile.
// Call it inside the tenant.
export async function fitTargets(db: Client, tenant: string): Promise<Target[]> {
  const profiles = await workspaceProfiles(db, tenant);
  const { rows: campaigns } = await db.query<Profile & { id: string; name: string; client: string | null }>(`SELECT c.id, c.name,
      nullif(s.knowledge->>'companyName', '') AS client, s.industries, s.company_sizes AS "companySizes", s.regions, s.job_titles AS "jobTitles"
    FROM dashboard.campaigns c JOIN dashboard.campaign_setups s ON (s.tenant_id, s.campaign_id) = (c.tenant_id, c.id)
    WHERE c.tenant_id = $1 AND c.archived_at IS NULL AND c.status <> 'completed' ORDER BY lower(c.name)`, [tenant]);
  return [
    ...profiles.map((p) => ({ key: 'icp:' + p.id, kind: 'workspace' as const, label: p.name, client: null, industries: p.industries,
      companySizes: p.companySizes, regions: p.regions, jobTitles: p.jobTitles })),
    ...campaigns.filter(hasCriteria).map((c) => ({ key: 'campaign:' + c.id, kind: 'campaign' as const, label: c.name, client: c.client,
      industries: c.industries, companySizes: c.companySizes, regions: c.regions, jobTitles: c.jobTitles }))
  ];
}
export const targetInfo = ({ key, kind, label, client }: Target) => ({ key, kind, label, client });

// A company page's fit: every target scored, best first; unscored ones last.
export async function companyFits(db: Client, tenant: string, company: string) {
  const [firm] = await firms(db, tenant, company);
  if (!firm) return [];
  const order = (fit: Fit) => fit.score ?? -1;
  return (await fitTargets(db, tenant)).map((target) => ({ ...targetInfo(target), ...scoreFit(target, firm) }))
    .sort((a, b) => order(b) - order(a));
}

// ---- How to talk to a contact -----------------------------------------------------------------------------------

// The talking points for a contact: from the most recent live campaign they are in whose setup has an ideal customer
// profile (that client's customers), otherwise from the workspace profile their primary company fits best.
// Call it inside the tenant.
export async function talkingPoints(db: Client, tenant: string, person: { id: string; title: string | null }) {
  const { rows: [company] } = await db.query<{ id: string; name: string }>(`SELECT c.id, c.name FROM dashboard.company_contacts k
    JOIN dashboard.companies c ON (c.tenant_id, c.id) = (k.tenant_id, k.company_id) WHERE k.tenant_id = $1 AND k.person_id = $2 AND k.is_primary`,
    [tenant, person.id]);
  const firm = company ? (await firms(db, tenant, company.id))[0] : undefined;
  const role = (titles: string[]) => person.title ? titles.find((item) => similar(person.title!, item, true)) ?? null : null;
  const { rows: [campaign] } = await db.query<Profile & { name: string; slug: string; client: string | null; painPoints: string;
    valueProposition: string; disqualifiers: string; objections: { objection: string; response: string }[] }>(`SELECT c.name, c.slug,
      nullif(s.knowledge->>'companyName', '') AS client, s.industries, s.company_sizes AS "companySizes", s.regions, s.job_titles AS "jobTitles",
      s.pain_points AS "painPoints", s.value_proposition AS "valueProposition", s.disqualifiers, s.objections
    FROM dashboard.campaign_contacts k JOIN dashboard.campaigns c ON (c.tenant_id, c.id) = (k.tenant_id, k.campaign_id)
    JOIN dashboard.campaign_setups s ON (s.tenant_id, s.campaign_id) = (c.tenant_id, c.id)
    WHERE k.tenant_id = $1 AND k.person_id = $2 AND c.archived_at IS NULL AND c.status <> 'completed'
      AND (cardinality(s.industries) + cardinality(s.company_sizes) + cardinality(s.regions) + cardinality(s.job_titles) > 0
        OR s.pain_points <> '' OR s.value_proposition <> '')
    ORDER BY k.updated_at DESC LIMIT 1`, [tenant, person.id]);
  if (campaign) {
    return { source: 'campaign' as const, name: campaign.name, slug: campaign.slug, client: campaign.client, company: company?.name ?? null,
      role: role(campaign.jobTitles), fit: firm && hasCriteria(campaign) ? scoreFit(campaign, firm) : null,
      painPoints: campaign.painPoints, valueProposition: campaign.valueProposition, talkTrack: '', disqualifiers: campaign.disqualifiers,
      objections: (campaign.objections ?? []).slice(0, 3) };
  }
  if (!firm) return null;
  const best = (await workspaceProfiles(db, tenant)).map((profile) => ({ profile, fit: scoreFit(profile, firm) }))
    .filter((item) => item.fit.band === 'strong' || item.fit.band === 'partial').sort((a, b) => (b.fit.score ?? 0) - (a.fit.score ?? 0))[0];
  if (!best) return null;
  return { source: 'workspace' as const, name: best.profile.name, slug: null, client: null, company: company!.name,
    role: role(best.profile.jobTitles), fit: best.fit, painPoints: best.profile.painPoints,
    valueProposition: best.profile.valueProposition, talkTrack: best.profile.talkTrack, disqualifiers: best.profile.disqualifiers, objections: [] };
}

// ---- A campaign's matches in the workspace ----------------------------------------------------------------------

// Companies in the CRM that fit the campaign's ideal customer profile (partial fit or better), each with the contacts
// who could join the campaign: callable and not on it yet. Contacts whose title matches the profile come first and
// are the ones the page ticks. Only the campaign's manager and admins, who can add contacts to it, ask for this.
export async function campaignMatches(db: Client, tenant: string, actor: Actor, id: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  await enterTenant(db, tenant);
  const campaign = await editable(db, tenant, actor, workspace.role, id);
  if (campaign.direction !== 'outbound') reject(409, 'inbound_has_no_contacts');
  const { rows: [setup] } = await db.query<Profile & { client: string | null }>(`SELECT nullif(knowledge->>'companyName', '') AS client,
      industries, company_sizes AS "companySizes", regions, job_titles AS "jobTitles"
    FROM dashboard.campaign_setups WHERE tenant_id = $1 AND campaign_id = $2`, [tenant, id]);
  const profile: Profile = setup ?? { industries: [], companySizes: [], regions: [], jobTitles: [] };
  if (!hasCriteria(profile)) return { client: setup?.client ?? null, hasProfile: false, companies: [] };
  const all = await firms(db, tenant);
  const scored = all.map((firm) => ({ id: firm.id, ...scoreFit(profile, firm) }))
    .filter((item) => item.band === 'strong' || item.band === 'partial').sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 50);
  const ids = scored.map((item) => item.id);
  const { rows: details } = await db.query<{ id: string; slug: string; name: string; industry: string | null; companySize: string | null;
    location: string | null }>(`SELECT id, slug, name, industry, company_size AS "companySize", location FROM dashboard.companies
    WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenant, ids]);
  const { rows: people } = await db.query<{ companyId: string; id: string; slug: string; name: string; title: string | null }>(`SELECT
      k.company_id AS "companyId", p.id, p.slug, p.full_name AS name, p.title
    FROM dashboard.company_contacts k JOIN dashboard.people p ON (p.tenant_id, p.id) = (k.tenant_id, k.person_id)
    WHERE k.tenant_id = $1 AND k.company_id = ANY($2::uuid[]) AND NOT p.do_not_call
      AND NOT EXISTS (SELECT FROM dashboard.campaign_contacts x WHERE (x.tenant_id, x.campaign_id, x.person_id) = (p.tenant_id, $3::uuid, p.id))
    ORDER BY lower(p.full_name)`, [tenant, ids, id]);
  const byId = new Map(details.map((row) => [row.id, row]));
  const matches = (title: string | null) => !profile.jobTitles.length || Boolean(title && profile.jobTitles.some((item) => similar(title, item, true)));
  return {
    client: setup?.client ?? null,
    hasProfile: true,
    companies: scored.map((item) => ({
      ...byId.get(item.id)!, score: item.score, band: item.band, factors: item.factors,
      people: people.filter((person) => person.companyId === item.id).map(({ companyId: _, ...person }) => ({ ...person, match: matches(person.title) }))
        .sort((a, b) => Number(b.match) - Number(a.match))
    }))
  };
}
