// Direct messages between members of a workspace (db/migrations/013_direct_messages.sql). Any active member may
// message any other active member of the same workspace, whatever their role or plan. Each person reads only the
// messages they sent or received. New messages and read receipts are pushed to both people's own channels.
import { enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { emit } from './outbox.ts';
import { notify } from './notifications.ts';
import { context } from './policy.ts';
import { channels } from './realtime.ts';

const columns = `id, sender_id AS "senderId", recipient_id AS "recipientId", body, created_at AS "createdAt", read_at AS "readAt"`;

async function people(db: Client, tenant: string) {
  await enterControl(db);
  const { rows } = await db.query(`SELECT m.user_id AS id, u.subject AS name, m.slug, m.role, m.active FROM dashboard.memberships m
    JOIN dashboard.users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY u.subject`, [tenant]);
  return rows as { id: string; name: string; slug: string; role: string; active: boolean }[];
}

async function partner(db: Client, tenant: string, actor: Actor, slug: string) {
  await context(db, tenant, actor.id);
  const everyone = await people(db, tenant);
  const other = everyone.find((row) => row.slug === slug);
  if (!other || other.id === actor.id) reject(404, 'member_not_found');
  return { other: other!, everyone };
}

// The inbox: one row per person you have talked with, newest first, and everyone you can start a chat with.
export async function inbox(db: Client, tenant: string, actor: Actor) {
  await context(db, tenant, actor.id);
  const everyone = await people(db, tenant);
  await enterTenant(db, tenant);
  const { rows } = await db.query(`SELECT DISTINCT ON (other) other, body, "createdAt", "senderId", unread FROM (
      SELECT CASE WHEN sender_id = $2 THEN recipient_id ELSE sender_id END AS other, body, created_at AS "createdAt",
        sender_id AS "senderId",
        count(*) FILTER (WHERE recipient_id = $2 AND read_at IS NULL) OVER (PARTITION BY CASE WHEN sender_id = $2 THEN recipient_id ELSE sender_id END)::int AS unread
      FROM dashboard.direct_messages WHERE tenant_id = $1 AND (sender_id = $2 OR recipient_id = $2)) m
    ORDER BY other, "createdAt" DESC`, [tenant, actor.id]);
  const byId = new Map(everyone.map((row) => [row.id, row]));
  const threads = rows.map((row) => ({
    person: { id: row.other as string, name: byId.get(row.other)?.name ?? 'Former member', slug: byId.get(row.other)?.slug ?? null, active: byId.get(row.other)?.active ?? false },
    last: { body: row.body as string, createdAt: row.createdAt as string, mine: row.senderId === actor.id },
    unread: row.unread as number,
  })).sort((a, b) => Date.parse(b.last.createdAt) - Date.parse(a.last.createdAt));
  return {
    threads,
    unread: threads.reduce((sum, row) => sum + row.unread, 0),
    people: everyone.filter((row) => row.active && row.id !== actor.id).map(({ id, name, slug, role }) => ({ id, name, slug, role })),
  };
}

// One conversation, oldest first (latest 100). Reading it marks what you received as read and tells the sender.
export async function thread(db: Client, tenant: string, actor: Actor, slug: string) {
  const { other } = await partner(db, tenant, actor, slug);
  await enterTenant(db, tenant);
  const { rowCount } = await db.query(`UPDATE dashboard.direct_messages SET read_at = now()
    WHERE tenant_id = $1 AND sender_id = $2 AND recipient_id = $3 AND read_at IS NULL`, [tenant, other.id, actor.id]);
  const { rows } = await db.query(`SELECT * FROM (SELECT ${columns} FROM dashboard.direct_messages
    WHERE tenant_id = $1 AND least(sender_id, recipient_id) = least($2::uuid, $3::uuid) AND greatest(sender_id, recipient_id) = greatest($2::uuid, $3::uuid)
    ORDER BY created_at DESC LIMIT 100) m ORDER BY "createdAt"`, [tenant, actor.id, other.id]);
  if (rowCount) {
    emit(channels.user(tenant, other.id), 'dm-read', { by: actor.id });
    emit(channels.user(tenant, actor.id), 'dm-read', { by: actor.id });
  }
  // The bell's "new message" notifications from this person are read too, once the chat itself was read.
  const { rowCount: notes } = await db.query(`UPDATE dashboard.notifications SET read_at = now()
    WHERE tenant_id = $1 AND user_id = $2 AND kind = 'direct_message' AND link = $3 AND read_at IS NULL`,
    [tenant, actor.id, `/workspaces/${tenant}/messages/${other.slug}`]);
  if (notes) {
    const { rows: [{ unread }] } = await db.query(`SELECT count(*)::int AS unread FROM dashboard.notifications
      WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL`, [tenant, actor.id]);
    emit(channels.user(tenant, actor.id), 'read', { unread });
  }
  return { person: { id: other.id, name: other.name, slug: other.slug, role: other.role, active: other.active }, messages: rows };
}

export async function send(db: Client, tenant: string, actor: Actor, slug: string, body: Record<string, unknown>) {
  const text = typeof body.body === 'string' ? body.body.trim() : '';
  if (!text || text.length > 2000) reject(400, 'invalid_message');
  const { other, everyone } = await partner(db, tenant, actor, slug);
  if (!other.active) reject(409, 'member_inactive');
  await enterTenant(db, tenant);
  const { rows: [message] } = await db.query(`INSERT INTO dashboard.direct_messages (tenant_id, sender_id, recipient_id, body)
    VALUES ($1, $2, $3, $4) RETURNING ${columns}`, [tenant, actor.id, other.id, text]);
  const me = everyone.find((row) => row.id === actor.id)!;
  // Each side's channel gets the message with the other person named, so their open chat or inbox updates.
  emit(channels.user(tenant, other.id), 'dm', { ...message, with: { name: me.name, slug: me.slug } });
  emit(channels.user(tenant, actor.id), 'dm', { ...message, with: { name: other.name, slug: other.slug } });
  // And a bell notification for the recipient, linking to the chat. While they have that chat open, their browser
  // marks it read at once (web/notifications.ts), and opening the chat later marks it read (thread above).
  await notify(db, tenant, other.id, 'direct_message', `New message from ${me.name}`, text.length > 140 ? text.slice(0, 139) + '…' : text, `messages/${me.slug}`);
  return message;
}
