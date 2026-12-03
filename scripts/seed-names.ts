// Synthetic full names for the demo sign-ins that have no HR record (docs/BACKEND-SPECS.md, "People model"). The
// product shows people by name, never by sign-in name; without this, these accounts would keep the name the sign-in
// trigger derives from the sign-in (atlas-admin becomes "Atlas Admin"). Northstar's staff get theirs in seed-hr.ts.
//
// Safe on every deploy (scripts/vercel-db.ts): a person is renamed only while it still has the derived name, so a
// name someone changed is kept, and running it twice changes nothing.
import type pg from 'pg';

const names: [subject: string, first: string, last: string][] = [
  ['jordan', 'Jordan', 'Ellis'],
  ['atlas-agent', 'Tara', 'Lindqvist'],
  ['atlas-admin', 'Marcus', 'Bell'],
  ['beacon-admin', 'Elena', 'Varga'],
  ['provisioner', 'Owen', 'Pryce'],
  ['subscription-admin', 'Greta', 'Brandt'],
  ['platform-admin', 'Daniel', 'Osei'],
  ['invitee', 'Riley', 'Chen'],
  ['ns-finance', 'Felix', 'Moreno']
];

export async function seedNames(db: pg.Client | pg.PoolClient) {
  const hasPersons = (await db.query(`SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'dashboard' AND table_name = 'users' AND column_name = 'person_id'`)).rowCount;
  if (!hasPersons) return 0;
  let renamed = 0;
  for (const [subject, first, last] of names) {
    const { rowCount } = await db.query(`UPDATE dashboard.persons p SET full_name = $2 || ' ' || $3, first_name = $2, last_name = $3, updated_at = now()
      FROM dashboard.users u WHERE u.issuer = 'local-synthetic' AND u.subject = $1 AND p.id = u.person_id
        AND p.full_name = dashboard.name_from_subject(u.subject)`, [subject, first, last]);
    renamed += rowCount ?? 0;
  }
  return renamed;
}
