-- The Northstar admin demo account (sign-in ns-admin) is Lucky John Faderon, with his email on the central person
-- record (dashboard.persons, migration 026) and his HR record. scripts/seed-hr.ts seeds the same values on a fresh
-- database, where this migration runs before the account exists and changes nothing.
--
-- Re-runnable: it only writes rows that still differ.
BEGIN;

UPDATE dashboard.persons p
SET full_name = 'Lucky John Faderon', first_name = 'Lucky', last_name = 'Faderon', email = 'lfaderon@gmail.com', updated_at = now()
FROM dashboard.users u
WHERE u.person_id = p.id AND u.issuer = 'local-synthetic' AND u.subject = 'ns-admin'
  AND (p.full_name, p.first_name, p.last_name, p.email) IS DISTINCT FROM ('Lucky John Faderon', 'Lucky', 'Faderon', 'lfaderon@gmail.com');

UPDATE dashboard.hr_employees e
SET full_name = 'Lucky John Faderon', updated_at = now()
FROM dashboard.users u
WHERE e.user_id = u.id AND u.issuer = 'local-synthetic' AND u.subject = 'ns-admin' AND e.full_name <> 'Lucky John Faderon';

COMMIT;
