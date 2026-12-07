// Transactional email for self-serve accounts (docs/23-self-serve-signup.md): verification and password reset
// links only. Sent through Resend's HTTP API (installed from the Vercel Marketplace, which sets RESEND_API_KEY).
// RESEND_BASE_URL points checks at tests/mock-anthropic.ts; checks never call Resend.
//
// Without a key, a local server prints the link to its own log so sign-up can be tried end to end. It never
// returns the link to the browser: that would let anyone verify an address they do not own. A hosted server
// without a key refuses to send instead.
import { reject } from './db.ts';

export type Email = { to: string; subject: string; text: string; html: string; link: string };

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

// One plain layout: a short paragraph, one button, the link spelled out for clients that hide buttons.
// rows: optional label and value pairs shown as a small table under the paragraph (demo logins).
export function layout(heading: string, body: string, action: string, link: string, rows: [string, string][] = []) {
  const list = rows.map(([label, value]) => `${label}: ${value}`).join('\n');
  const text = `${heading}\n\n${body}\n\n${list ? list + '\n\n' : ''}${action}: ${link}\n\nIf you did not ask for this, you can ignore this email.`;
  const table = rows.length ? `<table style="border-collapse:collapse;width:100%;margin:0 0 20px;font-size:14px">${rows.map(([label, value]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#5b6168;white-space:nowrap">${escape(label)}</td><td style="padding:6px 0;font-family:ui-monospace,monospace;word-break:break-all">${escape(value)}</td></tr>`).join('')}</table>` : '';
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f6f7;font-family:system-ui,sans-serif;color:#121417">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<h1 style="font-size:20px;margin:0 0 12px">${escape(heading)}</h1>
<p style="font-size:15px;line-height:1.5;margin:0 0 20px">${escape(body)}</p>
${table}
<p style="margin:0 0 20px"><a href="${escape(link)}" style="display:inline-block;background:#121417;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${escape(action)}</a></p>
<p style="font-size:13px;color:#5b6168;word-break:break-all;margin:0 0 16px">${escape(link)}</p>
<p style="font-size:13px;color:#5b6168;margin:0">If you did not ask for this, you can ignore this email.</p>
</div></body></html>`;
  return { text, html };
}

export async function sendEmail(email: Email) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    if (process.env.VERCEL) return reject(503, 'email_unavailable');
    console.info(`email_not_sent (no RESEND_API_KEY): ${email.subject}: ${email.link}`);
    return;
  }
  const from = process.env.EMAIL_FROM;
  if (!from) return reject(503, 'email_unavailable');
  const base = (process.env.RESEND_BASE_URL ?? 'https://api.resend.com').replace(/\/$/, '');
  const response = await fetch(`${base}/emails`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
    signal: AbortSignal.timeout(10_000)
  }).catch(() => undefined);
  if (!response?.ok) {
    // The status only: Resend's error body can repeat the recipient.
    console.error('email_failed', response?.status ?? 'unreachable');
    reject(502, 'email_failed');
  }
}
