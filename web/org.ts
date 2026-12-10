// Shapes the organisation chart API returns (server/org.ts), shared by Settings › Organisation (web/OrgSetup.vue),
// a unit's profile (web/OrgUnitProfile.vue) and their drawers (web/OrgForms.vue).
export type OrgLevel = { id: string; position: number; name: string; nests: boolean; units: number };
export type OrgUnit = {
  id: string; slug: string; name: string; code: string | null; levelId: string; level: string; depth: number; parentId: string | null;
  executive: boolean; defaultHome: boolean; expected: number | null; about: string;
  head: { id: string; name: string; since: string | null } | null;
  standIn: { unitId: string; unit: string; name: string | null } | null;
  placed: number; branch: number;
};
export type OrgPerson = { id: string; name: string; slug: string | null; role: string; unitId: string | null; since: string | null };
export type OrgChart = {
  canManage: boolean; today: string; layout: 'contact_center' | 'corporate' | 'small_team'; confirmed: boolean; confirmedAt: string | null; confirmedBy: string | null;
  presets: { key: OrgChart['layout']; label: string; description: string; levels: string[] }[];
  levels: OrgLevel[]; units: OrgUnit[]; people: OrgPerson[];
  counts: { levels: number; units: number; headsSet: number; placed: number; people: number };
};
// What the drawers need: the chart's levels, units and people, and today.
export type OrgOptions = Pick<OrgChart, 'levels' | 'people' | 'today'> & { units: Pick<OrgUnit, 'id' | 'name' | 'depth' | 'levelId' | 'parentId'>[] };

export const initials = (name: string) => name.split(/[\s._-]+/).filter((part) => /\w/.test(part)).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('') || '?';
// "12 of 14" when a unit expects a number, else how many sit in its branch.
export const headcount = (unit: Pick<OrgUnit, 'branch' | 'expected'>) => unit.expected !== null && unit.expected !== unit.branch ? `${unit.branch} of ${unit.expected}` : String(unit.branch);
// The units under `id`, itself included.
export function branchOf(units: Pick<OrgUnit, 'id' | 'parentId'>[], id: string) {
  const ids = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const unit of units) if (unit.parentId && ids.has(unit.parentId) && !ids.has(unit.id)) { ids.add(unit.id); grew = true; }
  }
  return ids;
}
