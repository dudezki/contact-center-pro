// Display labels and formatters shared by the profile pages.
import type { EnrichmentField, LeadStatus, Segment } from './api';

export const segmentLabels: Record<Segment, string> = { consumer: 'Consumer', small_business: 'Small business', enterprise: 'Enterprise' };
// mql is marketing qualified (interested and a fit); qualified is sales qualified (SQL: need, budget and timing confirmed).
export const leadLabels: Record<LeadStatus, string> = { new: 'New', contacted: 'Contacted', mql: 'MQL', qualified: 'SQL', converted: 'Converted', lost: 'Lost' };
export const openLeadStatuses: readonly string[] = ['new', 'contacted', 'mql', 'qualified'];
export const leadSources: Record<string, string> = { outbound_campaign: 'Outbound campaign', inbound_call: 'Inbound call', prospecting: 'Prospecting', manual: 'Added by hand' };
export const campaignLabels: Record<string, string> = { draft: 'Draft', active: 'Running', paused: 'Paused', completed: 'Completed' };
export const enrichmentLabels: Record<EnrichmentField, string> = { email: 'Email', company: 'Company', title: 'Job title', location: 'Location',
  industry: 'Industry', company_size: 'Company size', linkedin_url: 'LinkedIn', website: 'Website' };
export const roleLabel = (role: string) => role === 'quality' ? 'Quality analyst' : role === 'hr' ? 'HR' : role ? role[0].toUpperCase() + role.slice(1) : '';

export const stamp = (value: string | null | undefined) =>
  value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '–';
export function ago(value: string) {
  const minutes = Math.round((Date.now() - Date.parse(value)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}
export function clock(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
  const value = Math.max(0, Math.round(seconds));
  const h = Math.floor(value / 3600), m = Math.floor(value % 3600 / 60), s = value % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(s).padStart(2, '0');
}
export const band = (score: number | null) => score === null ? '' : score >= 85 ? 'is-closed' : score >= 70 ? 'is-pending' : 'is-open';
