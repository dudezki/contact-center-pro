// A minimal SMTP sender for one message at a time, built on node:tls so no mail package is needed. It exists for
// sites without a domain of their own: Gmail (smtp.gmail.com:465 with an app password) sends to any address
// from the account's own address, which Resend cannot do without a verified domain (docs/26-demo-requests.md).
//
// Port 465 is implicit TLS, the only mode used against a real server. A plain connection is allowed only to a
// loopback host, so the unit test (tests/smtp.test.ts) can run a stand-in server without certificates.
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

export type SmtpConfig = { host: string; port: number; user: string; pass: string; from: string };
export type SmtpMessage = { to: string; subject: string; text: string; html: string };

const loopback = (host: string) => host === '127.0.0.1' || host === '::1' || host === 'localhost';
// Header values never carry a line break, so nothing a requester types can add a header (or a recipient).
const header = (value: string) => value.replace(/[\r\n]+/g, ' ');
// Non-ASCII subjects and names go as RFC 2047 encoded words.
const word = (value: string) => /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value).toString('base64')}?=`;
const base64 = (value: string) => Buffer.from(value).toString('base64').replace(/.{76}/g, '$&\r\n');
const address = (value: string) => /<([^<>\s]+)>\s*$/.exec(value)?.[1] ?? value.trim();

export function compose(config: SmtpConfig, message: SmtpMessage, now = new Date()) {
  const boundary = `b_${randomBytes(12).toString('hex')}`;
  const sender = header(config.from);
  const named = /^(.*?)\s*<([^<>]+)>$/.exec(sender);
  const from = named ? `${word(named[1]!.replace(/^"|"$/g, ''))} <${named[2]}>` : sender;
  const domain = address(sender).split('@')[1] ?? 'localhost';
  return [
    `From: ${from}`,
    `To: <${header(message.to)}>`,
    `Subject: ${word(header(message.subject))}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64(message.text),
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64(message.html),
    `--${boundary}--`, ''
  ].join('\r\n');
}

export async function sendSmtp(config: SmtpConfig, message: SmtpMessage, timeout = 15_000) {
  const secure = config.port === 465;
  if (!secure && !loopback(config.host)) throw new Error('smtp_insecure');
  const socket: net.Socket = secure
    ? tls.connect({ host: config.host, port: config.port, servername: config.host })
    : net.connect({ host: config.host, port: config.port });
  socket.setTimeout(timeout, () => socket.destroy(new Error('smtp_timeout')));

  // Replies arrive as lines; a reply ends on a line whose code is followed by a space ("250 OK", not "250-...").
  let buffer = '';
  const waiting: ((reply: { code: number; text: string } | Error) => void)[] = [];
  const lines: string[] = [];
  let failure: Error | undefined;
  const flush = () => {
    while (waiting.length) {
      const end = lines.findIndex((line) => /^\d{3}(?: |$)/.test(line));
      if (end < 0) return;
      const reply = lines.splice(0, end + 1);
      waiting.shift()!({ code: Number(reply.at(-1)!.slice(0, 3)), text: reply.join('\n') });
    }
  };
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const parts = buffer.split('\r\n');
    buffer = parts.pop()!;
    lines.push(...parts);
    flush();
  });
  const fail = (error: Error) => { failure = error; while (waiting.length) waiting.shift()!(error); };
  socket.on('error', fail);
  socket.on('close', () => fail(new Error('smtp_closed')));
  const reply = () => new Promise<{ code: number; text: string }>((resolve, reject) => {
    if (failure) return reject(failure);
    waiting.push((value) => value instanceof Error ? reject(value) : resolve(value));
    flush();
  });
  const step = async (command: string | undefined, expect: number) => {
    if (command !== undefined) socket.write(command + '\r\n');
    const answer = await reply();
    // The code only: a server's reply text can repeat the recipient or the account.
    if (answer.code !== expect) throw new Error(`smtp_${answer.code}`);
  };

  try {
    await step(undefined, 220);
    await step(`EHLO ${address(config.from).split('@')[1] ?? 'localhost'}`, 250);
    await step(`AUTH PLAIN ${Buffer.from(`\0${config.user}\0${config.pass}`).toString('base64')}`, 235);
    await step(`MAIL FROM:<${address(config.from)}>`, 250);
    await step(`RCPT TO:<${header(message.to)}>`, 250);
    await step('DATA', 354);
    // Dot-stuffing: a line that starts with "." gets a second one, so it cannot end the message early.
    await step(compose(config, message).replace(/\r\n\./g, '\r\n..') + '\r\n.', 250);
    // The message is accepted at this point; a server that hangs up instead of answering QUIT changes nothing.
    await step('QUIT', 221).catch(() => {});
  } finally {
    socket.end();
  }
}
