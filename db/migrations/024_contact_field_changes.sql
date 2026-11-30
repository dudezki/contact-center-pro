-- Contact field history: one row per changed field each time someone edits a CRM contact (inline on the contact
-- page, quick edit, or the calling preference), with the value before and after. The contact page shows it per
-- field next to the enrichment history (applied enrichment_proposals), which already records its own changes.
-- Personal data like the contact itself: tenant-scoped under row-level security, append only, readable by CRM
-- roles (the API checks). Re-runnable: preview builds run migrations against the shared database.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.contact_field_changes (
    tenant_id uuid NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    person_id uuid NOT NULL,
    field text NOT NULL CHECK (field IN ('full_name', 'phone', 'email', 'company', 'title', 'segment', 'do_not_call',
        'location', 'industry', 'company_size', 'linkedin_url', 'website')),
    old_value text CHECK (length(old_value) <= 254),
    new_value text CHECK (length(new_value) <= 254),
    changed_by uuid NOT NULL,
    correlation_id text NOT NULL CHECK (length(correlation_id) <= 100),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, person_id) REFERENCES dashboard.people,
    FOREIGN KEY (tenant_id, changed_by) REFERENCES dashboard.memberships,
    CHECK (old_value IS DISTINCT FROM new_value)
);
CREATE INDEX IF NOT EXISTS contact_field_changes_person ON dashboard.contact_field_changes (tenant_id, person_id, field, created_at DESC);

ALTER TABLE dashboard.contact_field_changes ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'dashboard' AND tablename = 'contact_field_changes' AND policyname = 'contact_field_changes_scope') THEN
    CREATE POLICY contact_field_changes_scope ON dashboard.contact_field_changes TO dashboard_tenant
        USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
  END IF;
END $$;
-- Append only: no UPDATE or DELETE for the application.
GRANT SELECT, INSERT ON dashboard.contact_field_changes TO dashboard_tenant;
REVOKE ALL ON dashboard.contact_field_changes FROM dashboard_control;

COMMIT;
