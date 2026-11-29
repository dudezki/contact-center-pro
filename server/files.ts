// Command Center attachments: images and documents a person adds to a question (file picker, drag and drop, or a
// pasted screenshot). The assistant's model reads them (server/llm.ts); basic mode says it cannot.
//
// Storage: Postgres (dashboard.assistant_files, migration 013), next to the chats they belong to. On Vercel a
// function has no lasting disk, and a public bucket would put files behind guessable or shareable URLs. In the
// database a file is covered by the same row-level security, tenant scoping and session check as the chat, and
// is deleted with it. The cost is database space, so the limits below are deliberately small; docs/13 explains
// when to move to private object storage.
//
// Safety, since files come from people's computers and are never scanned for malware:
// - Only a short list of types is accepted, decided from the file's bytes (images, PDF) or from strict UTF-8
//   text checks (plain text, CSV, Markdown, JSON). The name and the browser's claimed type are not trusted.
//   SVG, HTML, Office documents, archives and executables are refused.
// - The server never parses or renders a file. Images and text are passed to the model as data; PDFs go to
//   providers that read PDFs themselves.
// - Each file is visible only to the person who uploaded it, in that workspace. Downloads are served with
//   `nosniff`, a sandboxing Content-Security-Policy, and as an attachment unless it is a raster image.
// - Ids are random UUIDs and URLs carry nothing else: no names, tokens or signatures.
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { audit, enterControl, reject, transaction, type Actor, type Client } from './db.ts';
import { tenantAction } from './policy.ts';

export const FILE_BYTES = 4 * 1024 * 1024; // Under Vercel's 4.5 MB request body limit.
export const FILES_PER_TURN = 4;
const USER_BYTES = 40 * 1024 * 1024;
const TENANT_BYTES = 250 * 1024 * 1024;
const RETENTION_DAYS = 30;
const UPLOADS_PER_MINUTE = 20;

export type MediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'application/pdf'
  | 'text/plain' | 'text/csv' | 'text/markdown' | 'application/json';
export type FileMeta = { id: string; name: string; type: MediaType; size: number };
export type StoredFile = FileMeta & { data: Buffer };

const textTypes: Record<string, MediaType> = { txt: 'text/plain', log: 'text/plain', csv: 'text/csv', md: 'text/markdown', markdown: 'text/markdown', json: 'application/json' };
export const isImage = (type: string) => type.startsWith('image/');

const starts = (data: Buffer, ...bytes: number[]) => bytes.every((byte, index) => data[index] === byte);
const ascii = (data: Buffer, offset: number, text: string) => data.subarray(offset, offset + text.length).toString('latin1') === text;

// Decides the type from the bytes. Returns null for anything not on the list.
export function sniff(data: Buffer, name: string): MediaType | null {
  if (starts(data, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(data, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(data, 0, 'GIF87a') || ascii(data, 0, 'GIF89a')) return 'image/gif';
  if (ascii(data, 0, 'RIFF') && ascii(data, 8, 'WEBP')) return 'image/webp';
  if (ascii(data, 0, '%PDF-')) return 'application/pdf';
  const type = textTypes[/\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase() ?? ''];
  if (!type) return null;
  // Text must be valid UTF-8 without NUL or other binary control characters.
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return null; }
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) return null;
  if (type === 'application/json') { try { JSON.parse(text); } catch { return null; } }
  return type;
}

export function cleanName(raw: unknown) {
  let name = '';
  try { name = decodeURIComponent(typeof raw === 'string' ? raw : ''); } catch { /* fall through to the default */ }
  name = name.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f"<>|*?:]/g, '').replace(/\s+/g, ' ').trim();
  return (name || 'file').slice(0, 120);
}

const recent = new Map<string, number[]>();
function limitUploads(key: string) {
  const now = Date.now();
  const hits = (recent.get(key) ?? []).filter((time) => now - time < 60_000);
  if (hits.length >= UPLOADS_PER_MINUTE) reject(429, 'upload_rate_limited');
  hits.push(now);
  recent.set(key, hits);
  if (recent.size > 5000) for (const [name, times] of recent) if (!times.some((time) => now - time < 60_000)) recent.delete(name);
}

async function readRaw(req: IncomingMessage) {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > FILE_BYTES) { req.resume(); return reject(413, 'file_too_large'); }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > FILE_BYTES) { req.resume(); return reject(413, 'file_too_large'); }
    chunks.push(chunk);
  }
  if (!size) reject(400, 'file_empty');
  return Buffer.concat(chunks);
}

// POST /api/tenants/:id/assistant/files with the file as the raw body and its name in X-File-Name
// (URI-encoded). Returns the file's id, the name it was saved under, its type and size.
export async function uploadFile(req: IncomingMessage, tenant: string, actor: Actor, correlation: string): Promise<FileMeta> {
  const data = await readRaw(req);
  const name = cleanName(req.headers['x-file-name']);
  const type = sniff(data, name) ?? reject(415, 'file_type_not_allowed');
  limitUploads(actor.id);
  const sha256 = createHash('sha256').update(data).digest('hex');
  return transaction(async (db) => {
    await tenantAction(db, tenant, actor.id, 'overview');
    // Housekeeping on the way in: files never sent with a question are dropped after a day, and all files after
    // the retention period, so storage stays bounded without a scheduled job.
    await db.query(`DELETE FROM dashboard.assistant_files WHERE tenant_id=$1 AND (created_at < now() - make_interval(days => $2)
      OR (chat_id IS NULL AND user_id=$3 AND created_at < now() - interval '1 day'))`, [tenant, RETENTION_DAYS, actor.id]);
    const { rows: [usage] } = await db.query(`SELECT coalesce(sum(size),0)::bigint AS tenant,
      coalesce(sum(size) FILTER (WHERE user_id=$2),0)::bigint AS mine FROM dashboard.assistant_files WHERE tenant_id=$1`, [tenant, actor.id]);
    if (Number(usage.mine) + data.length > USER_BYTES) reject(413, 'file_quota_reached');
    if (Number(usage.tenant) + data.length > TENANT_BYTES) reject(413, 'workspace_file_quota_reached');
    const { rows: [row] } = await db.query(`INSERT INTO dashboard.assistant_files (tenant_id, user_id, name, media_type, size, sha256, data)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [tenant, actor.id, name, type, data.length, sha256, data]);
    await enterControl(db);
    await audit(db, actor.id, tenant, 'assistant.file_upload', correlation, row.id);
    return { id: row.id as string, name, type, size: data.length };
  });
}

// GET /api/tenants/:id/assistant/files/:file, for the owner only.
export async function serveFile(db: Client, res: ServerResponse, tenant: string, actor: Actor, id: string) {
  await tenantAction(db, tenant, actor.id, 'overview');
  const { rows: [row] } = await db.query(`SELECT name, media_type AS type, data FROM dashboard.assistant_files
    WHERE tenant_id=$1 AND id=$2 AND user_id=$3`, [tenant, id, actor.id]);
  if (!row) reject(404, 'file_not_found');
  const inline = isImage(row.type);
  res.writeHead(200, {
    'Content-Type': row.type.startsWith('text/') || row.type === 'application/json' ? `${row.type}; charset=utf-8` : row.type,
    'Content-Length': row.data.length,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${row.name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    // The file never changes under its id, so the browser may keep it for the session; never shared caches.
    'Cache-Control': 'private, max-age=3600',
  });
  res.end(row.data);
  return null;
}

export async function deleteFile(db: Client, tenant: string, actor: Actor, id: string) {
  await tenantAction(db, tenant, actor.id, 'overview');
  const result = await db.query('DELETE FROM dashboard.assistant_files WHERE tenant_id=$1 AND id=$2 AND user_id=$3', [tenant, id, actor.id]);
  if (!result.rowCount) reject(404, 'file_not_found');
  return { deleted: true };
}

// The caller's own files with these ids, in the order asked. A missing id (someone else's file, another
// workspace's, or one already removed) is a 404 for the whole request.
export async function ownFiles(db: Client, tenant: string, actor: Actor, ids: string[], withData: boolean): Promise<StoredFile[]> {
  if (!ids.length) return [];
  await tenantAction(db, tenant, actor.id, 'overview');
  const { rows } = await db.query(`SELECT id, name, media_type AS type, size${withData ? ', data' : ''} FROM dashboard.assistant_files
    WHERE tenant_id=$1 AND user_id=$2 AND id = ANY($3::uuid[])`, [tenant, actor.id, ids]);
  return ids.map((id) => rows.find((row) => row.id === id) ?? reject(404, 'file_not_found'));
}

export async function attachFiles(db: Client, tenant: string, actor: Actor, chatId: string, ids: string[]) {
  if (!ids.length) return;
  await db.query(`UPDATE dashboard.assistant_files SET chat_id=$4 WHERE tenant_id=$1 AND user_id=$2 AND id = ANY($3::uuid[]) AND chat_id IS NULL`,
    [tenant, actor.id, ids, chatId]);
}
