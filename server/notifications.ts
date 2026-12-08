// Personal notifications (db/migrations/012_notifications.sql). The handler that makes a change calls notify()
// inside its transaction; the row is pushed to the recipient's channel when that transaction commits.
// Reading and marking them read go through the workspace membership check, and each person sees only their own.
import { enterTenant, reject, type Actor, type Client } from './db.ts';
import { emit } from './outbox.ts';
import { context, uuid } from './policy.ts';
import { channels } from './realtime.ts';

export type Kind = 'export_ready' | 'conversation_assigned' | 'scorecard' | 'campaign_assigned' | 'call_barged' | 'direct_message'
  | 'approval_requested' | 'approval_decided';
const columns = 'id, kind, title, body, link, created_at AS "createdAt", read_at AS "readAt"';
const keep = 100;

// Adds a notification for one member. It leaves the transaction in the tenant role.
export async function notify(db: Client, tenant: string, user: string, kind: Kind, title: string, body = '', section?: string) {
  await enterTenant(db, tenant);
  const link = section ? `/workspaces/${tenant}/${section}` : null;
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.notifications (tenant_id, user_id, kind, title, body, link)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${columns}`, [tenant, user, kind, title.slice(0, 120), body.slice(0, 300), link]);
  // Each person keeps their latest notifications only.
  await db.query(`DELETE FROM dashboard.notifications WHERE tenant_id = $1 AND user_id = $2 AND id IN (
    SELECT id FROM dashboard.notifications WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC OFFSET ${keep})`, [tenant, user]);
  emit(channels.user(tenant, user), 'notification', row);
}

export async function notifications(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT ${columns} FROM dashboard.notifications
    WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 30`, [tenant, actor.id]);
  const { rows: [{ unread }] } = await db.query(`SELECT count(*)::int AS unread FROM dashboard.notifications
    WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`, [tenant, actor.id]);
  return { items: rows, unread };
}

// Marks the listed notifications read, or all of them with { all: true }. Other open tabs hear about it.
export async function markRead(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>) {
  await context(db, tenant, actor.id);
  const all = body.all === true;
  if (!all && (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 100)) reject(400, 'invalid_input');
  const ids = all ? null : (body.ids as unknown[]).map(uuid);
  await enterTenant(db, tenant);
  await db.query(`UPDATE dashboard.notifications SET read_at = now()
    WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))`, [tenant, actor.id, ids]);
  const { rows: [{ unread }] } = await db.query(`SELECT count(*)::int AS unread FROM dashboard.notifications
    WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`, [tenant, actor.id]);
  emit(channels.user(tenant, actor.id), 'read', { unread });
  return { unread };
}
