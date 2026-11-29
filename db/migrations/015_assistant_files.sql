-- Command Center attachments: images and documents a person adds to a question for the assistant to read.
-- A file belongs to one member of one tenant. Row-level security keeps it inside the tenant, and the API
-- reads, serves and deletes only the caller's own files. Files are stored in the database (bytea), not in a
-- public bucket, so there is no shareable URL: every download goes through the API and its session check.
-- Limits are enforced again here so a bug in the API cannot store an oversized or unexpected file.
-- Written to be re-runnable: an earlier preview build applied this table under the name 013_assistant_files.sql
-- to the shared database, so every statement tolerates the table already being there.
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.assistant_files (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    -- Set once the file is sent with a question; files never sent are removed after a day.
    chat_id uuid,
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif',
        'application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'application/json')),
    size integer NOT NULL CHECK (size BETWEEN 1 AND 4194304),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    data bytea NOT NULL CHECK (octet_length(data) = size),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES dashboard.memberships,
    FOREIGN KEY (tenant_id, chat_id) REFERENCES dashboard.assistant_chats ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS assistant_files_owner_idx ON dashboard.assistant_files (tenant_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS assistant_files_chat_idx ON dashboard.assistant_files (tenant_id, chat_id);

ALTER TABLE dashboard.assistant_files ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS assistant_file_scope ON dashboard.assistant_files;
CREATE POLICY assistant_file_scope ON dashboard.assistant_files TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON dashboard.assistant_files TO dashboard_tenant;

COMMIT;
