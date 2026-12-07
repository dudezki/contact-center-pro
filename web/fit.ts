// Words for ideal-customer fit (server/icp.ts), shared by the Companies list, the company and contact pages and a
// campaign's Find matches drawer, so a band reads the same everywhere.
import type { FitBand, FitFactor, FitTarget } from './api';

export const bandLabel: Record<FitBand, string> = { strong: 'Strong fit', partial: 'Partial fit', off: 'Off profile', unknown: 'Needs data' };
export const factorLabel: Record<FitFactor['key'], string> = { industry: 'Industry', size: 'Size', region: 'Region', title: 'Contact title' };
export const sizeText = (size: string | null) => size ? `${size.replace('201-1000', '201-1,000')} employees` : '';
// A factor as one line: what the company has, or that the data is missing.
export const factorText = (factor: FitFactor) => factor.value
  ? `${factorLabel[factor.key]}: ${factor.key === 'size' ? sizeText(factor.value) : factor.value}` : `${factorLabel[factor.key]}: not known`;
export const targetLabel = (target: FitTarget) => target.kind === 'campaign'
  ? `${target.label}${target.client ? ' · ' + target.client : ''}` : target.label;
