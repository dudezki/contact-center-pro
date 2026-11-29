-- New direct messages also show up in the recipient's notification bell (server/messages.ts).
BEGIN;

ALTER TABLE dashboard.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE dashboard.notifications ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('export_ready', 'conversation_assigned', 'scorecard', 'campaign_assigned', 'call_barged', 'direct_message'));

COMMIT;
