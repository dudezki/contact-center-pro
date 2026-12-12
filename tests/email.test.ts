import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { sendEmail } from '../server/email.ts';

// A loopback stand-in for Resend's send endpoint that answers with a fixed status and body, like the refusal
// production got on 2026-12-07 (403 validation_error: the sender's domain is not verified in Resend).
async function fakeResend(status: number, body: object) {
  const seen: object[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    seen.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() };
}

const message = { to: 'visitor@example.com', subject: 'Your Contact Center Pro demo logins', text: 't', html: '<p>h</p>', link: 'https://x/login' };

async function withEnv(env: Record<string, string | undefined>, run: (logged: unknown[][]) => Promise<void>) {
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  for (const [key, value] of Object.entries(env)) value === undefined ? delete process.env[key] : process.env[key] = value;
  try { await run(logged); } finally {
    console.error = original;
    for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
}

const noSmtp = { SMTP_USER: undefined, SMTP_PASS: undefined, GMAIL_USER: undefined, GMAIL_APP_PASSWORD: undefined };

test('an unverified sender domain logs the Resend error name and a hint, never the recipient', async () => {
  const resend = await fakeResend(403, { statusCode: 403, name: 'validation_error', message: 'The ccpro.app domain is not verified. You can only send testing emails to your own address (visitor@example.com).' });
  try {
    await withEnv({ ...noSmtp, RESEND_API_KEY: 're_test', RESEND_BASE_URL: resend.url, EMAIL_FROM: 'Contact Center Pro <no-reply@ccpro.app>' }, async (logged) => {
      await assert.rejects(sendEmail(message), { status: 502, code: 'email_failed' });
      assert.equal(resend.seen.length, 1);
      assert.deepEqual(logged, [['email_failed', 403, 'validation_error', 'check that the domain of EMAIL_FROM (ccpro.app) is verified in Resend']]);
      assert.ok(!JSON.stringify(logged).includes('visitor@example.com'));
      assert.ok(!JSON.stringify(logged).includes('no-reply@'));
    });
  } finally { resend.close(); }
});

test('a bad key is named as such, and an odd error body is not logged', async () => {
  const resend = await fakeResend(403, { name: 'invalid_api_key', message: 'API key is invalid' });
  const odd = await fakeResend(500, { name: 'Something <visitor@example.com>' });
  try {
    await withEnv({ ...noSmtp, RESEND_API_KEY: 're_test', RESEND_BASE_URL: resend.url, EMAIL_FROM: 'no-reply@ccpro.app' }, async (logged) => {
      await assert.rejects(sendEmail(message), { code: 'email_failed' });
      process.env.RESEND_BASE_URL = odd.url;
      await assert.rejects(sendEmail(message), { code: 'email_failed' });
      assert.deepEqual(logged, [['email_failed', 403, 'invalid_api_key', 'check RESEND_API_KEY'], ['email_failed', 500]]);
    });
  } finally { resend.close(); odd.close(); }
});

test('a hosted server with no way to send says what is missing', async () => {
  await withEnv({ ...noSmtp, VERCEL: '1', RESEND_API_KEY: undefined, EMAIL_FROM: undefined }, async (logged) => {
    await assert.rejects(sendEmail(message), { status: 503, code: 'email_unavailable' });
    assert.match(String(logged[0]?.[0]), /^email_unavailable no SMTP_USER/);
  });
  await withEnv({ ...noSmtp, RESEND_API_KEY: 're_test', EMAIL_FROM: undefined }, async (logged) => {
    await assert.rejects(sendEmail(message), { status: 503, code: 'email_unavailable' });
    assert.match(String(logged[0]?.[0]), /EMAIL_FROM is not/);
  });
});

test('an accepted send logs nothing', async () => {
  const resend = await fakeResend(200, { id: 'email-1' });
  try {
    await withEnv({ ...noSmtp, RESEND_API_KEY: 're_test', RESEND_BASE_URL: resend.url, EMAIL_FROM: 'no-reply@ccpro.app' }, async (logged) => {
      await sendEmail(message);
      assert.deepEqual(logged, []);
      assert.deepEqual((resend.seen[0] as { to: string[] }).to, ['visitor@example.com']);
    });
  } finally { resend.close(); }
});
