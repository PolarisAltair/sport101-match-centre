// A complete fictitious youth sevens tournament for trying the platform with realistic numbers, safe to
// add to the live site and to remove again. Everything it creates is listed in settings ('demo_event'),
// and "remove" deletes exactly that, nothing else.
//
//   node --disable-warning=ExperimentalWarning src/demo-event.ts add [YYYY-MM-DD]
//   node --disable-warning=ExperimentalWarning src/demo-event.ts remove
//
// Adds: 16 invented schools, four competitions (U19 Boys 8 teams, U16 Boys 12, U19 Girls 4, U16 Girls 6)
// with 12-player squads, pools, knockouts, a one-day schedule on 5 pitches, team sheets for every pool
// match, 14 invented referees (PIN 246810) appointed with the automatic fill.
import { hashPin } from './auth.ts';
import { db, all, one, run, nowIso } from './db.ts';
import { PRESETS, SEVENS_TOURNAMENT_POINTS } from './ruleset.ts';
import { setUpPools, generatePoolMatches } from './pools.ts';
import { createKnockouts, type KoOptions } from './knockout.ts';
import { defaultSettings, applySchedule } from './schedule.ts';
import { itemsOf, autoFill, saveAppointments } from './appointments.ts';
import { AUTHORITY_KEY } from './staff.ts';
import { getSetting, setSetting } from './viewers.ts';
import { voiceDir } from './voice.ts';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

db.exec('PRAGMA busy_timeout = 5000');   // the live server may be writing at the same time

export const DEMO_EVENT = 'Youth Sevens Demo 2026';
export const DEMO_PIN = '246810';

const SCHOOLS: [string, string][] = [
  ['Al Waha Academy', 'AWA'], ['Palm Crescent School', 'PCS'], ['Falcon Ridge College', 'FRC'], ['Creekside International', 'CSI'],
  ['Sandstone British School', 'SBS'], ['Oasis Grammar School', 'OGS'], ['Marina Heights Academy', 'MHA'], ['Dune Valley School', 'DVS'],
  ['Saffron Bay College', 'SBC'], ['Pearl Coast School', 'PCO'], ['Gulf Breeze Academy', 'GBA'], ['Cedar Point International', 'CPI'],
  ['Starling Park School', 'SPS'], ['Silver Sands College', 'SSC'], ['Meadowview Academy', 'MVA'], ['Lagoon Hill School', 'LHS'],
];
const BOYS = ['Omar', 'Zayed', 'Hamdan', 'Rashid', 'Saif', 'Khalid', 'Yousef', 'Ali', 'Faris', 'Adam', 'Liam', 'Noah', 'Ethan', 'Lucas', 'Oliver', 'Jack', 'Arjun', 'Rohan',
  'Kian', 'Mateo', 'Luca', 'Finn', 'Thomas', 'Samuel', 'Daniel', 'Ibrahim', 'Hassan', 'Tariq', 'Josh', 'Ryan', 'Kai', 'Aiden', 'Ruben', 'Hugo', 'Jonah', 'Elias'];
const GIRLS = ['Mariam', 'Fatima', 'Noor', 'Layla', 'Aisha', 'Hessa', 'Sara', 'Amira', 'Emma', 'Olivia', 'Sophie', 'Chloe', 'Grace', 'Isla', 'Ava', 'Mia', 'Priya', 'Ananya',
  'Zara', 'Leah', 'Ella', 'Hannah', 'Lily', 'Ruby', 'Freya', 'Maya', 'Yasmin', 'Dana', 'Lina', 'Nadia', 'Chiara', 'Ines', 'Elena', 'Tara', 'Kiera', 'Jade'];
const SURNAMES = ['Al Mansoori', 'Al Hashimi', 'Al Suwaidi', 'Al Nuaimi', 'Haddad', 'Khoury', 'Smith', 'Brown', 'Taylor', 'Wilson', 'Evans', 'Murphy', 'Kelly', "O'Brien",
  'van der Merwe', 'Botha', 'Naidoo', 'Pillay', 'Sharma', 'Menon', 'Patel', 'Fernandes', 'Costa', 'Rossi', 'Moreau', 'Dubois', 'Schmidt', 'Novak', 'Tanaka', 'Walker',
  'Hughes', 'Campbell', 'Stewart', 'Fraser', 'Reid', 'Morgan', 'Rahman', 'Qureshi', 'Saleh', 'Nasser'];
const REFEREES: [string, string][] = [
  ['Daniel Okafor', 'Panel'], ['Rania Al Zaabi', 'Panel'], ['Graham Whitfield', 'Panel'], ['Sunil Varma', 'Regional'], ['Megan Doyle', 'Regional'],
  ['Pieter Joubert', 'Regional'], ['Hamad Al Ketbi', 'Regional'], ['Claire Bennett', 'Regional'], ['Tomás Ortega', 'Development'], ['Aaliyah Rahim', 'Development'],
  ['Connor Walsh', 'Development'], ['Lucia Moretti', 'Development'], ['Jamal Haddad', 'Development'], ['Ewan McLeod', 'Development'],
];

interface CompPlan { name: string; age: string; girls: boolean; teams: number; pools: number; ko: Pick<KoOptions, 'format' | 'size' | 'third' | 'drop' | 'cups'> & { finalMinutes: number | null } }
const COMPS: CompPlan[] = [
  { name: 'U19 Boys', age: 'U19 Boys', girls: false, teams: 8, pools: 2, ko: { format: 'placings', size: 8, third: false, drop: false, cups: [], finalMinutes: 10 } },
  { name: 'U16 Boys', age: 'U16 Boys', girls: false, teams: 12, pools: 3, ko: { format: 'tiered', size: 4, third: false, drop: false, cups: [], finalMinutes: null } },
  { name: 'U19 Girls', age: 'U19 Girls', girls: true, teams: 4, pools: 1, ko: { format: 'straight', size: 4, third: true, drop: false, cups: [], finalMinutes: null } },
  { name: 'U16 Girls', age: 'U16 Girls', girls: true, teams: 6, pools: 1, ko: { format: 'straight', size: 4, third: true, drop: false, cups: [], finalMinutes: null } },
];

/** Small deterministic random generator, so every run makes the same names. */
function rng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; }

export interface Made { event: string; events?: string[]; clubs: number[]; officials: number[]; competitions: number[]; users?: number[]; orgs?: number[] }

export function addDemo(date = '2026-11-21') {
  if (getSetting('demo_event')) throw new Error('The demo event is already there. Remove it first: node src/demo-event.ts remove');
  if (one('SELECT 1 AS k FROM competitions WHERE event = ?', DEMO_EVENT)) throw new Error(`An event called "${DEMO_EVENT}" already exists.`);
  const made: Made = { event: DEMO_EVENT, clubs: [], officials: [], competitions: [] };
  const save = () => setSetting('demo_event', JSON.stringify(made));
  const rand = rng(2026);
  const pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)];
  try {
    // Schools
    const clubIds = SCHOOLS.map(([name, short]) => {
      const n = one('SELECT 1 AS k FROM clubs WHERE name = ?', name) ? `${name} (demo)` : name;
      const id = Number(run(`INSERT INTO clubs (name, short, city, status) VALUES (?,?,?, 'approved')`, n, short, pick(['Dubai', 'Dubai', 'Abu Dhabi', 'Sharjah', 'Al Ain'])).lastInsertRowid);
      made.clubs.push(id); return id;
    });
    save();
    // Referees
    REFEREES.forEach(([name, grade], i) => {
      const email = `demo.ref${String(i + 1).padStart(2, '0')}@example.com`;
      if (one('SELECT 1 AS k FROM officials WHERE email = ?', email)) return;
      // The Panel referees also coach.
      made.officials.push(Number(run('INSERT INTO officials (name, email, pin_hash, grade, is_coach, coach_grade) VALUES (?,?,?,?,?,?)', name, email, hashPin(DEMO_PIN), grade,
        grade === 'Panel' ? 1 : 0, grade === 'Panel' ? 'Level 2 coach' : null).lastInsertRowid));
    });
    save();
    // Competitions, entries, squads, pools, pool matches and knockout plans
    const rules = JSON.stringify({ ...PRESETS['7s'], league: SEVENS_TOURNAMENT_POINTS });
    const squad = new Map<number, { shirt: number; name: string; id: number }[]>();   // entry → players by shirt
    COMPS.forEach((c, ci) => {
      const cid = Number(run(`INSERT INTO competitions (name, season, ruleset, public_names, event, age_group, division) VALUES (?, '2026/27', ?, 'initials', ?, ?, NULL)`,
        c.name, rules, DEMO_EVENT, c.age).lastInsertRowid);
      made.competitions.push(cid); save();
      // Girls' competitions draw from every other school, so the same schools appear across age groups.
      const schools = c.girls ? clubIds.filter((_, i) => i % 2 === ci % 2).slice(0, c.teams) : clubIds.slice(ci * 4 % 16).concat(clubIds).slice(0, c.teams);
      schools.forEach((clubId, i) => {
        const club = one('SELECT name FROM clubs WHERE id = ?', clubId).name.replace(/ \(demo\)$/, '');
        const ag = Number(run('INSERT INTO age_groups (club_id, name) VALUES (?,?)', clubId, c.age).lastInsertRowid);
        const ct = Number(run('INSERT INTO club_teams (club_id, age_group_id, name) VALUES (?,?,?)', clubId, ag, `${c.age} A`).lastInsertRowid);
        const entry = Number(run('INSERT INTO teams (club_id, competition_id, name, club_team_id, seed) VALUES (?,?,?,?,?)', clubId, cid, `${club} ${c.age}`, ct, i + 1).lastInsertRowid);
        const used = new Set<string>(), list: { shirt: number; name: string; id: number }[] = [];
        for (let shirt = 1; shirt <= 12; shirt++) {
          let first: string, last: string;
          do { first = pick(c.girls ? GIRLS : BOYS); last = pick(SURNAMES); } while (used.has(first + last));
          used.add(first + last);
          const year = c.age.startsWith('U19') ? 2008 + Math.floor(rand() * 2) : 2011 + Math.floor(rand() * 2);
          const dob = `${year}-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}`;
          const id = Number(run('INSERT INTO players (club_id, age_group_id, first_name, last_name, date_of_birth, created_at) VALUES (?,?,?,?,?,?)', clubId, ag, first, last, dob, nowIso()).lastInsertRowid);
          list.push({ shirt, name: `${first} ${last}`, id });
        }
        squad.set(entry, list);
      });
      setUpPools(cid, c.pools, true);
      generatePoolMatches(cid, { start: `${date}T04:00:00.000Z`, slotMinutes: 22, pitches: 5, pitchNames: [] });
      createKnockouts(cid, { ...c.ko, start: `${date}T09:00:00.000Z`, slotMinutes: 22, pitches: 5, pitchNames: [] });
    });
    // One day on five pitches: 09:00–17:30 with a lunch break; every team rests at least 22 minutes.
    const s = defaultSettings(DEMO_EVENT);
    const sched = applySchedule(DEMO_EVENT, { ...s, pitches: ['Pitch 1', 'Pitch 2', 'Pitch 3', 'Pitch 4', 'Pitch 5'],
      days: [{ date, start: '09:00', end: '17:30', breakFrom: '12:30', breakTo: '13:10' }], rest: 22,
      comps: s.comps.map(c => ({ ...c, slot: 22, pitches: [] })) });
    // Team sheets for every pool match: shirts 1–7 start, 8–12 on the bench.
    for (const cid of made.competitions) for (const f of all(`SELECT id, home_team_id, away_team_id FROM fixtures WHERE competition_id = ?`, cid))
      for (const t of [f.home_team_id, f.away_team_id]) for (const p of squad.get(t) ?? [])
        run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id) VALUES (?,?,?,?,?,?)', f.id, t, p.shirt, p.name, p.shirt <= 7 ? 1 : 0, p.id);
    // Referees: the automatic fill, with 20 minutes' rest between matches.
    const scope = { kind: 'e' as const, value: DEMO_EVENT };
    const items = itemsOf(AUTHORITY_KEY, scope, date);
    const filled = autoFill(items, made.officials, date, 20, null);
    const appointed = saveAppointments(AUTHORITY_KEY, items, Object.fromEntries(filled.items.map(i => [`ref_${i.key}`, i.referee ? String(i.referee) : ''])));
    return { schools: made.clubs.length, referees: made.officials.length, competitions: made.competitions.length,
      entries: squad.size, players: squad.size * 12, matches: sched.placed, unplaced: sched.unplaced, appointed, unfilled: filled.empty };
  } catch (e) {
    try { removeDemo(); } catch { /* leave what's listed for a later remove */ }
    throw e;
  }
}

export const DEMO_MANAGER = { email: 'demo.refmanager@example.com', name: 'Demo Referee Manager', password: 'Ref-123456' };

/**
 * A referee manager account for trying the referee-manager pages (staff sign-in at /login), plus two more
 * demo referees made referee coaches. Removed with the rest of the demo. Staff passwords need 10+ characters.
 */
export function addDemoManager() {
  const raw = getSetting('demo_event');
  if (!raw) throw new Error('Add the demo event first: node src/demo-event.ts add');
  const m = JSON.parse(raw) as Made;
  m.users ??= [];
  let uid = one('SELECT id FROM users WHERE email = ?', DEMO_MANAGER.email)?.id as number | undefined;
  if (!uid) {
    uid = Number(run('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', DEMO_MANAGER.email, DEMO_MANAGER.name, hashPin(DEMO_MANAGER.password), nowIso()).lastInsertRowid);
    run(`INSERT INTO user_roles (user_id, role, created_at, created_by, sport) VALUES (?, 'referee_manager', ?, 'demo', 'rugby')`, uid, nowIso());
  } else run('UPDATE users SET password_hash = ?, active = 1 WHERE id = ?', hashPin(DEMO_MANAGER.password), uid);
  if (!m.users.includes(uid)) m.users.push(uid);
  setSetting('demo_event', JSON.stringify(m));
  // Two demo referees who aren't coaches yet, picked at random.
  const pool = all<{ id: number; name: string }>(`SELECT id, name FROM officials WHERE is_coach = 0 AND id IN (${m.officials.map(Number).join(',') || 'NULL'})`);
  const picked: string[] = [];
  for (let i = 0; i < 2 && pool.length; i++) {
    const o = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
    run(`UPDATE officials SET is_coach = 1, coach_grade = 'Level 1 coach' WHERE id = ?`, o.id);
    picked.push(o.name);
  }
  return { ...DEMO_MANAGER, coaches: picked };
}

export function removeDemo() {
  const raw = getSetting('demo_event');
  if (!raw) return { removed: false };
  const m = JSON.parse(raw) as Made;
  const inList = (ids: number[]) => ids.length ? ids.join(',') : 'NULL';
  const comps = inList(m.competitions.map(Number)), clubs = inList(m.clubs.map(Number)), refs = inList(m.officials.map(Number));
  const fx = `SELECT id FROM fixtures WHERE competition_id IN (${comps})`;
  const users = inList((m.users ?? []).map(Number));
  const clipDirs = all<{ fixture_id: number }>(`SELECT DISTINCT fixture_id FROM voice_clips WHERE fixture_id IN (${fx})`).map(r => r.fixture_id);
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const perEvent = [m.event, ...(m.events ?? [])].flatMap(e => [
    `DELETE FROM event_schedules WHERE event = ${q(e)}`,
    `DELETE FROM tournament_officials WHERE event = ${q(e)}`, `DELETE FROM tournament_managers WHERE event = ${q(e)}`,
    `DELETE FROM sponsors WHERE event = ${q(e)}`,
    `DELETE FROM stream_keys WHERE event = ${q(e)}`,
    `DELETE FROM settings WHERE key = ${q('screen_key:' + e)} OR key = ${q('sponsor_overlay:' + e)} OR key LIKE ${q('appt_mail:e:' + e + ':%')}`,
  ]);
  const stmts = [
    `UPDATE fixtures SET stats_user_id = NULL WHERE stats_user_id IN (${users})`,
    `DELETE FROM match_cameras WHERE fixture_id IN (${fx})`,
    `DELETE FROM broadcasts WHERE fixture_id IN (${fx})`,
    `DELETE FROM voice_clips WHERE fixture_id IN (${fx})`,
    `DELETE FROM appointment_answers WHERE official_id IN (${refs}) OR fixture_id IN (${fx})`,
    `DELETE FROM referee_ratings WHERE official_id IN (${refs}) OR fixture_id IN (${fx}) OR club_team_id IN (SELECT id FROM club_teams WHERE club_id IN (${clubs}))`,
    `DELETE FROM referee_rankings WHERE official_id IN (${refs})`,
    `DELETE FROM tournament_officials WHERE official_id IN (${refs})`,
    `DELETE FROM tournament_managers WHERE user_id IN (${users})`,
    `UPDATE referee_ratings SET user_id = NULL WHERE user_id IN (${users})`,
    `DELETE FROM staff_sessions WHERE user_id IN (${users})`,
    `DELETE FROM password_tokens WHERE user_id IN (${users})`,
    `DELETE FROM user_roles WHERE user_id IN (${users})`,
    `DELETE FROM users WHERE id IN (${users})`,
    `DELETE FROM referee_withdrawals WHERE official_id IN (${refs}) OR fixture_id IN (${fx}) OR ko_id IN (SELECT id FROM ko_matches WHERE competition_id IN (${comps}))`,
    `DELETE FROM hearing_people WHERE hearing_id IN (SELECT id FROM hearings WHERE fixture_id IN (${fx}))`,
    `DELETE FROM hearings WHERE fixture_id IN (${fx})`,
    `DELETE FROM match_stats WHERE fixture_id IN (${fx})`,
    `DELETE FROM discipline_reports WHERE fixture_id IN (${fx})`,
    `DELETE FROM review_events WHERE fixture_id IN (${fx})`,
    `DELETE FROM coach_reviews WHERE fixture_id IN (${fx})`,
    `DELETE FROM game_plans WHERE fixture_id IN (${fx})`,
    `DELETE FROM match_fitness WHERE fixture_id IN (${fx}) OR official_id IN (${refs})`,
    `DELETE FROM dev_plans WHERE official_id IN (${refs})`,
    `DELETE FROM expiry_notices WHERE (kind = 'cert' AND item_id IN (SELECT id FROM ref_certificates WHERE official_id IN (${refs})))
       OR (kind = 'id' AND item_id IN (SELECT id FROM player_ids WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${clubs}))))`,
    `DELETE FROM ref_certificates WHERE official_id IN (${refs})`,
    `DELETE FROM player_ids WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${clubs}))`,
    `DELETE FROM member_links WHERE email LIKE 'demo.%@example.com'`, `DELETE FROM member_sessions WHERE email LIKE 'demo.%@example.com'`,
    `DELETE FROM match_events WHERE fixture_id IN (${fx})`,
    `DELETE FROM team_sheets WHERE fixture_id IN (${fx})`,
    // The Team page: announcements, answers, selections, stand-downs, messages and notifications.
    `DELETE FROM announcement_answers WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${clubs})) OR announcement_id IN (SELECT id FROM announcements WHERE fixture_id IN (${fx}) OR club_team_id IN (SELECT id FROM club_teams WHERE club_id IN (${clubs})))`,
    `DELETE FROM announcements WHERE fixture_id IN (${fx}) OR club_team_id IN (SELECT id FROM club_teams WHERE club_id IN (${clubs}))`,
    `DELETE FROM selection_answers WHERE fixture_id IN (${fx}) OR player_id IN (SELECT id FROM players WHERE club_id IN (${clubs}))`,
    `DELETE FROM selections WHERE fixture_id IN (${fx})`,
    `DELETE FROM fixture_messages WHERE fixture_id IN (${fx})`,
    `DELETE FROM hia_checks WHERE fixture_id IN (${fx})`,
    `DELETE FROM stand_downs WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${clubs}))`,
    `DELETE FROM push_subs WHERE who IN (SELECT 'u:' || id FROM users WHERE id IN (${users}))`,
    `DELETE FROM ko_matches WHERE competition_id IN (${comps})`,
    `DELETE FROM fixtures WHERE competition_id IN (${comps})`,
    `UPDATE teams SET pool_id = NULL WHERE competition_id IN (${comps})`,
    `DELETE FROM pools WHERE competition_id IN (${comps})`,
    `DELETE FROM teams WHERE competition_id IN (${comps}) OR club_id IN (${clubs})`,
    `DELETE FROM placings WHERE competition_id IN (${comps}) OR club_id IN (${clubs})`,
    `DELETE FROM competitions WHERE id IN (${comps})`,
    `DELETE FROM user_roles WHERE scope_kind = 'org' AND scope_id IN (${inList((m.orgs ?? []).map(Number))})`,
    `DELETE FROM organisations WHERE id IN (${inList((m.orgs ?? []).map(Number))}) AND id NOT IN (SELECT organisation_id FROM competitions WHERE organisation_id IS NOT NULL)`,
    `DELETE FROM user_roles WHERE (scope_kind = 'club' AND scope_id IN (${clubs}))
       OR (scope_kind = 'team' AND scope_id IN (SELECT id FROM club_teams WHERE club_id IN (${clubs})))
       OR (scope_kind = 'group' AND scope_id IN (SELECT id FROM age_groups WHERE club_id IN (${clubs})))`,
    `DELETE FROM players WHERE club_id IN (${clubs})`,
    `DELETE FROM club_teams WHERE club_id IN (${clubs})`,
    `DELETE FROM age_groups WHERE club_id IN (${clubs})`,
    `DELETE FROM clubs WHERE id IN (${clubs})`,
    // Referees: only those with no matches left anywhere (in case one was used for a real match).
    `DELETE FROM sessions WHERE official_id IN (${refs}) AND official_id NOT IN (SELECT referee_id FROM fixtures WHERE referee_id IS NOT NULL)`,
    `DELETE FROM pair_codes WHERE official_id IN (${refs}) AND official_id NOT IN (SELECT referee_id FROM fixtures WHERE referee_id IS NOT NULL)`,
    `DELETE FROM expense_payments WHERE official_id IN (${refs}) AND official_id NOT IN (SELECT referee_id FROM fixtures WHERE referee_id IS NOT NULL)`,
    `DELETE FROM referee_unavailable WHERE official_id IN (${refs}) AND official_id NOT IN (SELECT referee_id FROM fixtures WHERE referee_id IS NOT NULL)
       AND official_id NOT IN (SELECT fourth_official_id FROM fixtures WHERE fourth_official_id IS NOT NULL)`,
    `DELETE FROM official_sports WHERE official_id IN (SELECT id FROM officials WHERE id IN (${refs}) AND id NOT IN (SELECT referee_id FROM fixtures WHERE referee_id IS NOT NULL)
       AND id NOT IN (SELECT fourth_official_id FROM fixtures WHERE fourth_official_id IS NOT NULL) AND id NOT IN (SELECT official_id FROM referee_unavailable)
       AND id NOT IN (SELECT ar1_id FROM fixtures WHERE ar1_id IS NOT NULL) AND id NOT IN (SELECT ar2_id FROM fixtures WHERE ar2_id IS NOT NULL)
       AND id NOT IN (SELECT coach_id FROM fixtures WHERE coach_id IS NOT NULL)
       AND id NOT IN (SELECT fifth_official_id FROM fixtures WHERE fifth_official_id IS NOT NULL)
       AND id NOT IN (SELECT official_id FROM quick_matches) AND id NOT IN (SELECT referee_id FROM ko_matches WHERE referee_id IS NOT NULL))`,
    `DELETE FROM officials WHERE id IN (${refs}) AND id NOT IN (SELECT referee_id FROM fixtures WHERE referee_id IS NOT NULL)
       AND id NOT IN (SELECT fourth_official_id FROM fixtures WHERE fourth_official_id IS NOT NULL) AND id NOT IN (SELECT official_id FROM referee_unavailable)
       AND id NOT IN (SELECT ar1_id FROM fixtures WHERE ar1_id IS NOT NULL) AND id NOT IN (SELECT ar2_id FROM fixtures WHERE ar2_id IS NOT NULL)
       AND id NOT IN (SELECT coach_id FROM fixtures WHERE coach_id IS NOT NULL)
       AND id NOT IN (SELECT fifth_official_id FROM fixtures WHERE fifth_official_id IS NOT NULL)
       AND id NOT IN (SELECT official_id FROM quick_matches) AND id NOT IN (SELECT referee_id FROM ko_matches WHERE referee_id IS NOT NULL)`,
    ...perEvent,
    `DELETE FROM settings WHERE key = 'demo_event'`,
  ];
  db.exec('BEGIN');
  try { for (const s of stmts) db.exec(s); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  for (const id of clipDirs) try { rmSync(join(voiceDir(), String(id)), { recursive: true, force: true }); } catch { /* already gone */ }
  return { removed: true };
}

if (import.meta.main ?? process.argv[1]?.endsWith('demo-event.ts')) {
  const [cmd, date] = process.argv.slice(2);
  try {
    if (cmd === 'add') {
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Date as YYYY-MM-DD, e.g. 2026-11-21.');
      const r = addDemo(date);
      console.log(`Added "${DEMO_EVENT}": ${r.schools} schools, ${r.competitions} competitions, ${r.entries} teams, ${r.players} players, ${r.referees} referees (PIN ${DEMO_PIN}).`);
      console.log(`${r.matches} matches scheduled${r.unplaced ? `, ${r.unplaced} did not fit` : ''}; ${r.appointed} referee appointments${r.unfilled ? `, ${r.unfilled} matches without a referee` : ''}.`);
    } else if (cmd === 'manager') {
      const r = addDemoManager();
      console.log(`Referee manager: sign in at /login with ${r.email} and password ${r.password}`);
      console.log(r.coaches.length ? `Now also referee coaches: ${r.coaches.join(' and ')}.` : 'No more demo referees to make coaches.');
    } else if (cmd === 'remove') {
      console.log(removeDemo().removed ? `Removed "${DEMO_EVENT}" and everything it added.` : 'No demo event to remove.');
    } else console.log('Usage: node src/demo-event.ts add [YYYY-MM-DD] | manager | remove');
  } catch (e: any) { console.error(`Failed: ${e.message}`); process.exit(1); }
}
