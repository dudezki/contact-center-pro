ALTER TABLE dashboard.conversations
    ADD COLUMN subject text NOT NULL DEFAULT 'Support request',
    ADD COLUMN opened_at timestamptz NOT NULL DEFAULT now();
