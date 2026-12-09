// Clear out demo, practice and test data, keeping the real setup (staff accounts, settings, venues, fees,
// real clubs and competitions).
//
//   node --disable-warning=ExperimentalWarning src/cleanup.ts list  [options]     shows what would go (changes nothing)
//   node --disable-warning=ExperimentalWarning src/cleanup.ts apply [options]     backs up the database, then removes it
//
// Options (comma-separated ids, as shown by "list"):
//   --comp 12,14    also remove these competitions (and everything in them)
//   --only          remove only the --comp / --match given: no demo data, no invented logins, nothing picked by name
//   --match 44,51   also remove these matches
//   --keep-comp 9   keep a competition "list" picked
//   --keep-match 7  keep a match "list" picked (not removed or reset)
//
// What counts as demo or test:
//  · the demo data added with src/demo-event.ts or src/demo-week.ts (as recorded when it was added);
//  · competitions with "demo", "practice" or "test" in their name, event or season;
//  · matches of JESS v (Dubai) Hurricanes (the practice matches);
//  · in the competitions kept, matches tried out with an invented official (an @example.com login) are not
//    removed but reset: back to scheduled, with no score, record, stats or recordings, and the invented
//    officials taken off (so the real schedule stays as it is);
//  · invented officials and staff logins (@example.com) once nothing real points to them, and the
//    demo clubs (named "(demo)", or the invented demo clubs) once they have no teams left.
// With each match go its record, team sheets, reports, hearings, match stats, cameras, stream settings and
// Match Comms recordings.
import { mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { db, all, one } from './db.ts';
import { getSetting } from './viewers.ts';
import { removeDemo, type Made } from './demo-event.ts';
import { voiceDir } from './voice.ts';

db.exec('PRAGMA busy_timeout = 5000');

const DEMO_WORDS = /\b(demo|practice|test|testing)\b/i;
const DEMO_CLUB_NAMES = new Set(['Marina Falcons RFC', 'Saadiyat Sharks RFC', 'Hatta Hawks RFC', 'Jumeirah Jets RFC', 'Al Ain Oryx RFC', 'Sharjah Scorpions RFC',
  'Al Waha Academy', 'Palm Crescent School', 'Falcon Ridge College', 'Creekside International', 'Sandstone British School', 'Oasis Grammar School',
  'Marina Heights Academy', 'Dune Valley School', 'Saffron Bay College', 'Pearl Coast School', 'Gulf Breeze Academy', 'Cedar Point International',
  'Starling Park School', 'Silver Sands College', 'Meadowview Academy', 'Lagoon Hill School']);
const INVENTED = `LIKE '%@example.com'`;

const ids = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > 0 ? String(process.argv[i + 1] ?? '').split(',').map(Number).filter(n => n > 0) : [];
};
const list = (n: number[]) => n.length ? n.join(',') : 'NULL';

export function plan(o: { comp?: number[]; match?: number[]; keepComp?: number[]; keepMatch?: number[]; only?: boolean } = {}) {
  if (o.only) {
    // Exactly what was asked for, nothing else.
    const allComps = all<{ id: number; name: string; season: string; event: string | null; n: number }>(
      'SELECT c.id, c.name, c.season, c.event, (SELECT COUNT(*) FROM fixtures f WHERE f.competition_id = c.id) AS n FROM competitions c ORDER BY c.id');
    const goComps = allComps.filter(c => (o.comp ?? []).includes(c.id));
    const matches = all<{ id: number; kickoff: string; comp: string; competition_id: number; home: string; away: string; hclub: string; aclub: string; status: string; why: string }>(`
      SELECT f.id, f.kickoff, f.status, f.competition_id, c.name AS comp, th.name AS home, ta.name AS away, ch.name AS hclub, ca.name AS aclub, 'asked for' AS why
      FROM fixtures f JOIN competitions c ON c.id = f.competition_id JOIN teams th ON th.id = f.home_team_id JOIN teams ta ON ta.id = f.away_team_id
        JOIN clubs ch ON ch.id = th.club_id JOIN clubs ca ON ca.id = ta.club_id
      WHERE f.id IN (${list(o.match ?? [])}) AND f.competition_id NOT IN (${list(goComps.map(c => c.id))}) ORDER BY f.kickoff`);
    return { demo: null as Made | null, goComps, matches, reset: [] as typeof matches, keptInComps: [] as number[], officials: [] as { id: number; name: string; email: string }[],
      users: [] as { id: number; name: string; email: string }[], allComps, only: true };
  }
  const demo = getSetting('demo_event') ? JSON.parse(getSetting('demo_event')!) as Made : null;
  const demoComps = new Set((demo?.competitions ?? []).map(Number));
  const keepComp = new Set(o.keepComp ?? []), keepMatch = new Set(o.keepMatch ?? []);
  const comps = all<{ id: number; name: string; season: string; event: string | null; n: number }>(
    'SELECT c.id, c.name, c.season, c.event, (SELECT COUNT(*) FROM fixtures f WHERE f.competition_id = c.id) AS n FROM competitions c ORDER BY c.id');
  const goComps = comps.filter(c => !keepComp.has(c.id) && (demoComps.has(c.id) || (o.comp ?? []).includes(c.id)
    || DEMO_WORDS.test(c.name) || DEMO_WORDS.test(c.event ?? '') || DEMO_WORDS.test(c.season ?? '')));
  const goCompIds = goComps.map(c => c.id);
  const matches = all<{ id: number; kickoff: string; comp: string; competition_id: number; home: string; away: string; hclub: string; aclub: string; status: string; why: string }>(`
    SELECT f.id, f.kickoff, f.status, f.competition_id, c.name AS comp, th.name AS home, ta.name AS away, ch.name AS hclub, ca.name AS aclub,
      CASE WHEN f.id IN (${list(o.match ?? [])}) THEN 'asked for'
        WHEN (ch.name LIKE 'JESS%' AND ca.name LIKE '%Hurricanes%') OR (ca.name LIKE 'JESS%' AND ch.name LIKE '%Hurricanes%') THEN 'JESS v Hurricanes practice'
        ELSE 'run by an invented official' END AS why
    FROM fixtures f JOIN competitions c ON c.id = f.competition_id
      JOIN teams th ON th.id = f.home_team_id JOIN teams ta ON ta.id = f.away_team_id
      JOIN clubs ch ON ch.id = th.club_id JOIN clubs ca ON ca.id = ta.club_id
    WHERE f.competition_id NOT IN (${list(goCompIds)}) AND (f.id IN (${list(o.match ?? [])})
      OR (ch.name LIKE 'JESS%' AND ca.name LIKE '%Hurricanes%') OR (ca.name LIKE 'JESS%' AND ch.name LIKE '%Hurricanes%')
      OR EXISTS (SELECT 1 FROM officials x WHERE x.email ${INVENTED} AND x.id IN (f.referee_id, f.fourth_official_id, f.fifth_official_id, f.ar1_id, f.ar2_id, f.coach_id)))
    ORDER BY f.kickoff`).filter(f => !keepMatch.has(f.id));
  const keptInComps = [...keepMatch].filter(id => one('SELECT 1 AS k FROM fixtures WHERE id = ? AND competition_id IN (' + list(goCompIds) + ')', id));
  const officials = all<{ id: number; name: string; email: string }>(`SELECT id, name, email FROM officials WHERE email ${INVENTED} ORDER BY email`);
  const users = all<{ id: number; name: string; email: string }>(`SELECT id, name, email FROM users WHERE email ${INVENTED} ORDER BY email`);
  const remove = matches.filter(f => f.why !== 'run by an invented official'), reset = matches.filter(f => f.why === 'run by an invented official');
  return { demo, goComps, matches: remove, reset, keptInComps, officials, users, allComps: comps, only: false };
}

function show(p: ReturnType<typeof plan>) {
  const day = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', dateStyle: 'medium', timeStyle: 'short' });
  if (p.only) console.log('Only what you named (--only): the demo data, invented logins and anything else are left as they are.');
  else console.log(p.demo ? `Demo data (added by the demo script): event "${p.demo.event}"${p.demo.events?.length ? ` and "${p.demo.events.join('", "')}"` : ''}, ${p.demo.clubs.length} clubs, ${p.demo.officials.length} referees.` : 'No demo data recorded by the demo script.');
  console.log(`\nCompetitions to remove, with all their matches (${p.goComps.length}):`);
  for (const c of p.goComps) console.log(`  [${c.id}] ${c.name} ${c.season}${c.event ? ` · ${c.event}` : ''} · ${c.n} matches`);
  console.log(`\nOther matches to remove (${p.matches.length}):`);
  for (const f of p.matches) console.log(`  [${f.id}] ${f.home} v ${f.away} · ${f.comp} · ${day(f.kickoff)} · ${f.status} · ${f.why}`);
  console.log(`\nMatches to reset (kept, back to scheduled; invented officials taken off) (${p.reset.length}):`);
  for (const f of p.reset) console.log(`  [${f.id}] ${f.home} v ${f.away} · ${f.comp} · ${day(f.kickoff)} · ${f.status}`);
  if (p.reset.length) console.log('  To remove one of these instead: --match <id>. To leave one alone: --keep-match <id>.');
  if (p.keptInComps.length) console.log(`\n  Note: --keep-match ${p.keptInComps.join(',')} is in a competition being removed; keep the competition too (--keep-comp) to keep it.`);
  console.log(`\nInvented logins to remove, once nothing kept points to them:`);
  console.log(`  Officials (${p.officials.length}): ${p.officials.map(o => o.email).join(', ') || 'none'}`);
  console.log(`  Staff (${p.users.length}): ${p.users.map(u => u.email).join(', ') || 'none'}`);
  const kept = p.allComps.filter(c => !p.goComps.some(g => g.id === c.id));
  console.log(`\nCompetitions kept (${kept.length}):`);
  for (const c of kept) console.log(`  [${c.id}] ${c.name} ${c.season}${c.event ? ` · ${c.event}` : ''} · ${c.n} matches`);
  console.log('\nKept as they are: staff accounts with real emails, settings, venues, fees, viewers and leads.');
}

export function apply(p: ReturnType<typeof plan>) {
  // 1. The recorded demo data, the precise way.
  if (p.demo) removeDemo();
  // 2. Everything else picked, in one transaction.
  const comps = list(p.goComps.map(c => c.id).filter(id => one('SELECT 1 AS k FROM competitions WHERE id = ?', id)));
  const fxIds = [...all<{ id: number }>(`SELECT id FROM fixtures WHERE competition_id IN (${comps})`).map(r => r.id), ...p.matches.map(f => f.id)];
  const fx = list(fxIds);
  const clipDirs = all<{ fixture_id: number }>(`SELECT DISTINCT fixture_id FROM voice_clips WHERE fixture_id IN (${list([...fxIds, ...p.reset.map(f => f.id)])})`).map(r => r.fixture_id);
  const events = all<{ event: string }>(`SELECT DISTINCT event FROM competitions WHERE id IN (${comps}) AND event IS NOT NULL
    AND event NOT IN (SELECT event FROM competitions WHERE event IS NOT NULL AND id NOT IN (${comps}))`).map(r => r.event);
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const notUsed = (col: string) => ['referee_id', 'fourth_official_id', 'fifth_official_id', 'ar1_id', 'ar2_id', 'coach_id']
    .map(c => `${col} NOT IN (SELECT ${c} FROM fixtures WHERE ${c} IS NOT NULL)`).join(' AND ')
    + ` AND ${col} NOT IN (SELECT referee_id FROM ko_matches WHERE referee_id IS NOT NULL)`;
  const refs = `SELECT id FROM officials WHERE email ${INVENTED}`;
  const users = `SELECT id FROM users WHERE email ${INVENTED}`;
  const rs = list(p.reset.map(f => f.id));
  const stmts = [
    // Matches reset: the try-out record goes, the match stays on the schedule.
    ...['match_cameras', 'broadcasts', 'voice_clips', 'match_stats', 'discipline_reports', 'match_events', 'referee_withdrawals'].map(t => `DELETE FROM ${t} WHERE fixture_id IN (${rs})`),
    `DELETE FROM hearing_people WHERE hearing_id IN (SELECT id FROM hearings WHERE fixture_id IN (${rs}))`,
    `DELETE FROM hearings WHERE fixture_id IN (${rs})`,
    `DELETE FROM hia_checks WHERE fixture_id IN (${rs})`,
    `DELETE FROM stand_downs WHERE fixture_id IN (${rs})`,
    `DELETE FROM selection_answers WHERE fixture_id IN (${rs})`,
    `UPDATE fixtures SET status = 'scheduled', submitted_at = NULL, referee_notes = NULL, recorder_device = NULL, manual_entry = 0, voice_hub_key = NULL WHERE id IN (${rs})`,
    ...['referee_id', 'fourth_official_id', 'fifth_official_id', 'ar1_id', 'ar2_id', 'coach_id'].map(c =>
      `UPDATE fixtures SET ${c} = NULL WHERE id IN (${rs}) AND ${c} IN (SELECT id FROM officials WHERE email ${INVENTED})`),
    // Knockout plans kept: invented officials taken off.
    ...['referee_id', 'fourth_official_id', 'fifth_official_id', 'ar1_id', 'ar2_id', 'coach_id'].map(c =>
      `UPDATE ko_matches SET ${c} = NULL WHERE competition_id NOT IN (${comps}) AND ${c} IN (SELECT id FROM officials WHERE email ${INVENTED})`),
    `DELETE FROM match_cameras WHERE fixture_id IN (${fx})`,
    `DELETE FROM broadcasts WHERE fixture_id IN (${fx})`,
    `DELETE FROM voice_clips WHERE fixture_id IN (${fx})`,
    `DELETE FROM match_stats WHERE fixture_id IN (${fx})`,
    `DELETE FROM hearing_people WHERE hearing_id IN (SELECT id FROM hearings WHERE fixture_id IN (${fx}))`,
    `DELETE FROM hearings WHERE fixture_id IN (${fx})`,
    `DELETE FROM discipline_reports WHERE fixture_id IN (${fx})`,
    `DELETE FROM referee_withdrawals WHERE fixture_id IN (${fx}) OR ko_id IN (SELECT id FROM ko_matches WHERE competition_id IN (${comps}))`,
    `DELETE FROM appointment_answers WHERE fixture_id IN (${fx})`,
    `DELETE FROM referee_ratings WHERE fixture_id IN (${fx})`,
    `DELETE FROM review_events WHERE fixture_id IN (${fx})`,
    `DELETE FROM coach_reviews WHERE fixture_id IN (${fx})`,
    `DELETE FROM game_plans WHERE fixture_id IN (${fx})`,
    `DELETE FROM match_fitness WHERE fixture_id IN (${fx})`,
    `DELETE FROM match_events WHERE fixture_id IN (${fx})`,
    `DELETE FROM team_sheets WHERE fixture_id IN (${fx})`,
    `DELETE FROM announcement_answers WHERE announcement_id IN (SELECT id FROM announcements WHERE fixture_id IN (${fx}))`,
    `DELETE FROM announcements WHERE fixture_id IN (${fx})`,
    `DELETE FROM selection_answers WHERE fixture_id IN (${fx})`,
    `DELETE FROM selections WHERE fixture_id IN (${fx})`,
    `DELETE FROM fixture_messages WHERE fixture_id IN (${fx})`,
    `DELETE FROM hia_checks WHERE fixture_id IN (${fx})`,
    `UPDATE ko_matches SET fixture_id = NULL WHERE fixture_id IN (${fx})`,
    `DELETE FROM ko_matches WHERE competition_id IN (${comps})`,
    `DELETE FROM fixtures WHERE id IN (${fx})`,
    `UPDATE teams SET pool_id = NULL WHERE competition_id IN (${comps})`,
    `DELETE FROM pools WHERE competition_id IN (${comps})`,
    `DELETE FROM teams WHERE competition_id IN (${comps})`,
    `DELETE FROM placings WHERE competition_id IN (${comps})`,
    `DELETE FROM competitions WHERE id IN (${comps})`,
    ...events.flatMap(e => [`DELETE FROM event_schedules WHERE event = ${q(e)}`, `DELETE FROM sponsors WHERE event = ${q(e)}`, `DELETE FROM stream_keys WHERE event = ${q(e)}`,
      `DELETE FROM settings WHERE key = ${q('screen_key:' + e)} OR key = ${q('sponsor_overlay:' + e)} OR key LIKE ${q('appt_mail:e:' + e + ':%')}`]),
  ];
  // Invented officials nothing kept points to, and invented staff logins (not with --only).
  if (!p.only) stmts.push(
    `DELETE FROM quick_matches WHERE official_id IN (${refs})`,
    `DELETE FROM dev_plans WHERE official_id IN (${refs}) AND ${notUsed('official_id')}`,
    `DELETE FROM expiry_notices WHERE kind = 'cert' AND item_id IN (SELECT id FROM ref_certificates WHERE official_id IN (${refs}) AND ${notUsed('official_id')})`,
    `DELETE FROM ref_certificates WHERE official_id IN (${refs}) AND ${notUsed('official_id')}`,
    `DELETE FROM match_fitness WHERE official_id IN (${refs}) AND ${notUsed('official_id')}`,
    ...['sessions', 'pair_codes', 'expense_payments', 'referee_unavailable', 'referee_withdrawals', 'discipline_reports', 'appointment_answers', 'referee_ratings', 'referee_rankings', 'tournament_officials', 'official_sports']
      .map(t => `DELETE FROM ${t} WHERE official_id IN (${refs}) AND ${notUsed('official_id')}`),
    `DELETE FROM officials WHERE email ${INVENTED} AND ${notUsed('id')} AND id NOT IN (SELECT official_id FROM discipline_reports)`,
    // Invented staff logins.
    `UPDATE fixtures SET stats_user_id = NULL WHERE stats_user_id IN (${users})`,
    `DELETE FROM staff_sessions WHERE user_id IN (${users})`,
    `DELETE FROM password_tokens WHERE user_id IN (${users})`,
    `DELETE FROM user_roles WHERE user_id IN (${users})`,
    `DELETE FROM tournament_managers WHERE user_id IN (${users})`,
    `UPDATE referee_ratings SET user_id = NULL WHERE user_id IN (${users})`,
    `DELETE FROM push_subs WHERE who IN (SELECT 'u:' || id FROM users WHERE email ${INVENTED}) OR who LIKE 'm:%@example.com'`,
    `DELETE FROM member_sessions WHERE email LIKE '%@example.com'`,
    `DELETE FROM members WHERE email LIKE '%@example.com'`,
    `DELETE FROM users WHERE email ${INVENTED}`,
  );
  db.exec('BEGIN');
  try { for (const s of stmts) db.exec(s); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  for (const id of clipDirs) try { rmSync(join(voiceDir(), String(id)), { recursive: true, force: true }); } catch { /* already gone */ }
  // 3. Demo clubs with no teams left (real clubs are never touched).
  const clubs = all<{ id: number; name: string }>('SELECT id, name FROM clubs WHERE id NOT IN (SELECT club_id FROM teams)')
    .filter(c => p.only ? DEMO_WORDS.test(c.name) : / \(demo\)$/.test(c.name) || DEMO_CLUB_NAMES.has(c.name)).map(c => c.id);
  const cl = list(clubs);
  db.exec('BEGIN');
  try {
    for (const s of [
      `DELETE FROM user_roles WHERE (scope_kind = 'club' AND scope_id IN (${cl}))
         OR (scope_kind = 'team' AND scope_id IN (SELECT id FROM club_teams WHERE club_id IN (${cl})))
         OR (scope_kind = 'group' AND scope_id IN (SELECT id FROM age_groups WHERE club_id IN (${cl})))`,
      `DELETE FROM announcement_answers WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${cl})) OR announcement_id IN (SELECT id FROM announcements WHERE club_team_id IN (SELECT id FROM club_teams WHERE club_id IN (${cl})))`,
      `DELETE FROM announcements WHERE club_team_id IN (SELECT id FROM club_teams WHERE club_id IN (${cl}))`,
      `DELETE FROM selection_answers WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${cl}))`,
      `DELETE FROM stand_downs WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${cl}))`,
      `DELETE FROM expiry_notices WHERE kind = 'id' AND item_id IN (SELECT id FROM player_ids WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${cl})))`,
      `DELETE FROM player_ids WHERE player_id IN (SELECT id FROM players WHERE club_id IN (${cl}))`,
      `DELETE FROM referee_ratings WHERE club_team_id IN (SELECT id FROM club_teams WHERE club_id IN (${cl}))`,
      `DELETE FROM players WHERE club_id IN (${cl})`, `DELETE FROM club_teams WHERE club_id IN (${cl})`,
      `DELETE FROM age_groups WHERE club_id IN (${cl})`, `DELETE FROM placings WHERE club_id IN (${cl})`, `DELETE FROM clubs WHERE id IN (${cl})`]) db.exec(s);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { competitions: p.goComps.length, matches: fxIds.length, reset: p.reset.length, clubs: clubs.length,
    officialsLeft: one(`SELECT COUNT(*) AS n FROM officials WHERE email ${INVENTED}`).n as number };
}

/** A copy of the database before anything changes, next to the nightly backups. */
function backup() {
  const dir = process.env.BACKUP_DIR ?? join(dirname(process.env.DB_FILE ?? 'data/match-centre.db'), '..', 'backups');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `before-cleanup-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}

if (process.argv[1]?.endsWith('cleanup.ts')) {
  const cmd = process.argv[2];
  const only = process.argv.includes('--only');
  if (only && !ids('--comp').length && !ids('--match').length) { console.log('--only needs --comp and/or --match ids (see "list").'); process.exit(1); }
  const p = plan({ comp: ids('--comp'), match: ids('--match'), keepComp: ids('--keep-comp'), keepMatch: ids('--keep-match'), only });
  if (cmd === 'list') { show(p); console.log('\nNothing changed. Run "apply" with the same options to remove it.'); }
  else if (cmd === 'apply') {
    const file = backup();
    console.log(`Backup first: ${file}`);
    const r = apply(p);
    console.log(p.only ? `Removed ${r.competitions} competition(s) and ${r.matches} match(es), and ${r.clubs} test club(s) left with no teams. Nothing else changed.`
      : `Removed ${r.competitions} competitions and ${r.matches} matches${p.demo ? ', the demo data' : ''}, ${r.clubs} demo clubs, and the invented logins; ${r.reset} matches reset.`);
    if (r.officialsLeft && !p.only) console.log(`${r.officialsLeft} invented official login(s) kept: a match you kept still points to them.`);
  } else console.log('Usage: node src/cleanup.ts list|apply [--comp ids] [--match ids] [--keep-comp ids] [--keep-match ids] [--only]');
}
