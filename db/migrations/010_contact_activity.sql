-- Contact activity: notes on a CRM person, and links from calls and conversations to the person they were with,
-- so a contact page can show one timeline. Notes are personal data like the person they describe: tenant-scoped
-- under row-level security, readable only by CRM roles (the API checks), never edited or deleted once saved.
BEGIN;

CREATE TABLE dashboard.contact_notes (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    person_id uuid NOT NULL,
    author_id uuid NOT NULL,
    body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people,
    FOREIGN KEY (tenant_id, author_id) REFERENCES dashboard.memberships
);
CREATE INDEX ON dashboard.contact_notes (tenant_id, person_id, created_at DESC);

ALTER TABLE dashboard.contact_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_note_scope ON dashboard.contact_notes TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON dashboard.contact_notes TO dashboard_tenant;

-- The person on a call or in a conversation, when it is known.
ALTER TABLE dashboard.calls ADD COLUMN person_id uuid,
    ADD CONSTRAINT calls_person_fkey FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people;
ALTER TABLE dashboard.conversations ADD COLUMN person_id uuid,
    ADD CONSTRAINT conversations_person_fkey FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people;
CREATE INDEX ON dashboard.calls (tenant_id, person_id) WHERE person_id IS NOT NULL;
CREATE INDEX ON dashboard.conversations (tenant_id, person_id) WHERE person_id IS NOT NULL;

-- Campaign calls already name their contact through campaign_contacts.call_id.
UPDATE dashboard.calls c SET person_id = k.person_id
FROM dashboard.campaign_contacts k
WHERE (k.tenant_id, k.call_id) = (c.tenant_id, c.id) AND c.person_id IS NULL;

COMMIT;
