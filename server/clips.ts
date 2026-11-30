// Scorecard audio clips (docs/08-call-center-modules.md, "Quality"). A reviewer marks a stretch of the call recording
// on the waveform in the Quality drawer, the browser cuts it to a small WAV file (web/clips.ts), and the clips are
// sent with the scorecard and stored with it in the same transaction (migration 024), so a failed save leaves none.
//
// Safety: the server never decodes or plays audio. It accepts only the exact file the dashboard writes (a canonical
// 44-byte PCM WAV header, 16-bit mono, 8 to 48 kHz) whose length matches the marked stretch, and serves it back with
// nosniff and a sandboxing CSP. A clip is readable by the people who can read its scorecard: reviewers in the
// workspace, and the agent the scorecard is about.
import type { ServerResponse } from 'node:http';
import { reject, type Actor, type Client } from './db.ts';
import { tenantAction } from './policy.ts';

export const MAX_CLIPS = 3;
export const CLIP_MS = 60_000;
export const CLIP_BYTES = 3_000_000; // All clips of one scorecard together; base64 in JSON stays under Vercel's 4.5 MB.
export const EVALUATION_BODY_BYTES = 4_200_000;

export type ClipInput = { label: string; startMs: number; endMs: number; data: Buffer };
export type ClipMeta = { id: string; label: string; startMs: number; endMs: number };

// Checks a clip is the canonical WAV the dashboard writes and returns its length in milliseconds.
export function wavMs(data: Buffer) {
  const ascii = (offset: number, text: string) => data.subarray(offset, offset + 4).toString('latin1') === text;
  if (data.length < 46 || data.length % 2 !== 0) return undefined;
  if (!ascii(0, 'RIFF') || data.readUInt32LE(4) !== data.length - 8 || !ascii(8, 'WAVE') || !ascii(12, 'fmt ')) return undefined;
  const rate = data.readUInt32LE(24);
  if (data.readUInt32LE(16) !== 16 || data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 1 || data.readUInt16LE(34) !== 16) return undefined;
  if (rate < 8000 || rate > 48000 || data.readUInt32LE(28) !== rate * 2 || data.readUInt16LE(32) !== 2) return undefined;
  if (!ascii(36, 'data') || data.readUInt32LE(40) !== data.length - 44) return undefined;
  return ((data.length - 44) / 2 / rate) * 1000;
}

export function parseClips(value: unknown): ClipInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CLIPS) return reject(400, 'invalid_clips');
  let total = 0;
  return value.map((item) => {
    const clip = item as Record<string, unknown> | null;
    const label = clip?.label ?? '';
    const { startMs, endMs, data: encoded } = clip ?? {};
    if (typeof label !== 'string' || label.length > 80 || !Number.isInteger(startMs) || !Number.isInteger(endMs)) return reject(400, 'invalid_clips');
    const start = startMs as number, end = endMs as number;
    if (start < 0 || end <= start || end - start > CLIP_MS) return reject(400, 'invalid_clips');
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return reject(400, 'invalid_clips');
    const data = Buffer.from(encoded, 'base64');
    total += data.length;
    if (total > CLIP_BYTES) return reject(413, 'clips_too_large');
    const length = wavMs(data);
    // The file must be as long as the stretch it says it is (to within a quarter second).
    if (length === undefined || Math.abs(length - (end - start)) > 250) return reject(400, 'invalid_clips');
    return { label: label.trim(), startMs: start, endMs: end, data };
  });
}

// Runs in the scorecard's transaction, as the tenant role.
export async function storeClips(db: Client, tenant: string, evaluation: string, clips: ClipInput[]) {
  for (const [index, clip] of clips.entries()) {
    await db.query(`INSERT INTO dashboard.evaluation_clips (tenant_id, evaluation_id, position, label, start_ms, end_ms, media_type, byte_size, data)
      VALUES ($1, $2, $3, $4, $5, $6, 'audio/wav', $7, $8)`,
      [tenant, evaluation, index + 1, clip.label, clip.startMs, clip.endMs, clip.data.length, clip.data]);
  }
}

// Clip details (never the audio) for scorecards the caller can already read. Runs as the tenant role.
export async function clipsFor(db: Client, tenant: string, evaluations: string[]) {
  const byEvaluation = new Map<string, ClipMeta[]>();
  if (!evaluations.length) return byEvaluation;
  const { rows } = await db.query(`SELECT id, evaluation_id, label, start_ms AS "startMs", end_ms AS "endMs"
    FROM dashboard.evaluation_clips WHERE tenant_id = $1 AND evaluation_id = ANY($2::uuid[]) ORDER BY evaluation_id, position`, [tenant, evaluations]);
  for (const { evaluation_id: evaluation, ...clip } of rows) {
    byEvaluation.set(evaluation, [...byEvaluation.get(evaluation) ?? [], clip as ClipMeta]);
  }
  return byEvaluation;
}

export async function serveClip(db: Client, res: ServerResponse, tenant: string, actor: Actor, id: string) {
  const workspace = await tenantAction(db, tenant, actor.id, 'quality');
  const { rows: [clip] } = await db.query(`SELECT k.data, k.position, e.agent_id
    FROM dashboard.evaluation_clips k
    JOIN dashboard.evaluations e ON (e.tenant_id, e.id) = (k.tenant_id, k.evaluation_id)
    WHERE k.tenant_id = $1 AND k.id = $2`, [tenant, id]);
  // An agent reads only clips on their own scorecards, as on the Quality page.
  if (!clip || (workspace.role === 'agent' && clip.agent_id !== actor.id)) reject(404, 'clip_not_found');
  res.writeHead(200, {
    'Content-Type': 'audio/wav',
    'Content-Length': clip.data.length,
    'Content-Disposition': `inline; filename="scorecard-clip-${clip.position}.wav"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'private, max-age=3600',
  });
  res.end(clip.data);
  return null;
}
