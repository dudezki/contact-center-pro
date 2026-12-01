// Campaign knowledge documents (docs/10-campaign-setup.md, "Knowledge"): files about the client account a campaign
// works (product sheets, policies, price lists), whose text AI agents get as context on its calls and simulations.
//
// - Only PDF and UTF-8 text (.txt, .md, .csv), recognised by their content rather than the name a browser sends.
// - The text is extracted once, on upload (unpdf for PDFs), and stored next to the file; calls never parse files.
// - At most 10 files of 4 MB each per campaign, and 200,000 characters of text per file.
// - The campaign's manager and admins upload and remove them; anyone who can open the campaign can download them.
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extractText, getDocumentProxy } from 'unpdf';
import { audit, enterControl, enterTenant, reject, transaction, type Actor, type Client } from './db.ts';
import { campaignReadable, editable } from './campaigns.ts';
import { cleanName, sniff } from './files.ts';
import { context } from './policy.ts';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_TEXT = 200_000;
const allowed = new Set(['application/pdf', 'text/plain', 'text/markdown', 'text/csv']);

async function readBody(req: IncomingMessage) {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_BYTES) { req.resume(); return reject(413, 'document_too_large'); }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) { req.resume(); return reject(413, 'document_too_large'); }
    chunks.push(chunk);
  }
  if (!size) reject(400, 'document_empty');
  return Buffer.concat(chunks);
}

// The document's text, whitespace tidied. A PDF without a text layer (a scan) yields nothing and is refused.
async function textOf(data: Buffer, type: string): Promise<{ content: string; pages: number | null }> {
  let content: string;
  let pages: number | null = null;
  if (type === 'application/pdf') {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const result = await extractText(pdf, { mergePages: true });
      content = Array.isArray(result.text) ? result.text.join('\n') : result.text;
      pages = result.totalPages;
    } catch {
      return reject(422, 'document_unreadable');
    }
  } else {
    content = new TextDecoder('utf-8').decode(data);
  }
  content = content.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!content) reject(422, type === 'application/pdf' ? 'document_has_no_text' : 'document_empty');
  return { content: content.slice(0, MAX_TEXT), pages };
}

// POST /api/tenants/:id/campaigns/:campaign/documents with the file as the raw body and its name in X-File-Name.
export async function uploadDocument(req: IncomingMessage, tenant: string, actor: Actor, campaign: string, correlation: string) {
  const data = await readBody(req);
  const name = cleanName(req.headers['x-file-name']);
  const type = sniff(data, name);
  if (!type || !allowed.has(type)) reject(415, 'document_type_not_allowed');
  // Parsing happens before the transaction, so a slow PDF never holds a database connection.
  const { content, pages } = await textOf(data, type!);
  const sha256 = createHash('sha256').update(data).digest('hex');
  return transaction(async (db) => {
    const workspace = await context(db, tenant, actor.id, 'campaign_manage');
    await enterTenant(db, tenant);
    await editable(db, tenant, actor, workspace.role, campaign);
    const { rows: [count] } = await db.query(`SELECT count(*)::int AS files, bool_or(sha256 = $3) AS duplicate
      FROM dashboard.campaign_documents WHERE tenant_id = $1 AND campaign_id = $2`, [tenant, campaign, sha256]);
    if (count.duplicate) reject(409, 'document_already_added');
    if (count.files >= MAX_FILES) reject(409, 'too_many_documents');
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.campaign_documents (tenant_id, campaign_id, name, media_type, size, sha256, data,
        content, pages, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, created_at AS "uploadedAt"`,
      [tenant, campaign, name, type, data.length, sha256, data, content, pages, actor.id]);
    await enterControl(db);
    await audit(db, actor.id, tenant, 'campaign.document_add', correlation, campaign);
    return { id: row.id as string, name, type: type!, size: data.length, pages, characters: content.length, uploadedAt: row.uploadedAt as string };
  });
}

// DELETE /api/tenants/:id/campaigns/:campaign/documents/:document
export async function removeDocument(db: Client, tenant: string, actor: Actor, campaign: string, id: string, correlation: string) {
  const workspace = await context(db, tenant, actor.id, 'campaign_manage');
  await enterTenant(db, tenant);
  await editable(db, tenant, actor, workspace.role, campaign);
  const { rowCount } = await db.query('DELETE FROM dashboard.campaign_documents WHERE tenant_id = $1 AND campaign_id = $2 AND id = $3', [tenant, campaign, id]);
  if (!rowCount) reject(404, 'document_not_found');
  await enterControl(db);
  await audit(db, actor.id, tenant, 'campaign.document_remove', correlation, campaign);
  return { removed: id };
}

// GET /api/tenants/:id/campaigns/:campaign/documents/:document: the file as uploaded, as an attachment.
export async function downloadDocument(db: Client, res: ServerResponse, tenant: string, actor: Actor, campaign: string, id: string) {
  const workspace = await context(db, tenant, actor.id, 'campaigns');
  await enterTenant(db, tenant);
  await campaignReadable(db, tenant, actor, workspace.role, campaign);
  const { rows: [row] } = await db.query(`SELECT name, media_type AS type, data FROM dashboard.campaign_documents
    WHERE tenant_id = $1 AND campaign_id = $2 AND id = $3`, [tenant, campaign, id]);
  if (!row) reject(404, 'document_not_found');
  res.writeHead(200, {
    'Content-Type': row.type.startsWith('text/') ? `${row.type}; charset=utf-8` : row.type,
    'Content-Length': row.data.length,
    'Content-Disposition': `attachment; filename="${row.name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'private, no-store',
  });
  res.end(row.data);
  return null;
}
