// Display names for people who work in a workspace (docs/BACKEND-SPECS.md, "People model"). A sign-in name
// (dashboard.users.subject, for example ns-agent) is how someone signs in, not what the product calls them:
// anything shown to a person uses the full name on their person record (dashboard.persons, migration 026) and
// falls back to the sign-in name only when the person has no name.
//
// dashboard.users and dashboard.persons are readable only by the control role, so these run where the request
// is still (or again) dashboard_control (server/db.ts enterControl), after policy.context has checked the caller.
import type { Client } from './db.ts';

// SQL expression for the display name of the user row aliased `user` (default `u`). A correlated subquery rather
// than a join, so it drops into any query that already reads dashboard.users without changing its row count.
export const displayName = (user = 'u') =>
  `coalesce((SELECT nullif(btrim(p.full_name), '') FROM dashboard.persons p WHERE p.id = ${user}.person_id), ${user}.subject)`;

// Every member of a workspace (active or not) with their display name, keyed by user id. Removed people are not
// in it, so callers show "Former member" for an id it does not hold.
export async function memberNames(db: Client, tenant: string) {
  const { rows } = await db.query(`SELECT m.user_id AS id, ${displayName()} AS name FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1`, [tenant]);
  return new Map(rows.map((row) => [row.id as string, row.name as string]));
}
