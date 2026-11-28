import { audit, enterControl, enterTenant, HttpError, lockTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { context, tenantAction, uuid } from './policy.ts';
import { randomUUID } from 'node:crypto';
import { notify } from './notifications.ts';
import { emit } from './outbox.ts';
import { channels } from './realtime.ts';

export async function overview(db: Client, tenant: string, actor: Actor, analytics = false) {
  const workspace = await tenantAction(db, tenant, actor.id, analytics ? 'analytics' : 'overview');
  const { rows } = await db.query(`SELECT status, count(*)::int AS count FROM dashboard.conversations
    WHERE tenant_id=$1 AND ($2::uuid IS NULL OR assigned_user_id=$2) GROUP BY status ORDER BY status`,
    [tenant, workspace.role === 'agent' ? actor.id : null]);
  const queues = await db.query(`SELECT q.name, count(c.id)::int AS count FROM dashboard.queues q
    JOIN dashboard.conversations c ON (q.tenant_id,q.id)=(c.tenant_id,c.queue_id)
    WHERE q.tenant_id=$1 AND ($2::uuid IS NULL OR c.assigned_user_id=$2)
    GROUP BY q.id,q.name ORDER BY q.name`, [tenant,workspace.role === 'agent' ? actor.id : null]);
  return { counts: rows, queues: queues.rows };
}

export async function conversations(db: Client, tenant: string, actor: Actor, id?: string) {
  const workspace = await tenantAction(db, tenant, actor.id, 'conversations');
  const { rows } = await db.query(`SELECT c.id, c.status, c.subject, c.opened_at AS "openedAt", c.channel, q.name AS queue, c.assigned_user_id AS "assignedUserId"
    FROM dashboard.conversations c JOIN dashboard.queues q ON (q.tenant_id,q.id)=(c.tenant_id,c.queue_id)
    WHERE c.tenant_id=$1 AND ($2::uuid IS NULL OR c.id=$2)
      AND ($3::uuid IS NULL OR c.assigned_user_id=$3) ORDER BY c.id LIMIT 100`,
    [tenant,id ?? null,workspace.role === 'agent' ? actor.id : null]);
  if (id && !rows.length) reject(404, 'conversation_not_found');
  return id ? rows[0] : rows;
}

export async function updateConversation(db: Client, tenant: string, actor: Actor, id: string,
  body: Record<string,unknown>, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'update');
  const status = body.status;
  const assignment = Object.hasOwn(body, 'assignedUserId');
  if ((!assignment && status === undefined) ||
      (status !== undefined && (typeof status !== 'string' || !['open','pending','closed'].includes(status)))) {
    reject(400, 'invalid_status');
  }
  if (assignment && !workspace.permissions.includes('assign')) reject(403, 'forbidden');
  const member = assignment && body.assignedUserId !== null ? uuid(body.assignedUserId) : null;
  if (member) {
    const { rowCount } = await db.query(
      'SELECT 1 FROM dashboard.memberships WHERE tenant_id=$1 AND user_id=$2 AND active', [tenant,member]);
    if (!rowCount) reject(404, 'member_not_found');
  }
  await audit(db, actor.id, tenant, 'conversation.update', correlation, id);
  await enterTenant(db, tenant);
  const { rowCount } = await db.query(`UPDATE dashboard.conversations
    SET status=coalesce($4,status), assigned_user_id=CASE WHEN $5 THEN $6 ELSE assigned_user_id END
    WHERE tenant_id=$1 AND id=$2 AND ($3::uuid IS NULL OR assigned_user_id=$3)`,
    [tenant,id,workspace.role === 'agent' ? actor.id : null,status ?? null,assignment,member]);
  if (!rowCount) reject(404, 'conversation_not_found');
  const { rows: [row] } = await db.query(`SELECT c.id, c.status, c.subject, c.opened_at AS "openedAt", c.channel, q.name AS queue, c.assigned_user_id AS "assignedUserId"
    FROM dashboard.conversations c JOIN dashboard.queues q ON (q.tenant_id,q.id)=(c.tenant_id,c.queue_id)
    WHERE c.tenant_id=$1 AND c.id=$2`, [tenant,id]);
  if (member && member !== actor.id) {
    await notify(db, tenant, member, 'conversation_assigned', 'A conversation was assigned to you', row.subject ?? '', 'conversations');
  }
  return row;
}

export async function exportsFor(db: Client, tenant: string, actor: Actor) {
  await tenantAction(db, tenant, actor.id, 'exports');
  const { rows } = await db.query(`SELECT id,status FROM dashboard.exports
    WHERE tenant_id=$1 AND requester_id=$2 AND expires_at>now() ORDER BY expires_at DESC LIMIT 50`, [tenant,actor.id]);
  return rows;
}

export async function queueExport(db: Client, tenant: string, actor: Actor, requestKey: unknown, correlation: string) {
  await context(db, tenant, actor.id, 'exports');
  await enterTenant(db, tenant);
  const { rows: [job] } = await db.query(`INSERT INTO dashboard.exports (tenant_id,requester_id,request_key)
    VALUES ($1,$2,$3) ON CONFLICT (tenant_id,requester_id,request_key)
    DO UPDATE SET request_key=excluded.request_key RETURNING id,status`, [tenant,actor.id,uuid(requestKey)]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'export.request', correlation, job.id);
  return job;
}

export async function download(db: Client, tenant: string, actor: Actor, id: string, correlation: string) {
  await context(db, tenant, actor.id, 'exports');
  await audit(db, actor.id, tenant, 'export.download', correlation, id);
  await enterTenant(db, tenant);
  const { rows: [job] } = await db.query(`SELECT artifact FROM dashboard.exports
    WHERE tenant_id=$1 AND id=$2 AND requester_id=$3 AND status='ready' AND expires_at>now()`, [tenant,id,actor.id]);
  if (!job) reject(404, 'export_not_found');
  return job.artifact as string;
}

export async function processExports() {
  const jobs = await transaction(async (db) => (await db.query(`
    SELECT tenant_id,id,requester_id,status,expires_at FROM dashboard.exports ORDER BY expires_at LIMIT 25`)).rows);
  for (const job of jobs) {
    await transaction(async (db) => {
      await lockTenant(db, job.tenant_id);
      let allowed = true;
      try {
        await context(db, job.tenant_id, job.requester_id, 'exports');
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        allowed = false;
      }
      await audit(db, job.requester_id, job.tenant_id, allowed ? 'export.process' : 'export.cancel', randomUUID(), job.id);
      await enterTenant(db, job.tenant_id);
      const { rows: [current] } = await db.query(`SELECT status, expires_at > now() AS valid
        FROM dashboard.exports WHERE tenant_id=$1 AND id=$2`, [job.tenant_id,job.id]);
      if (current?.status !== 'queued') return;
      let artifact = null;
      if (allowed && current.valid) {
        const { rows } = await db.query(`SELECT status,count(*)::int AS count FROM dashboard.conversations
          WHERE tenant_id=$1 GROUP BY status ORDER BY status`, [job.tenant_id]);
        artifact = 'status,count\n' + rows.map((row) => `${row.status},${row.count}\n`).join('');
      }
      // The tenant lock spans authorization, bounded generation and publication.
      await db.query(`UPDATE dashboard.exports SET status=$3,artifact=$4 WHERE tenant_id=$1 AND id=$2`,
        [job.tenant_id,job.id,artifact ? 'ready' : 'canceled',artifact]);
      // The requester's Reports page updates itself, and they get a notification wherever they are in the app.
      if (artifact) await notify(db, job.tenant_id, job.requester_id, 'export_ready', 'Your report is ready', 'Download the CSV from Reports.', 'exports');
      emit(channels.user(job.tenant_id, job.requester_id), 'exports');
    });
  }
}
