// Dialing rules shared by the dialpad (web/Dialer.vue) and the server (server/dialer.ts), so both read a typed
// number the same way. Pure functions, no state.

export type Country = { iso: string; name: string; code: string };

// Country calling codes (ITU E.164). Countries sharing a code (the North American plan, +7) appear once per country
// for the picker; detection by longest prefix returns the first listed.
export const countries: Country[] = [
  ['US', 'United States', '1'], ['CA', 'Canada', '1'], ['PH', 'Philippines', '63'], ['GB', 'United Kingdom', '44'],
  ['AU', 'Australia', '61'], ['NZ', 'New Zealand', '64'], ['IE', 'Ireland', '353'], ['IN', 'India', '91'],
  ['SG', 'Singapore', '65'], ['MY', 'Malaysia', '60'], ['ID', 'Indonesia', '62'], ['TH', 'Thailand', '66'],
  ['VN', 'Vietnam', '84'], ['JP', 'Japan', '81'], ['KR', 'South Korea', '82'], ['CN', 'China', '86'],
  ['HK', 'Hong Kong', '852'], ['TW', 'Taiwan', '886'], ['MO', 'Macau', '853'], ['PK', 'Pakistan', '92'],
  ['BD', 'Bangladesh', '880'], ['LK', 'Sri Lanka', '94'], ['NP', 'Nepal', '977'], ['AE', 'United Arab Emirates', '971'],
  ['SA', 'Saudi Arabia', '966'], ['QA', 'Qatar', '974'], ['KW', 'Kuwait', '965'], ['BH', 'Bahrain', '973'],
  ['OM', 'Oman', '968'], ['IL', 'Israel', '972'], ['TR', 'Türkiye', '90'], ['EG', 'Egypt', '20'],
  ['ZA', 'South Africa', '27'], ['NG', 'Nigeria', '234'], ['KE', 'Kenya', '254'], ['GH', 'Ghana', '233'],
  ['MA', 'Morocco', '212'], ['DE', 'Germany', '49'], ['FR', 'France', '33'], ['ES', 'Spain', '34'],
  ['IT', 'Italy', '39'], ['PT', 'Portugal', '351'], ['NL', 'Netherlands', '31'], ['BE', 'Belgium', '32'],
  ['LU', 'Luxembourg', '352'], ['CH', 'Switzerland', '41'], ['AT', 'Austria', '43'], ['DK', 'Denmark', '45'],
  ['SE', 'Sweden', '46'], ['NO', 'Norway', '47'], ['FI', 'Finland', '358'], ['IS', 'Iceland', '354'],
  ['PL', 'Poland', '48'], ['CZ', 'Czechia', '420'], ['SK', 'Slovakia', '421'], ['HU', 'Hungary', '36'],
  ['RO', 'Romania', '40'], ['BG', 'Bulgaria', '359'], ['GR', 'Greece', '30'], ['HR', 'Croatia', '385'],
  ['RS', 'Serbia', '381'], ['SI', 'Slovenia', '386'], ['UA', 'Ukraine', '380'], ['LT', 'Lithuania', '370'],
  ['LV', 'Latvia', '371'], ['EE', 'Estonia', '372'], ['CY', 'Cyprus', '357'], ['MT', 'Malta', '356'],
  ['RU', 'Russia', '7'], ['KZ', 'Kazakhstan', '7'], ['MX', 'Mexico', '52'], ['BR', 'Brazil', '55'],
  ['AR', 'Argentina', '54'], ['CL', 'Chile', '56'], ['CO', 'Colombia', '57'], ['PE', 'Peru', '51'],
  ['VE', 'Venezuela', '58'], ['EC', 'Ecuador', '593'], ['UY', 'Uruguay', '598'], ['PY', 'Paraguay', '595'],
  ['BO', 'Bolivia', '591'], ['CR', 'Costa Rica', '506'], ['PA', 'Panama', '507'], ['GT', 'Guatemala', '502'],
  ['SV', 'El Salvador', '503'], ['HN', 'Honduras', '504'], ['NI', 'Nicaragua', '505'], ['DO', 'Dominican Republic', '1'],
  ['PR', 'Puerto Rico', '1'], ['JM', 'Jamaica', '1'], ['GU', 'Guam', '1'],
].map(([iso, name, code]) => ({ iso: iso!, name: name!, code: code! }));

const codes = [...new Set(countries.map((country) => country.code))].sort((a, b) => b.length - a.length);

// The calling code an E.164 number starts with, or the first digit when it is not in the list.
export function callingCode(e164: string) {
  const digits = e164.replace(/^\+/, '');
  return codes.find((code) => digits.startsWith(code)) ?? digits.slice(0, 1);
}
export const countryFor = (code: string) => countries.find((country) => country.code === code);

// A typed number as E.164, given the country picked in the dialpad:
//   +44 20 7946 0958   international with +, as is
//   0044 …  or 011 44 …  international dialing prefix (IDD), turned into +
//   020 7946 0958      national, the trunk 0 dropped and the country code added
// Returns null when the result is not 7 to 15 digits.
export function toE164(input: string, countryCode: string) {
  let value = input.replace(/[\s().\-/]/g, '');
  if (!/^\+?\d+$/.test(value)) return null;
  if (value.startsWith('+')) value = value.slice(1);
  else if (value.startsWith('00')) value = value.slice(2);
  else if (countryCode === '1' && value.startsWith('011')) value = value.slice(3);
  else if (countryCode === '1' && value.length === 11 && value.startsWith('1')) value = value;
  else value = countryCode + value.replace(/^0+/, '');
  return /^[1-9]\d{6,14}$/.test(value) ? `+${value}` : null;
}

// Readable form for lists: the calling code apart, then the rest in groups.
export function formatE164(e164: string) {
  const code = callingCode(e164);
  const rest = e164.slice(1 + code.length);
  return `+${code} ${rest.replace(/^(\d+?)(\d{3})(\d{4})$/, '$1 $2 $3')}`.trim();
}
