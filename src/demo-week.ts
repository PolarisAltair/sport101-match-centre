// A fresh week of demo data, to show the platform working end to end. Everything is fictitious and listed in
// settings ('demo_event'), so "remove" takes exactly this away again.
//
//   node --disable-warning=ExperimentalWarning src/demo-week.ts add [tournament day YYYY-MM-DD]   (default 2026-11-28)
//   node --disable-warning=ExperimentalWarning src/demo-week.ts today [HH:MM]   one more match today (stats + ref mic test)
//   node --disable-warning=ExperimentalWarning src/demo-week.ts fourth [HH:MM]  a 15s match today recorded by demo.ref01 on the 4th Official app
//   node --disable-warning=ExperimentalWarning src/demo-week.ts netball [HH:MM] a netball match today umpired (recorded) by demo.ref01
//   node --disable-warning=ExperimentalWarning src/demo-week.ts basketball [HH:MM] a basketball game today recorded by demo.ref01
//   node --disable-warning=ExperimentalWarning src/demo-week.ts football [HH:MM]   a football match today refereed (recorded) by demo.ref01
//   node --disable-warning=ExperimentalWarning src/demo-week.ts cricket [HH:MM]    a cricket match today scored by demo.ref01
//   node --disable-warning=ExperimentalWarning src/demo-week.ts remove
//
// Adds:
//  · the youth sevens tournament day (src/demo-event.ts: 16 schools, 4 competitions, 5 pitches, 14 referees);
//  · a club league with six clubs: a 15s competition (Saturday and Wednesday nights) and a 7s competition
//    (Thursday nights). The rounds before this week are played: results, cards and match stats. The rounds this
//    week and next are scheduled with referees;
//  · a match stats official (staff sign-in) appointed to the played league matches, next week's 15s matches
//    and the first matches on Pitch 1 of the tournament;
//  · Match Comms switched on for a few matches (each league's headline match and Pitch 1 at the tournament);
//  · sponsors with logos for both events (the overlay, match pages and QR signs use them);
//  · the referee manager login (demo.refmanager@example.com);
//  · schools across sports (src/demo-schools.ts): netball, basketball, football, cricket, a played rugby round, athletics and swimming placings,
//    all under "Schools Sports Demo", for the school rankings (/schools).
import { syncOfficialSports } from './staff.ts';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { TERMS_VERSION } from './legal.ts';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPin } from './auth.ts';
import { all, one, run, nowIso, tx } from './db.ts';
import { RUGBY_UNION_15S, RUGBY_SEVENS } from './ruleset.ts';
import { getSetting, setSetting } from './viewers.ts';
import { addDemoExtras, DEMO_STAFF_MORE, addDemoOfficiating, DEMO_TOUR_MANAGER, DEMO_NETBALL_MANAGER, DEMO_FEDERATION } from './demo-extras.ts';
import { addDemoSchools, addNetballToday, DEMO_SCHOOLS_ADMIN } from './demo-schools.ts';
import { addDemo, addDemoManager, removeDemo, DEMO_EVENT, DEMO_PIN, DEMO_MANAGER, type Made } from './demo-event.ts';

export const LEAGUE_EVENT = 'Club League Demo 2026';
export const DEMO_STATS = { email: 'demo.stats@example.com', name: 'Demo Stats Official', password: 'Stats-123456' };

const CLUBS: [string, string, string, string][] = [
  ['Marina Falcons RFC', 'MFAL', 'Dubai', '#1e88e5'], ['Saadiyat Sharks RFC', 'SSHK', 'Abu Dhabi', '#1b2a4a'],
  ['Hatta Hawks RFC', 'HHAW', 'Dubai', '#d32f2f'], ['Jumeirah Jets RFC', 'JJET', 'Dubai', '#111111'],
  ['Al Ain Oryx RFC', 'AAOR', 'Al Ain', '#2e7d32'], ['Sharjah Scorpions RFC', 'SSCO', 'Sharjah', '#f2b705'],
];
const FIRST = ['Omar', 'James', 'Liam', 'Tevita', 'Rashid', 'Callum', 'Pieter', 'Sami', 'Ben', 'Josh', 'Ahmed', 'Ruan', 'Finn', 'Kofi', 'Marco', 'Tom',
  'Viliami', 'Hamza', 'Dan', 'Niko', 'Jack', 'Yusuf', 'Sean', 'Matt', 'Karim', 'Joe', 'Eoin', 'Luke', 'Sione', 'Rory'];
const LAST = ['Haddad', 'Walker', 'Botha', 'Fifita', 'Al Mansoori', 'Reid', 'du Plessis', 'Nasser', 'Clarke', 'Murray', 'Kassem', 'van Wyk', 'Byrne',
  'Mensah', 'Rossi', 'Price', 'Tonga', 'Saleh', 'Evans', 'Petrov', 'Hughes', 'Kareem', 'Doyle', 'Naidoo', 'Fraser', 'Moana', 'Quinn', 'Brady'];
const SPONSORS: Record<string, [string, string, string, string][]> = {   // name, url, tier, logo file
  [DEMO_EVENT]: [['Oasis Water', 'https://example.com/oasis', 'headline', 'oasis-water.png'], ['Falcon Sports', 'https://example.com/falcon', 'partner', 'falcon-sports.png'],
    ['DuneLink', 'https://example.com/dunelink', 'partner', 'dunelink.png'], ['Palm Physio', 'https://example.com/palm', 'partner', 'palm-physio.png']],
  [LEAGUE_EVENT]: [['Marina Motors', 'https://example.com/marina', 'headline', 'marina-motors.png'], ['Saffron Kitchen', 'https://example.com/saffron', 'partner', 'saffron-kitchen.png'],
    ['Palm Physio', 'https://example.com/palm', 'partner', 'palm-physio.png']],
};
const ASSETS = join(dirname(fileURLToPath(import.meta.url)), 'demo-assets');

/** HH:MM on a day in Dubai (UTC+4) as a UTC time. */
const dubai = (day: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), h - 4, m)).toISOString();
};
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
function rng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; }
/** Round robin pairings for an even number of teams (circle method). */
function roundRobin<T>(teams: T[]) {
  const ids = [...teams], rounds: [T, T][][] = [];
  for (let r = 0; r < ids.length - 1; r++) {
    rounds.push(Array.from({ length: ids.length / 2 }, (_, i) => (r % 2 ? [ids[ids.length - 1 - i], ids[i]] : [ids[i], ids[ids.length - 1 - i]]) as [T, T]));
    ids.splice(1, 0, ids.pop()!);
  }
  return rounds;
}

type Fmt = '15s' | '7s';
/** A played match as the referee's app and the stats official's app would upload it. */
function playMatch(fid: number, fmt: Fmt, seed: number, refId: number, statsUser: number) {
  const rnd = rng(seed);
  const f = one('SELECT kickoff FROM fixtures WHERE id = ?', fid);
  const base = Date.parse(f.kickoff);
  const half = fmt === '15s' ? 40 : 7, gap = fmt === '15s' ? 15 : 2, squad = fmt === '15s' ? 15 : 7, bench = fmt === '15s' ? 23 : 12;
  const at = (period: number, min: number) => new Date(base + ((period - 1) * (half + gap) + min) * 60_000).toISOString();
  let seq = 0;
  const ev = (type: string, period: number, min: number, team: string | null = null, player: number | null = null, data: object = {}) =>
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), fid, seq++, type, team, player, JSON.stringify(data), period, Math.round(min * 60_000), at(period, min), 'demo', refId, nowIso());
  const stat = (team: string, kind: string, outcome: string, period: number, min: number) =>
    run(`INSERT INTO match_stats (fixture_id, team, kind, outcome, period, player, at, user_id, by_name, device, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      fid, team, kind, outcome, period, null, at(period, min), statsUser, DEMO_STATS.name, 'demo', nowIso());
  const strength = 0.35 + rnd() * 0.3;   // the home side's share of the play
  const side = () => (rnd() < strength ? 'away' : 'home');
  for (const period of [1, 2]) {
    ev('period_start', period, 0);
    // Scores and cards
    let t = 1 + rnd() * (fmt === '15s' ? 5 : 1.5);
    while (t < half - 0.5) {
      const team = rnd() < 1 - strength ? 'home' : 'away', r = rnd();
      if (r < (fmt === '15s' ? 0.42 : 0.7)) {
        ev('score', period, t, team, 1 + Math.floor(rnd() * squad), { kind: 'try' });
        if (rnd() < 0.65) ev('score', period, Math.min(t + (fmt === '15s' ? 1.2 : 0.4), half), team, fmt === '15s' ? 10 : 3, { kind: 'conversion' });
        else ev('conversion_missed', period, Math.min(t + (fmt === '15s' ? 1.2 : 0.4), half), team, fmt === '15s' ? 10 : 3);
      } else if (r < (fmt === '15s' ? 0.74 : 0.78) && fmt === '15s') ev('score', period, t, team, 10, { kind: 'penalty_goal' });
      else if (r < 0.84) ev('card', period, t, team, 1 + Math.floor(rnd() * squad), { colour: 'yellow', reason: rnd() < 0.5 ? 'Repeated infringements' : 'Deliberate knock-on' });
      else if (period === 2) ev('sub', period, t, team, null, { off: 1 + Math.floor(rnd() * squad), on: squad + 1 + Math.floor(rnd() * (bench - squad)), kind: 'tactical' });
      t += fmt === '15s' ? 3 + rnd() * 6 : 1 + rnd() * 1.6;
    }
    // Match stats: set pieces and where play is (a zone change every few minutes, always one zone on).
    const n = fmt === '15s' ? { m_lineout: 7, m_scrum: 6, m_ruck: 34, m_maul: 3 } : { m_lineout: 2, m_scrum: 2, m_ruck: 9, m_maul: 0 };
    for (const [kind, count] of Object.entries(n)) for (let i = 0; i < count; i++) {
      const team = side(); const won = rnd() < (kind === 'm_ruck' ? 0.94 : kind === 'm_lineout' ? 0.82 : kind === 'm_maul' ? 0.7 : 0.88);
      stat(team, kind, won ? 'won' : 'lost', period, 0.2 + rnd() * (half - 0.4));
    }
    for (const [kind, count] of [['m_kick', fmt === '15s' ? 14 : 3], ['m_break', fmt === '15s' ? 4 : 3], ['m_error', fmt === '15s' ? 7 : 3]] as const)
      for (let i = 0; i < count + Math.floor(rnd() * count / 2); i++) stat(side(), kind, 'count', period, 0.2 + rnd() * (half - 0.4));
    let z = 0.05;
    while (z < half - 0.3) {
      const team = side(), zone = rnd() < 0.35 ? 'quarter' : 'half';
      stat(team === 'home' ? 'away' : 'home', 'zone', zone, period, z);   // play in the other team's end
      z += fmt === '15s' ? 1.5 + rnd() * 4 : 0.6 + rnd() * 1.5;
    }
    ev('period_end', period, half + rnd() * (fmt === '15s' ? 3 : 0.8));
  }
  ev('match_end', 2, half + (fmt === '15s' ? 3.2 : 0.9));
  run(`UPDATE fixtures SET status = 'submitted', submitted_at = ?, stats_user_id = ? WHERE id = ?`, new Date(base + (fmt === '15s' ? 150 : 40) * 60_000).toISOString(), statsUser, fid);
}

export const DEMO_TEAM_STAFF = [
  { email: 'demo.teammanager@example.com', name: 'Demo Team Manager', password: 'Team-123456', role: 'team_manager' },
  { email: 'demo.coach@example.com', name: 'Demo Coach', password: 'Coach-123456', role: 'coach' },
  { email: 'demo.medic@example.com', name: 'Demo Medic', password: 'Medic-123456', role: 'medic' },
];
/** The Team page for the first demo club: its 1st XV (adults) and U16 Boys (parents answer), with team staff,
 *  availability answers for next week's match, a red card with a hearing (suspended), and an HIA to check. */
function demoCommunity(clubId: number, entry15: number, entry7: number, names: Map<number, string[]>, next15: number[], played: number[],
  m: Made, save: () => void, rand: () => number, day: string) {
  const ins = (sql: string, ...p: any[]) => Number(run(sql, ...p).lastInsertRowid);
  const seniors = ins('INSERT INTO age_groups (club_id, name) VALUES (?, ?)', clubId, 'Seniors');
  const u16g = ins('INSERT INTO age_groups (club_id, name) VALUES (?, ?)', clubId, 'U16');
  const xv = ins('INSERT INTO club_teams (club_id, age_group_id, name) VALUES (?,?,?)', clubId, seniors, '1st XV');
  const sevens = ins('INSERT INTO club_teams (club_id, age_group_id, name) VALUES (?,?,?)', clubId, seniors, 'Sevens');
  const u16 = ins('INSERT INTO club_teams (club_id, age_group_id, name) VALUES (?,?,?)', clubId, u16g, 'U16 Boys');
  run('UPDATE teams SET club_team_id = ? WHERE id = ?', xv, entry15);
  run('UPDATE teams SET club_team_id = ? WHERE id = ?', sevens, entry7);
  // 1st XV: the 23 names already on its team sheets, plus three more; adults.
  const list = [...(names.get(entry15) ?? []), 'Omar Haddad', 'Liam Byrne', 'Sione Tonga'];
  const seen = new Set<string>(); const xvPlayers: number[] = [];
  list.forEach((nm, i) => {
    if (seen.has(nm)) return; seen.add(nm);
    const [first, ...rest] = nm.split(' ');
    const n = String(xvPlayers.length + 1).padStart(2, '0');
    xvPlayers.push(ins(`INSERT INTO players (club_id, age_group_id, first_name, last_name, date_of_birth, email, club_team_id, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      clubId, seniors, first, rest.join(' '), `${1994 + (i % 10)}-0${1 + (i % 9)}-1${i % 9}`, `demo.player${n}@example.com`, xv, nowIso()));
  });
  // Their team sheets in the played matches now point to the players (so "Start from the last team" works).
  run(`UPDATE team_sheets SET player_id = (SELECT p.id FROM players p WHERE p.club_id = ? AND p.first_name || ' ' || p.last_name = team_sheets.player_name LIMIT 1) WHERE team_id = ?`, clubId, entry15);
  // Matches to come: no team yet (the coach picks it from who is available).
  run(`DELETE FROM team_sheets WHERE team_id IN (?, ?) AND fixture_id IN (SELECT id FROM fixtures WHERE status = 'scheduled')`, entry15, entry7);
  // U16 Boys: parents answer.
  const u16Players: number[] = [];
  for (let i = 0; i < 14; i++) {
    const n = String(i + 1).padStart(2, '0');
    u16Players.push(ins(`INSERT INTO players (club_id, age_group_id, first_name, last_name, date_of_birth, parent_email, club_team_id, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      clubId, u16g, FIRST[(i * 7) % FIRST.length], LAST[(i * 5 + 3) % LAST.length], `2010-0${1 + (i % 9)}-0${1 + (i % 9)}`, `demo.parent${n}@example.com`, u16, nowIso()));
  }
  // Team staff.
  const staff = DEMO_TEAM_STAFF.map(s => {
    const id = ins('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', s.email, s.name, hashPin(s.password), nowIso());
    m.users!.push(id);
    for (const t of s.role === 'team_manager' ? [xv, sevens, u16] : [xv, u16])
      run('INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at, created_by) VALUES (?,?,?,?,?,?)', id, s.role, t, 'team', nowIso(), 'demo');
    return id;
  });
  save();
  const answers = (annId: number, players: number[], yes: number, no: number, by: (pid: number) => string) => players.forEach((pid, i) => {
    if (i >= yes + no) return;
    run('INSERT INTO announcement_answers (announcement_id, player_id, answer, note, by_email, at) VALUES (?,?,?,?,?,?)', annId, pid, i < yes ? 'yes' : 'no',
      i >= yes && i === yes ? 'Away with work' : null, by(pid), nowIso());
  });
  const email = (pid: number) => one('SELECT COALESCE(email, parent_email) AS e FROM players WHERE id = ?', pid).e;
  // Next week's 1st XV match: availability asked, most have answered.
  const nextXv = next15.map(id => one('SELECT * FROM fixtures WHERE id = ?', id)).find(f => f.home_team_id === entry15 || f.away_team_id === entry15);
  if (nextXv) {
    const opp = one('SELECT name FROM teams WHERE id = ?', nextXv.home_team_id === entry15 ? nextXv.away_team_id : nextXv.home_team_id).name;
    const a = ins(`INSERT INTO announcements (club_team_id, kind, title, starts_at, place, fixture_id, entry_id, ask, created_by, created_at) VALUES (?,?,?,?,?,?,?,1,?,?)`,
      xv, 'match', `Match v ${opp}`, nextXv.kickoff, nextXv.venue, nextXv.id, entry15, 'Demo Team Manager', nowIso());
    answers(a, xvPlayers, 20, 3, email);
  }
  // Trainings this week.
  const tue = addDays(day, -4), thu = addDays(day, -2), fri = addDays(day, -1);
  const t1 = ins(`INSERT INTO announcements (club_team_id, kind, title, starts_at, place, details, ask, created_by, created_at) VALUES (?,?,?,?,?,?,1,?,?)`,
    xv, 'training', 'Training', dubai(tue, '19:00'), 'Dubai Sports City Pitch 3', 'Contact session. Bring boots and a water bottle.', 'Demo Coach', nowIso());
  answers(t1, xvPlayers, 17, 4, email);
  const t2 = ins(`INSERT INTO announcements (club_team_id, kind, title, starts_at, place, details, ask, created_by, created_at) VALUES (?,?,?,?,?,?,1,?,?)`,
    u16, 'training', 'U16 training', dubai(fri, '17:30'), 'Dubai Sports City Pitch 2', 'Pick-up at 19:00 from the clubhouse.', 'Demo Coach', nowIso());
  answers(t2, u16Players, 9, 2, email);
  ins(`INSERT INTO announcements (club_team_id, kind, title, starts_at, place, details, ask, created_by, created_at) VALUES (?,?,?,?,?,?,0,?,?)`,
    xv, 'notice', 'Club photo night', dubai(thu, '20:30'), 'Clubhouse', 'Team photos in the new kit after Thursday training.', 'Demo Team Manager', nowIso());
  // In the first played 1st XV match: a red card (hearing held, 3 weeks) and an HIA replacement who didn't come back on.
  const first = played.map(id => one('SELECT * FROM fixtures WHERE id = ?', id)).find(f => f && (f.home_team_id === entry15 || f.away_team_id === entry15));
  if (first) {
    const side = first.home_team_id === entry15 ? 'home' : 'away';
    const last = one('SELECT MAX(seq) AS s FROM match_events WHERE fixture_id = ?', first.id).s ?? 0;
    const at = (min: number) => new Date(Date.parse(first.kickoff) + min * 60_000).toISOString();
    const ev = (seq: number, type: string, player: number | null, data: object, period: number, min: number) => {
      const id = randomUUID();
      run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, first.id, seq, type, side, player, JSON.stringify(data), period, Math.round(min * 60_000), at(period === 1 ? min : 55 + min), 'demo', first.referee_id, nowIso());
      return id;
    };
    const red = ev(last + 1, 'card', 4, { colour: 'red', reason: 'Dangerous tackle' }, 2, 22);
    ev(last + 2, 'sub', null, { off: 12, on: 22, kind: 'hia' }, 1, 31);
    const heard = new Date(Date.parse(first.kickoff) + 4 * 86400_000).toISOString();
    run(`INSERT INTO hearings (event_id, fixture_id, starts_at, place, status, finding, sanction, weeks, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      red, first.id, heard, 'UAERF offices', 'held', 'upheld', '3 weeks', 3, 'demo', nowIso(), nowIso());
  }
  // The coach charted the first played match (team stats, both teams) with the stats app.
  if (first) {
    const kinds: Record<string, string[]> = { lineout: ['won_clean', 'won_clean', 'won_scrappy', 'lost'], scrum: ['won', 'won', 'won', 'lost', 'pen_for'],
      ruck: ['quick', 'quick', 'quick', 'slow', 'slow', 'lost'], tackle: ['dominant', 'made', 'made', 'made', 'made', 'missed'] };
    let i = 0;
    for (const team of ['home', 'away']) for (const [kind, outs] of Object.entries(kinds)) for (let k = 0; k < outs.length * (kind === 'ruck' || kind === 'tackle' ? 4 : 2); k++) {
      const outcome = outs[Math.floor(rand() * outs.length)];
      run(`INSERT INTO match_stats (id, fixture_id, team, kind, outcome, period, at, user_id, by_name, device, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        randomUUID(), first.id, team, kind, outcome, k % 2 ? 2 : 1, new Date(Date.parse(first.kickoff) + (i++ % 90) * 60_000).toISOString(), staff[1], 'Demo Coach', 'demo', nowIso());
    }
  }
  return { xv, u16, players: xvPlayers.length + u16Players.length, staff: staff.length };
}

/** Links your own email to demo players so you can try the Team page as a player (1st XV) and as a parent (two U16 players). */
export function demoParent(email: string) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) throw new Error('Give an email address: node src/demo-week.ts parent you@example.org');
  const raw = getSetting('demo_event'); if (!raw) throw new Error('Add the demo data first.');
  const m = JSON.parse(raw) as Made;
  const club = m.clubs.map(Number).find(c => one(`SELECT 1 AS k FROM club_teams WHERE club_id = ? AND name = 'U16 Boys'`, c));
  if (!club) throw new Error('The demo has no Team page data. Run: node src/demo-week.ts remove, then add.');
  const xv = one(`SELECT id FROM club_teams WHERE club_id = ? AND name = '1st XV'`, club).id, u16 = one(`SELECT id FROM club_teams WHERE club_id = ? AND name = 'U16 Boys'`, club).id;
  const me = one('SELECT id, first_name, last_name FROM players WHERE club_team_id = ? ORDER BY id LIMIT 1', xv);
  const kids = all('SELECT id, first_name, last_name FROM players WHERE club_team_id = ? ORDER BY id LIMIT 2', u16);
  run('UPDATE players SET email = ? WHERE id = ?', e, me.id);
  for (const k of kids) run('UPDATE players SET parent_email = ? WHERE id = ?', e, k.id);
  return { player: `${me.first_name} ${me.last_name}`, kids: kids.map(k => `${k.first_name} ${k.last_name}`) };
}

export function addDemoWeek(day = '2026-11-28') {
  if (getSetting('demo_event')) throw new Error('Demo data is already there. Remove it first: node src/demo-week.ts remove');
  if (one('SELECT 1 AS k FROM competitions WHERE event = ?', LEAGUE_EVENT)) throw new Error(`An event called "${LEAGUE_EVENT}" already exists.`);
  const tour = addDemo(day);
  const manager = addDemoManager();
  const m = JSON.parse(getSetting('demo_event')!) as Made;
  m.events = [LEAGUE_EVENT]; m.users ??= [];
  const save = () => setSetting('demo_event', JSON.stringify(m));
  const rand = rng(1128);
  const out = tx(() => {
    // The match stats official (staff sign-in at the stats app).
    const statsUser = Number(run('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', DEMO_STATS.email, DEMO_STATS.name, hashPin(DEMO_STATS.password), nowIso()).lastInsertRowid);
    m.users!.push(statsUser); save();
    // Six clubs, each with a 15s side and a 7s side.
    const clubs = CLUBS.map(([name, short, city, colour]) => {
      const n = one('SELECT 1 AS k FROM clubs WHERE name = ?', name) ? `${name} (demo)` : name;
      const id = Number(run(`INSERT INTO clubs (name, short, city, status) VALUES (?,?,?, 'approved')`, n, short, city).lastInsertRowid);
      m.clubs.push(id); return { id, name: name.replace(' RFC', ''), colour };
    });
    save();
    const comp = (name: string, rules: object, age: string) => {
      const id = Number(run(`INSERT INTO competitions (name, season, ruleset, public_names, event, age_group) VALUES (?, '2026/27', ?, 'full', ?, ?)`, name, JSON.stringify(rules), LEAGUE_EVENT, age).lastInsertRowid);
      m.competitions.push(id); save(); return id;
    };
    const c15 = comp('Premiership 15s', RUGBY_UNION_15S, 'Senior Men'), c7 = comp('Social Sevens', RUGBY_SEVENS, 'Senior Mixed');
    const entries = (cid: number, suffix: string) => clubs.map(c => ({ ...c, team: Number(run('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', c.id, cid, `${c.name} ${suffix}`).lastInsertRowid) }));
    const t15 = entries(c15, '1st XV'), t7 = entries(c7, '7s');
    const names = new Map<number, string[]>();
    const sheet = (fid: number, team: number, size: number, starters: number) => {
      if (!names.has(team)) names.set(team, Array.from({ length: 23 }, () => `${FIRST[Math.floor(rand() * FIRST.length)]} ${LAST[Math.floor(rand() * LAST.length)]}`));
      const list = names.get(team)!;
      for (let shirt = 1; shirt <= size; shirt++) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', fid, team, shirt, list[shirt - 1], shirt <= starters ? 1 : 0);
    };
    const refs = m.officials.map(Number);
    let r = 0; const ref = () => refs[r++ % refs.length];
    const fixture = (cid: number, h: typeof t15[0], a: typeof t15[0], kickoff: string, venue: string, fmt: Fmt) => {
      const fid = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour) VALUES (?,?,?,?,?,?,?,?)',
        cid, h.team, a.team, kickoff, venue, ref(), h.colour, a.colour).lastInsertRowid);
      sheet(fid, h.team, fmt === '15s' ? 23 : 12, fmt === '15s' ? 15 : 7); sheet(fid, a.team, fmt === '15s' ? 23 : 12, fmt === '15s' ? 15 : 7);
      return fid;
    };
    // 15s: Saturday 14 Nov and Wednesday 18 Nov played; Wednesday 25 Nov and Saturday 5 Dec to come.
    const sat = addDays(day, -14), wed1 = addDays(day, -10), wed2 = addDays(day, -3), sat2 = addDays(day, 7);
    const venues15 = ['The Sevens Stadium, Dubai', 'Zayed Sports City, Abu Dhabi', 'Dubai Sports City'];
    const slots15: [string, string[]][] = [[sat, ['15:00', '16:45', '18:30']], [wed1, ['19:00', '19:00', '20:45']], [wed2, ['19:00', '19:00', '20:45']], [sat2, ['15:00', '16:45', '18:30']]];
    const played: [number, Fmt][] = [], next15: number[] = [];
    roundRobin(t15).slice(0, 4).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
      const [d, times] = slots15[ri];
      const fid = fixture(c15, h, a, dubai(d, times[i]), venues15[i], '15s');
      if (ri < 2) played.push([fid, '15s']); else if (ri === 2) next15.push(fid);
    }));
    // 7s: Thursday nights at one ground, two pitches. 19 Nov played; 26 Nov and 3 Dec to come.
    const thu = [addDays(day, -9), addDays(day, -2), addDays(day, 5)];
    const next7: number[] = [];
    roundRobin(t7).slice(0, 3).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
      const fid = fixture(c7, h, a, dubai(thu[ri], ['19:00', '19:00', '19:30'][i]), ['Dubai Sports City Pitch 1', 'Dubai Sports City Pitch 2', 'Dubai Sports City Pitch 1'][i], '7s');
      if (ri === 0) played.push([fid, '7s']); else if (ri === 1) next7.push(fid);
    }));
    played.forEach(([fid, fmt], i) => playMatch(fid, fmt, 41 + i * 37, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, statsUser));
    // Next week: the stats official on the 15s, Match Comms (with a 4th official recording) on each league's headline match.
    for (const fid of next15) run('UPDATE fixtures SET stats_user_id = ? WHERE id = ?', statsUser, fid);
    for (const fid of [next15[0], next7[0]]) run(`UPDATE fixtures SET voice_on = 1, fourth_official_id = ?, recorded_by = 'fourth' WHERE id = ?`, refs[(r++) % refs.length], fid);
    // Tournament day: Pitch 1's first three matches get the stats official and Match Comms.
    const pitch1 = all<{ id: number }>(`SELECT f.id FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE c.event = ? AND f.venue = 'Pitch 1' ORDER BY f.kickoff LIMIT 3`, DEMO_EVENT).map(x => x.id);
    for (const fid of pitch1) run('UPDATE fixtures SET stats_user_id = ?, voice_on = 1 WHERE id = ?', statsUser, fid);
    const community = demoCommunity(clubs[0].id, t15[0].team, t7[0].team, names, next15, played.map(p => p[0]), m, save, rand, day);
    const firstPlayed = played.map(p => one('SELECT * FROM fixtures WHERE id = ?', p[0])).find(f => f && (f.home_team_id === t15[0].team || f.away_team_id === t15[0].team))?.id;
    const extras = addDemoExtras(m, save, { clubs, c15, c7, firstPlayed, next15, entry15: t15[0].team });
    const officiating = addDemoOfficiating(m, save, { leagueComps: [c15, c7], event: DEMO_EVENT, entry15: t15[0].team });
    // Sponsors, with logos.
    let sponsors = 0;
    for (const [event, list] of Object.entries(SPONSORS)) list.forEach(([name, url, tier, file], i) => {
      run('INSERT INTO sponsors (event, name, url, tier, logo, logo_type, sort, created_at) VALUES (?,?,?,?,?,?,?,?)', event, name, url, tier, readFileSync(join(ASSETS, file)), 'image/png', i + 1, nowIso());
      sponsors++;
    });
    return { played: played.length, next: next15.length + next7.length, later: 6, voice: 2 + pitch1.length, statsMatches: played.length + next15.length + pitch1.length, sponsors, community, extras, officiating };
  });
  // Netball, athletics and swimming for the 16 schools (the school rankings). Outside the transaction above:
  // pools and knockouts run their own.
  const schools = addDemoSchools(m, save, day);
  syncOfficialSports();   // every demo official officiates the sports of their demo matches
  return { tour, manager, ...out, schools };
}


/** One extra sevens match today in the demo league, for trying the match stats app and the referee's mic. Uses the
 *  demo logins that are already there: referee demo.ref01 (records on the referee app), stats official demo.stats. */
export function addTestMatchToday(hhmm?: string, fourth = false) {
  const raw = getSetting('demo_event');
  if (!raw) throw new Error('Add the demo data first: node src/demo-week.ts add');
  // fourth: a 15s match (23-player team sheets, so 16–18 are the front-row bench) recorded by demo.ref01 as 4th official, demo.ref02 refereeing.
  const comp = one(`SELECT id FROM competitions WHERE event = ? AND name = ?`, LEAGUE_EVENT, fourth ? 'Premiership 15s' : 'Social Sevens');
  const ref = one(`SELECT id, name FROM officials WHERE email = 'demo.ref01@example.com'`);
  const referee = fourth ? one(`SELECT id, name FROM officials WHERE email = 'demo.ref02@example.com'`) : ref;
  const stats = one('SELECT id FROM users WHERE email = ?', DEMO_STATS.email);
  if (!comp || !ref || !referee || !stats) throw new Error('The demo league or its logins are missing. Run: node src/demo-week.ts remove, then add.');
  const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
  let kickoff: string;
  if (hhmm) { if (!/^\d{1,2}:\d{2}$/.test(hhmm)) throw new Error('Time as HH:MM (Dubai), e.g. 18:30.'); kickoff = dubai(today, hhmm); }
  else kickoff = new Date(Math.ceil((Date.now() + 30 * 60_000) / 300_000) * 300_000).toISOString();   // in about half an hour
  const teams = all<{ id: number; name: string; club_id: number }>('SELECT id, name, club_id FROM teams WHERE competition_id = ? ORDER BY id LIMIT 2', comp.id);
  const fid = tx(() => {
    const id = Number(run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, fourth_official_id, home_colour, away_colour, recorded_by, voice_on, stats_user_id)
      VALUES (?,?,?,?,?,?,?,?,?,?, ?, ?)`, comp.id, teams[0].id, teams[1].id, kickoff, 'Test pitch', referee.id, fourth ? ref.id : null, '#1e88e5', '#1b2a4a',
      fourth ? 'fourth' : 'referee', fourth ? 0 : 1, stats.id).lastInsertRowid);
    const rand = rng(id), squad = fourth ? 23 : 12, starters = fourth ? 15 : 7;
    for (const t of teams) for (let shirt = 1; shirt <= squad; shirt++)
      run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', id, t.id, shirt,
        `${FIRST[Math.floor(rand() * FIRST.length)]} ${LAST[Math.floor(rand() * LAST.length)]}`, shirt <= starters ? 1 : 0);
    return id;
  });
  return { id: fid, kickoff, home: teams[0].name, away: teams[1].name, referee: referee.name, fourth: ref.name };
}

if (import.meta.main ?? process.argv[1]?.endsWith('demo-week.ts')) {
  const [cmd, day] = process.argv.slice(2);
  try {
    if (cmd === 'add') {
      if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Date as YYYY-MM-DD, e.g. 2026-11-28.');
      const r = addDemoWeek(day);
      const d = day ?? '2026-11-28';
      console.log(`
Demo data added.
  ${DEMO_EVENT} on ${d}: ${r.tour.schools} schools, ${r.tour.competitions} competitions, ${r.tour.matches} matches on 5 pitches, ${r.tour.appointed} referee appointments.
  ${LEAGUE_EVENT}: Premiership 15s and Social Sevens, 6 clubs. ${r.played} matches played (results, cards, match stats),
    ${r.next} this coming week, more the week after.
  Match Comms on for ${r.voice} matches; match stats official on ${r.statsMatches}; ${r.sponsors} sponsors with logos.

Sign-ins (all invented, @example.com):
  Referees:              demo.ref01@example.com … demo.ref14@example.com, PIN ${DEMO_PIN}   (/ref/)
  Referee manager:       ${DEMO_MANAGER.email}   password ${DEMO_MANAGER.password}   (/login)
  Tournament ref manager: ${DEMO_TOUR_MANAGER.email}   password ${DEMO_TOUR_MANAGER.password}   (/login: knockout appointments)
  UAERF administrator:   ${DEMO_FEDERATION.email}   password ${DEMO_FEDERATION.password}   (/login: everything in rugby)
  Netball referee manager: ${DEMO_NETBALL_MANAGER.email}   password ${DEMO_NETBALL_MANAGER.password}   (/login: netball only)
  Schools body admin:    ${DEMO_SCHOOLS_ADMIN.email}   password ${DEMO_SCHOOLS_ADMIN.password}   (/login: every sport of the schools body)
  demo.ref01 has league appointments and the tournament invitation to accept or decline; ${r.officiating.ratings} coach ratings; this week's ranking not reviewed yet.
  Match stats official:  ${DEMO_STATS.email}   password ${DEMO_STATS.password}   (/stats/)
Team page (/team) for ${CLUBS[0][0]}'s 1st XV and U16 Boys (${r.community.players} players):
  Team manager:          demo.teammanager@example.com   password Team-123456
  Coach:                 demo.coach@example.com   password Coach-123456
  Medic:                 demo.medic@example.com   password Medic-123456
${DEMO_STAFF_MORE.map(u => `  ${(u.name.replace('Demo ', '') + ':').padEnd(22)} ${u.email}   password ${u.password}`).join('\n')}
  Players and parents: node src/demo-week.ts link demo.player01@example.com  (prints a sign-in link, valid 12 hours)
Featured: ${CLUBS[0][0]}'s first played 1st XV match ${r.extras.featured ?? ''} (refereed by demo.ref01, coach demo.ref03, ARs demo.ref04 and 05).
All the logins: node src/demo-week.ts logins
Remove it all again with: node src/demo-week.ts remove`);
    } else if (cmd === 'today') {
      const r = addTestMatchToday(day);
      const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
      console.log(`
Match ${r.id}: ${r.home} v ${r.away}, today ${new Date(r.kickoff).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', timeStyle: 'short' })} (Dubai), Test pitch. Sevens, 7-minute halves.
  Referee app (records the match, ref mic):  ${base}/ref/   demo.ref01@example.com   PIN ${DEMO_PIN}   (${r.referee})
  Stats app (match stats):                    ${base}/stats/   ${DEMO_STATS.email}   password ${DEMO_STATS.password}
  Match page:                                 ${base}/matches/${r.id}
  Admin (Match Comms hub link, listen live):  ${base}/admin/fixtures/${r.id}`);
    } else if (cmd === 'fourth') {
      const r = addTestMatchToday(day, true);
      const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
      console.log(`
Match ${r.id}: ${r.home} v ${r.away}, today ${new Date(r.kickoff).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', timeStyle: 'short' })} (Dubai), Test pitch. 15s, 23-player team sheets (16–18 front-row bench).
  4th Official app (records the match):  ${base}/fourth/   demo.ref01@example.com   PIN ${DEMO_PIN}   (${r.fourth})
  Referee (sees it read-only):           ${base}/ref/   demo.ref02@example.com   PIN ${DEMO_PIN}   (${r.referee})
  Match page:                            ${base}/matches/${r.id}
  Admin:                                 ${base}/admin/fixtures/${r.id}`);
    } else if (cmd === 'cricket') {
      // A cricket match today (U13, 10 overs a side), scored ball by ball by demo.ref01 on the app.
      const raw = getSetting('demo_event'); if (!raw) throw new Error('Add the demo data first: node src/demo-week.ts add');
      const r = addNetballToday(JSON.parse(raw) as Made, day, 'cricket');
      const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
      const ck = process.env.CRICKET_URL ?? base.replace('://app.', '://cricket.');
      console.log(`
Match ${r.fixtureId}: ${r.match}, today ${new Date(r.kickoff).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', timeStyle: 'short' })} (Dubai). Cricket, 10 overs a side.
  Officials app or ${base}/ref/ (the scorer):  demo.ref01@example.com   PIN ${DEMO_PIN}
  Scorecard (cricket site):                    ${ck}/matches/${r.fixtureId}
  School rankings:                             ${ck}/schools`);
    } else if (cmd === 'football') {
      // A football match today, refereed and recorded by demo.ref01 on the app.
      const raw = getSetting('demo_event'); if (!raw) throw new Error('Add the demo data first: node src/demo-week.ts add');
      const r = addNetballToday(JSON.parse(raw) as Made, day, 'football');
      const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
      const fb = process.env.FOOTBALL_URL ?? base.replace('://app.', '://football.');
      console.log(`
Match ${r.fixtureId}: ${r.match}, today ${new Date(r.kickoff).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', timeStyle: 'short' })} (Dubai), Pitch 1. Football, 25-minute halves.
  Officials app or ${base}/ref/ (the referee records):  demo.ref01@example.com   PIN ${DEMO_PIN}
  Match page (football site):                           ${fb}/matches/${r.fixtureId}
  School rankings:                                      ${fb}/schools`);
    } else if (cmd === 'basketball') {
      // A basketball game today, refereed and recorded by demo.ref01 on the app.
      const raw = getSetting('demo_event'); if (!raw) throw new Error('Add the demo data first: node src/demo-week.ts add');
      const r = addNetballToday(JSON.parse(raw) as Made, day, 'basketball');
      const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
      const bb = process.env.BASKETBALL_URL ?? base.replace('://app.', '://basketball.');
      console.log(`
Match ${r.fixtureId}: ${r.match}, today ${new Date(r.kickoff).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', timeStyle: 'short' })} (Dubai), Court 1. Basketball, 10-minute quarters.
  Officials app or ${base}/ref/ (records the game):  demo.ref01@example.com   PIN ${DEMO_PIN}
  Match page (basketball site):                      ${bb}/matches/${r.fixtureId}
  School rankings:                                   ${bb}/schools`);
    } else if (cmd === 'netball') {
      // A netball match today, umpired and recorded by demo.ref01 on the app: for showing netball scoring live.
      const raw = getSetting('demo_event'); if (!raw) throw new Error('Add the demo data first: node src/demo-week.ts add');
      const r = addNetballToday(JSON.parse(raw) as Made, day);
      const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
      const nb = process.env.NETBALL_URL ?? base.replace('://app.', '://netball.');
      console.log(`
Match ${r.fixtureId}: ${r.match}, today ${new Date(r.kickoff).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', timeStyle: 'short' })} (Dubai), Court 1. Netball, 12-minute quarters.
  Officials app or ${base}/ref/ (umpire records):  demo.ref01@example.com   PIN ${DEMO_PIN}
  Match page (netball site):                       ${nb}/matches/${r.fixtureId}
  School rankings:                                 ${nb}/schools`);
    } else if (cmd === 'link') {
      // A Team page sign-in link for a demo player or parent (their example.com inbox can't receive one).
      const email = String(day ?? '').trim().toLowerCase();
      if (!/^demo\.(player|parent)\d+@example\.com$/.test(email)) throw new Error('Give a demo player or parent: node src/demo-week.ts link demo.player01@example.com');
      if (!one('SELECT 1 AS k FROM players WHERE active = 1 AND (email = ? OR parent_email = ?)', email, email)) throw new Error('No demo player or parent with that email.');
      const token = randomBytes(32).toString('base64url');
      run('INSERT INTO member_links (token_hash, email, terms_version, created_at, expires_at) VALUES (?,?,?,?,?)',
        createHash('sha256').update(token).digest('hex'), email, TERMS_VERSION, nowIso(), new Date(Date.now() + 12 * 3600_000).toISOString());
      const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
      console.log(`\nSign-in link for ${email} (works once, for 12 hours; then that browser stays signed in):\n  ${base}/team/link?t=${token}`);
    } else if (cmd === 'logins') {
      console.log(`
Demo logins (all invented):
  Staff, at /login:
    ${[{ email: DEMO_MANAGER.email, password: DEMO_MANAGER.password, name: 'Referee manager' }, { ...DEMO_TOUR_MANAGER, name: 'Tournament ref manager' }, { ...DEMO_FEDERATION, name: 'UAERF administrator' }, { ...DEMO_NETBALL_MANAGER, name: 'Netball referee manager' }, { ...DEMO_SCHOOLS_ADMIN, name: 'Schools body admin' }, ...DEMO_STAFF_MORE.map(u => ({ ...u, name: u.name.replace('Demo ', '') })),
      ...DEMO_TEAM_STAFF.map(u => ({ ...u, name: u.name.replace('Demo ', '') })), { email: DEMO_STATS.email, password: DEMO_STATS.password, name: 'Match stats official' }]
      .map(u => `${(u.name + ':').padEnd(24)} ${u.email.padEnd(34)} ${u.password}`).join('\n    ')}
  Officials, at /ref/ (and /fourth/, /reports), PIN ${DEMO_PIN}: demo.ref01@example.com … demo.ref14@example.com
  Players and parents, at /team: node src/demo-week.ts link demo.player01@example.com  (or demo.parent01@example.com)`);
    } else if (cmd === 'parent') {
      const r = demoParent(day);
      console.log(`\n${day} is now the player ${r.player} (1st XV) and the parent of ${r.kids.join(' and ')} (U16 Boys).\nSign in at the Team page with it: /team (a sign-in link is emailed).`);
    } else if (cmd === 'remove') {
      console.log(removeDemo().removed ? 'Removed the demo data and everything it added.' : 'No demo data to remove.');
    } else console.log('Usage: node src/demo-week.ts add [YYYY-MM-DD] | today [HH:MM] | fourth [HH:MM] | netball [HH:MM] | basketball [HH:MM] | football [HH:MM] | cricket [HH:MM] | link <demo player or parent email> | logins | parent <email> | remove');
  } catch (e: any) { console.error(`Failed: ${e.message}`); process.exit(1); }
}
