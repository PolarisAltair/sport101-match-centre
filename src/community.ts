// The community side: players, parents and the people who run a team (team managers, coaches, medics).
//
//  · Players and parents sign in to the Team page (/team) with an emailed link. A person is linked to a player by
//    email: the player's own, or a parent's. Below the club's "parent age", only a parent answers for the player.
//  · Announcements (training, match, notice) go to everyone in the team; "Will you attend?" is one tap, Yes or No,
//    and can be changed until it starts. A match announcement is the availability for that match.
//  · Coaches pick the team only from players who said Yes, and not suspended or stood down. "Start from the last
//    team" fills it from the previous match, leaving out anyone now unavailable. Once the team is sent, each
//    selected player accepts or declines (and can change their mind until kick-off).
//  · Match day: meet time and place, venue and kick-off, sent only to the selected players and the team staff.
//  · A red card blocks selection until the hearing (and then for the weeks suspended). An HIA replacement who
//    didn't come back on is shown to the medic, who confirms a failed HIA (a stand-down of the club's HIA days)
//    or a pass.
//  · Coaches see the match stats and their own team stats; a team can share with the other team what it
//    recorded about them. The two team managers of a match can message each other.
import { randomBytes, createHash } from 'node:crypto';
import { all, one, run, tx, nowIso } from './db.ts';
import { listFixtures, getFixture, rulesOf, timeline, type FixtureRow } from './derive.ts';
import { sendMail } from './mail.ts';
import { TERMS_VERSION, contactEmail } from './legal.ts';
import { SITE, TZ, fmtDateTime } from './html.ts';
import { notify, type Person } from './push.ts';
import { KINDS } from './stats.ts';
import type { Who } from './staff.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const LINK_MINUTES = 30, SESSION_DAYS = 180;
const validEmail = (e: string) => /^[^\s@<>]{1,64}@[^\s@<>]+\.[a-z]{2,}$/i.test(e) && e.length <= 200;
export const cleanEmail = (e: unknown) => { const s = String(e ?? '').trim().toLowerCase(); return s === '' ? null : validEmail(s) ? s : undefined; };
const inList = (n: number[]) => n.length ? n.map(Number).join(',') : 'NULL';

// ---------- Sign-in for players and parents ----------
export async function requestMemberLink(b: any, baseUrl: string) {
  const email = cleanEmail(b?.email);
  if (!email) throw new Error('Please enter a valid email address.');
  if (!b?.terms) throw new Error('Please accept the terms of use to continue.');
  const token = randomBytes(32).toString('base64url'), now = Date.now();
  run('DELETE FROM member_links WHERE expires_at < ?', new Date(now - 86400_000).toISOString());
  // Only people a club has listed get a link; everyone sees the same "check your email" page.
  if (!playersFor(email).length) return;
  run('INSERT INTO member_links (token_hash, email, terms_version, created_at, expires_at) VALUES (?,?,?,?,?)',
    sha(token), email, TERMS_VERSION, new Date(now).toISOString(), new Date(now + LINK_MINUTES * 60_000).toISOString());
  const link = `${baseUrl}/team/link?t=${token}`;
  await sendMail({
    to: email, subject: `Your sign-in link for your team on ${SITE}`,
    text: `Hello,\n\nUse this link to sign in to the Team page (trainings, matches, selections):\n\n${link}\n\nIt works once, for the next ${LINK_MINUTES} minutes; after that you stay signed in on this device.\nIf you didn't ask for it, ignore this email.\n\n--\n${SITE}${contactEmail() ? ` · ${contactEmail()}` : ''}\n`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:480px">
      <p style="font-weight:700;color:#0f6b45">${SITE} · Team</p><p>Hello,</p>
      <p>Tap the button to sign in to the Team page: trainings, matches and selections. It works once, for the next ${LINK_MINUTES} minutes, and then you stay signed in on this device.</p>
      <p><a href="${link}" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Sign in to the Team page</a></p>
      <p style="font-size:13px;color:#5d6a63">If you didn't ask for it, ignore this email: nothing happens unless the link is used.</p></div>`,
  });
}
export function useMemberLink(token: string) {
  const l = one('SELECT * FROM member_links WHERE token_hash = ?', sha(String(token ?? '')));
  if (!l || l.used_at || l.expires_at < nowIso()) throw new Error('This sign-in link has expired or has already been used. Please ask for a new one.');
  const session = randomBytes(32).toString('base64url'), now = nowIso();
  tx(() => {
    run('UPDATE member_links SET used_at = ? WHERE token_hash = ?', now, sha(token));
    run(`INSERT INTO members (email, terms_version, terms_accepted_at, created_at, last_seen_at) VALUES (?,?,?,?,?)
      ON CONFLICT(email) DO UPDATE SET terms_version = excluded.terms_version, terms_accepted_at = excluded.terms_accepted_at, last_seen_at = excluded.last_seen_at`,
      l.email, l.terms_version, now, now, now);
    run('INSERT INTO member_sessions (token_hash, email, created_at, expires_at) VALUES (?,?,?,?)', sha(session), l.email, now, new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString());
  });
  return session;
}
export function memberFor(token: string | undefined): string | undefined {
  if (!token) return undefined;
  const s = one('SELECT email FROM member_sessions WHERE token_hash = ? AND expires_at > ?', sha(token), nowIso());
  if (s) run('UPDATE members SET last_seen_at = ? WHERE email = ?', nowIso(), s.email);
  return s?.email;
}
export const endMemberSession = (token: string) => run('DELETE FROM member_sessions WHERE token_hash = ?', sha(token));

// ---------- Players and who speaks for them ----------
export interface PlayerRow { id: number; club_id: number; first_name: string; last_name: string; date_of_birth: string | null;
  email: string | null; parent_email: string | null; parent2_email: string | null; club_team_id: number | null; age_group_id: number | null; parent_age?: number; hia_days?: number }
export const playerName = (p: { first_name: string; last_name: string }) => `${p.first_name} ${p.last_name}`.trim();
export function ageOf(dob: string | null, on = new Date()) {
  if (!dob || !/^\d{4}-\d{2}-\d{2}/.test(dob)) return null;
  const [y, m, d] = dob.slice(0, 10).split('-').map(Number);
  let a = on.getUTCFullYear() - y;
  if (on.getUTCMonth() + 1 < m || (on.getUTCMonth() + 1 === m && on.getUTCDate() < d)) a--;
  return a;
}
/** The players this email is linked to: as the player, or as a parent. */
export function playersFor(email: string) {
  const e = email.toLowerCase();
  return all<PlayerRow & { team: string | null; club: string }>(`SELECT p.*, c.parent_age, c.hia_days, c.name AS club, t.name AS team FROM players p
    JOIN clubs c ON c.id = p.club_id LEFT JOIN club_teams t ON t.id = p.club_team_id
    WHERE p.active = 1 AND (lower(p.email) = ? OR lower(p.parent_email) = ? OR lower(p.parent2_email) = ?) ORDER BY p.first_name`, e, e, e)
    .map(p => ({ ...p, relation: (p.email ?? '').toLowerCase() === e ? 'self' as const : 'parent' as const }))
    .map(p => ({ ...p, canAnswer: answersFor(p, p.relation) }));
}
/** A parent can always answer; the player answers for themselves from the club's parent age (or with no date of birth). */
export function answersFor(p: { date_of_birth: string | null; parent_age?: number }, relation: 'self' | 'parent') {
  if (relation === 'parent') return true;
  const a = ageOf(p.date_of_birth);
  return a == null || a >= (p.parent_age ?? 18);
}
export function speaksFor(email: string, playerId: number) {
  return playersFor(email).find(p => p.id === playerId && p.canAnswer);
}
/** Who hears about a player: the player (if old enough to answer, or with an email anyway) and their parents. */
export function contactsOf(p: PlayerRow): Person[] {
  const out: Person[] = [];
  for (const [e, rel] of [[p.email, 'self'], [p.parent_email, 'parent'], [p.parent2_email, 'parent']] as const) {
    if (e) out.push({ who: `m:${e.toLowerCase()}`, email: e.toLowerCase(), name: rel === 'self' ? p.first_name : undefined });
  }
  return out;
}

// ---------- Teams and who runs them ----------
export type TeamRole = 'manager' | 'coach' | 'medic';
export const clubTeam = (id: number) => one<{ id: number; club_id: number; age_group_id: number | null; name: string; club: string; short: string; parent_age: number; hia_days: number; country: string; age_group: string | null }>(
  `SELECT t.*, c.name AS club, c.short, c.parent_age, c.hia_days, c.country, g.name AS age_group FROM club_teams t JOIN clubs c ON c.id = t.club_id LEFT JOIN age_groups g ON g.id = t.age_group_id WHERE t.id = ?`, id);
/** This person's strongest role in a team (managers and club admins: manager). */
export function teamRole(w: Who | undefined, teamId: number): TeamRole | null {
  if (!w) return null;
  const t = clubTeam(teamId); if (!t) return null;
  if (w.authority || w.clubs.includes(t.club_id) || w.teamIds.includes(teamId)) return 'manager';
  if (w.coachTeams?.includes(teamId)) return 'coach';
  if (w.medicTeams?.includes(teamId)) return 'medic';
  return null;
}
export const canRun = (r: TeamRole | null) => r === 'manager' || r === 'coach';           // announcements, selection, match day, stats
export const canMedic = (r: TeamRole | null) => r === 'manager' || r === 'medic';         // HIA, stand-downs
/** The teams this person helps run. */
export function staffTeams(w: Who | undefined) {
  if (!w) return [];
  const ids = new Set<number>([...w.teamIds, ...(w.coachTeams ?? []), ...(w.medicTeams ?? [])]);
  if (w.clubs.length) for (const t of all(`SELECT id FROM club_teams WHERE club_id IN (${inList(w.clubs)})`)) ids.add(t.id);
  if (!ids.size) return [];
  return all<{ id: number; name: string; club: string; short: string }>(`SELECT t.id, t.name, c.name AS club, c.short FROM club_teams t JOIN clubs c ON c.id = t.club_id
    WHERE t.id IN (${inList([...ids])}) ORDER BY c.name, t.name`).map(t => ({ ...t, role: teamRole(w, t.id)! }));
}
/** The team's players: those assigned to it, or (until anyone is) the whole age group. */
export function roster(teamId: number): PlayerRow[] {
  const t = clubTeam(teamId); if (!t) return [];
  const assigned = all<PlayerRow>('SELECT * FROM players WHERE club_team_id = ? AND active = 1 ORDER BY last_name, first_name', teamId);
  if (assigned.length || t.age_group_id == null) return assigned;
  return all<PlayerRow>('SELECT * FROM players WHERE club_id = ? AND age_group_id = ? AND club_team_id IS NULL AND active = 1 ORDER BY last_name, first_name', t.club_id, t.age_group_id);
}
/** Staff accounts of a team (managers, coaches, medics), for match-day messages. */
export function teamStaff(teamId: number) {
  const t = clubTeam(teamId); if (!t) return [];
  return all<{ id: number; email: string; name: string; role: string }>(`SELECT DISTINCT u.id, u.email, u.name, r.role FROM user_roles r JOIN users u ON u.id = r.user_id
    WHERE u.active = 1 AND ((r.role IN ('team_manager', 'coach', 'medic') AND r.scope_kind = 'team' AND r.scope_id = ?)
      OR (r.role = 'team_manager' AND r.scope_kind = 'group' AND r.scope_id = ?))`, teamId, t.age_group_id ?? -1);
}
const staffPeople = (teamId: number, roles = ['team_manager', 'coach', 'medic']): Person[] =>
  teamStaff(teamId).filter(s => roles.includes(s.role)).map(s => ({ who: `u:${s.id}`, email: s.email, name: s.name }));

/** The competition entries of a club team, and its matches. */
export const entriesOf = (teamId: number) => all<{ id: number }>('SELECT id FROM teams WHERE club_team_id = ?', teamId).map(e => e.id);
export function teamFixtures(teamId: number, upcomingOnly = false) {
  const e = entriesOf(teamId); if (!e.length) return [];
  return listFixtures(`(f.home_team_id IN (${inList(e)}) OR f.away_team_id IN (${inList(e)}))${upcomingOnly ? ` AND f.status != 'submitted'` : ''}`);
}
export const sideOf = (f: FixtureRow, entryId: number) => f.home_team_id === entryId ? 'home' : f.away_team_id === entryId ? 'away' : null;
export const teamOfEntry = (entryId: number) => one<{ club_team_id: number | null; club_id: number }>('SELECT club_team_id, club_id FROM teams WHERE id = ?', entryId);
/** The next match of each club team a player is in. */
export function nextMatch(teamId: number) {
  return teamFixtures(teamId, true).find(f => f.kickoff >= new Date(Date.now() - 4 * 3600_000).toISOString());
}

// ---------- Times ----------
/** "2026-11-28" + "17:30" in the site's time zone, as UTC. */
export function localToIso(day: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{1,2}:\d{2}$/.test(time)) throw new Error('Choose a date and a time.');
  const [y, mo, d] = day.split('-').map(Number), [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(guess)).reduce((a: any, p) => (a[p.type] = p.value, a), {});
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return new Date(guess - (shown - guess)).toISOString();
}

// ---------- Announcements ----------
export const KIND_NAMES: Record<string, string> = { training: 'Training', match: 'Match', notice: 'Notice' };
export function announcement(id: number) { return one('SELECT * FROM announcements WHERE id = ?', id); }
export function teamAnnouncements(teamId: number, includePast = false) {
  const since = new Date(Date.now() - (includePast ? 30 : 0.25) * 86400_000).toISOString();
  return all(`SELECT * FROM announcements WHERE club_team_id = ? AND cancelled_at IS NULL AND (starts_at IS NULL OR starts_at >= ?) ORDER BY COALESCE(starts_at, created_at)`, teamId, since);
}
export const answersOf = (annId: number) => new Map(all('SELECT player_id, answer, note, at FROM announcement_answers WHERE announcement_id = ?', annId).map(a => [a.player_id as number, a]));

export async function createAnnouncement(w: Who, teamId: number, b: any, baseUrl: string, log?: (e: unknown) => void) {
  if (!canRun(teamRole(w, teamId))) throw new Error('Only the team manager or a coach can send announcements.');
  const kind = ['training', 'match', 'notice'].includes(b?.kind) ? b.kind : 'training';
  const title = String(b?.title ?? '').trim().slice(0, 120) || (kind === 'training' ? 'Training' : '');
  if (!title) throw new Error('Give the announcement a title.');
  const startsAt = b?.day ? localToIso(String(b.day), String(b.time || '17:00')) : null;
  if (kind !== 'notice' && !startsAt) throw new Error('Choose the date and time.');
  const ask = kind === 'notice' ? (b?.ask ? 1 : 0) : 1;
  const id = Number(run(`INSERT INTO announcements (club_team_id, kind, title, starts_at, place, details, ask, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    teamId, kind, title, startsAt, String(b?.place ?? '').trim().slice(0, 160) || null, String(b?.details ?? '').trim().slice(0, 2000) || null, ask, w.name, nowIso()).lastInsertRowid);
  await tellTeam(teamId, id, baseUrl, log);
  return id;
}
/** Availability for a match: an announcement linked to the fixture (made once; sent again if asked). */
export async function askAvailability(w: Who, fixtureId: number, entryId: number, baseUrl: string, log?: (e: unknown) => void) {
  const f = getFixture(fixtureId), e = teamOfEntry(entryId);
  if (!f || !e?.club_team_id || !sideOf(f, entryId)) throw new Error('Match not found.');
  if (!canRun(teamRole(w, e.club_team_id))) throw new Error('Only the team manager or a coach can ask for availability.');
  let a = one('SELECT * FROM announcements WHERE fixture_id = ? AND entry_id = ? AND cancelled_at IS NULL', fixtureId, entryId);
  if (!a) {
    const opp = sideOf(f, entryId) === 'home' ? f.away : f.home;
    const id = Number(run(`INSERT INTO announcements (club_team_id, kind, title, starts_at, place, fixture_id, entry_id, ask, created_by, created_at) VALUES (?,?,?,?,?,?,?,1,?,?)`,
      e.club_team_id, 'match', `Match v ${opp}`, f.kickoff, f.venue, fixtureId, entryId, w.name, nowIso()).lastInsertRowid);
    a = announcement(id);
  }
  await tellTeam(e.club_team_id, a.id, baseUrl, log, true);
  return a.id as number;
}
/** Sends an announcement to the team; with onlyUnanswered, to those who haven't answered yet (a reminder). */
export async function tellTeam(teamId: number, annId: number, baseUrl: string, log?: (e: unknown) => void, onlyUnanswered = false) {
  const a = announcement(annId), t = clubTeam(teamId);
  if (!a || !t) return { pushed: 0, emailed: 0 };
  const answered = answersOf(annId);
  const people = roster(teamId).filter(p => !onlyUnanswered || !answered.has(p.id)).flatMap(p => contactsOf(p));
  const when = a.starts_at ? fmtDateTime(a.starts_at) : '';
  const body = `${a.title}${when ? ` · ${when}` : ''}${a.place ? ` · ${a.place}` : ''}${a.ask ? '. Will you be there? Answer on the Team page.' : ''}`;
  return notify(people, { title: `${t.short} ${t.name}: ${KIND_NAMES[a.kind] ?? 'Notice'}`, body, url: `/team#a${a.id}`,
    emailText: `${body}${a.details ? `\n\n${a.details}` : ''}`, subject: `${t.name}: ${a.title}${when ? `, ${when}` : ''}` }, baseUrl, log);
}
export const remindTeam = async (w: Who, teamId: number, annId: number, baseUrl: string, log?: (e: unknown) => void) => {
  if (!canRun(teamRole(w, teamId))) throw new Error('Not allowed.');
  return tellTeam(teamId, annId, baseUrl, log, true);
};
export function cancelAnnouncement(w: Who, teamId: number, annId: number) {
  if (!canRun(teamRole(w, teamId))) throw new Error('Not allowed.');
  run('UPDATE announcements SET cancelled_at = ? WHERE id = ? AND club_team_id = ?', nowIso(), annId, teamId);
}
/** A player's (or parent's) Yes / No. Changeable until it starts. */
export function answer(email: string, annId: number, playerId: number, ans: string, note?: string) {
  const a = announcement(annId);
  if (!a || a.cancelled_at || !a.ask) throw new Error('This announcement is not asking for an answer.');
  if (a.starts_at && a.starts_at < nowIso()) throw new Error('This has already started, so the answer can no longer change.');
  const p = speaksFor(email, playerId);
  if (!p) throw new Error('You can answer only for yourself or your own children.');
  if (!roster(a.club_team_id).some(x => x.id === playerId)) throw new Error('This player is not in that team.');
  if (!['yes', 'no'].includes(ans)) throw new Error('Answer Yes or No.');
  run(`INSERT INTO announcement_answers (announcement_id, player_id, answer, note, by_email, at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(announcement_id, player_id) DO UPDATE SET answer = excluded.answer, note = excluded.note, by_email = excluded.by_email, at = excluded.at`,
    annId, playerId, ans, String(note ?? '').trim().slice(0, 200) || null, email, nowIso());
}

// ---------- Who can't be picked ----------
export interface Block { kind: 'suspended' | 'hearing' | 'standdown'; text: string; until: string | null }
/** Players' current suspensions and stand-downs. */
export function blocks(playerIds: number[], on = nowIso()): Map<number, Block> {
  const out = new Map<number, Block>();
  if (!playerIds.length) return out;
  const ids = inList(playerIds);
  // Red cards, matched to the player through the team sheet of that match.
  const since = new Date(Date.parse(on) - 365 * 86400_000).toISOString();
  const reds = all(`SELECT e.id, e.fixture_id, e.at, ts.player_id, h.status AS h_status, h.finding, h.weeks, h.starts_at AS h_at
    FROM match_events e JOIN fixtures f ON f.id = e.fixture_id
    JOIN team_sheets ts ON ts.fixture_id = e.fixture_id AND ts.team_id = CASE e.team WHEN 'home' THEN f.home_team_id ELSE f.away_team_id END AND ts.shirt = e.player
    LEFT JOIN hearings h ON h.event_id = e.id
    WHERE e.type = 'card' AND json_extract(e.data, '$.colour') = 'red' AND ts.player_id IN (${ids}) AND e.at >= ?
      AND e.id NOT IN (SELECT json_extract(v.data, '$.target') FROM match_events v WHERE v.fixture_id = e.fixture_id AND v.type = 'void')`, since);
  for (const r of reds) {
    if (r.h_status === 'cancelled') continue;
    if (r.h_status === 'held') {
      if (!r.weeks || r.finding === 'not_upheld') continue;
      const until = new Date(Date.parse(r.h_at) + r.weeks * 7 * 86400_000).toISOString();
      if (until > on) out.set(r.player_id, { kind: 'suspended', text: `Suspended after a hearing (${r.weeks} week${r.weeks === 1 ? '' : 's'})`, until });
    } else out.set(r.player_id, { kind: 'hearing', text: r.h_at ? `Red card: hearing on ${fmtDateTime(r.h_at)}` : 'Red card: waiting for the hearing', until: null });
  }
  for (const s of all(`SELECT * FROM stand_downs WHERE player_id IN (${ids}) AND cleared_at IS NULL AND until > ?`, on))
    if (!out.has(s.player_id)) out.set(s.player_id, { kind: 'standdown', text: s.reason === 'hia' ? 'Stood down: failed HIA' : `Stood down${s.note ? `: ${s.note}` : ''}`, until: s.until });
  return out;
}

// ---------- HIA ----------
/** HIA replacements in the team's matches (last 30 days) where the player never came back on and no one has looked yet. */
export function hiaToCheck(teamId: number) {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const out: { eventId: string; fixture: FixtureRow; shirt: number; playerId: number | null; name: string }[] = [];
  for (const f of teamFixtures(teamId).filter(x => x.kickoff >= since && x.status !== 'scheduled')) {
    const entries = entriesOf(teamId); const side = entries.includes(f.home_team_id) ? 'home' : 'away';
    const entry = side === 'home' ? f.home_team_id : f.away_team_id;
    const tl = timeline(f);
    const returned = new Set(tl.filter(e => e.type === 'sub' && e.data.kind === 'return').map(e => e.data.ref));
    for (const e of tl.filter(x => x.type === 'sub' && x.data.kind === 'hia' && x.team === side && !returned.has(x.id))) {
      if (one('SELECT 1 AS k FROM hia_checks WHERE event_id = ?', e.id)) continue;
      const ts = one('SELECT player_id, player_name FROM team_sheets WHERE fixture_id = ? AND team_id = ? AND shirt = ?', f.id, entry, e.data.off);
      out.push({ eventId: e.id, fixture: f, shirt: e.data.off, playerId: ts?.player_id ?? null, name: ts?.player_name ?? `#${e.data.off}` });
    }
  }
  return out;
}
export function checkHia(w: Who, teamId: number, eventId: string, outcome: string) {
  if (!canMedic(teamRole(w, teamId))) throw new Error('Only the team medic or manager can record HIA outcomes.');
  const c = hiaToCheck(teamId).find(x => x.eventId === eventId);
  if (!c) throw new Error('That HIA has already been recorded.');
  if (!['failed', 'passed'].includes(outcome)) throw new Error('Choose failed or passed.');
  const days = clubTeam(teamId)!.hia_days ?? 14;
  tx(() => {
    run('INSERT INTO hia_checks (event_id, fixture_id, player_id, outcome, by_name, at) VALUES (?,?,?,?,?,?)', eventId, c.fixture.id, c.playerId, outcome, w.name, nowIso());
    if (outcome === 'failed' && c.playerId) {
      const from = c.fixture.kickoff.slice(0, 10);
      run(`INSERT INTO stand_downs (player_id, reason, fixture_id, event_id, starts_on, until, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)`,
        c.playerId, 'hia', c.fixture.id, eventId, from, new Date(Date.parse(c.fixture.kickoff) + days * 86400_000).toISOString(), w.name, nowIso());
    }
  });
}
export function addStandDown(w: Who, teamId: number, b: any) {
  if (!canMedic(teamRole(w, teamId))) throw new Error('Only the team medic or manager can stand a player down.');
  const pid = Number(b?.player), days = Math.round(Number(b?.days));
  if (!roster(teamId).some(p => p.id === pid)) throw new Error('Choose a player from the team.');
  if (!(days >= 1 && days <= 365)) throw new Error('Days must be 1 to 365.');
  const reason = b?.reason === 'hia' ? 'hia' : 'other';
  run(`INSERT INTO stand_downs (player_id, reason, starts_on, until, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)`, pid, reason,
    nowIso().slice(0, 10), new Date(Date.now() + days * 86400_000).toISOString(), String(b?.note ?? '').trim().slice(0, 120) || null, w.name, nowIso());
}
export function clearStandDown(w: Who, teamId: number, id: number) {
  if (!canMedic(teamRole(w, teamId))) throw new Error('Only the team medic or manager can clear a stand-down.');
  const s = one('SELECT s.* FROM stand_downs s JOIN players p ON p.id = s.player_id WHERE s.id = ?', id);
  if (!s || !roster(teamId).some(p => p.id === s.player_id)) throw new Error('Not found.');
  run('UPDATE stand_downs SET cleared_at = ?, cleared_by = ? WHERE id = ?', nowIso(), w.name, id);
}
export const activeStandDowns = (teamId: number) => {
  const ids = roster(teamId).map(p => p.id);
  return ids.length ? all(`SELECT s.*, p.first_name, p.last_name FROM stand_downs s JOIN players p ON p.id = s.player_id WHERE s.player_id IN (${inList(ids)}) AND s.cleared_at IS NULL AND s.until > ? ORDER BY s.until`, nowIso()) : [];
};

// ---------- Selection ----------
export interface MatchCtx { f: FixtureRow; entryId: number; side: 'home' | 'away'; teamId: number; role: TeamRole | null; opp: string }
export function matchCtx(w: Who | undefined, fixtureId: number, entryId: number): MatchCtx | null {
  const f = getFixture(fixtureId); const e = teamOfEntry(entryId);
  if (!f || !e?.club_team_id) return null;
  const side = sideOf(f, entryId); if (!side) return null;
  return { f, entryId, side, teamId: e.club_team_id, role: teamRole(w, e.club_team_id), opp: side === 'home' ? f.away : f.home };
}
const recorded = (fixtureId: number) => !!one('SELECT 1 AS k FROM match_events WHERE fixture_id = ? LIMIT 1', fixtureId);
export const availabilityAnn = (fixtureId: number, entryId: number) => one('SELECT * FROM announcements WHERE fixture_id = ? AND entry_id = ? AND cancelled_at IS NULL', fixtureId, entryId);
/** Each player of the team for this match: their answer, block and place in the team. */
export function matchPlayers(c: MatchCtx) {
  const ann = availabilityAnn(c.f.id, c.entryId);
  const ans = ann ? answersOf(ann.id) : new Map();
  const players = roster(c.teamId);
  const b = blocks(players.map(p => p.id), c.f.kickoff);
  const sheet = new Map(all('SELECT player_id, shirt, starter FROM team_sheets WHERE fixture_id = ? AND team_id = ? AND player_id IS NOT NULL', c.f.id, c.entryId).map(s => [s.player_id as number, s]));
  const conf = new Map(all('SELECT * FROM selection_answers WHERE fixture_id = ?', c.f.id).map(s => [s.player_id as number, s]));
  return players.map(p => ({ p, answer: (ans.get(p.id)?.answer ?? null) as string | null, note: ans.get(p.id)?.note ?? null, block: b.get(p.id) ?? null,
    shirt: sheet.get(p.id)?.shirt ?? null, confirm: conf.get(p.id) ?? null }));
}
const pickable = (x: { answer: string | null; block: Block | null }) => x.answer === 'yes' && !x.block;

/** Saves the team: only players who said Yes and aren't blocked. Shirt numbers per player (fields p<id>). */
export function saveSelection(w: Who, c: MatchCtx, b: any) {
  if (!canRun(c.role)) throw new Error('Only the team manager or a coach can pick the team.');
  if (recorded(c.f.id)) throw new Error('The match has been recorded, so the team is fixed.');
  const r = rulesOf(c.f); const max = r.squad.starters + r.squad.bench;
  const ok = new Map(matchPlayers(c).filter(pickable).map(x => [x.p.id, x.p]));
  const rows: { shirt: number; p: PlayerRow }[] = []; const used = new Map<number, string>();
  for (const [k, v] of Object.entries(b ?? {})) {
    const m = k.match(/^p(\d+)$/); if (!m || String(v).trim() === '') continue;
    const p = ok.get(Number(m[1])); if (!p) throw new Error('Only players who are available can be picked.');
    const shirt = Number(String(v).trim());
    if (!Number.isInteger(shirt) || shirt < 1 || shirt > max) throw new Error(`Shirt numbers are 1 to ${max} (${playerName(p)}).`);
    if (used.has(shirt)) throw new Error(`#${shirt} is given to both ${used.get(shirt)} and ${playerName(p)}.`);
    used.set(shirt, playerName(p)); rows.push({ shirt, p });
  }
  tx(() => {
    run('DELETE FROM team_sheets WHERE fixture_id = ? AND team_id = ?', c.f.id, c.entryId);
    for (const x of rows) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id) VALUES (?,?,?,?,?,?)',
      c.f.id, c.entryId, x.shirt, playerName(x.p), x.shirt <= r.squad.starters ? 1 : 0, x.p.id);
    // Anyone taken out of the team no longer has a place to accept.
    run(`DELETE FROM selection_answers WHERE fixture_id = ? AND player_id IN (${inList(roster(c.teamId).map(p => p.id))}) AND player_id NOT IN (${inList(rows.map(x => x.p.id))})`, c.f.id);
  });
  return rows.length;
}
/** The team from this club team's previous match, keeping only players who are available now. */
export function startFromLast(w: Who, c: MatchCtx) {
  if (!canRun(c.role)) throw new Error('Only the team manager or a coach can pick the team.');
  if (recorded(c.f.id)) throw new Error('The match has been recorded, so the team is fixed.');
  const entries = entriesOf(c.teamId);
  const prev = one(`SELECT ts.fixture_id, ts.team_id FROM team_sheets ts JOIN fixtures fx ON fx.id = ts.fixture_id
    WHERE ts.team_id IN (${inList(entries)}) AND ts.fixture_id != ? AND fx.kickoff < ? AND ts.player_id IS NOT NULL
    GROUP BY ts.fixture_id ORDER BY fx.kickoff DESC LIMIT 1`, c.f.id, c.f.kickoff);
  if (!prev) throw new Error('There is no previous team to start from.');
  const now = new Map(matchPlayers(c).map(x => [x.p.id, x]));
  const kept: Record<string, string> = {}; const left: string[] = [];
  for (const s of all('SELECT player_id, shirt, player_name FROM team_sheets WHERE fixture_id = ? AND team_id = ? AND player_id IS NOT NULL ORDER BY shirt', prev.fixture_id, prev.team_id)) {
    const x = now.get(s.player_id);
    if (x && pickable(x)) kept[`p${s.player_id}`] = String(s.shirt);
    else left.push(`${s.player_name} (${!x ? 'no longer in the team' : x.block ? x.block.text.toLowerCase() : x.answer === 'no' ? 'not available' : 'no answer yet'})`);
  }
  const n = saveSelection(w, c, kept);
  return { kept: n, left };
}
/** Tells each newly selected player (and their parents), and the team staff: accept or decline on the Team page. */
export async function publishTeam(w: Who, c: MatchCtx, baseUrl: string, log?: (e: unknown) => void) {
  if (!canRun(c.role)) throw new Error('Only the team manager or a coach can send the team.');
  const sheet = all('SELECT ts.player_id, ts.shirt, ts.starter FROM team_sheets ts WHERE fixture_id = ? AND team_id = ? AND player_id IS NOT NULL ORDER BY shirt', c.f.id, c.entryId);
  if (!sheet.length) throw new Error('Pick the team first.');
  const now = nowIso();
  run(`INSERT INTO selections (fixture_id, entry_id, published_at, published_by) VALUES (?,?,?,?)
    ON CONFLICT(fixture_id, entry_id) DO UPDATE SET published_at = excluded.published_at, published_by = excluded.published_by`, c.f.id, c.entryId, now, w.name);
  // Suspended or stood-down players are never told they're picked.
  const blocked = blocks(sheet.map(s => s.player_id), c.f.kickoff);
  const fresh = sheet.filter(s => !blocked.has(s.player_id) && !one('SELECT told_at FROM selection_answers WHERE fixture_id = ? AND player_id = ? AND told_at IS NOT NULL', c.f.id, s.player_id));
  let sent = 0;
  for (const s of fresh) {
    const p = one<PlayerRow>('SELECT * FROM players WHERE id = ?', s.player_id)!;
    run(`INSERT INTO selection_answers (fixture_id, player_id, told_at) VALUES (?,?,?) ON CONFLICT(fixture_id, player_id) DO UPDATE SET told_at = excluded.told_at`, c.f.id, s.player_id, now);
    const what = `${p.first_name} is picked for the match v ${c.opp}, ${fmtDateTime(c.f.kickoff)}${c.f.venue ? `, ${c.f.venue}` : ''}: #${s.shirt}${s.starter ? ' (starting)' : ' (replacement)'}.`;
    await notify(contactsOf(p), { title: `Selected: v ${c.opp}`, body: `${what} Accept or decline on the Team page.`, url: `/team#f${c.f.id}`,
      subject: `Selected: ${playerName(p)} v ${c.opp}`, emailText: `${what}\n\nPlease accept or decline on the Team page. You can change the answer until kick-off if things change.` }, baseUrl, log);
    sent++;
  }
  return { told: sent, total: sheet.length, skipped: sheet.filter(s => blocked.has(s.player_id)).length };
}
/** A selected player's (or parent's) accept / decline. Changeable until kick-off. */
export async function answerSelection(email: string, fixtureId: number, playerId: number, ans: string, baseUrl: string, log?: (e: unknown) => void) {
  const f = getFixture(fixtureId); if (!f) throw new Error('Match not found.');
  if (f.kickoff < nowIso() || f.status !== 'scheduled') throw new Error('The match has started, so the answer can no longer change.');
  const p = speaksFor(email, playerId); if (!p) throw new Error('You can answer only for yourself or your own children.');
  const s = one('SELECT * FROM selection_answers WHERE fixture_id = ? AND player_id = ? AND told_at IS NOT NULL', fixtureId, playerId);
  if (!s) throw new Error('This player is not in the team for that match.');
  if (!['accepted', 'declined'].includes(ans)) throw new Error('Accept or decline.');
  const before = s.answer;
  run('UPDATE selection_answers SET answer = ?, by_email = ?, at = ? WHERE fixture_id = ? AND player_id = ?', ans, email, nowIso(), fixtureId, playerId);
  // A change of mind (or a decline) matters to the coach: tell the team staff.
  if (ans === 'declined' || (before && before !== ans)) {
    const entry = one('SELECT team_id FROM team_sheets WHERE fixture_id = ? AND player_id = ?', fixtureId, playerId)?.team_id;
    const team = entry ? teamOfEntry(entry)?.club_team_id : null;
    if (team) await notify(staffPeople(team, ['team_manager', 'coach']), { title: `${playerName(p)} ${ans === 'declined' ? 'declined' : 'now accepts'}`,
      body: `${playerName(p)} ${ans === 'declined' ? 'can no longer play' : 'can play after all'} v ${f.home_team_id === entry ? f.away : f.home}, ${fmtDateTime(f.kickoff)}.`, url: `/team/m/${fixtureId}/${entry}` }, baseUrl, log);
  }
}

// ---------- Match day ----------
export async function sendMatchday(w: Who, c: MatchCtx, b: any, baseUrl: string, log?: (e: unknown) => void) {
  if (!canRun(c.role)) throw new Error('Only the team manager or a coach can send match-day details.');
  if (c.f.status === 'submitted') throw new Error('This match is over.');
  const meetAt = b?.meet ? localToIso(dayIn(c.f.kickoff), String(b.meet)) : null;
  const place = String(b?.place ?? '').trim().slice(0, 160) || null, notes = String(b?.notes ?? '').trim().slice(0, 1500) || null;
  run(`INSERT INTO selections (fixture_id, entry_id, meet_at, meet_place, matchday_notes, matchday_sent_at, matchday_sent_by) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(fixture_id, entry_id) DO UPDATE SET meet_at = excluded.meet_at, meet_place = excluded.meet_place, matchday_notes = excluded.matchday_notes,
      matchday_sent_at = excluded.matchday_sent_at, matchday_sent_by = excluded.matchday_sent_by`, c.f.id, c.entryId, meetAt, place, notes, nowIso(), w.name);
  const picked = all<PlayerRow>(`SELECT p.* FROM team_sheets ts JOIN players p ON p.id = ts.player_id WHERE ts.fixture_id = ? AND ts.team_id = ?`, c.f.id, c.entryId)
    .filter(p => one('SELECT answer FROM selection_answers WHERE fixture_id = ? AND player_id = ?', c.f.id, p.id)?.answer !== 'declined');
  const people = [...picked.flatMap(contactsOf), ...staffPeople(c.teamId)];
  const text = matchdayText(c.f, { meet_at: meetAt, meet_place: place, matchday_notes: notes });
  return notify(people, { title: `Match day: v ${c.opp}`, body: text.split('\n')[0], url: `/team#f${c.f.id}`, subject: `Match day: v ${c.opp}, ${fmtDateTime(c.f.kickoff)}`, emailText: text }, baseUrl, log);
}
export const dayIn = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
export const timeIn = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export function matchdayText(f: FixtureRow, s: { meet_at: string | null; meet_place: string | null; matchday_notes: string | null }) {
  return [`Kick-off ${fmtDateTime(f.kickoff)}${f.venue ? ` at ${f.venue}` : ''}.`,
    s.meet_at ? `Meet at ${timeIn(s.meet_at)}${s.meet_place ? `, ${s.meet_place}` : ''}.` : s.meet_place ? `Meet: ${s.meet_place}.` : '',
    s.matchday_notes ?? ''].filter(Boolean).join('\n');
}
export const selectionOf = (fixtureId: number, entryId: number) => one('SELECT * FROM selections WHERE fixture_id = ? AND entry_id = ?', fixtureId, entryId);

// ---------- Stats for coaches ----------
/** Clubs a staff account records for (from their roles). */
export function clubsOfUser(userId: number | null | undefined): number[] {
  if (!userId) return [];
  const out = new Set<number>();
  for (const r of all('SELECT role, scope_kind, scope_id FROM user_roles WHERE user_id = ?', userId)) {
    if (r.scope_kind === 'club') out.add(r.scope_id);
    else if (r.scope_kind === 'team') { const t = one('SELECT club_id FROM club_teams WHERE id = ?', r.scope_id); if (t) out.add(t.club_id); }
    else if (r.scope_kind === 'group') { const g = one('SELECT club_id FROM age_groups WHERE id = ?', r.scope_id); if (g) out.add(g.club_id); }
  }
  return [...out];
}
/** Team stats this team may see for a match: everything its own club recorded, and what the other club shared about it. */
export function teamStatsFor(c: MatchCtx) {
  const myClub = teamOfEntry(c.entryId)!.club_id;
  const oppEntry = c.side === 'home' ? c.f.away_team_id : c.f.home_team_id;
  const oppClub = teamOfEntry(oppEntry)?.club_id;
  const shared = !!selectionOf(c.f.id, oppEntry)?.share_stats;
  const rows = all(`SELECT * FROM match_stats WHERE fixture_id = ? AND deleted_at IS NULL AND kind IN (${Object.keys(KINDS).map(k => `'${k}'`).join(',')})`, c.f.id);
  const clubCache = new Map<number, number[]>();
  const clubsOf = (u: number | null) => { if (!u) return []; if (!clubCache.has(u)) clubCache.set(u, clubsOfUser(u)); return clubCache.get(u)!; };
  const mine = rows.filter(r => clubsOf(r.user_id).includes(myClub));
  const theirs = shared && oppClub ? rows.filter(r => r.team === c.side && clubsOf(r.user_id).includes(oppClub) && !clubsOf(r.user_id).includes(myClub)) : [];
  const tally = (list: any[], team: string) => Object.fromEntries(Object.entries(KINDS).map(([k, K]) => {
    const rs = list.filter(r => r.team === team && r.kind === k);
    const good = rs.filter(r => (K.good as readonly string[]).includes(r.outcome)).length;
    return [k, { total: rs.length, good, outcomes: Object.fromEntries(Object.keys(K.outcomes).map(o => [o, rs.filter(r => r.outcome === o).length])) }];
  }));
  return { mine: { us: tally(mine, c.side), them: tally(mine, c.side === 'home' ? 'away' : 'home'), n: mine.length },
    shared: theirs.length ? { us: tally(theirs, c.side), n: theirs.length } : null,
    iShare: !!selectionOf(c.f.id, c.entryId)?.share_stats, oppShares: shared };
}
export function setShare(w: Who, c: MatchCtx, on: boolean) {
  if (!canRun(c.role)) throw new Error('Only the team manager or a coach can share stats.');
  run(`INSERT INTO selections (fixture_id, entry_id, share_stats) VALUES (?,?,?) ON CONFLICT(fixture_id, entry_id) DO UPDATE SET share_stats = excluded.share_stats`, c.f.id, c.entryId, on ? 1 : 0);
}

// ---------- The two team managers' messages ----------
export const canChat = (c: MatchCtx | null) => !!c && c.role === 'manager';
export const messages = (fixtureId: number) => all('SELECT * FROM fixture_messages WHERE fixture_id = ? ORDER BY at, id', fixtureId);
export async function postMessage(w: Who, c: MatchCtx, body: string, baseUrl: string, log?: (e: unknown) => void) {
  if (!canChat(c)) throw new Error('Only the team managers of the two teams can message here.');
  const text = String(body ?? '').trim().slice(0, 1000);
  if (!text) throw new Error('Write a message first.');
  const last = one('SELECT at FROM fixture_messages WHERE fixture_id = ? AND entry_id = ? ORDER BY at DESC LIMIT 1', c.f.id, c.entryId)?.at;
  run('INSERT INTO fixture_messages (fixture_id, entry_id, user_id, name, body, at) VALUES (?,?,?,?,?,?)', c.f.id, c.entryId, w.userId ?? null, w.name, text, nowIso());
  // Tell the other team's managers (at most every 10 minutes per side, so a conversation isn't a flood of emails).
  if (last && Date.now() - Date.parse(last) < 10 * 60_000) return;
  const oppEntry = c.side === 'home' ? c.f.away_team_id : c.f.home_team_id;
  const oppTeam = teamOfEntry(oppEntry)?.club_team_id;
  const people: Person[] = oppTeam ? staffPeople(oppTeam, ['team_manager']) : [];
  const club = teamOfEntry(oppEntry)?.club_id;
  if (club) for (const u of all(`SELECT u.id, u.email, u.name FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role = 'club_admin' AND r.scope_id = ? AND u.active = 1`, club))
    if (!people.length) people.push({ who: `u:${u.id}`, email: u.email, name: u.name });
  await notify(people, { title: `Message from ${w.name} (${c.side === 'home' ? c.f.home : c.f.away})`, body: text.slice(0, 140), url: `/team/m/${c.f.id}/${oppEntry}#chat`,
    subject: `Message about ${c.f.home} v ${c.f.away}`, emailText: `${w.name} wrote about ${c.f.home} v ${c.f.away} (${fmtDateTime(c.f.kickoff)}):\n\n${text}` }, baseUrl, log);
}

// ---------- Players on the Team page ----------
/** Everything a player or parent sees: per player, the open announcements, selections and the next match. */
export function memberView(email: string) {
  const now = nowIso();
  return playersFor(email).map(p => {
    const teamId = p.club_team_id ?? (p.age_group_id != null ? one('SELECT id FROM club_teams WHERE club_id = ? AND age_group_id = ? ORDER BY id LIMIT 1', p.club_id, p.age_group_id)?.id : null);
    const anns = teamId ? teamAnnouncements(teamId).filter(a => roster(teamId).some(x => x.id === p.id)).map(a => ({ a, mine: answersOf(a.id).get(p.id) ?? null })) : [];
    const picked = all(`SELECT s.*, ts.shirt, ts.starter, ts.team_id FROM selection_answers s JOIN fixtures f ON f.id = s.fixture_id
      JOIN team_sheets ts ON ts.fixture_id = s.fixture_id AND ts.player_id = s.player_id
      WHERE s.player_id = ? AND s.told_at IS NOT NULL AND f.status != 'submitted' AND f.kickoff > ? ORDER BY f.kickoff`, p.id, new Date(Date.parse(now) - 4 * 3600_000).toISOString())
      .map(s => ({ s, f: getFixture(s.fixture_id)!, day: selectionOf(s.fixture_id, s.team_id) }));
    return { p, teamId, team: teamId ? clubTeam(teamId) : null, anns, picked, block: blocks([p.id]).get(p.id) ?? null };
  });
}

// ---------- Team list and contacts ----------
/** Ticks which club players are in the team and stores their sign-in emails (player, parent, second parent). */
export function saveRoster(w: Who, teamId: number, b: any) {
  if (teamRole(w, teamId) !== 'manager') throw new Error('Only the team manager can change the team list.');
  const t = clubTeam(teamId)!;
  const players = all<PlayerRow>('SELECT * FROM players WHERE club_id = ? AND active = 1', t.club_id);
  let n = 0;
  tx(() => {
    for (const p of players) {
      if (!(`e${p.id}` in (b ?? {}))) continue;   // not on the form (another age group)
      const emails = ['e', 'pe', 'pf'].map(k => cleanEmail(b[`${k}${p.id}`]));
      if (emails.some(e => e === undefined)) throw new Error(`Check the emails of ${playerName(p)}.`);
      const inTeam = !!b[`in${p.id}`];
      const team = inTeam ? teamId : p.club_team_id === teamId ? null : p.club_team_id;
      run('UPDATE players SET email = ?, parent_email = ?, parent2_email = ?, club_team_id = ? WHERE id = ?', emails[0], emails[1], emails[2], team, p.id);
      if (inTeam) n++;
    }
  });
  return `Team list saved: ${n} players.`;
}
export function saveClubTeamSettings(w: Who, teamId: number, b: any) {
  const t = clubTeam(teamId)!;
  if (!(w.authority || w.clubs.includes(t.club_id))) throw new Error('Only a club administrator can change club settings.');
  const age = Math.round(Number(b?.parent_age)), days = Math.round(Number(b?.hia_days));
  if (!(age >= 0 && age <= 25)) throw new Error('The age players answer for themselves must be 0 to 25.');
  if (!(days >= 1 && days <= 90)) throw new Error('HIA stand-down must be 1 to 90 days.');
  run('UPDATE clubs SET parent_age = ?, hia_days = ? WHERE id = ?', age, days, t.club_id);
  if (/^[A-Z]{3}$/.test(String(b.country ?? ''))) run('UPDATE clubs SET country = ? WHERE id = ?', String(b.country), t.club_id);
  return 'Club settings saved.';
}

// ---------- Coaches and medics, added by the team manager ----------
export async function addTeamStaff(w: Who, teamId: number, b: any, baseUrl: string) {
  if (teamRole(w, teamId) !== 'manager') throw new Error('Only the team manager can add coaches and medics.');
  const role = b?.role === 'medic' ? 'medic' : 'coach';
  const { ensureUser, grantRole, emailPasswordLink } = await import('./staff.ts');
  const u = ensureUser(b?.email, b?.name);
  grantRole(w, u.id, role, 'team', teamId);
  if (!u.isNew) return `${role === 'coach' ? 'Coach' : 'Medic'} added. They see the team next time they sign in.`;
  const r = await emailPasswordLink(u.id, 'invite', baseUrl, w.name);
  return r.sent ? `Added and invited by email to choose a password.` : `Added, but the invite email could not be sent: send them this link: ${r.link}`;
}
export async function removeTeamStaff(w: Who, teamId: number, roleId: number) {
  if (teamRole(w, teamId) !== 'manager') throw new Error('Only the team manager can remove coaches and medics.');
  const r = one(`SELECT * FROM user_roles WHERE id = ? AND role IN ('coach', 'medic') AND scope_kind = 'team' AND scope_id = ?`, roleId, teamId);
  if (!r) throw new Error('Not found.');
  const { removeRole } = await import('./staff.ts');
  removeRole(w, roleId);
  return 'Removed.';
}
export const teamStaffRoles = (teamId: number) => all(`SELECT r.id, r.role, u.name, u.email, u.last_login_at FROM user_roles r JOIN users u ON u.id = r.user_id
  WHERE r.role IN ('coach', 'medic') AND r.scope_kind = 'team' AND r.scope_id = ? ORDER BY r.role, u.name`, teamId);
