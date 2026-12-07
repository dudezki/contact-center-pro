// Assistant avatars (docs/13-ai-layer.md, "Avatars", migration 032). An admin uploads a picture; everyone who
// can open Assistants sees it. Only PNG, JPEG or WebP, recognised by their bytes (never SVG, which can carry
// script), up to 256 KB: the browser crops and scales to 256×256 first. Served with a sandbox CSP and nosniff.
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { audit, enterControl, enterTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { context, tenantAction } from './policy.ts';

const MAX_BYTES = 256 * 1024;

export function imageType(data: Buffer) {
  const starts = (...bytes: number[]) => bytes.every((byte, index) => data[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export async function readImage(req: IncomingMessage) {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_BYTES) { req.resume(); return reject(413, 'avatar_too_large'); }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) { req.resume(); return reject(413, 'avatar_too_large'); }
    chunks.push(chunk);
  }
  if (!size) reject(400, 'avatar_empty');
  return Buffer.concat(chunks);
}

// The URL lists use: it changes with the picture, so browsers may keep each version.
export const avatarUrl = (tenant: string, agent: string, hash: string | null) =>
  hash ? `/api/tenants/${tenant}/ai-agents/${agent}/avatar?v=${hash.slice(0, 16)}` : null;

// POST /api/tenants/:id/ai-agents/:agent/avatar with the image as the raw body. Assistants admins.
export async function uploadAvatar(req: IncomingMessage, tenant: string, actor: Actor, agent: string, correlation: string) {
  const data = await readImage(req);
  const type = imageType(data) ?? reject(415, 'avatar_type_not_allowed');
  const hash = createHash('sha256').update(data).digest('hex');
  return transaction(async (db) => {
    await context(db, tenant, actor.id, 'ai_manage');
    await enterTenant(db, tenant);
    const { rowCount } = await db.query('UPDATE dashboard.ai_layer_agents SET avatar_hash = $3 WHERE tenant_id = $1 AND id = $2', [tenant, agent, hash]);
    if (!rowCount) reject(404, 'agent_not_found');
    await db.query(`INSERT INTO dashboard.ai_layer_agent_avatars (tenant_id, agent_id, media_type, data, updated_by) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (tenant_id, agent_id) DO UPDATE SET media_type = EXCLUDED.media_type, data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [tenant, agent, type, data, actor.id]);
    await enterControl(db);
    await audit(db, actor.id, tenant, 'ai_agent.avatar', correlation, agent);
    return { avatar: avatarUrl(tenant, agent, hash) };
  });
}

// DELETE /api/tenants/:id/ai-agents/:agent/avatar: back to initials. Assistants admins.
export async function removeAvatar(db: Client, tenant: string, actor: Actor, agent: string, correlation: string) {
  await context(db, tenant, actor.id, 'ai_manage');
  await enterTenant(db, tenant);
  const { rowCount } = await db.query('UPDATE dashboard.ai_layer_agents SET avatar_hash = NULL WHERE tenant_id = $1 AND id = $2', [tenant, agent]);
  if (!rowCount) reject(404, 'agent_not_found');
  await db.query('DELETE FROM dashboard.ai_layer_agent_avatars WHERE tenant_id = $1 AND agent_id = $2', [tenant, agent]);
  await enterControl(db);
  await audit(db, actor.id, tenant, 'ai_agent.avatar_remove', correlation, agent);
  return { avatar: null };
}

// GET /api/tenants/:id/ai-agents/:agent/avatar: anyone in the workspace who can open Assistants.
export async function serveAvatar(db: Client, res: ServerResponse, tenant: string, actor: Actor, agent: string) {
  await tenantAction(db, tenant, actor.id, 'overview');
  const { rows: [row] } = await db.query(`SELECT media_type AS type, data FROM dashboard.ai_layer_agent_avatars WHERE tenant_id = $1 AND agent_id = $2`, [tenant, agent]);
  if (!row) reject(404, 'avatar_not_found');
  res.writeHead(200, {
    'Content-Type': row.type, 'Content-Length': row.data.length,
    'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    // The URL carries the picture's hash, so a version never changes under it; private to this browser.
    'Cache-Control': 'private, max-age=86400',
  });
  res.end(row.data);
  return null;
}
