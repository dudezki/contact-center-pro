// Demo ideal customer profiles and company details for Northstar (docs/24-companies.md, "Ideal customers").
// The demo companies come from the contacts' company names (companies_from_contacts), so they start with a name
// only. This fills their empty details and web pages, and adds two workspace profiles while Northstar has none, so
// the Companies list shows fit from the first sign-in. Fictional .example domains and handles only. It only fills
// empty fields and adds profiles to an empty list, so it is safe to run on every deploy (scripts/vercel-db.ts).
import type pg from 'pg';

const details: Record<string, { industry: string; size: string; location: string; handle: string; tld: string; video?: boolean }> = {
  'Harbor Dental': { industry: 'Dentistry', size: '11-50', location: 'Austin, Texas, United States', handle: 'harbordental', tld: 'harbordental.example' },
  'Kestrel Logistics': { industry: 'Logistics and supply chain', size: '1001+', location: 'Chicago, Illinois, United States', handle: 'kestrellogistics', tld: 'kestrel-logistics.example', video: true },
  'Bluefin Cafe': { industry: 'Food and beverages', size: '1-10', location: 'Portland, Oregon, United States', handle: 'bluefincafe', tld: 'bluefincafe.example' },
  'Orbit Freight': { industry: 'Transportation', size: '201-1000', location: 'Denver, Colorado, United States', handle: 'orbitfreight', tld: 'orbitfreight.example' },
  'Maple Fitness': { industry: 'Health, wellness and fitness', size: '11-50', location: 'Toronto, Ontario, Canada', handle: 'maplefitness', tld: 'maplefitness.example', video: true },
  'Ridgeway Clinics': { industry: 'Hospitals and health care', size: '1001+', location: 'Phoenix, Arizona, United States', handle: 'ridgewayclinics', tld: 'ridgewayclinics.example', video: true }
};

const profiles = [
  {
    name: 'Dental and clinic groups',
    description: 'Practices and clinic networks that run a front desk and lose bookings to missed calls.',
    industries: ['Dentistry', 'Hospitals and health care'], sizes: ['11-50', '51-200', '201-1000', '1001+'],
    regions: ['United States', 'Canada'], titles: ['Owner', 'Office manager', 'Practice manager'],
    pains: 'Missed calls during clinic hours turn into lost bookings. Front-desk staff juggle patients in the room and the phone. Reminder calls take hours every week.',
    value: 'Answer every patient call, confirm appointments automatically, and hand complex calls to the front desk with context.',
    talk: 'Open with the front desk, not technology: ask how many calls go unanswered on a busy morning. Offer a two-week pilot on overflow calls only. Ask who books new patients and who approves tools.',
    disqualifiers: 'Single-chair practices with no front desk; groups locked into a multi-year phone contract.'
  },
  {
    name: 'Mid-market logistics',
    description: 'Freight and logistics firms whose dispatch and customer lines peak around delivery windows.',
    industries: ['Logistics and supply chain', 'Transportation'], sizes: ['201-1000', '1001+'],
    regions: ['United States'], titles: ['Operations lead', 'Head of operations', 'Procurement lead'],
    pains: 'Where-is-my-order calls flood dispatch at peak. Shipment updates are spread across systems. Overflow staffing is expensive.',
    value: 'Deflect status calls with an assistant that reads shipment data, and route exceptions to dispatch with the order attached.',
    talk: 'Lead with peak-day call volume and abandonment. Ask which system holds shipment status. Operations owns the pain; procurement owns the contract, so bring them in early.',
    disqualifiers: 'Carriers with fewer than 200 staff; firms that outsource all customer service already.'
  }
];

export async function seedIcp(db: pg.ClientBase) {
  const { rows: [tenant] } = await db.query<{ id: string }>(`SELECT id FROM dashboard.tenants WHERE slug = 'northstar'`);
  if (!tenant) return 0;
  let changed = 0;
  for (const [name, d] of Object.entries(details)) {
    const { rowCount } = await db.query(`UPDATE dashboard.companies SET
        industry = coalesce(industry, $3), company_size = coalesce(company_size, $4), location = coalesce(location, $5),
        website = coalesce(website, $6), linkedin_url = coalesce(linkedin_url, $7), facebook_url = coalesce(facebook_url, $8),
        instagram_url = coalesce(instagram_url, $9), x_url = coalesce(x_url, $10), youtube_url = coalesce(youtube_url, $11)
      WHERE tenant_id = $1 AND lower(name) = lower($2)
        AND (industry IS NULL OR company_size IS NULL OR location IS NULL OR website IS NULL OR linkedin_url IS NULL OR facebook_url IS NULL)`,
      [tenant.id, name, d.industry, d.size, d.location, `https://www.${d.tld}`, `https://www.linkedin.com/company/${d.handle}`,
       `https://www.facebook.com/${d.handle}`, `https://www.instagram.com/${d.handle}`, `https://x.com/${d.handle.slice(0, 15)}`,
       d.video ? `https://www.youtube.com/@${d.handle}` : null]);
    changed += rowCount ?? 0;
  }
  const { rows: [{ count }] } = await db.query('SELECT count(*)::int AS count FROM dashboard.icp_profiles WHERE tenant_id = $1', [tenant.id]);
  if (!count) {
    for (const p of profiles) {
      await db.query(`INSERT INTO dashboard.icp_profiles (tenant_id, name, description, industries, company_sizes, regions, job_titles,
          pain_points, value_proposition, talk_track, disqualifiers) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [tenant.id, p.name, p.description, p.industries, p.sizes, p.regions, p.titles, p.pains, p.value, p.talk, p.disqualifiers]);
      changed++;
    }
  }
  return changed;
}
