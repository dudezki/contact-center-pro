-- Audio clips a quality reviewer cuts from a call recording and attaches to a scorecard (docs/08-call-center-modules.md,
-- "Quality"). Stored in Postgres next to the scorecard, like assistant files (migration 015): the same row-level
-- security and session checks cover them, and nothing is reachable by a guessable or shareable URL. Clips are saved
-- with their scorecard in one transaction and, like scorecards, are never edited or deleted by the app.
-- Idempotent: preview builds migrate the same database (HANDOFF.md, "Deploy").
BEGIN;

CREATE TABLE IF NOT EXISTS dashboard.evaluation_clips (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    evaluation_id uuid NOT NULL,
    position smallint NOT NULL CHECK (position BETWEEN 1 AND 3),
    label text NOT NULL DEFAULT '' CHECK (length(label) <= 80),
    start_ms integer NOT NULL CHECK (start_ms >= 0),
    end_ms integer NOT NULL,
    media_type text NOT NULL CHECK (media_type = 'audio/wav'),
    byte_size integer NOT NULL CHECK (byte_size BETWEEN 45 AND 3000000),
    data bytea NOT NULL CHECK (octet_length(data) = byte_size),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, evaluation_id, position),
    FOREIGN KEY (tenant_id, evaluation_id) REFERENCES dashboard.evaluations,
    CHECK (end_ms > start_ms AND end_ms - start_ms <= 60000)
);

ALTER TABLE dashboard.evaluation_clips ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS evaluation_clip_scope ON dashboard.evaluation_clips;
CREATE POLICY evaluation_clip_scope ON dashboard.evaluation_clips TO dashboard_tenant
    USING (tenant_id = nullif(current_setting('dashboard.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON dashboard.evaluation_clips TO dashboard_tenant;

COMMIT;
