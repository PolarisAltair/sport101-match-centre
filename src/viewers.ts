// Email sign-in for people viewing the Match Centre.
// They enter their email, say who they are, accept the terms and choose whether
// they want news. We email a one-time link; opening it signs them in for 180 days.
import { randomBytes, createHash } from 'node:crypto';
import { all, one, run, tx, nowIso } from './db.ts';
import { html, raw, page, fmtDateTime, SITE, type Raw } from './html.ts';
import { sendMail, MAIL_MODE, setReplyFallback } from './mail.ts';
import { TERMS_VERSION, contactEmail } from './legal.ts';
setReplyFallback(() => contactEmail());

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const LINK_MINUTES = 30;
const SESSION_DAYS = 180;

export const ROLES: [string, string][] = [
  ['parent', 'Parent or family member'], ['player', 'Player'], ['coach', 'Coach or team manager'],
  ['official', 'School or club official'], ['referee', 'Referee or match official'], ['supporter', 'Supporter'],
  ['media', 'Media'], ['other', 'Other'],
];
const roleName = (r: string | null) => ROLES.find(([k]) => k === r)?.[1] ?? '';

// ---------- Settings ----------
export const getSetting = (k: string) => one('SELECT value FROM settings WHERE key = ?', k)?.value as string | undefined;
export const setSetting = (k: string, v: string) => run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);
/** Is the Match Centre behind email sign-in? Switched in Admin → Settings. */
export const gateOn = () => getSetting('viewer_gate') === 'on';

// ---------- Sign-in links ----------
/** Only same-site paths are allowed as a destination after signing in. */
export const safeNext = (n: unknown) => { const s = String(n ?? '/'); return /^\/(?!\/)[\w\-./?=&%]*$/.test(s) && !s.startsWith('/signin') ? s : '/'; };
const validEmail = (e: string) => /^[^\s@<>]{1,64}@[^\s@<>]+\.[a-z]{2,}$/i.test(e) && e.length <= 200;

export async function requestLink(b: any, baseUrl: string) {
  const email = String(b?.email ?? '').trim().toLowerCase();
  if (!validEmail(email)) throw new Error('Please enter a valid email address.');
  if (!b?.terms) throw new Error('Please accept the terms of use to continue.');
  const role = ROLES.some(([k]) => k === b?.role) ? b.role : null;
  if (!role) throw new Error('Please choose who you are.');
  if (one('SELECT blocked FROM viewers WHERE email = ?', email)?.blocked) return;   // say nothing: same page as success
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  run('DELETE FROM login_links WHERE expires_at < ?', new Date(now - 86400_000).toISOString());
  run('INSERT INTO login_links (token_hash, email, role, marketing_opt_in, terms_version, next, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)',
    sha(token), email, role, b?.news ? 1 : 0, TERMS_VERSION, safeNext(b?.next), new Date(now).toISOString(), new Date(now + LINK_MINUTES * 60_000).toISOString());
  const link = `${baseUrl}/signin/link?t=${token}`;
  await sendMail({
    to: email,
    subject: `Your sign-in link for the ${SITE}`,
    text: `Hello,\n\nSomeone (hopefully you) asked to sign in to the ${SITE} at app.sport101.ae with this email address. Use this link to sign in:\n\n${link}\n\nThe link works once, for the next ${LINK_MINUTES} minutes. After that you stay signed in on this device, so you won't need another link for a while.\n\nIf you didn't ask to sign in, you can ignore this email: nothing happens unless the link is used.\n\n--\n${SITE}: fixtures, live scores, tables and match reports for rugby, netball and other school and club sport in the UAE.\nSent by Polaris Altair because a sign-in was requested at https://app.sport101.ae.${contactEmail() ? `\nQuestions: ${contactEmail()}` : ''}\n`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:480px">
      <p style="font-weight:700;color:#0f6b45">${SITE}</p>
      <p>Hello,</p>
      <p>Someone (hopefully you) asked to sign in to the ${SITE} at app.sport101.ae with this email address. Tap the button to sign in. It works once, for the next ${LINK_MINUTES} minutes, and then you stay signed in on this device.</p>
      <p><a href="${link}" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Sign in to the Match Centre</a></p>
      <p style="font-size:13px;color:#5d6a63">Or copy this link into your browser:<br>${link}</p>
      <p style="font-size:13px;color:#5d6a63">If you didn't ask to sign in, you can ignore this email: nothing happens unless the link is used.</p>
      <hr style="border:0;border-top:1px solid #dfe5e0;margin:20px 0">
      <p style="font-size:12px;color:#5d6a63">${SITE}: fixtures, live scores, tables and match reports for rugby, netball and other school and club sport in the UAE.<br>
      Sent by Polaris Altair because a sign-in was requested at <a href="https://app.sport101.ae" style="color:#0f6b45">app.sport101.ae</a>.${contactEmail() ? `<br>Questions: <a href="mailto:${contactEmail()}" style="color:#0f6b45">${contactEmail()}</a>` : ''}</p></div>`,
  });
}

/** Uses a link once: records the person (and their acceptance of the terms) and starts a session. */
export function useLink(token: string): { session: string; next: string } {
  const l = one('SELECT * FROM login_links WHERE token_hash = ?', sha(String(token ?? '')));
  if (!l || l.used_at || l.expires_at < nowIso()) throw new Error('This sign-in link has expired or has already been used. Please ask for a new one.');
  const now = nowIso();
  const session = randomBytes(32).toString('base64url');
  tx(() => {
    run('UPDATE login_links SET used_at = ? WHERE token_hash = ?', now, sha(token));
    run(`INSERT INTO viewers (email, role, marketing_opt_in, terms_version, terms_accepted_at, created_at, last_seen_at, visits, signins)
      VALUES (?,?,?,?,?,?,?,1,1) ON CONFLICT(email) DO UPDATE SET role = excluded.role, marketing_opt_in = excluded.marketing_opt_in,
      terms_version = excluded.terms_version, terms_accepted_at = excluded.terms_accepted_at, last_seen_at = excluded.last_seen_at,
      visits = visits + 1, signins = signins + 1`, l.email, l.role, l.marketing_opt_in, l.terms_version, now, now, now);
    const v = one('SELECT id, blocked FROM viewers WHERE email = ?', l.email);
    if (v.blocked) throw new Error('Access for this email address has been suspended.');
    run('INSERT INTO viewer_sessions (token_hash, viewer_id, created_at, expires_at) VALUES (?,?,?,?)',
      sha(session), v.id, now, new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString());
  });
  return { session, next: l.next ?? '/' };
}

/** The signed-in viewer, if any. Counts a new visit after 30 minutes away. Asks again if the terms changed. */
export function viewerFor(token: string | undefined) {
  if (!token) return undefined;
  const v = one(`SELECT v.* FROM viewer_sessions s JOIN viewers v ON v.id = s.viewer_id WHERE s.token_hash = ? AND s.expires_at > ?`, sha(token), nowIso());
  if (!v || v.blocked || v.terms_version !== TERMS_VERSION) return undefined;
  if (!v.last_seen_at || Date.now() - Date.parse(v.last_seen_at) > 30 * 60_000) run('UPDATE viewers SET last_seen_at = ?, visits = visits + 1 WHERE id = ?', nowIso(), v.id);
  else if (Date.now() - Date.parse(v.last_seen_at) > 60_000) run('UPDATE viewers SET last_seen_at = ? WHERE id = ?', nowIso(), v.id);
  return v as { id: number; email: string };
}
export const endViewerSession = (token: string) => run('DELETE FROM viewer_sessions WHERE token_hash = ?', sha(token));

// ---------- Pages ----------
export function signinPage(opts: { next?: string; error?: string; email?: string; role?: string } = {}) {
  return page('Sign in', html`<div class="signin">
    <h1>Welcome to the ${SITE}</h1>
    <p>Fixtures, live scores, tables and match reports. Enter your email and we'll send you a link to sign in. No password needed.</p>
    <form class="card form" method="post" action="/signin">
      ${opts.error ? html`<p class="errbox">${opts.error}</p>` : ''}
      <input type="hidden" name="next" value="${safeNext(opts.next)}">
      <label>Email address<input type="email" name="email" autocomplete="email" required autofocus value="${opts.email ?? ''}"></label>
      <label>I am a…<select name="role" required><option value="">Choose…</option>${ROLES.map(([k, l]) => html`<option value="${k}"${raw(opts.role === k ? ' selected' : '')}>${l}</option>`)}</select></label>
      <label class="check"><input type="checkbox" name="terms" value="yes" required> <span>I accept the <a href="/terms" target="_blank">terms of use</a> and have read the <a href="/privacy" target="_blank">privacy notice</a>.</span></label>
      <label class="check"><input type="checkbox" name="news" value="yes"> <span>Send me occasional news about sport101 (optional; you can stop at any time).</span></label>
      <button>Email me a sign-in link</button>
    </form></div>`);
}

export const checkEmailPage = (email: string) => page('Check your email', html`<div class="signin">
  <h1>Check your email</h1>
  <p>If <b>${email}</b> can use the Match Centre, a sign-in link is on its way. It works once, for ${LINK_MINUTES} minutes.</p>
  <p class="note">Nothing after a few minutes? Check your junk folder, or <a href="/signin">try again</a>.</p></div>`);

/** Email apps sometimes open links to scan them, which would use up a one-time link. So the link shows a button first. */
export const confirmLinkPage = (token: string) => page('Sign in', html`<div class="signin">
  <h1>Sign in to the Match Centre</h1>
  <form method="post" action="/signin/link"><input type="hidden" name="t" value="${token}"><button class="big">Continue</button></form></div>`);

export const linkProblemPage = (msg: string) => page('Sign in', html`<div class="signin">
  <h1>That link didn't work</h1><p>${msg}</p><p><a class="btn" href="/signin">Get a new sign-in link</a></p></div>`);

// ---------- Admin: contacts and settings ----------
type AdminPage = (t: string, a: string, b: Raw, m?: string) => string;

export function adminContactsPage(adminPage: AdminPage, q: { show?: string; msg?: string } = {}) {
  const show = q.show === 'leads' ? 'leads' : 'viewers';
  const viewers = all('SELECT * FROM viewers ORDER BY COALESCE(last_seen_at, created_at) DESC');
  const leads = all('SELECT * FROM leads ORDER BY created_at DESC');
  const optIn = viewers.filter(v => v.marketing_opt_in).length + leads.filter(l => l.marketing_opt_in).length;
  const byRole = ROLES.map(([k, l]) => [l, viewers.filter(v => v.role === k).length] as const).filter(([, n]) => n);
  const tabs = html`<nav class="subnav small"><a href="/admin/contacts"${raw(show === 'viewers' ? ' aria-current="page"' : '')}>Match Centre sign-ups (${viewers.length})</a>
    <a href="/admin/contacts?show=leads"${raw(show === 'leads' ? ' aria-current="page"' : '')}>Marketing site enquiries (${leads.length})</a></nav>`;
  const body = show === 'viewers' ? html`
    ${byRole.length ? html`<p class="note">${byRole.map(([l, n]) => `${l}: ${n}`).join(' · ')}</p>` : ''}
    ${viewers.length ? html`<table class="tbl stack"><thead><tr><th class="l">Email</th><th class="l">Who</th><th>News</th><th class="l">Joined</th><th class="l">Last visit</th><th>Visits</th><th></th></tr></thead><tbody>
      ${viewers.map(v => html`<tr${raw(v.blocked ? ' class="blocked"' : '')}>
        <td class="l" data-label="Email"><span>${v.email}${v.blocked ? html` <span class="badge overdue">Blocked</span>` : ''}</span></td>
        <td class="l" data-label="Who"><span>${roleName(v.role)}</span></td>
        <td data-label="News"><span>${v.marketing_opt_in ? '✓' : ''}</span></td>
        <td class="l" data-label="Joined"><span>${fmtDateTime(v.created_at)}</span></td>
        <td class="l" data-label="Last visit"><span>${v.last_seen_at ? fmtDateTime(v.last_seen_at) : ''}</span></td>
        <td data-label="Visits"><span>${v.visits}</span></td>
        <td class="r" data-label=""><span><form method="post" action="/admin/contacts/${v.id}/${v.blocked ? 'unblock' : 'block'}" class="inline"${raw(v.blocked ? '' : ` onsubmit="return confirm('Block this email address from the Match Centre?')"`)}>
          <button class="link">${v.blocked ? 'Unblock' : 'Block'}</button></form></span></td></tr>`)}
    </tbody></table>` : html`<p class="empty">Nobody has signed in yet.</p>`}`
  : html`${leads.length ? html`<table class="tbl stack"><thead><tr><th class="l">Name</th><th class="l">Email</th><th class="l">Organisation</th><th class="l">Role</th><th class="l">Country</th><th class="l">Message</th><th>News</th><th class="l">Received</th></tr></thead><tbody>
      ${leads.map(l => html`<tr><td class="l" data-label="Name"><span>${l.name ?? ''}</span></td><td class="l" data-label="Email"><span><a href="mailto:${l.email}">${l.email}</a></span></td>
        <td class="l" data-label="Organisation"><span>${l.organisation ?? ''}</span></td><td class="l" data-label="Role"><span>${l.role ?? ''}</span></td>
        <td class="l" data-label="Country"><span>${l.country ?? ''}</span></td><td class="l" data-label="Message"><span>${l.message ?? ''}</span></td>
        <td data-label="News"><span>${l.marketing_opt_in ? '✓' : ''}</span></td><td class="l" data-label="Received"><span>${fmtDateTime(l.created_at)}</span></td></tr>`)}
    </tbody></table>` : html`<p class="empty">No enquiries yet.</p>`}`;
  return adminPage('Contacts', '/admin/contacts', html`<div class="head"><h1>Contacts</h1>
      <span class="actions"><a class="btn small" href="/admin/contacts.csv">Download all (CSV)</a> <a class="btn small" href="/admin/contacts.csv?news=1">Only those who want news (${optIn})</a></span></div>
    ${tabs}${body}
    <p class="note">Only email people about news if they ticked the box. Everyone else signed up to use the Match Centre, not to receive marketing.</p>`, q.msg);
}

const csvCell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
export function contactsCsv(newsOnly: boolean) {
  const rows: unknown[][] = [['source', 'email', 'name', 'who', 'organisation', 'country', 'wants_news', 'joined', 'last_visit', 'visits']];
  for (const v of all('SELECT * FROM viewers WHERE blocked = 0 ORDER BY created_at')) if (!newsOnly || v.marketing_opt_in)
    rows.push(['match centre', v.email, '', roleName(v.role), '', '', v.marketing_opt_in ? 'yes' : 'no', v.created_at, v.last_seen_at, v.visits]);
  for (const l of all('SELECT * FROM leads ORDER BY created_at')) if (!newsOnly || l.marketing_opt_in)
    rows.push([l.source ?? 'website', l.email, l.name, l.role, l.organisation, l.country, l.marketing_opt_in ? 'yes' : 'no', l.created_at, '', '']);
  return '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function setBlocked(id: number, blocked: boolean) {
  run('UPDATE viewers SET blocked = ? WHERE id = ?', blocked ? 1 : 0, id);
  if (blocked) run('DELETE FROM viewer_sessions WHERE viewer_id = ?', id);
}

export function adminSettingsPage(adminPage: AdminPage, msg = '', extra: Raw = html``) {
  const on = gateOn();
  const contact = contactEmail() ?? '';
  return adminPage('Settings', '/admin/settings', html`<h1>Settings</h1>
    <div class="grid2"><section>
      <form class="card form" method="post" action="/admin/settings/access"><h2>Who can open the Match Centre</h2>
        <label class="check"><input type="radio" name="gate" value="off"${raw(on ? '' : ' checked')}> <span><b>Open to everyone.</b> No sign-in needed.</span></label>
        <label class="check"><input type="radio" name="gate" value="on"${raw(on ? ' checked' : '')}> <span><b>Email sign-in required.</b> Visitors enter their email, say who they are and accept the terms; we email them a sign-in link. They appear under Contacts.</span></label>
        <p class="note">The referee app, watches, referee reports and this admin always have their own sign-in.${MAIL_MODE === 'log' ? ' Email sending is not set up on this computer, so sign-in links are only written to the server log.' : ''}</p>
        ${!contact ? html`<p class="errbox">Add a contact email below before switching sign-in on: the terms and privacy notice show it.</p>` : ''}
        <button>Save</button></form>
      <form class="card form" method="post" action="/admin/settings/test-email"><h2>Test email</h2>
        <p class="note">Sends a sign-in link to this address, to check email is working.</p>
        <label>Email<input type="email" name="email" required value="${contact}"></label><button class="secondary">Send test</button></form>
    </section><aside>
      <form class="card form" method="post" action="/admin/settings/contact"><h2>Contact email</h2>
        <p class="note">Shown in the terms of use and privacy notice, for questions and data requests.</p>
        <label>Email<input type="email" name="email" required value="${contact}" placeholder="e.g. info@sport101.ae"></label><button>Save</button></form>
      <section class="card form"><h2>Terms</h2><p>Current version: <b>${TERMS_VERSION}</b>. <a href="/terms" target="_blank">Terms of use</a> · <a href="/privacy" target="_blank">Privacy notice</a></p>
        <p class="note">These are drafts: have them reviewed before relying on them. When the wording changes, everyone is asked to accept the new version.</p></section>
      ${extra}
    </aside></div>`, msg);
}

/** Enquiry from the marketing site. Returns false for obvious spam (the hidden field was filled in). */
export interface Lead { name: string | null; email: string; organisation: string | null; role: string | null; country: string | null; message: string | null }
/** Saves an enquiry from the company site. Returns the lead, or undefined for a bot (the honeypot was filled in). */
export function saveLead(b: any): Lead | undefined {
  if (b?.website) return undefined;   // honeypot: people never see this field
  const email = String(b?.email ?? '').trim().toLowerCase();
  if (!validEmail(email)) throw new Error('Please enter a valid email address.');
  const t = (k: string, n = 200) => String(b?.[k] ?? '').trim().slice(0, n) || null;
  const lead: Lead = { name: t('name'), email, organisation: t('organisation'), role: t('role'), country: t('country'),
    message: [t('sports') && `Sports: ${t('sports')}`, t('message', 2000)].filter(Boolean).join('\n') || null };
  run('INSERT INTO leads (name, email, organisation, role, country, message, marketing_opt_in, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    lead.name, email, lead.organisation, lead.role, lead.country, lead.message, b?.news ? 1 : 0, t('source', 60) ?? 'website', nowIso());
  return lead;
}

const e = (s: string | null | undefined) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** Thanks the person who sent an enquiry. Says only what they told us, with no links they typed, so it can't be used to send spam to someone else. */
export async function confirmLead(l: Lead) {
  const first = (l.name ?? '').split(/\s+/)[0]?.slice(0, 40);
  const reply = contactEmail();
  await sendMail({ to: l.email, fromName: 'sport101', subject: 'Thanks for getting in touch with sport101',
    text: `Hello${first ? ` ${first}` : ''},\n\nThanks for your message about sport101. We've received it and will reply by email, usually within two working days.\n\nIn the meantime, you can see sport101 running live at https://app.sport101.ae (rugby), https://netball.sport101.ae, https://basketball.sport101.ae, https://football.sport101.ae and https://cricket.sport101.ae.\n\n--\nsport101 · https://sport101.net\nA Polaris Altair product. You're receiving this because this address was entered on the enquiry form at sport101.net. If it wasn't you, ignore this email: we won't contact you again unless you ask.${reply ? `\nQuestions: ${reply}` : ''}\n`,
    html: `<div style="font:16px/1.55 system-ui,sans-serif;color:#102219;max-width:560px">
      <p style="font:800 28px/1 system-ui,sans-serif;color:#0f4d33;margin:0 0 18px">sport101</p>
      <p>Hello${first ? ` ${e(first)}` : ''},</p>
      <p>Thanks for your message about sport101. We've received it and will reply by email, usually within two working days.</p>
      <p>In the meantime, you can see sport101 running live: <a href="https://app.sport101.ae" style="color:#0f6b45">rugby</a>, <a href="https://netball.sport101.ae" style="color:#0f6b45">netball</a>, <a href="https://basketball.sport101.ae" style="color:#0f6b45">basketball</a>, <a href="https://football.sport101.ae" style="color:#0f6b45">football</a> and <a href="https://cricket.sport101.ae" style="color:#0f6b45">cricket</a>.</p>
      <p style="color:#4e5f56;font-size:13px;border-top:1px solid #ddd;padding-top:12px;margin-top:24px">sport101 · <a href="https://sport101.net" style="color:#0f6b45">sport101.net</a> · a Polaris Altair product.<br>You're receiving this because this address was entered on the enquiry form at sport101.net. If it wasn't you, ignore this email: we won't contact you again unless you ask.</p></div>`,
  });
}
/** Tells sport101 about a new enquiry (LEADS_TO in .env, else the contact email in Admin → Settings). Replying goes to the enquirer. */
export async function notifyLead(l: Lead, base: string) {
  const to = process.env.LEADS_TO ?? contactEmail(); if (!to) return;
  const rows: [string, string | null][] = [['Name', l.name], ['Email', l.email], ['Organisation', l.organisation], ['Role', l.role], ['Country', l.country], ['Message', l.message]];
  await sendMail({ to, replyTo: l.email, fromName: 'sport101 enquiries', subject: `New enquiry: ${l.name ?? l.email}${l.organisation ? `, ${l.organisation}` : ''}`,
    text: rows.filter(r => r[1]).map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\nAll enquiries: ${base}/admin/contacts?show=leads\nReply to this email to answer them.\n`,
    html: `<table style="font:15px/1.5 system-ui,sans-serif;color:#102219;border-collapse:collapse">${rows.filter(r => r[1]).map(([k, v]) => `<tr><th style="text-align:left;padding:4px 14px 4px 0;vertical-align:top">${k}</th><td style="padding:4px 0;white-space:pre-wrap">${e(v)}</td></tr>`).join('')}</table>
      <p style="font:15px system-ui,sans-serif"><a href="${base}/admin/contacts?show=leads">All enquiries</a> · reply to this email to answer them.</p>`,
  });
}
