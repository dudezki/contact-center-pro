// Customer satisfaction (CSAT) ratings, 1 to 5, for a call or a conversation (migration 035; docs/19-finance-incentives.md).
// They feed the inbound "Satisfied customers" points. Staff with the evaluate permission (quality, managers, admins)
// record a rating the customer gave them; a post-call survey integration will write source 'survey' later. The agent
// credited is the one who handled the call or conversation, read here, never taken from the request.
import { audit, enterControl, enterTenant, reject, type Actor, type Client } from './db.ts';
import { context, uuid } from './policy.ts';

export async function rateCustomer(db: Client, tenant: string, actor: Actor, body: Record<string, unknown>, correlation: string) {
  await context(db, tenant, actor.id, 'evaluate');
  const callId = body.callId === undefined || body.callId === null ? null : uuid(body.callId);
  const conversationId = body.conversationId === undefined || body.conversationId === null ? null : uuid(body.conversationId);
  if (!callId === !conversationId) reject(400, 'invalid_target');
  if (!Number.isInteger(body.score) || (body.score as number) < 1 || (body.score as number) > 5) reject(400, 'invalid_score');
  const raw = body.comment === undefined ? '' : body.comment;
  if (typeof raw !== 'string' || raw.length > 500) return reject(400, 'invalid_comment');
  const comment: string = raw;
  await enterTenant(db, tenant);
  const { rows: [target] } = callId
    ? await db.query(`SELECT human_id AS agent FROM dashboard.calls WHERE tenant_id = $1 AND id = $2 AND agent_kind = 'human' AND answered_at IS NOT NULL`, [tenant, callId])
    : await db.query(`SELECT assigned_user_id AS agent FROM dashboard.conversations WHERE tenant_id = $1 AND id = $2`, [tenant, conversationId]);
  if (!target) reject(404, callId ? 'call_not_found' : 'conversation_not_found');
  if (!target.agent) reject(409, 'no_agent_to_rate');
  // One rating per call or conversation: recording again replaces it.
  const conflict = callId ? '(tenant_id, call_id) WHERE call_id IS NOT NULL' : '(tenant_id, conversation_id) WHERE conversation_id IS NOT NULL';
  const { rows: [row] } = await db.query(`INSERT INTO dashboard.customer_ratings (tenant_id, call_id, conversation_id, agent_id, score, comment, source, recorded_by)
    VALUES ($1, $2, $3, $4, $5, $6, 'staff', $7)
    ON CONFLICT ${conflict} DO UPDATE SET score = excluded.score, comment = excluded.comment, recorded_by = excluded.recorded_by, created_at = now()
    RETURNING id, score, comment, created_at AS "createdAt"`, [tenant, callId, conversationId, target.agent, body.score, comment.trim(), actor.id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'rating.record', correlation, row.id);
  return { rating: row };
}

// The rating of one call or conversation, if any (for its quick view).
export async function ratingFor(db: Client, tenant: string, actor: Actor, kind: string, id: string) {
  const workspace = await context(db, tenant, actor.id, 'quality');
  await enterTenant(db, tenant);
  const column = kind === 'call' ? 'call_id' : kind === 'conversation' ? 'conversation_id' : reject(404, 'not_found');
  // An agent sees only the ratings of their own calls and conversations; anything else is outside their scope (404).
  const { rows: [row] } = await db.query(`SELECT score, comment, source, created_at AS "createdAt" FROM dashboard.customer_ratings
    WHERE tenant_id = $1 AND ${column} = $2 AND ($3::uuid IS NULL OR agent_id = $3)`, [tenant, id, workspace.role === 'agent' ? actor.id : null]);
  if (!row && workspace.role === 'agent') {
    const { rows: [own] } = kind === 'call'
      ? await db.query('SELECT 1 FROM dashboard.calls WHERE tenant_id = $1 AND id = $2 AND human_id = $3', [tenant, id, actor.id])
      : await db.query('SELECT 1 FROM dashboard.conversations WHERE tenant_id = $1 AND id = $2 AND assigned_user_id = $3', [tenant, id, actor.id]);
    if (!own) reject(404, kind === 'call' ? 'call_not_found' : 'conversation_not_found');
  }
  return { rating: row ?? null, canRate: workspace.permissions.includes('evaluate') };
}
