// Sends email. Three modes, set with MAIL_MODE in .env:
//   smtp — any email service over SMTP (e.g. Zoho ZeptoMail): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS
//   ses  — Amazon SES with the server's own AWS role (no password stored)
//   log  — tests and the Mac: nothing is sent, the email is printed
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import nodemailer, { type Transporter } from 'nodemailer';

export const MAIL_MODE = process.env.MAIL_MODE ?? (process.env.NODE_ENV === 'production' ? 'ses' : 'log');
const FROM = process.env.MAIL_FROM ?? 'UAE Match Centre <matchcentre@sport101.ae>';
// Replies go to a real inbox. Falls back to the contact email set in Admin → Settings.
const replyTo = () => process.env.MAIL_REPLY_TO ?? replyFallback?.();
let replyFallback: (() => string | undefined) | undefined;
export const setReplyFallback = (fn: () => string | undefined) => { replyFallback = fn; };
let client: SESv2Client | undefined;
let smtp: Transporter | undefined;

export interface Mail { to: string; subject: string; text: string; html: string; fromName?: string; replyTo?: string }
// The same sending address, under another name (e.g. "sport101" for the company site's emails).
const fromFor = (m: Mail) => m.fromName ? `${m.fromName} <${FROM.match(/<([^>]+)>/)?.[1] ?? FROM}>` : FROM;
/** The most recent emails, for tests and for checking on the Mac. */
export const outbox: Mail[] = [];

export async function sendMail(m: Mail) {
  if (MAIL_MODE === 'smtp') {
    const port = Number(process.env.SMTP_PORT ?? 587);
    smtp ??= nodemailer.createTransport({
      host: process.env.SMTP_HOST, port, secure: port === 465, requireTLS: port !== 465 && process.env.SMTP_REQUIRE_TLS !== 'false',  // TLS off only for a local test server
      auth: { user: process.env.SMTP_USER ?? '', pass: process.env.SMTP_PASS ?? '' },
    });
    const rt = m.replyTo ?? replyTo();
    await smtp.sendMail({ from: fromFor(m), to: m.to, subject: m.subject, text: m.text, html: m.html, ...(rt ? { replyTo: rt } : {}) });
    return;
  }
  if (MAIL_MODE !== 'ses') {
    outbox.push(m); if (outbox.length > 50) outbox.shift();
    if (process.env.NODE_ENV !== 'test' && !process.env.LOG_LEVEL) console.log(`\n[email to ${m.to}] ${m.subject}\n${m.text}\n`);
    return;
  }
  client ??= new SESv2Client({ region: process.env.AWS_REGION ?? 'us-east-1' });
  const rt = m.replyTo ?? replyTo();
  await client.send(new SendEmailCommand({
    FromEmailAddress: fromFor(m), ...(rt ? { ReplyToAddresses: [rt] } : {}),
    Destination: { ToAddresses: [m.to] },
    Content: { Simple: { Subject: { Data: m.subject, Charset: 'UTF-8' },
      Body: { Text: { Data: m.text, Charset: 'UTF-8' }, Html: { Data: m.html, Charset: 'UTF-8' } } } },
  }));
}
