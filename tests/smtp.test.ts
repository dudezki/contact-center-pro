import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { compose, sendSmtp } from '../server/smtp.ts';

// A loopback stand-in for Gmail's SMTP server: it records the conversation and the message, and can refuse the login.
function fakeServer(password = 'app-pass') {
  const seen = { commands: [] as string[], data: '' };
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          seen.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          socket.write('250 2.0.0 queued\r\n');
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        seen.commands.push(line);
        if (line.startsWith('EHLO')) socket.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
        else if (line.startsWith('AUTH PLAIN')) {
          const [, user, pass] = Buffer.from(line.slice(11), 'base64').toString().split('\0');
          socket.write(user === 'me@gmail.test' && pass === password ? '235 accepted\r\n' : '535 5.7.8 bad credentials\r\n');
        } else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) socket.write('250 ok\r\n');
        else if (line === 'DATA') { inData = true; socket.write('354 go ahead\r\n'); }
        else if (line === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); return; }
      }
    });
  });
  return new Promise<{ port: number; seen: typeof seen; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as net.AddressInfo).port, seen, close: () => server.close() })));
}

const config = (port: number, pass = 'app-pass') => ({ host: '127.0.0.1', port, user: 'me@gmail.test', pass, from: 'Contact Center Pro <me@gmail.test>' });

test('smtp: sends one message, from the account, to the requester', async () => {
  const fake = await fakeServer();
  try {
    await sendSmtp(config(fake.port), { to: 'visitor@example.test', subject: 'Your demo logins', text: 'Password: abc\n.hidden', html: '<p>Hi</p>' });
    assert.deepEqual(fake.seen.commands.filter((line) => !line.startsWith('AUTH')),
      ['EHLO gmail.test', 'MAIL FROM:<me@gmail.test>', 'RCPT TO:<visitor@example.test>', 'DATA', 'QUIT']);
    assert.match(fake.seen.data, /^From: Contact Center Pro <me@gmail\.test>\r\nTo: <visitor@example\.test>\r\nSubject: Your demo logins\r\n/);
    const parts = [...fake.seen.data.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)].map((match) => Buffer.from(match[1]!, 'base64').toString());
    assert.deepEqual(parts, ['Password: abc\n.hidden', '<p>Hi</p>']);
  } finally {
    fake.close();
  }
});

test('smtp: a wrong app password fails with the code only', async () => {
  const fake = await fakeServer();
  try {
    await assert.rejects(sendSmtp(config(fake.port, 'wrong'), { to: 'visitor@example.test', subject: 's', text: 't', html: 'h' }), /^Error: smtp_535$/);
    assert.ok(!fake.seen.commands.some((line) => line.startsWith('MAIL FROM')));
  } finally {
    fake.close();
  }
});

test('smtp: never a plain connection to a remote server, and no header injection', async () => {
  await assert.rejects(sendSmtp({ ...config(25), host: 'smtp.example.test' }, { to: 'a@b.test', subject: 's', text: 't', html: 'h' }), /smtp_insecure/);
  const message = compose(config(465), { to: 'a@b.test\r\nBcc: x@y.test', subject: 'Hi\r\nBcc: x@y.test', text: 't', html: 'h' });
  assert.ok(!/^Bcc:/m.test(message));
  assert.match(compose(config(465), { to: 'a@b.test', subject: 'Démo', text: 't', html: 'h' }), /Subject: =\?UTF-8\?B\?/);
});
