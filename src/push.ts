// Notifications for the Team page: Web Push to every phone or computer that turned them on, and email to anyone
// who hasn't (so nobody misses a message). Push needs the page added to the home screen on an iPhone (iOS 16.4+);
// Android and computers can turn it on from the browser. The server's push keys (VAPID) are made once and kept in
// settings, so nothing has to be added to .env.
import webpush from 'web-push';
import { all, one, run, nowIso } from './db.ts';
import { getSetting, setSetting } from './viewers.ts';
import { sendMail } from './mail.ts';
import { SITE } from './html.ts';

function keys() {
  const pub = getSetting('vapid_public'), priv = getSetting('vapid_private');
  if (pub && priv) return { pub, priv };
  const k = webpush.generateVAPIDKeys();
  setSetting('vapid_public', k.publicKey); setSetting('vapid_private', k.privateKey);
  return { pub: k.publicKey, priv: k.privateKey };
}
export const pushPublicKey = () => keys().pub;

export function savePush(who: string, sub: any) {
  const endpoint = String(sub?.endpoint ?? ''), p256dh = String(sub?.keys?.p256dh ?? ''), auth = String(sub?.keys?.auth ?? '');
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth) throw new Error('Not a push subscription.');
  run(`INSERT INTO push_subs (endpoint, who, p256dh, auth, created_at) VALUES (?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET who = excluded.who, p256dh = excluded.p256dh, auth = excluded.auth, failed = 0`, endpoint, who, p256dh, auth, nowIso());
}
export const dropPush = (endpoint: string) => run('DELETE FROM push_subs WHERE endpoint = ?', String(endpoint ?? ''));
export const hasPush = (who: string) => !!one('SELECT 1 AS k FROM push_subs WHERE who = ? AND failed < 3', who);

/** Everything sent by tests and on a Mac (MAIL_MODE=log) is kept here too. */
export const pushLog: { who: string; title: string; body: string; url: string }[] = [];

export interface Note { title: string; body: string; url: string; emailText?: string; subject?: string }
export interface Person { who: string; email?: string | null; name?: string }

/** Push to each person's devices; email the ones without push (or whose push failed). */
export async function notify(people: Person[], n: Note, baseUrl: string, log: (e: unknown) => void = () => {}) {
  const seen = new Set<string>();
  const { pub, priv } = keys();
  const subject = process.env.PUSH_CONTACT ?? 'mailto:info@sport101.ae';
  let pushed = 0, emailed = 0;
  for (const p of people) {
    if (seen.has(p.who)) continue; seen.add(p.who);
    const subs = all('SELECT * FROM push_subs WHERE who = ? AND failed < 3', p.who);
    let ok = false;
    for (const s of subs) {
      pushLog.push({ who: p.who, title: n.title, body: n.body, url: n.url });
      if (process.env.NODE_ENV === 'test' || (process.env.MAIL_MODE ?? '') === 'log') { ok = true; continue; }
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title: n.title, body: n.body, url: n.url }), { vapidDetails: { subject, publicKey: pub, privateKey: priv }, TTL: 86400 });
        ok = true;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) dropPush(s.endpoint);   // the phone unsubscribed
        else { run('UPDATE push_subs SET failed = failed + 1 WHERE endpoint = ?', s.endpoint); log(e); }
      }
    }
    if (ok) { pushed++; continue; }
    if (!p.email) continue;
    const link = baseUrl + n.url;
    try {
      await sendMail({
        to: p.email, subject: n.subject ?? n.title,
        text: `${p.name ? `Hello ${p.name},\n\n` : ''}${n.emailText ?? n.body}\n\nOpen the Team page: ${link}\n\n--\n${SITE} · Team page. Turn on notifications on the Team page to get these on your phone instead of by email.\n`,
        html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:520px">
          <p style="font-weight:700;color:#0f6b45">${esc(SITE)} · Team</p>${p.name ? `<p>Hello ${esc(p.name)},</p>` : ''}
          <p>${esc(n.emailText ?? n.body).replace(/\n/g, '<br>')}</p>
          <p><a href="${link}" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Open the Team page</a></p>
          <p style="font-size:12px;color:#5d6a63">Turn on notifications on the Team page to get these on your phone instead of by email.</p></div>`,
      });
      emailed++;
    } catch (e) { log(e); }
  }
  return { pushed, emailed };
}
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
