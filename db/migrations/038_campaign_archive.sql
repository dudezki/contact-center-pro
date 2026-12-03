-- Archived campaigns leave the Inbound and Outbound lists (their "⋯" row menu, docs/10-campaign-setup.md) but keep
-- their calls, contacts and page, so reports and links still work. A running campaign must be paused or completed
-- before it can be archived (server/campaigns.ts). Idempotent: preview builds migrate the production database.
ALTER TABLE dashboard.campaigns ADD COLUMN IF NOT EXISTS archived_at timestamptz;
