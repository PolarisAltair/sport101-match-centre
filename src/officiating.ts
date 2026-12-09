// Officiating, beyond the appointment itself:
//   • League matches: every appointed official accepts or declines the match. A decline takes them off it and tells
//     the referee managers ("New appointments needed").
//   • Tournaments: the referee manager invites officials to the whole tournament; they accept or decline once.
//     A referee manager can name tournament referee managers, who appoint the knockout officials during the
//     tournament. Those appointments go straight onto the official's list: nothing to accept.
//   • Weekly ranking: the referee manager reviews the referees' ranking every week (move up or down, notes).
//   • Coach ratings: after each match the team coaches rate the referee (1–5 stars, what was good, what could be
//     better) within 48 hours. It is a to-do on their Team page; the referee and the referee managers see it.
import { all, one, run, tx, nowIso } from './db.ts';
import { html, raw, fmtDate, fmtTime, fmtDateTime, SITE, type Raw } from './html.ts';
import { sendMail } from './mail.ts';
import { listFixtures, getFixture, type FixtureRow } from './derive.ts';
import { ensureUser, emailPasswordLink, tourKeyOf, sportOfComp, refSports, officialSportSql, compSportSql, sportsOfOfficial, inSports, type Who } from './staff.ts';
import { sportKey, sportLabel } from './sport.ts';
import { notifyWithdrawal, type Clash } from './availability.ts';
import { getSetting, setSetting } from './viewers.ts';
import { seasonStartYear, siteSeasonStart } from './season.ts';

export const ROLE_COLS = [['referee_id', 'Referee'], ['ar1_id', 'AR1'], ['ar2_id', 'AR2'], ['fourth_official_id', '4th official'], ['fifth_official_id', '5th official'], ['coach_id', 'Referee coach']] as const;
const strip = (v: unknown) => String(v ?? '').replace(/[<>&]/g, '');
const text = (v: unknown, n = 1000) => String(v ?? '').trim().slice(0, n);
const mailWrap = (inner: string) => `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:560px"><p style="font-weight:700;color:#0f6b45">${SITE}</p>${inner}</div>`;
const button = (href: string, label: string) => `<p><a href="${href}" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">${label}</a></p>`;
/** The referee managers of a sport, and the administrators of its federation. */
export const managers = (sport: string) => all<{ email: string; name: string }>(`SELECT DISTINCT u.email, u.name FROM user_roles r JOIN users u ON u.id = r.user_id
  WHERE u.active = 1 AND (r.role = 'referee_manager' AND (r.sport IS NULL OR r.sport = ?)
    OR r.role = 'federation_admin' AND (r.sport = ? OR r.sport IS NULL AND r.scope_id IN (SELECT organisation_id FROM organisation_sports WHERE sport = ?)))`, sport, sport, sport);
const mail = (to: string, subject: string, body: string, html_: string, log: (e: unknown) => void) => sendMail({ to, subject, text: `${body}\n\n--\n${SITE}\n`, html: mailWrap(html_) }).catch(log);

// ---------- League or tournament ----------
export type CompKind = 'league' | 'tournament';
/** League: officials answer every match. Tournament: they answer once for the whole tournament.
 *  Set on the competition; when not set, pools or knockouts make it a tournament. */
export function compKind(compId: number): CompKind {
  const c = one<{ kind: string | null }>('SELECT kind FROM competitions WHERE id = ?', compId);
  if (c?.kind === 'league' || c?.kind === 'tournament') return c.kind;
  return one('SELECT 1 AS k FROM pools WHERE competition_id = ? LIMIT 1', compId) || one('SELECT 1 AS k FROM ko_matches WHERE competition_id = ? LIMIT 1', compId) ? 'tournament' : 'league';
}
export const tourOfComp = (compId: number) => { const c = one<{ event: string | null; name: string }>('SELECT event, name FROM competitions WHERE id = ?', compId); return c ? tourKeyOf(c) : null; };
/** Every tournament: an event's competitions of one sport (a multi-sport event is one tournament per sport), with dates. */
export function tournaments(sports: string[] | null = null) {
  const out = new Map<string, { event: string; sport: string; comps: { id: number; name: string }[]; first: string | null; last: string | null }>();
  for (const c of all<{ id: number; name: string; event: string | null; sport: string; sport_name: string | null }>('SELECT id, name, event, sport, sport_name FROM competitions ORDER BY name')) {
    if (compKind(c.id) !== 'tournament') continue;
    const sp = sportKey(c); if (!inSports(sports, sp)) continue;
    const k = `${tourKeyOf(c)}|${sp}`, t = out.get(k) ?? { event: tourKeyOf(c), sport: sp, comps: [], first: null, last: null };
    t.comps.push(c);
    const r = one<{ a: string | null; b: string | null }>('SELECT MIN(kickoff) AS a, MAX(kickoff) AS b FROM fixtures WHERE competition_id = ?', c.id);
    if (r?.a && (!t.first || r.a < t.first)) t.first = r.a;
    if (r?.b && (!t.last || r.b > t.last)) t.last = r.b;
    out.set(k, t);
  }
  return [...out.values()].sort((a, b) => String(b.first ?? '').localeCompare(String(a.first ?? '')) || a.event.localeCompare(b.event));
}
const compsOfTour = (event: string, sport: string) => all<{ id: number; name: string; event: string | null; sport: string; sport_name: string | null }>('SELECT id, name, event, sport, sport_name FROM competitions WHERE event = ? OR (event IS NULL AND name = ?)', event, event)
  .filter(c => sportKey(c) === sport && compKind(c.id) === 'tournament');

// ---------- League matches: accept or decline ----------
const rolesOn = (f: any, officialId: number) => ROLE_COLS.filter(([c]) => f[c] === officialId);
export type Answer = 'accepted' | 'pending' | null;
/** The official's answer to this league match: accepted, still to answer, or nothing to answer (tournament, played). */
export function answerOf(f: any, officialId: number): Answer {
  const held = rolesOn(f, officialId);
  if (!held.length || compKind(f.competition_id) !== 'league') return null;
  const a = one<{ role_column: string }>('SELECT role_column FROM appointment_answers WHERE fixture_id = ? AND official_id = ?', f.id, officialId);
  if (a && held.some(([c]) => c === a.role_column)) return 'accepted';
  return f.status === 'scheduled' ? 'pending' : null;
}
const mine = (oid: number) => [`(f.referee_id = ? OR f.ar1_id = ? OR f.ar2_id = ? OR f.fourth_official_id = ? OR f.fifth_official_id = ? OR f.coach_id = ?)`, [oid, oid, oid, oid, oid, oid]] as const;
/** League matches waiting for this official's answer (not yet kicked off). */
export function pendingAnswers(officialId: number) {
  const [w, p] = mine(officialId);
  return listFixtures(`${w} AND f.status = 'scheduled' AND f.kickoff >= ?`, ...p, nowIso()).filter(f => answerOf(f, officialId) === 'pending');
}
const roleText = (f: any, oid: number) => rolesOn(f, oid).map(([, l]) => l).join(' and ');
export function acceptAppointment(officialId: number, fixtureId: number, note?: string) {
  const f = getFixture(fixtureId);
  if (!f || !rolesOn(f, officialId).length) throw new Error('This match is no longer on your list.');
  if (answerOf(f, officialId) === null) throw new Error('Nothing to answer for this match.');
  run(`INSERT INTO appointment_answers (fixture_id, official_id, role_column, answer, note, at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(fixture_id, official_id) DO UPDATE SET role_column = excluded.role_column, answer = excluded.answer, note = excluded.note, at = excluded.at`,
    fixtureId, officialId, rolesOn(f, officialId)[0][0], 'accepted', text(note, 300) || null, nowIso());
  return `Accepted: ${f.home} v ${f.away}, ${fmtDateTime(f.kickoff)}.`;
}
/** Takes the official off a match (every role they hold) and records it as a withdrawal for the referee managers. */
function takeOff(officialId: number, f: FixtureRow, note: string | null, by: string): Clash[] {
  const out: Clash[] = [];
  if (f.status !== 'scheduled' || one('SELECT 1 AS k FROM match_events WHERE fixture_id = ? LIMIT 1', f.id)) return out;
  for (const [col, role] of rolesOn(f, officialId)) {
    run(`UPDATE fixtures SET ${col} = NULL WHERE id = ? AND ${col} = ?`, f.id, officialId);
    run(`UPDATE ko_matches SET ${col} = NULL WHERE fixture_id = ? AND ${col} = ?`, f.id, officialId);
    const label = `${f.competition}: ${f.home} v ${f.away}`;
    run(`INSERT INTO referee_withdrawals (official_id, fixture_id, ko_id, role_column, role, kickoff, label, note, by_whom, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      officialId, f.id, null, col, role, f.kickoff, label, note, by, nowIso());
    out.push({ kind: 'f', id: f.id, column: col, role, start: Date.parse(f.kickoff), label });
  }
  run('DELETE FROM appointment_answers WHERE fixture_id = ? AND official_id = ?', f.id, officialId);
  return out;
}
export async function declineAppointment(officialId: number, fixtureId: number, note: string, baseUrl: string, log: (e: unknown) => void = () => {}) {
  const f = getFixture(fixtureId);
  if (!f || !rolesOn(f, officialId).length) throw new Error('This match is no longer on your list.');
  if (answerOf(f, officialId) === null) throw new Error('Nothing to answer for this match.');
  const why = text(note, 200);
  if (!why) throw new Error('Please say briefly why you can\'t take this match.');
  const list = tx(() => takeOff(officialId, f, why, 'declined'));
  if (!list.length) throw new Error('This match has started: speak to the referee manager.');
  await notifyWithdrawal(officialId, list, why, baseUrl, log, 'declined');
  return `Declined: ${f.home} v ${f.away}. The referee manager has been told.`;
}

// ---------- Tournaments: one answer for the whole tournament ----------
export interface TourOfficial { event: string; sport: string; official_id: number; status: 'invited' | 'accepted' | 'declined'; invited_by: string | null; invited_at: string; answered_at: string | null; note: string | null }
export const tourStatus = (event: string, sport: string, officialId: number) => one<TourOfficial>('SELECT * FROM tournament_officials WHERE event = ? AND sport = ? AND official_id = ?', event, sport, officialId);
export const tourOfficials = (event: string, sport: string) => all<TourOfficial & { name: string; grade: string | null; email: string }>(
  `SELECT t.*, o.name, COALESCE((SELECT grade FROM official_sports s WHERE s.official_id = o.id AND s.sport = t.sport), o.grade) AS grade, o.email
   FROM tournament_officials t JOIN officials o ON o.id = t.official_id WHERE t.event = ? AND t.sport = ? ORDER BY t.status = 'declined', o.name`, event, sport);
/** Adds officials to a tournament's list (invited) without email: used when they are appointed to one of its matches. */
export function ensureInvited(event: string, sport: string, ids: number[], by: string) {
  for (const id of new Set(ids)) run(`INSERT OR IGNORE INTO tournament_officials (event, sport, official_id, status, invited_by, invited_at) VALUES (?,?,?,'invited',?,?)`, event, sport, id, by, nowIso());
}
/** Invite officials to the whole tournament and email them. Declined ones are asked again. */
export async function inviteToTournament(w: Who, event: string, sport: string, ids: number[], baseUrl: string, log: (e: unknown) => void = () => {}) {
  if (!compsOfTour(event, sport).length) throw new Error('No such tournament.');
  if (!inSports(refSports(w), sport)) throw new Error(`Only ${sportLabel(sport).toLowerCase()} referee managers invite officials here.`);
  const t = tournaments().find(x => x.event === event && x.sport === sport)!;
  let n = 0;
  for (const id of new Set(ids)) {
    const o = one<{ name: string; email: string }>('SELECT name, email FROM officials WHERE id = ?', id); if (!o) continue;
    if (!sportsOfOfficial(id).includes(sport)) continue;   // officials of this sport only
    const cur = tourStatus(event, sport, id);
    if (cur?.status === 'accepted') continue;
    run(`INSERT INTO tournament_officials (event, sport, official_id, status, invited_by, invited_at) VALUES (?,?,?,'invited',?,?)
      ON CONFLICT(event, sport, official_id) DO UPDATE SET status = 'invited', invited_by = excluded.invited_by, invited_at = excluded.invited_at, answered_at = NULL, note = NULL`, event, sport, id, w.name, nowIso());
    const dates = t.first ? `${fmtDate(t.first)}${t.last && fmtDate(t.last) !== fmtDate(t.first) ? ` to ${fmtDate(t.last)}` : ''}` : 'dates to be confirmed';
    await mail(o.email, `Invitation to officiate: ${event}`,
      `Hello ${o.name},\n\n${w.name} invites you to officiate at ${event} (${dates}). Accept or decline once for the whole tournament:\n${baseUrl}/reports/appointments\n\nYour matches are appointed during the tournament and show in the referee app.`,
      `<p>Hello ${strip(o.name)},</p><p>${strip(w.name)} invites you to officiate at <b>${strip(event)}</b> (${dates}). Accept or decline once, for the whole tournament.</p>${button(`${baseUrl}/reports/appointments`, 'Answer the invitation')}<p style="font-size:13px;color:#5d6a63">Your matches are appointed during the tournament and show in the referee app.</p>`, log);
    n++;
  }
  return n;
}
export function removeFromTournament(w: Who, event: string, sport: string, officialId: number) {
  if (!inSports(refSports(w), sport)) throw new Error('Not your sport.');
  run('DELETE FROM tournament_officials WHERE event = ? AND sport = ? AND official_id = ?', event, sport, officialId);
}
/** The official's open tournament invitations, with how many matches they already have there. */
export function tourInvites(officialId: number) {
  return all<TourOfficial>(`SELECT * FROM tournament_officials WHERE official_id = ? AND status = 'invited' ORDER BY invited_at`, officialId).map(t => {
    const ids = compsOfTour(t.event, t.sport).map(c => c.id);
    const [w, p] = mine(officialId);
    const matches = ids.length ? listFixtures(`${w} AND f.competition_id IN (${ids.join(',')}) AND f.status = 'scheduled'`, ...p) : [];
    const tt = tournaments().find(x => x.event === t.event && x.sport === t.sport);
    return { ...t, matches, first: tt?.first ?? null, last: tt?.last ?? null };
  });
}
export async function answerTournament(officialId: number, event: string, sport: string, accept: boolean, note: string, baseUrl: string, log: (e: unknown) => void = () => {}) {
  const t = tourStatus(event, sport, officialId);
  if (!t) throw new Error('You have no invitation to this tournament.');
  const why = text(note, 200) || null;
  if (!accept && !why) throw new Error('Please say briefly why you can\'t officiate at this tournament.');
  const off = tx(() => {
    run('UPDATE tournament_officials SET status = ?, answered_at = ?, note = ? WHERE event = ? AND sport = ? AND official_id = ?', accept ? 'accepted' : 'declined', nowIso(), why, event, sport, officialId);
    if (accept) return [] as Clash[];
    // Declined: off every match of the tournament not started yet (planned knockouts too).
    const ids = compsOfTour(event, sport).map(c => c.id); const out: Clash[] = [];
    if (!ids.length) return out;
    const [w, p] = mine(officialId);
    for (const f of listFixtures(`${w} AND f.competition_id IN (${ids.join(',')})`, ...p)) out.push(...takeOff(officialId, f, why, 'declined'));
    for (const k of all(`SELECT * FROM ko_matches WHERE fixture_id IS NULL AND competition_id IN (${ids.join(',')})`)) for (const [col, role] of rolesOn(k, officialId)) {
      run(`UPDATE ko_matches SET ${col} = NULL WHERE id = ?`, k.id);
      run(`INSERT INTO referee_withdrawals (official_id, fixture_id, ko_id, role_column, role, kickoff, label, note, by_whom, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        officialId, null, k.id, col, role, k.kickoff ?? nowIso(), `${event}: ${k.label}`, why, 'declined', nowIso());
      out.push({ kind: 'k', id: k.id, column: col, role, start: Date.parse(k.kickoff ?? nowIso()), label: `${event}: ${k.label}` });
    }
    return out;
  });
  if (!accept) {
    const o = one<{ name: string }>('SELECT name FROM officials WHERE id = ?', officialId)!;
    if (off.length) await notifyWithdrawal(officialId, off, why, baseUrl, log, 'declined');
    else for (const m of managers(sport)) await mail(m.email, `${o.name} declined ${event}`, `Hello ${m.name},\n\n${o.name} declined the invitation to officiate at ${event}${why ? ` (${why})` : ''}.\n${baseUrl}${tourUrl(event, sport)}`,
      `<p>Hello ${strip(m.name)},</p><p><b>${strip(o.name)}</b> declined the invitation to officiate at <b>${strip(event)}</b>${why ? ` (${strip(why)})` : ''}.</p>${button(`${baseUrl}${tourUrl(event, sport)}`, 'Open the tournament')}`, log);
  }
  return accept ? `Thank you: you are on the officials' list for ${event}.` : `Declined: ${event}. The referee manager has been told.`;
}
/** How many answers the official owes: league matches plus tournament invitations (for the app's banner). */
export const tourUrl = (event: string, sport: string) => `/admin/tournaments?event=${encodeURIComponent(event)}&sport=${encodeURIComponent(sport)}`;
export const answersDue = (officialId: number) => pendingAnswers(officialId).length + all('SELECT 1 AS k FROM tournament_officials WHERE official_id = ? AND status = ?', officialId, 'invited').length;

/** One line of status for an appointed official, for the Appointments and fixture pages. */
export function statusFor(compId: number, fixture: any | null, officialId: number): { text: string; cls: string } | null {
  if (compKind(compId) === 'tournament') {
    const t = tourStatus(tourOfComp(compId)!, sportOfComp(compId), officialId);
    return !t ? { text: 'not invited to the tournament', cls: 'warn' } : t.status === 'accepted' ? { text: 'tournament ✓', cls: 'ok' }
      : t.status === 'declined' ? { text: 'declined the tournament', cls: 'warn' } : { text: 'tournament invitation not answered', cls: 'wait' };
  }
  if (!fixture) return null;
  const a = answerOf(fixture, officialId);
  return a === 'accepted' ? { text: 'accepted ✓', cls: 'ok' } : a === 'pending' ? { text: 'waiting for answer', cls: 'wait' } : null;
}

// ---------- Tournament referee managers ----------
export const tourManagers = (event: string, sport: string) => all<{ user_id: number; name: string; email: string; created_by: string | null }>(
  'SELECT m.user_id, u.name, u.email, m.created_by FROM tournament_managers m JOIN users u ON u.id = m.user_id WHERE m.event = ? AND m.sport = ? ORDER BY u.name', event, sport);
export async function addTourManager(w: Who, event: string, sport: string, email: string, name: string, baseUrl: string, log: (e: unknown) => void = () => {}) {
  if (!w.refManager || !inSports(refSports(w), sport)) throw new Error(`Only a ${sportLabel(sport).toLowerCase()} referee manager can appoint tournament referee managers here.`);
  if (!compsOfTour(event, sport).length) throw new Error('No such tournament.');
  const u = ensureUser(email, name);
  run('INSERT OR IGNORE INTO tournament_managers (event, sport, user_id, created_by, created_at) VALUES (?,?,?,?,?)', event, sport, u.id, w.email ?? w.name, nowIso());
  if (u.isNew) { const r = await emailPasswordLink(u.id, 'invite', baseUrl, w.name); return r.sent ? 'Added and invited by email.' : `Added. The email didn't go: send them this link: ${r.link}`; }
  const usr = one<{ name: string; email: string }>('SELECT name, email FROM users WHERE id = ?', u.id)!;
  await mail(usr.email, `You are tournament referee manager: ${event}`, `Hello ${usr.name},\n\n${w.name} has made you tournament referee manager for ${event}. You appoint the referees for the knockout matches:\n${baseUrl}/admin/appointments`,
    `<p>Hello ${strip(usr.name)},</p><p>${strip(w.name)} has made you <b>tournament referee manager</b> for <b>${strip(event)}</b>. You appoint the referees for the knockout matches.</p>${button(`${baseUrl}/admin/appointments`, 'Open Appointments')}`, log);
  return 'Added and told by email.';
}
export function removeTourManager(w: Who, event: string, sport: string, userId: number) {
  if (!w.refManager || !inSports(refSports(w), sport)) throw new Error('Only a referee manager of this sport can change this.');
  run('DELETE FROM tournament_managers WHERE event = ? AND sport = ? AND user_id = ?', event, sport, userId);
}

/** Admin page: one tournament's officials (invitations and answers) and its tournament referee managers. */
/** The tournaments this person may open: referee managers of the sport, and tournament referee managers of their own. */
const myTournaments = (w: Who) => tournaments().filter(t => inSports(refSports(w), t.sport) && w.refManager || w.tourEvents?.includes(`${t.event}|${t.sport}`));
export function tournamentBody(w: Who, event: string | undefined, sport?: string): Raw | null {
  const list = myTournaments(w);
  const multi = new Set(list.map(t => t.sport)).size > 1;
  if (!event) return html`<p class="crumb"><a href="/admin/referees">← Referees</a></p><h1>Tournaments</h1>
    <p class="note">Officials accept or decline a tournament once, for all its matches. Invite them here, and name the tournament referee managers who appoint the knockout matches during the tournament.
    A competition with pools or knockouts counts as a tournament; set "League or tournament" on the competition to change that. An event with several sports is one tournament per sport.</p>
    ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Tournament</th>${multi ? html`<th class="l">Sport</th>` : ''}<th class="l">Dates</th><th>Officials</th><th>Answered</th><th class="l">Tournament referee managers</th></tr></thead><tbody>
      ${list.map(t => { const os = tourOfficials(t.event, t.sport); return html`<tr><td class="l" data-label="Tournament"><span><a href="${tourUrl(t.event, t.sport)}"><b>${t.event}</b></a> <small>${t.comps.length} competition${t.comps.length === 1 ? '' : 's'}</small></span></td>
        ${multi ? html`<td class="l" data-label="Sport"><span>${sportLabel(t.sport)}</span></td>` : ''}
        <td class="l" data-label="Dates"><span>${t.first ? fmtDate(t.first) : '—'}${t.last && t.first && fmtDate(t.last) !== fmtDate(t.first) ? ` – ${fmtDate(t.last)}` : ''}</span></td>
        <td data-label="Officials"><span>${os.filter(o => o.status === 'accepted').length} accepted</span></td><td data-label="Answered"><span>${os.filter(o => o.status === 'invited').length ? html`<b>${os.filter(o => o.status === 'invited').length} waiting</b>` : '✓'}</span></td>
        <td class="l" data-label="Managers"><span>${tourManagers(t.event, t.sport).map(m => m.name).join(', ') || '—'}</span></td></tr>`; })}
    </tbody></table>` : html`<p class="empty">No tournaments yet.</p>`}`;
  const t = list.find(x => x.event === event && (!sport || x.sport === sport));
  if (!t) return null;
  sport = t.sport;
  const mgr = w.refManager && inSports(refSports(w), sport);
  const os = tourOfficials(event, sport), inList = new Set(os.map(o => o.official_id));
  const others = all<{ id: number; name: string; grade: string | null }>(`SELECT o.id, o.name, (SELECT grade FROM official_sports s WHERE s.official_id = o.id AND s.sport = ?) AS grade FROM officials o WHERE ${officialSportSql([sport])} ORDER BY o.name`, sport)
    .filter(o => !inList.has(o.id) || os.find(x => x.official_id === o.id)?.status === 'declined');
  const ids = t.comps.map(c => c.id);
  const count = (oid: number) => one<{ n: number }>(`SELECT COUNT(*) AS n FROM fixtures f WHERE f.competition_id IN (${ids.join(',')}) AND ${mine(oid)[0]}`, ...mine(oid)[1])!.n;
  const tag = (s: string) => s === 'accepted' ? html`<span class="badge ok">Accepted</span>` : s === 'declined' ? html`<span class="badge warn">Declined</span>` : html`<span class="badge muted">Waiting</span>`;
  const q = `${encodeURIComponent(event)}&sport=${encodeURIComponent(sport)}`;
  return html`<p class="crumb"><a href="/admin/tournaments">← Tournaments</a></p>
    <div class="head"><h1>${event} <small>${sportLabel(sport)}</small></h1><a class="btn small secondary" href="/admin/appointments?scope=${encodeURIComponent(`e:${event}`)}">Appoint referees</a></div>
    <p class="note">${t.first ? html`${fmtDate(t.first)}${t.last && fmtDate(t.last) !== fmtDate(t.first) ? ` – ${fmtDate(t.last)}` : ''} · ` : ''}${t.comps.map(c => c.name).join(', ')}</p>
    <div class="grid2"><section><h2>Officials</h2>
      <p class="note">Each official accepts or declines once, for the whole tournament, on their phone (referee app) or by the link in the email. Anyone appointed to one of its matches is added here automatically. A decline takes them off the tournament's matches.</p>
      ${os.length ? html`<table class="tbl stack"><thead><tr><th class="l">Official</th><th class="l">Answer</th><th>Matches</th><th></th></tr></thead><tbody>
        ${os.map(o => html`<tr><td class="l" data-label="Official"><span><a href="/admin/referees/${o.official_id}">${o.name}</a>${o.grade ? html` <small class="note">${o.grade}</small>` : ''}</span></td>
          <td class="l" data-label="Answer"><span>${tag(o.status)}${o.answered_at ? html` <small class="note">${fmtDate(o.answered_at)}</small>` : html` <small class="note">invited ${fmtDate(o.invited_at)}${o.invited_by ? ` by ${o.invited_by}` : ''}</small>`}${o.note ? html`<br><small>${o.note}</small>` : ''}</span></td>
          <td data-label="Matches"><span>${count(o.official_id)}</span></td>
          <td class="r">${mgr ? html`<form method="post" action="/admin/tournaments/remove?event=${q}" class="inline"><input type="hidden" name="official_id" value="${o.official_id}"><button class="link small">Remove</button></form>` : ''}</td></tr>`)}
      </tbody></table>` : html`<p class="empty">No officials invited yet.</p>`}
      ${mgr ? html`<form class="card form" method="post" action="/admin/tournaments/invite?event=${q}"><h2>Invite ${sportLabel(sport).toLowerCase()} officials</h2>
        ${others.length ? html`<div class="checks">${others.map(o => html`<label class="check"><input type="checkbox" name="o_${o.id}" value="1"> ${o.name}${o.grade ? html` <small class="note">${o.grade}</small>` : ''}</label>`)}</div>
        <p class="note">Each gets an email with the tournament and its dates, and the invitation shows in their referee app.</p><button>Send invitations</button>`
        : html`<p class="note">Every ${sportLabel(sport).toLowerCase()} official is on the list.</p>`}</form>` : ''}</section>
    <aside><section class="card form"><h2>Tournament referee managers</h2>
      <p class="note">They appoint the officials for the knockout matches of this tournament (Appointments page). Pool matches stay with the referee managers. Knockout appointments go straight onto the official's list: nothing to accept.</p>
      ${tourManagers(event, sport).length ? html`<ul class="plain">${tourManagers(event, sport).map(m => html`<li><b>${m.name}</b> <small>${m.email}</small>
        ${mgr ? html`<form method="post" action="/admin/tournaments/manager/remove?event=${q}" class="inline"><input type="hidden" name="user_id" value="${m.user_id}"><button class="link small">Remove</button></form>` : ''}</li>`)}</ul>` : html`<p class="empty">None yet.</p>`}
      ${mgr ? html`<form method="post" action="/admin/tournaments/manager?event=${q}"><div class="formgrid"><label>Name<input name="name" placeholder="Needed for a new account"></label><label>Email<input type="email" name="email" required></label></div>
        <p class="note">Often a senior referee at the tournament. A new account gets an email to choose a password.</p><button class="small">Add tournament referee manager</button></form>` : ''}
    </section></aside></div>`;
}

// ---------- Weekly ranking ----------
const OFFSET = 4 * 3600_000;
/** Monday of the week (UAE time), as YYYY-MM-DD. */
export function weekOf(d = new Date()) {
  const t = new Date(d.getTime() + OFFSET); t.setUTCDate(t.getUTCDate() - (t.getUTCDay() + 6) % 7);
  return t.toISOString().slice(0, 10);
}
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const savedWeeks = (sport: string) => all<{ week: string }>('SELECT DISTINCT week FROM referee_rankings WHERE sport = ? ORDER BY week DESC', sport).map(r => r.week);
export interface RankRow { id: number; name: string; grade: string | null; rank: number; note: string | null; prev: number | null }
/** A sport's ranking for a week: as saved, or (not reviewed yet) last saved week's order with any new referees at the end. */
export function rankingOf(week: string, sport = 'rugby'): { rows: RankRow[]; saved: boolean; prevWeek: string | null; by: string | null; at: string | null } {
  const refs = all<{ id: number; name: string; grade: string | null }>(`SELECT o.id, o.name, COALESCE((SELECT grade FROM official_sports s WHERE s.official_id = o.id AND s.sport = ?), CASE WHEN ? = 'rugby' THEN o.grade END) AS grade
    FROM officials o WHERE ${officialSportSql([sport])} ORDER BY o.name`, sport, sport);
  const saved = all<{ official_id: number; rank: number; note: string | null; by_whom: string | null; updated_at: string }>('SELECT * FROM referee_rankings WHERE week = ? AND sport = ? ORDER BY rank', week, sport);
  const prevWeek = one<{ week: string }>('SELECT MAX(week) AS week FROM referee_rankings WHERE week < ? AND sport = ?', week, sport)?.week ?? null;
  const prev = new Map(prevWeek ? all<{ official_id: number; rank: number; note: string | null }>('SELECT official_id, rank, note FROM referee_rankings WHERE week = ? AND sport = ?', prevWeek, sport).map(r => [r.official_id, r]) : []);
  const base = saved.length ? new Map(saved.map(r => [r.official_id, r])) : prev;
  const order = [...refs].sort((a, b) => (base.get(a.id)?.rank ?? 1e6) - (base.get(b.id)?.rank ?? 1e6) || a.name.localeCompare(b.name));
  return { rows: order.map((r, i) => ({ ...r, rank: i + 1, note: saved.length ? base.get(r.id)?.note ?? null : null, prev: prev.get(r.id)?.rank ?? null })),
    saved: saved.length > 0, prevWeek, by: saved[0]?.by_whom ?? null, at: saved.length ? saved.map(s => s.updated_at).sort().at(-1)! : null };
}
/** Save the week's ranking from the form: position boxes (pos_<id>), notes (note_<id>) and an optional ▲▼ move. */
export function saveRanking(w: Who, week: string, sport: string, b: Record<string, string>) {
  if (!w.refManager || !inSports(refSports(w), sport)) throw new Error(`Only ${sportLabel(sport).toLowerCase()} referee managers rank its referees.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || weekOf(new Date(`${week}T12:00:00+04:00`)) !== week) throw new Error('Choose a week.');
  const cur = rankingOf(week, sport).rows;
  const pos = (r: RankRow) => { const v = Number(b[`pos_${r.id}`]); return Number.isFinite(v) && v > 0 ? v : r.rank; };
  // A number typed in moves the referee to that place; ties keep the current order (a moved one goes first).
  let order = cur.map((r, i) => ({ r, k: pos(r), moved: pos(r) !== r.rank, i })).sort((a, b) => a.k - b.k || Number(b.moved) - Number(a.moved) || a.i - b.i).map(x => x.r);
  const m = /^(\d+):(up|down|top)$/.exec(String(b.move ?? ''));
  if (m) {
    const at = order.findIndex(r => r.id === Number(m[1]));
    if (at >= 0) {
      const [x] = order.splice(at, 1);
      order.splice(m[2] === 'top' ? 0 : m[2] === 'up' ? Math.max(0, at - 1) : Math.min(order.length, at + 1), 0, x);
    }
  }
  tx(() => {
    run('DELETE FROM referee_rankings WHERE week = ? AND sport = ?', week, sport);
    order.forEach((r, i) => run('INSERT INTO referee_rankings (week, sport, official_id, rank, note, by_whom, updated_at) VALUES (?,?,?,?,?,?,?)',
      week, sport, r.id, i + 1, text(b[`note_${r.id}`] ?? r.note ?? '', 200) || null, w.name, nowIso()));
  });
  return m ? 'Moved and saved.' : `Ranking saved for the week of ${fmtDate(`${week}T08:00:00Z`)}.`;
}
/** True when this week's ranking of a sport hasn't been reviewed yet (and the sport has officials). */
export const rankingDue = (sport = 'rugby') => !one('SELECT 1 AS k FROM referee_rankings WHERE week = ? AND sport = ? LIMIT 1', weekOf(), sport) && !!one(`SELECT 1 AS k FROM officials o WHERE ${officialSportSql([sport])} LIMIT 1`);
/** Sports with officials (for the ranking): those of official_sports, and rugby for officials with none recorded. */
export const officiatedSports = () => { const s = all('SELECT DISTINCT sport FROM official_sports ORDER BY sport').map(r => r.sport as string); if (one(`SELECT 1 AS k FROM officials o WHERE NOT EXISTS (SELECT 1 FROM official_sports x WHERE x.official_id = o.id)`) && !s.includes('rugby')) s.unshift('rugby'); return s; };
/** The sports this referee manager ranks. */
export const rankSports = (w: Who) => { const s = refSports(w); return officiatedSports().filter(x => inSports(s, x)); };
export const rankingBox = (w: Who) => { const due = rankSports(w).filter(sp => rankingDue(sp)); return due.length ? html`<section class="card warnbox-admin"><h2>Weekly ranking not reviewed yet</h2>
  <p class="note">Review the referees' ranking for the week of ${fmtDate(`${weekOf()}T08:00:00Z`)}${rankSports(w).length > 1 ? ` (${due.map(sportLabel).join(', ')})` : ''}: move referees up or down, then save. Last week's order is the starting point.</p>
  ${due.map(sp => html`<a class="btn small" href="/admin/rankings?sport=${sp}">Review the ${rankSports(w).length > 1 ? `${sportLabel(sp).toLowerCase()} ` : ''}ranking</a> `)}</section>` : html``; };

/** Matches refereed: that week and that season. */
function workload(officialId: number, week: string, sport: string) {
  const end = new Date(Date.parse(`${addDays(week, 7)}T00:00:00+04:00`)).toISOString(), start = new Date(Date.parse(`${week}T00:00:00+04:00`)).toISOString();
  const y = seasonStartYear(`${week}T12:00:00Z`, siteSeasonStart());
  const season = new Date(Date.parse(`${y}-${String(siteSeasonStart()).padStart(2, '0')}-01T00:00:00+04:00`)).toISOString();
  const n = (from: string) => one<{ n: number }>(`SELECT COUNT(*) AS n FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.referee_id = ? AND f.kickoff >= ? AND f.kickoff < ? AND ${compSportSql([sport])}`, officialId, from, end)!.n;
  return { week: n(start), season: n(season) };
}
export function rankingsBody(w: Who, week: string, sportQ?: string): Raw {
  const sports = rankSports(w);
  if (!sports.length) return html`<h1>Referee ranking</h1><p class="empty">No referees in your sport yet.</p>`;
  const sport = sportQ && sports.includes(sportQ) ? sportQ : sports[0];
  const r = rankingOf(week, sport), cur = weekOf(), weeks = savedWeeks(sport);
  const sq = `&sport=${encodeURIComponent(sport)}`;
  const move = (p: RankRow) => p.prev == null ? html`<small class="note">new</small>` : p.prev === p.rank ? html`<small class="note">–</small>` : p.prev > p.rank ? html`<b class="up">▲${p.prev - p.rank}</b>` : html`<b class="down">▼${p.rank - p.prev}</b>`;
  const wk = (d: string) => fmtDate(`${d}T08:00:00Z`);
  return html`<p class="crumb"><a href="/admin/referees">← Referees</a></p>
    <div class="head"><h1>${sports.length > 1 || sport !== 'rugby' ? `${sportLabel(sport)} referee ranking` : 'Referee ranking'} <small>week of ${wk(week)}</small></h1>
      <span class="btns"><a class="btn small secondary" href="/admin/rankings?week=${addDays(week, -7)}${sq}">← Previous week</a>${week < cur ? html` <a class="btn small secondary" href="/admin/rankings?week=${addDays(week, 7)}${sq}">Next week →</a>` : ''}${week !== cur ? html` <a class="btn small" href="/admin/rankings?sport=${sport}">This week</a>` : ''}</span></div>
    ${sports.length > 1 ? html`<p class="btns">${sports.map(sp => html`<a class="btn small ${sp === sport ? '' : 'secondary'}" href="/admin/rankings?week=${week}&sport=${sp}">${sportLabel(sp)}</a> `)}</p>` : ''}
    ${r.saved ? html`<p class="ok">Reviewed${r.by ? ` by ${r.by}` : ''}${r.at ? `, ${fmtDateTime(r.at)}` : ''}. Changes are saved straight away.</p>`
      : html`<p class="errbox">Not reviewed yet. ${r.prevWeek ? `This is the order of the week of ${wk(r.prevWeek)}.` : 'Put the referees in order.'} Move referees up or down, or type a position, then <b>Save this week's ranking</b>.</p>`}
    <p class="note">Rank every week. Movement compares with the last week before this one. Matches and coach ratings are context: the order is yours. The ranking is seen by referee managers only.</p>
    <form method="post" action="/admin/rankings?week=${week}${sq}"><table class="tbl stack rank"><thead><tr><th>Pos</th><th>Move</th><th class="l">Referee</th><th>Matches<br><small>week · season</small></th><th>Coach rating<br><small>last 10</small></th><th class="l">Note</th><th></th></tr></thead><tbody>
      ${r.rows.map((p, i) => { const l = workload(p.id, week, sport), s = ratingSummary(p.id, 10, sport); return html`<tr>
        <td data-label="Pos"><span><input type="number" name="pos_${p.id}" value="${p.rank}" min="1" max="${r.rows.length}" style="width:4.2em" aria-label="Position of ${p.name}"></span></td>
        <td data-label="Move"><span>${move(p)}</span></td>
        <td class="l" data-label="Referee"><span><a href="/admin/referees/${p.id}"><b>${p.name}</b></a>${p.grade ? html` <small class="note">${p.grade}</small>` : ''}</span></td>
        <td data-label="Matches"><span>${l.week} · ${l.season}</span></td>
        <td data-label="Coach rating"><span>${s.n ? html`${stars(s.avg)} <small>${s.avg.toFixed(1)} (${s.n})</small>` : html`<small class="note">none yet</small>`}</span></td>
        <td class="l" data-label="Note"><span><input name="note_${p.id}" value="${p.note ?? ''}" maxlength="200" placeholder="Optional"></span></td>
        <td class="r"><span class="btns"><button class="small secondary" name="move" value="${p.id}:up" ${i === 0 ? raw('disabled') : ''} aria-label="Move ${p.name} up">▲</button><button class="small secondary" name="move" value="${p.id}:down" ${i === r.rows.length - 1 ? raw('disabled') : ''} aria-label="Move ${p.name} down">▼</button></span></td></tr>`; })}
    </tbody></table>
    <div class="actions"><button>Save this week's ranking</button></div></form>
    ${weeks.length ? html`<h2>Earlier weeks</h2><p>${weeks.slice(0, 26).map(x => html`<a class="btn small secondary" href="/admin/rankings?week=${x}${sq}">${wk(x)}</a> `)}</p>` : ''}`;
}
/** A referee's ranking, week by week (newest first), for their admin page. */
export const rankingHistory = (officialId: number, sports: string[] | null, n = 12) => all<{ week: string; sport: string; rank: number; note: string | null; total: number }>(
  `SELECT r.week, r.sport, r.rank, r.note, (SELECT COUNT(*) FROM referee_rankings x WHERE x.week = r.week AND x.sport = r.sport) AS total FROM referee_rankings r WHERE r.official_id = ?
   ${sports === null ? '' : `AND r.sport IN (${sports.map(x => `'${x.replace(/'/g, "''")}'`).join(',') || "''"})`} ORDER BY r.week DESC, r.sport LIMIT ?`, officialId, n);

// ---------- Coach ratings ----------
export const RATE_HOURS = 48;
const endOf = (f: FixtureRow) => f.status === 'submitted' && f.submitted_at ? f.submitted_at : new Date(Date.parse(f.kickoff) + 2 * 3600_000).toISOString();
const deadlineOf = (f: FixtureRow) => new Date(Date.parse(endOf(f)) + RATE_HOURS * 3600_000).toISOString();
export const stars = (n: number) => html`<span class="stars" title="${n.toFixed(1)} of 5" aria-label="${n.toFixed(1)} of 5 stars">${'★'.repeat(Math.round(n))}<span class="off">${'★'.repeat(5 - Math.round(n))}</span></span>`;
/** The club teams this person rates referees for: teams they coach, and teams they manage. */
const ratingTeams = (w: Who) => [...new Set([...(w.coachTeams ?? []), ...w.teamIds])];
export interface RatingDue { f: FixtureRow; teamId: number; team: string; deadline: string }
/** Matches whose referee this person's team(s) still have to rate (match over, less than 48 hours ago). */
export function ratingsDue(w: Who, teamId?: number): RatingDue[] {
  const teams = ratingTeams(w).filter(t => teamId == null || t === teamId);
  if (!teams.length) return [];
  const since = new Date(Date.now() - (RATE_HOURS + 72) * 3600_000).toISOString(), now = nowIso();
  const out: RatingDue[] = [];
  for (const t of teams) {
    const entries = all<{ id: number }>('SELECT id FROM teams WHERE club_team_id = ?', t).map(e => e.id);
    if (!entries.length) continue;
    const name = one<{ n: string }>(`SELECT c.short || ' ' || t.name AS n FROM club_teams t JOIN clubs c ON c.id = t.club_id WHERE t.id = ?`, t)?.n ?? '';
    for (const f of listFixtures(`(f.home_team_id IN (${entries.join(',')}) OR f.away_team_id IN (${entries.join(',')})) AND f.referee_id IS NOT NULL AND f.kickoff >= ? AND f.kickoff <= ?`, since, now)) {
      if (endOf(f) > now || deadlineOf(f) < now) continue;
      if (one('SELECT 1 AS k FROM referee_ratings WHERE fixture_id = ? AND club_team_id = ?', f.id, t)) continue;
      out.push({ f, teamId: t, team: name, deadline: deadlineOf(f) });
    }
  }
  return out.sort((a, b) => a.deadline.localeCompare(b.deadline));
}
const hoursLeft = (iso: string) => Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 3600_000));
/** The coach's to-do list: one card per referee to rate. */
export function ratingTodo(w: Who, teamId?: number): Raw {
  const due = ratingsDue(w, teamId);
  return due.length ? html`<section class="card todo"><h2>To do: rate the referee</h2>
    ${due.map(d => html`<a class="todoitem" href="/team/rate/${d.f.id}/${d.teamId}"><b>${d.f.referee}</b> · ${d.f.home} v ${d.f.away}
      <span class="tiny mute">${teamId == null ? `${d.team} · ` : ''}${fmtDate(d.f.kickoff)} · ${hoursLeft(d.deadline)} hours left</span></a>`)}
    <p class="tiny mute">Within ${RATE_HOURS} hours of the match. The referee and the referee managers see your stars and comments.</p></section>` : html``;
}
/** The rating form (Team pages). */
export function ratingForm(w: Who, fixtureId: number, teamId: number): { title: string; body: Raw } | null {
  if (!ratingTeams(w).includes(teamId)) return null;
  const f = getFixture(fixtureId); if (!f || !f.referee_id) return null;
  const done = one<any>('SELECT * FROM referee_ratings WHERE fixture_id = ? AND club_team_id = ?', fixtureId, teamId);
  const open = ratingsDue(w, teamId).some(d => d.f.id === fixtureId);
  if (!done && !open) return { title: 'Rate the referee', body: html`<h1>Rate the referee</h1><p class="msg err">Ratings close ${RATE_HOURS} hours after the match. This one is closed.</p>` };
  return { title: 'Rate the referee', body: html`<h1>Rate the referee</h1>
    <div class="card"><h3>${f.referee}</h3><div class="small mute">${f.home} v ${f.away} · ${fmtDateTime(f.kickoff)} · ${f.competition}</div></div>
    ${done ? html`<div class="card"><div>${stars(done.stars)} <b>${done.stars} of 5</b></div>
        ${done.good ? html`<p><b>What was good</b><br>${done.good}</p>` : ''}${done.better ? html`<p><b>What could be better</b><br>${done.better}</p>` : ''}
        <div class="tiny mute">Sent ${fmtDateTime(done.created_at)}${done.by_name ? ` by ${done.by_name}` : ''}. One rating per team per match.</div></div>`
      : html`<form method="post" action="/team/rate/${fixtureId}/${teamId}" class="card">
        <fieldset class="rate"><legend>Stars</legend>${[5, 4, 3, 2, 1].map(n => html`<input type="radio" id="s${n}" name="stars" value="${n}" required><label for="s${n}" title="${n} of 5">★</label>`)}</fieldset>
        <p class="tiny mute">1 = poor · 3 = as expected · 5 = excellent</p>
        <label>What was good<textarea name="good" rows="3" maxlength="1000" required placeholder="e.g. Clear communication at the breakdown, consistent advantage"></textarea></label>
        <label>What could be better<textarea name="better" rows="3" maxlength="1000" required placeholder="e.g. Offside line at rucks, positioning at line-outs"></textarea></label>
        <p class="tiny mute">Goes to the referee and the referee managers. Keep it specific and fair: it is for the referee's development. Due ${fmtDateTime(deadlineOf(f))}.</p>
        <button class="p">Send rating</button></form>`}` };
}
export async function rateReferee(w: Who, fixtureId: number, teamId: number, b: Record<string, string>, baseUrl: string, log: (e: unknown) => void = () => {}) {
  if (!ratingTeams(w).includes(teamId)) throw new Error('Only the team\'s coaches and managers rate the referee.');
  const d = ratingsDue(w, teamId).find(x => x.f.id === fixtureId);
  if (!d) throw new Error(`Ratings close ${RATE_HOURS} hours after the match, and each team rates once.`);
  const s = Number(b.stars);
  if (!Number.isInteger(s) || s < 1 || s > 5) throw new Error('Choose 1 to 5 stars.');
  const good = text(b.good), better = text(b.better);
  if (!good || !better) throw new Error('Say what was good and what could be better.');
  const f = d.f;
  run('INSERT INTO referee_ratings (fixture_id, club_team_id, official_id, user_id, by_name, stars, good, better, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    fixtureId, teamId, f.referee_id, w.userId ?? null, w.name, s, good, better, nowIso());
  const o = one<{ name: string; email: string }>('SELECT name, email FROM officials WHERE id = ?', f.referee_id)!;
  const match = `${f.home} v ${f.away}, ${fmtDate(f.kickoff)}`;
  const body = (who: string, names: boolean) => `Hello ${who},\n\n${names ? `${w.name} (${d.team})` : d.team} rated ${names ? o.name : 'you'} ${s} of 5 for ${match}.\n\nWhat was good: ${good}\n\nWhat could be better: ${better}\n\n${baseUrl}${names ? `/admin/referees/${f.referee_id}` : '/reports/feedback'}`;
  const htm = (who: string, names: boolean) => `<p>Hello ${strip(who)},</p><p><b>${strip(names ? `${w.name} (${d.team})` : d.team)}</b> rated ${names ? strip(o.name) : 'you'} <b>${'★'.repeat(s)}${'☆'.repeat(5 - s)}</b> (${s} of 5) for ${strip(match)}.</p>
    <p><b>What was good</b><br>${strip(good)}</p><p><b>What could be better</b><br>${strip(better)}</p>${button(`${baseUrl}${names ? `/admin/referees/${f.referee_id}` : '/reports/feedback'}`, names ? 'Open the referee' : 'All your feedback')}`;
  await mail(o.email, `Coach feedback: ${match}`, body(o.name, false), htm(o.name, false), log);
  for (const m of managers(sportOfComp(f.competition_id))) await mail(m.email, `Coach rating for ${o.name}: ${s} of 5`, body(m.name, true), htm(m.name, true), log);
  return 'Thank you: the referee and the referee managers have your rating.';
}
/** Ratings of an official, in these sports (null = all: the official's own page). */
export const ratingsOf = (officialId: number, limit = 50, sports: string[] | null = null) => all<{ id: number; fixture_id: number; stars: number; good: string | null; better: string | null; created_at: string; by_name: string | null; team: string; home: string; away: string; kickoff: string; sport: string; sport_name: string | null }>(
  `SELECT r.*, c.short || ' ' || t.name AS team, h.name AS home, a.name AS away, f.kickoff, cp.sport, cp.sport_name FROM referee_ratings r JOIN club_teams t ON t.id = r.club_team_id JOIN clubs c ON c.id = t.club_id
   JOIN fixtures f ON f.id = r.fixture_id JOIN competitions cp ON cp.id = f.competition_id JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id
   WHERE r.official_id = ? AND ${compSportSql(sports, 'cp')} ORDER BY f.kickoff DESC, r.id DESC LIMIT ?`, officialId, limit);
export function ratingSummary(officialId: number, last = 10, sport?: string) {
  const rs = all<{ stars: number }>(`SELECT r.stars FROM referee_ratings r JOIN fixtures f ON f.id = r.fixture_id JOIN competitions c ON c.id = f.competition_id
    WHERE r.official_id = ? AND ${compSportSql(sport ? [sport] : null)} ORDER BY f.kickoff DESC LIMIT ?`, officialId, last);
  return { n: rs.length, avg: rs.length ? rs.reduce((s, r) => s + r.stars, 0) / rs.length : 0 };
}
/** Ratings as cards. names: show who rated (referee managers); the referee sees the team only. */
export const ratingCards = (list: ReturnType<typeof ratingsOf>, names: boolean) => { const multi = new Set(list.map(r => sportKey(r))).size > 1; return list.length ? html`${list.map(r => html`<div class="card"><div class="spread"><b>${r.home} v ${r.away}</b><small class="note">${multi ? `${sportLabel(sportKey(r))} · ` : ''}${fmtDate(r.kickoff)}</small></div>
  <div>${stars(r.stars)} <small>${r.stars} of 5 · ${r.team}${names && r.by_name ? ` · ${r.by_name}` : ''}</small></div>
  ${r.good ? html`<p class="small"><b>Good:</b> ${r.good}</p>` : ''}${r.better ? html`<p class="small"><b>Could be better:</b> ${r.better}</p>` : ''}</div>`)}` : html`<p class="empty">No coach ratings yet.</p>`; };

/** Admin referee page: weekly ranking and coach ratings. */
export function refereeExtras(officialId: number, w: Who): Raw {
  // Only the sports this referee manager looks after.
  const sports = refSports(w), mine_ = sports === null ? null : sportsOfOfficial(officialId).filter(x => sports.includes(x));
  const one_ = mine_ && mine_.length === 1 ? mine_[0] : undefined;
  const h = rankingHistory(officialId, mine_), s = ratingSummary(officialId, 10, one_), all_ = ratingSummary(officialId, 1000, one_);
  const t = all<TourOfficial>('SELECT * FROM tournament_officials WHERE official_id = ? ORDER BY invited_at DESC LIMIT 6', officialId).filter(x => inSports(mine_, x.sport));
  return html`<section class="card form"><h2>Ranking</h2>
    ${h.length ? html`<table class="tbl"><thead><tr><th class="l">Week of</th><th>Position</th><th class="l">Note</th></tr></thead><tbody>${h.map(r => html`<tr><td class="l">${fmtDate(`${r.week}T08:00:00Z`)}${mine_?.length === 1 ? '' : html` <small class="note">${sportLabel(r.sport)}</small>`}</td><td>${r.rank} <small class="note">of ${r.total}</small></td><td class="l"><small>${r.note ?? ''}</small></td></tr>`)}</tbody></table>`
      : html`<p class="empty">Not ranked yet.</p>`}<a class="btn small secondary" href="/admin/rankings">Weekly ranking</a></section>
    <section class="card form"><h2>Coach ratings</h2>
      ${all_.n ? html`<p>${stars(s.avg)} <b>${s.avg.toFixed(1)}</b> <small class="note">last ${s.n}</small> · ${all_.avg.toFixed(1)} <small class="note">all ${all_.n}</small></p>` : ''}
      ${ratingCards(ratingsOf(officialId, 8, mine_), true)}</section>
    ${t.length ? html`<section class="card form"><h2>Tournaments</h2><ul class="plain">${t.map(x => html`<li><a href="${tourUrl(x.event, x.sport)}">${x.event}</a> · ${x.status === 'accepted' ? 'accepted' : x.status === 'declined' ? 'declined' : 'not answered yet'}</li>`)}</ul></section>` : ''}`;
}
/** Fixture page: each official's answer, and the coaches' ratings of the referee. */
export function fixtureOfficiating(f: FixtureRow): Raw {
  const rows = ROLE_COLS.filter(([c]) => (f as any)[c]).map(([c, l]) => { const id = (f as any)[c] as number; return { l, name: one<{ name: string }>('SELECT name FROM officials WHERE id = ?', id)?.name ?? '', s: statusFor(f.competition_id, f, id) }; });
  const rs = all<any>(`SELECT r.*, c.short || ' ' || t.name AS team FROM referee_ratings r JOIN club_teams t ON t.id = r.club_team_id JOIN clubs c ON c.id = t.club_id WHERE r.fixture_id = ?`, f.id);
  if (!rows.some(r => r.s) && !rs.length) return html``;
  return html`<section class="card form"><h2>Officials' answers${rs.length ? ' and ratings' : ''}</h2>
    ${rows.some(r => r.s) ? html`<ul class="plain">${rows.map(r => html`<li>${r.l}: <b>${r.name}</b> ${r.s ? html`<span class="apst ${r.s.cls}">${r.s.text}</span>` : ''}</li>`)}</ul>` : ''}
    ${rs.map(r => html`<p>${stars(r.stars)} <small>${r.team}${r.by_name ? ` · ${r.by_name}` : ''}</small><br><small><b>Good:</b> ${r.good ?? ''}<br><b>Could be better:</b> ${r.better ?? ''}</small></p>`)}</section>`;
}

// ---------- Referee web pages (/reports/…) ----------
export function myAppointmentsBody(officialId: number): Raw {
  const pend = pendingAnswers(officialId), inv = tourInvites(officialId);
  const [w, p] = mine(officialId);
  const upcoming = listFixtures(`${w} AND f.status = 'scheduled' AND f.kickoff >= ?`, ...p, nowIso()).filter(f => answerOf(f, officialId) !== 'pending').slice(0, 30);
  const accepted = all<TourOfficial>(`SELECT * FROM tournament_officials WHERE official_id = ? AND status = 'accepted' ORDER BY invited_at DESC LIMIT 10`, officialId);
  const decline = (action: string, what: string) => html`<details class="decline"><summary>Decline</summary><form method="post" action="${action}">
    <input type="hidden" name="accept" value="0"><label>Why can't you take ${what}?<input name="note" required maxlength="200" placeholder="e.g. Away that weekend, injured"></label>
    <button class="warn small">Decline</button></form></details>`;
  return html`<h1>My appointments</h1>
    <p class="note">League matches: accept or decline each appointment. Tournaments: accept or decline once, for the whole tournament; the matches are appointed during the tournament.</p>
    ${inv.length ? html`<h2>Tournament invitations</h2>${inv.map(t => html`<div class="card"><h3>${t.event}${sportsOfOfficial(officialId).length > 1 ? html` <small>${sportLabel(t.sport)}</small>` : ''}</h3>
      <p class="note">${t.first ? html`${fmtDate(t.first)}${t.last && fmtDate(t.last) !== fmtDate(t.first) ? ` – ${fmtDate(t.last)}` : ''} · ` : ''}invited${t.invited_by ? ` by ${t.invited_by}` : ''}${t.matches.length ? ` · ${t.matches.length} match${t.matches.length === 1 ? '' : 'es'} appointed so far` : ''}</p>
      <form method="post" action="/reports/appointments/tournament?event=${encodeURIComponent(t.event)}&sport=${encodeURIComponent(t.sport)}" class="inline"><input type="hidden" name="accept" value="1"><button>Accept the tournament</button></form>
      ${decline(`/reports/appointments/tournament?event=${encodeURIComponent(t.event)}&sport=${encodeURIComponent(t.sport)}`, 'this tournament')}</div>`)}` : ''}
    <h2>To answer${pend.length ? ` (${pend.length})` : ''}</h2>
    ${pend.length ? pend.map(f => html`<div class="card"><h3>${f.home} v ${f.away}</h3>
      <p class="note">${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''} · ${f.competition} · <b>${roleText(f, officialId)}</b></p>
      <form method="post" action="/reports/appointments/${f.id}" class="inline"><input type="hidden" name="accept" value="1"><button>Accept</button></form>
      ${decline(`/reports/appointments/${f.id}`, 'this match')}</div>`) : html`<p class="ok">Nothing to answer.</p>`}
    <h2>Coming up</h2>
    ${upcoming.length ? html`<ul class="plain">${upcoming.map(f => { const s = statusFor(f.competition_id, f, officialId); return html`<li><b>${fmtDateTime(f.kickoff)}</b> · ${f.home} v ${f.away} · ${roleText(f, officialId)}${s ? html` <small class="apst ${s.cls}">${s.text}</small>` : ''}</li>`; })}</ul>` : html`<p class="empty">No other matches coming up.</p>`}
    ${accepted.length ? html`<p class="note">Tournaments accepted: ${accepted.map(a => a.event).join(', ')}.</p>` : ''}
    <p class="note">Can't make a match you accepted? Mark yourself unavailable in the referee app (Menu → Availability), or tell the referee manager.</p>`;
}
export function myFeedbackBody(officialId: number): Raw {
  const s = ratingSummary(officialId, 10), a = ratingSummary(officialId, 1000);
  return html`<h1>Coach feedback</h1>
    <p class="note">After each match the team coaches rate you (1–5 stars) and say what was good and what could be better. You see the team, not who wrote it.</p>
    ${a.n ? html`<p>${stars(s.avg)} <b>${s.avg.toFixed(1)}</b> <small class="note">average of your last ${s.n}</small>${a.n > s.n ? html` · ${a.avg.toFixed(1)} <small class="note">all ${a.n}</small>` : ''}</p>` : ''}
    ${ratingCards(ratingsOf(officialId), false)}`;
}

// ---------- Reminders (hourly) ----------
/** Monday: remind the referee managers to review the ranking. After each match: ask the coaches to rate the referee. */
export async function runOfficiatingNotices(base: string, log: (e: unknown) => void = e => console.error('Officiating notice failed:', e)) {
  let sent = 0;
  const week = weekOf(), hour = new Date(Date.now() + OFFSET).getUTCHours();
  for (const sp of officiatedSports()) if (hour >= 8 && rankingDue(sp) && !getSetting(`rank_mail:${week}:${sp}`)) {
    setSetting(`rank_mail:${week}:${sp}`, nowIso());
    const what = `${sportLabel(sp).toLowerCase()} referee ranking`;
    for (const m of managers(sp)) { await mail(m.email, `Weekly ${what}: week of ${fmtDate(`${week}T08:00:00Z`)}`, `Hello ${m.name},\n\nPlease review this week's ${what}:\n${base}/admin/rankings?sport=${sp}`,
      `<p>Hello ${strip(m.name)},</p><p>Please review this week's ${what}: move referees up or down, then save.</p>${button(`${base}/admin/rankings?sport=${sp}`, 'Review the ranking')}`, log); sent++; }
  }
  // Coaches and team managers of teams that played in the last 48 hours and haven't rated the referee yet.
  const since = new Date(Date.now() - (RATE_HOURS + 6) * 3600_000).toISOString(), now = nowIso();
  for (const f of listFixtures(`f.referee_id IS NOT NULL AND f.kickoff >= ? AND f.kickoff <= ?`, since, now)) {
    if (endOf(f) > now || deadlineOf(f) < now) continue;
    for (const entry of [f.home_team_id, f.away_team_id]) {
      const t = one<{ club_team_id: number | null }>('SELECT club_team_id FROM teams WHERE id = ?', entry)?.club_team_id;
      if (!t || one('SELECT 1 AS k FROM referee_ratings WHERE fixture_id = ? AND club_team_id = ?', f.id, t)) continue;
      const key = `rate_mail:${f.id}:${t}`; if (getSetting(key)) continue;
      setSetting(key, now);
      const staff = all<{ email: string; name: string }>(`SELECT DISTINCT u.email, u.name FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.active = 1 AND r.scope_kind = 'team' AND r.scope_id = ? AND r.role IN ('coach', 'team_manager')`, t);
      for (const s of staff) { await mail(s.email, `Rate the referee: ${f.home} v ${f.away}`, `Hello ${s.name},\n\nHow did ${f.referee} referee ${f.home} v ${f.away}? Rate them (1-5 stars, what was good, what could be better) within ${RATE_HOURS} hours of the match:\n${base}/team/rate/${f.id}/${t}`,
        `<p>Hello ${strip(s.name)},</p><p>How did <b>${strip(f.referee)}</b> referee ${strip(f.home)} v ${strip(f.away)}? Rate them within ${RATE_HOURS} hours of the match: stars, what was good, what could be better.</p>${button(`${base}/team/rate/${f.id}/${t}`, 'Rate the referee')}`, log); sent++; }
    }
  }
  return sent;
}
export function startOfficiatingNotices(base: () => string) {
  const tick = () => { runOfficiatingNotices(base()).catch(e => console.error('Officiating notices failed:', e)); };
  setTimeout(tick, 40_000); setInterval(tick, 30 * 60 * 1000);
}
