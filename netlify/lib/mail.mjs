/**
 * Sends plain-text email through the shop's own Gmail account (smtp.gmail.com, port 465), so messages come from
 * afternoongolfclub@gmail.com, replies go there, and copies land in its Sent folder. No extra packages.
 *
 * Netlify environment variables:
 *   GMAIL_USER          the Gmail address (afternoongolfclub@gmail.com)
 *   GMAIL_APP_PASSWORD  a 16-letter Google app password for that account (Google Account → Security →
 *                       2-Step Verification → App passwords); spaces are fine
 */
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';

export const mailFrom = () => String(process.env.GMAIL_USER || '').trim();
export const mailConfigured = () => !!(mailFrom() && process.env.GMAIL_APP_PASSWORD);
export const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

function reader(sock) {
  let buf = '';
  let wait = null;
  const fail = (e) => { if (wait) { const w = wait; wait = null; w.reject(e); } };
  const check = () => {
    if (!wait) return;
    const lines = buf.split('\r\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3} /.test(lines[i])) {              // the last line of a reply: code, then a space
        const w = wait; wait = null;
        const text = lines.slice(0, i + 1).join(' ');
        buf = lines.slice(i + 1).join('\r\n');
        w.resolve({ code: +lines[i].slice(0, 3), text });
        return;
      }
    }
  };
  sock.setEncoding('utf8');
  sock.on('data', (d) => { buf += d; check(); });
  sock.on('error', fail);
  sock.on('close', () => fail(new Error('The mail server closed the connection')));
  return () => new Promise((resolve, reject) => { wait = { resolve, reject }; check(); });
}

/** Opens one Gmail session; send() each message, then close(). */
export async function openMail() {
  if (!mailConfigured()) throw Object.assign(new Error('Email is not set up'), { status: 501 });
  const user = mailFrom();
  const pass = String(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, '');
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';      // SMTP_HOST / SMTP_PORT: only for testing
  const sock = tls.connect({ host, port: +process.env.SMTP_PORT || 465, servername: host });
  sock.setTimeout(20000, () => sock.destroy(new Error('The mail server timed out')));
  const read = reader(sock);
  const cmd = async (line, ok) => {
    if (line != null) sock.write(line + '\r\n');
    const r = await read();
    if (!ok.includes(r.code)) throw new Error(`Gmail: ${r.text.replace(/\s+/g, ' ').slice(0, 200)}`);
    return r;
  };
  await cmd(null, [220]);
  await cmd('EHLO clubclocks', [250]);
  await cmd('AUTH LOGIN', [334]);
  await cmd(b64(user), [334]);
  try {
    await cmd(b64(pass), [235]);
  } catch (e) {
    sock.destroy();
    throw new Error('Gmail turned down the sign-in. Check GMAIL_USER and GMAIL_APP_PASSWORD in Netlify (it must be an app password, not your normal one).');
  }
  return {
    async send({ to, subject, text, fromName, replyTo }) {
      if (!EMAIL.test(to)) throw new Error(`Not an email address: ${to}`);
      const name = String(fromName || '').replace(/["\r\n]/g, '').trim();
      const msg = [
        `From: ${name ? `"${header(name)}" ` : ''}<${user}>`,
        `To: <${to}>`,
        ...(replyTo && EMAIL.test(replyTo) && replyTo !== user ? [`Reply-To: <${replyTo}>`] : []),
        `Subject: ${header(String(subject || '').replace(/[\r\n]+/g, ' '))}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${randomBytes(12).toString('hex')}@clubclocks>`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        b64(String(text || '').replace(/\r?\n/g, '\r\n')).replace(/.{76}/g, '$&\r\n'),
      ].join('\r\n');
      await cmd(`MAIL FROM:<${user}>`, [250]);
      await cmd(`RCPT TO:<${to}>`, [250, 251]);
      await cmd('DATA', [354]);
      sock.write(msg + '\r\n');
      await cmd('.', [250]);
    },
    async close() {
      try { sock.write('QUIT\r\n'); } catch {}
      sock.end();
    },
  };
}

/** A note to the shop's own inbox (the GMAIL_USER address), e.g. a new order. Does nothing if email isn't set up. */
export async function notifyShop(subject, text) {
  if (!mailConfigured()) { console.log(`email not set up; not sent: ${subject}`); return false; }
  const mail = await openMail();
  try { await mail.send({ to: mailFrom(), subject, text, fromName: 'Club Clocks orders' }); } finally { await mail.close().catch(() => {}); }
  return true;
}
