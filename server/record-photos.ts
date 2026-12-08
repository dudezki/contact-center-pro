// Company and contact photos (docs/24-companies.md, "Editing a profile", migration 047). CRM managers upload a picture
// from the record's Edit profile drawer; everyone with CRM access sees it. The same rules as assistant avatars
// (server/agent-avatars.ts): PNG, JPEG or WebP recognised by their bytes (never SVG), up to 256 KB, cropped and scaled
// to 256×256 in the browser first, served with a sandbox CSP and nosniff.
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { imageType, readImage } from './agent-avatars.ts';
import { audit, enterControl, enterTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { assertUnlocked } from './approvals.ts';
import { context } from './policy.ts';

export type PhotoKind = 'companies' | 'contacts';
// Table names and audit actions come from this fixed map, never from the request.
const kinds = {
  companies: { record: 'companies', photos: 'company_photos', key: 'company_id', audit: 'company', missing: 'company_not_found', lock: 'company' },
  contacts: { record: 'people', photos: 'person_photos', key: 'person_id', audit: 'person', missing: 'person_not_found', lock: 'contact' }
} as const;

// The URL pages use: it changes with the picture, so browsers may keep each version.
export const photoUrl = (tenant: string, kind: PhotoKind, id: string, hash: string | null) =>
  hash ? `/api/tenants/${tenant}/${kind}/${id}/photo?v=${hash.slice(0, 16)}` : null;

// POST /api/tenants/:id/(companies|contacts)/:record/photo with the image as the raw body. CRM managers.
export async function uploadPhoto(req: IncomingMessage, tenant: string, actor: Actor, kind: PhotoKind, id: string, correlation: string) {
  const data = await readImage(req);
  const type = imageType(data) ?? reject(415, 'avatar_type_not_allowed');
  const hash = createHash('sha256').update(data).digest('hex');
  const table = kinds[kind];
  return transaction(async (db) => {
    await context(db, tenant, actor.id, 'crm_manage');
    // A record waiting on an approval takes no other change (server/approvals.ts).
    await assertUnlocked(db, tenant, table.lock, id);
    const { rowCount } = await db.query(`UPDATE dashboard.${table.record} SET photo_hash = $3 WHERE tenant_id = $1 AND id = $2`, [tenant, id, hash]);
    if (!rowCount) reject(404, table.missing);
    await db.query(`INSERT INTO dashboard.${table.photos} (tenant_id, ${table.key}, media_type, data, updated_by) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (tenant_id, ${table.key}) DO UPDATE SET media_type = EXCLUDED.media_type, data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [tenant, id, type, data, actor.id]);
    await enterControl(db);
    await audit(db, actor.id, tenant, `${table.audit}.photo`, correlation, id);
    return { photo: photoUrl(tenant, kind, id, hash) };
  });
}

// DELETE /api/tenants/:id/(companies|contacts)/:record/photo: back to initials. CRM managers.
export async function removePhoto(db: Client, tenant: string, actor: Actor, kind: PhotoKind, id: string, correlation: string) {
  const table = kinds[kind];
  await context(db, tenant, actor.id, 'crm_manage');
  await assertUnlocked(db, tenant, table.lock, id);
  const { rowCount } = await db.query(`UPDATE dashboard.${table.record} SET photo_hash = NULL WHERE tenant_id = $1 AND id = $2`, [tenant, id]);
  if (!rowCount) reject(404, table.missing);
  await db.query(`DELETE FROM dashboard.${table.photos} WHERE tenant_id = $1 AND ${table.key} = $2`, [tenant, id]);
  await enterControl(db);
  await audit(db, actor.id, tenant, `${table.audit}.photo_remove`, correlation, id);
  return { photo: null };
}

// GET /api/tenants/:id/(companies|contacts)/:record/photo: anyone with CRM access, like the record itself.
export async function servePhoto(db: Client, res: ServerResponse, tenant: string, actor: Actor, kind: PhotoKind, id: string) {
  const table = kinds[kind];
  await context(db, tenant, actor.id, 'crm');
  await enterTenant(db, tenant);
  const { rows: [row] } = await db.query(`SELECT media_type AS type, data FROM dashboard.${table.photos} WHERE tenant_id = $1 AND ${table.key} = $2`, [tenant, id]);
  if (!row) reject(404, 'photo_not_found');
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
