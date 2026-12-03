// Pure staffing helpers for the campaign header's stack (web/StaffStack.vue) and the Team tab's save bar
// (web/CampaignTeam.vue). No imports, so tests/ui-logic.test.ts loads this file directly.

// A stack shows at most `most` circles; the rest collapse into one "+N" circle at the end.
export function stackOverflow<T>(items: T[], most = 3) {
  const limit = Math.max(0, most);
  const visible = items.slice(0, limit);
  return { visible, more: items.length - visible.length };
}

export type StaffTeam = { id: string; name: string; people: { id: string; name: string }[] };

// Which selected team already covers each agent (the first one, in team order), for "Already in {team}".
export function coveredBy(teams: StaffTeam[]) {
  const map = new Map<string, string>();
  for (const team of teams) for (const person of team.people) if (!map.has(person.id)) map.set(person.id, team.name);
  return map;
}

// Everyone who would take human calls: members of the selected teams plus individual agents, each person once.
export function staffCrew(teams: StaffTeam[], agentIds: string[], nameOf: (id: string) => string) {
  const map = new Map<string, string>();
  for (const team of teams) for (const person of team.people) if (!map.has(person.id)) map.set(person.id, person.name);
  for (const id of agentIds) if (!map.has(id)) map.set(id, nameOf(id));
  return [...map].map(([id, name]) => ({ id, name }));
}

// "Billing desk + maya.reyes": the teams, then agents not already covered by one of them.
export function staffLine(teams: StaffTeam[], agentIds: string[], nameOf: (id: string) => string) {
  const covered = coveredBy(teams);
  return [...teams.map((team) => team.name), ...agentIds.filter((id) => !covered.has(id)).map(nameOf)].join(' + ');
}

// Whether the picks differ from what is saved (order does not matter).
export function staffingChanged(form: { managerId: string; teamIds: string[]; agentIds: string[] }, saved: { managerId: string; teamIds: string[]; agentIds: string[] }) {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item));
  return form.managerId !== saved.managerId || !same(form.teamIds, saved.teamIds) || !same(form.agentIds, saved.agentIds);
}
