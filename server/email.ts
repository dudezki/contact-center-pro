// Transactional email for self-serve accounts (docs/23-self-serve-signup.md): verification and password reset
// links only, and demo logins (docs/26). Two ways to send, chosen by what is configured:
// - SMTP (server/smtp.ts) when SMTP_USER and SMTP_PASS are set, for example a Gmail account with an app password.
//   It needs no domain: Gmail sends from the account's own address to anyone.
// - Resend's HTTP API (installed from the Vercel Marketplace, which sets RESEND_API_KEY) with EMAIL_FROM on a
//   domain verified in Resend. RESEND_BASE_URL points checks at tests/mock-anthropic.ts; checks never call Resend.
//
// Without a key, a local server prints the link to its own log so sign-up can be tried end to end. It never
// returns the link to the browser: that would let anyone verify an address they do not own. A hosted server
// without a key refuses to send instead.
import { reject } from './db.ts';
import { sendSmtp } from './smtp.ts';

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

const smtp = () => {
  // GMAIL_USER and GMAIL_APP_PASSWORD are the names of the team's shared Gmail variables (also used by the
  // portfolio site), so linking them to this project is enough; SMTP_* win when both are set.
  const user = (process.env.SMTP_USER || process.env.GMAIL_USER)?.trim();
  const pass = (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD)?.replace(/\s+/g, ''); // Google shows app passwords in groups of four
  if (!user || !pass) return undefined;
  const host = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
  // Gmail sends as the signed-in account whatever From says, so the default From is that account, with a name.
  const from = process.env.SMTP_FROM?.trim() || `Contact Center Pro <${user}>`;
  return { host, port: Number(process.env.SMTP_PORT) || 465, user, pass, from };
};

// Whether a hosted server can send at all: demo requests check this before building a copy for nobody.
export const emailConfigured = () => Boolean(smtp() || (process.env.RESEND_API_KEY && process.env.EMAIL_FROM));

export async function sendEmail(email: Email) {
  const server = smtp();
  if (server) {
    await sendSmtp(server, email).catch((error: Error) => {
      // The code only (smtp_535 is a wrong user or app password): never the address or the server's text.
      console.error('email_failed', error.message);
      reject(502, 'email_failed');
    });
    return;
  }
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    if (process.env.VERCEL) {
      console.error('email_unavailable no SMTP_USER/SMTP_PASS (or GMAIL_USER/GMAIL_APP_PASSWORD) and no RESEND_API_KEY');
      return reject(503, 'email_unavailable');
    }
    console.info(`email_not_sent (no RESEND_API_KEY): ${email.subject}: ${email.link}`);
    return;
  }
  const from = process.env.EMAIL_FROM;
  if (!from) {
    console.error('email_unavailable RESEND_API_KEY is set but EMAIL_FROM is not');
    return reject(503, 'email_unavailable');
  }
  const base = (process.env.RESEND_BASE_URL ?? 'https://api.resend.com').replace(/\/$/, '');
  const response = await fetch(`${base}/emails`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
    signal: AbortSignal.timeout(10_000)
  }).catch(() => undefined);
  if (!response?.ok) {
    console.error('email_failed', ...(response ? await resendFailure(response) : ['unreachable']));
    reject(502, 'email_failed');
  }
}

// What a refused Resend send logs: the status, Resend's error name (a fixed code such as validation_error or
// invalid_api_key) and a hint for the usual cause. Never Resend's message: it can repeat the recipient.
// The common production case is 403 validation_error: EMAIL_FROM is on a domain that is not verified in Resend
// (or the account is still in testing mode), so Resend delivers only to the account owner's own address.
export async function resendFailure(response: Response): Promise<(string | number)[]> {
  const body = await response.json().catch(() => undefined) as { name?: unknown } | undefined;
  const name = typeof body?.name === 'string' && /^[a-z_]{1,40}$/.test(body.name) ? body.name : undefined;
  const hint = response.status === 403 && name === 'validation_error'
    ? `check that the domain of EMAIL_FROM (${senderDomain()}) is verified in Resend`
    : response.status === 401 || name === 'invalid_api_key' || name === 'missing_api_key' ? 'check RESEND_API_KEY' : undefined;
  return [response.status, ...(name ? [name] : []), ...(hint ? [hint] : [])];
}

// Only the domain of the sender, which is ours and public; the mailbox part is not logged.
const senderDomain = () => /@([^\s<>@]+)>?\s*$/.exec(process.env.EMAIL_FROM ?? '')?.[1]?.toLowerCase() ?? 'unset';
