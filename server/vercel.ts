// Vercel function entry. The build bundles this file into .vercel/output/functions/api.func/index.mjs.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handle } from './app.ts';

export default function vercel(req: IncomingMessage, res: ServerResponse) {
  // The /api/* rewrite passes the original path as __path in case the platform hands the function its
  // rewritten URL. Restore it so the shared router sees the same path as it does locally.
  const url = new URL(req.url ?? '/', 'http://function.invalid');
  const original = url.searchParams.get('__path');
  if (original !== null) {
    url.searchParams.delete('__path');
    if (!url.pathname.startsWith('/api/')) req.url = `/api/${original}${url.search}`;
    else req.url = `${url.pathname}${url.search}`;
  }
  return handle(req, res);
}
