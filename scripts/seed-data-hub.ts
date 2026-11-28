// Sample Data Hub records for the demo. In a real deployment Data Hub is the platform's curated reference
// directory; it never copies a tenant's contacts. For the demo, this builds synthetic directory entries that
// line up with the synthetic Northstar people (seed.ts), so enrichment has something to find: some fill empty
// fields, some disagree with what the tenant has (a newer job title), and about a third of people have no entry.
// It also turns on Apollo (sandbox) for Northstar. It adds rows only while the directory is empty, so it is safe to run on every deploy (scripts/vercel-db.ts).
import type pg from 'pg';

const cities = ['Austin, Texas, United States', 'Denver, Colorado, United States', 'Toronto, Ontario, Canada',
  'Chicago, Illinois, United States', 'Phoenix, Arizona, United States', 'Portland, Oregon, United States'];
const firms: Record<string, { industry: string; size: string; website: string }> = {
  'Harbor Dental': { industry: 'Dentistry', size: '11-50', website: 'https://www.harbordental.example' },
  'Kestrel Logistics': { industry: 'Logistics and supply chain', size: '1001+', website: 'https://www.kestrel-logistics.example' },
  'Bluefin Cafe': { industry: 'Food and beverages', size: '1-10', website: 'https://www.bluefincafe.example' },
  'Orbit Freight': { industry: 'Transportation', size: '201-1000', website: 'https://www.orbitfreight.example' },
  'Maple Fitness': { industry: 'Health, wellness and fitness', size: '11-50', website: 'https://www.maplefitness.example' },
  'Ridgeway Clinics': { industry: 'Hospitals and health care', size: '1001+', website: 'https://www.ridgewayclinics.example' }
};
const promotions: Record<string, string> = { Owner: 'Owner and founder', 'Office manager': 'Practice manager', 'Operations lead': 'Head of operations' };

export async function seedDataHub(db: pg.ClientBase) {
  const { rows: [{ count }] } = await db.query('SELECT count(*)::int AS count FROM dashboard.data_hub_people');
  if (count) return 0;
  const { rows: people } = await db.query(`SELECT p.full_name AS name, p.email, p.company, p.title
    FROM dashboard.people p JOIN dashboard.tenants t ON t.id = p.tenant_id WHERE t.slug = 'northstar' ORDER BY p.created_at, p.full_name`);
  let added = 0;
  for (const [i, person] of people.entries()) {
    if (i % 3 === 2) continue;
    const firm = person.company ? firms[person.company] : undefined;
    const handle = person.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    // Every fourth entry is found by name and company only, with a work address the tenant does not have yet.
    const byName = Boolean(firm) && i % 4 === 1;
    const email = byName ? `${handle.replace('-', '.')}@${firm!.website.replace(/^https:\/\/www\./, '')}` : person.email;
    await db.query(`INSERT INTO dashboard.data_hub_people (email, full_name, company, title, location, industry, company_size, linkedin_url, website, verified_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() - make_interval(days => $10::int)) ON CONFLICT DO NOTHING`,
      [email, person.name, person.company, person.title ? (i % 5 === 0 ? promotions[person.title] ?? person.title : person.title) : null,
       cities[i % cities.length], firm?.industry ?? null, firm?.size ?? null, `https://www.linkedin.com/in/${handle}-${(1000 + i * 37).toString(16)}`,
       firm?.website ?? null, 3 + (i % 60)]);
    added++;
  }
  // Northstar also has Apollo turned on in sandbox mode, so the demo shows an external source without a key.
  await db.query(`INSERT INTO dashboard.enrichment_sources (tenant_id, provider, enabled, mode, updated_by)
    SELECT t.id, 'apollo', true, 'sandbox', m.user_id FROM dashboard.tenants t
    JOIN dashboard.memberships m ON m.tenant_id = t.id AND m.role = 'admin' AND m.active
    WHERE t.slug = 'northstar' ORDER BY m.user_id LIMIT 1 ON CONFLICT DO NOTHING`);
  return added;
}
