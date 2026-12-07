// Ideal-customer fit scoring (server/icp.ts): pure, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreFit, similar, type Firm, type Profile } from '../server/icp.ts';

const clinics: Profile = { industries: ['Dental care', 'Healthcare'], companySizes: ['51-200', '201-1000'], regions: ['Metro Manila', 'Cebu'], jobTitles: ['Owner', 'Office manager'] };
const firm = (over: Partial<Firm>): Firm => ({ industry: null, companySize: null, location: null, titles: [], ...over });

test('icp: loose matching ignores case and spacing; titles also share long words', () => {
  assert.ok(similar('Hospitals and health care', 'Healthcare'));
  assert.ok(similar('Makati, Metro Manila, Philippines', 'Metro Manila'));
  assert.ok(similar('Practice owner', 'Owner'));
  assert.ok(!similar('Logistics', 'Dental care'));
  // Shared words count for job titles only: an industry sharing "health" is a different industry.
  assert.ok(similar('Head of operations', 'Operations lead', true));
  assert.ok(!similar('Head of operations', 'Operations lead'));
  assert.ok(!similar('Health, wellness and fitness', 'Hospitals and health care'));
  assert.ok(!similar('', 'Owner'));
});

test('icp: every factor matching is a strong fit of 100', () => {
  const fit = scoreFit(clinics, firm({ industry: 'Dental care', companySize: '201-1000', location: 'Makati, Metro Manila', titles: ['Office manager'] }));
  assert.equal(fit.score, 100);
  assert.equal(fit.band, 'strong');
  assert.ok(fit.factors.every((factor) => factor.status === 'match'));
});

test('icp: misses lower the score by their weight', () => {
  // Industry (40) and size (25) match; place (20) and title (15) miss: 65 of 100.
  const fit = scoreFit(clinics, firm({ industry: 'Healthcare', companySize: '51-200', location: 'Davao', titles: ['Cashier'] }));
  assert.equal(fit.score, 65);
  assert.equal(fit.band, 'partial');
  const off = scoreFit(clinics, firm({ industry: 'Logistics', companySize: '11-50', location: 'Pasig', titles: ['Driver'] }));
  assert.equal(off.score, 0);
  assert.equal(off.band, 'off');
});

test('icp: missing data is unknown, not a miss', () => {
  // Industry and size known and matching (65 of the profile's 100 weight known): 100, not 65.
  const fit = scoreFit(clinics, firm({ industry: 'Dental care', companySize: '51-200' }));
  assert.equal(fit.score, 100);
  assert.deepEqual(fit.factors.filter((f) => f.status === 'unknown').map((f) => f.key), ['region', 'title']);
});

test('icp: too little known data needs data instead of a score', () => {
  const fit = scoreFit(clinics, firm({ location: 'Cebu City' }));
  assert.equal(fit.score, null);
  assert.equal(fit.band, 'unknown');
});

test('icp: factors the profile leaves empty do not count', () => {
  const sizeOnly: Profile = { industries: [], companySizes: ['1001+'], regions: [], jobTitles: [] };
  assert.equal(scoreFit(sizeOnly, firm({ companySize: '1001+', industry: 'Anything' })).score, 100);
  assert.equal(scoreFit(sizeOnly, firm({ companySize: '1001+' })).factors.length, 1);
  const empty: Profile = { industries: [], companySizes: [], regions: [], jobTitles: [] };
  assert.equal(scoreFit(empty, firm({ industry: 'Retail' })).band, 'unknown');
});

test('icp: a campaign profile’s split top bands match a company of 1001+', () => {
  const campaign: Profile = { industries: [], companySizes: ['1001-5000'], regions: [], jobTitles: [] };
  assert.equal(scoreFit(campaign, firm({ companySize: '1001+' })).band, 'strong');
  assert.equal(scoreFit({ ...campaign, companySizes: ['5000+'] }, firm({ companySize: '1001+' })).band, 'strong');
});

test('icp: a known industry miss is off profile however well the rest matches', () => {
  // Size (25), place (20) and title (15) match; industry (40) misses: 60, which alone would be partial.
  const fit = scoreFit(clinics, firm({ industry: 'Logistics', companySize: '201-1000', location: 'Cebu City', titles: ['Owner'] }));
  assert.equal(fit.score, 60);
  assert.equal(fit.band, 'off');
  // Unknown industry is not a miss: the same company without one is scored on the rest.
  assert.equal(scoreFit(clinics, firm({ companySize: '201-1000', location: 'Cebu City', titles: ['Owner'] })).band, 'strong');
});
