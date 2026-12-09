// One practice match on the live server, ready for the 4th official app and "Be the camera":
//   node src/practice-match.ts add [HH:MM] [YYYY-MM-DD]     (default 19:30 today, Dubai time)
//   node src/practice-match.ts remove <match id>
// Makes (or reuses) the clubs JESS and Dubai Hurricanes, a competition "Dubai 7s practice" (7s laws, shirt numbers
// only on the public site, no team sheets needed), the match JESS U19 v Hurricanes Men, and a practice referee
// demo.ref<match id>@example.com with PIN 246810, appointed as referee and 4th official, recording on the 4th
// official app. Running "add" again for the same time shows the same match.
import { one, run, nowIso, tx } from './db.ts';
import { hashPin } from './auth.ts';
import { PRESETS } from './ruleset.ts';

const PIN = '246810', COMP = 'Dubai 7s practice', VENUE = 'The Sevens Stadium, Dubai';
const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');

function club(name: string, short: string, like: string) {
  const c = one('SELECT id FROM clubs WHERE name = ? OR name LIKE ? ORDER BY id LIMIT 1', name, like);
  return c ? c.id as number : Number(run(`INSERT INTO clubs (name, short, city, status) VALUES (?, ?, 'Dubai', 'approved')`, name, short).lastInsertRowid);
}
function entry(clubId: number, compId: number, name: string) {
  const t = one('SELECT id FROM teams WHERE competition_id = ? AND name = ?', compId, name);
  return t ? t.id as number : Number(run('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubId, compId, name).lastInsertRowid);
}
/** HH:MM on a day in Dubai (UTC+4, no daylight saving) as a UTC time. */
function dubai(hhmm: string, day?: string) {
  const d = day ?? new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{1,2}:\d{2}$/.test(hhmm)) throw new Error('Use HH:MM and YYYY-MM-DD.');
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), h - 4, m)).toISOString();
}

const [cmd, a1, a2] = process.argv.slice(2);
if (cmd === 'add') {
  const kickoff = dubai(a1 ?? '19:30', a2);
  const id = tx(() => {
    const comp = (one('SELECT id FROM competitions WHERE name = ?', COMP)?.id as number | undefined)
      ?? Number(run(`INSERT INTO competitions (name, season, ruleset, public_names, age_group) VALUES (?, '2026/27', ?, 'numbers', 'Practice')`, COMP, JSON.stringify(PRESETS['7s'])).lastInsertRowid);
    run(`UPDATE competitions SET public_names = 'numbers' WHERE id = ?`, comp);
    const home = entry(club('JESS', 'JESS', 'JESS%'), comp, 'JESS U19');
    const away = entry(club('Dubai Hurricanes', 'HUR', '%Hurricanes%'), comp, 'Hurricanes Men');
    const existing = one('SELECT id FROM fixtures WHERE competition_id = ? AND home_team_id = ? AND away_team_id = ? AND kickoff = ?', comp, home, away, kickoff);
    if (existing) return existing.id as number;
    const fid = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue) VALUES (?,?,?,?,?)', comp, home, away, kickoff, VENUE).lastInsertRowid);
    const email = `demo.ref${String(fid).padStart(2, '0')}@example.com`;
    const ref = (one('SELECT id FROM officials WHERE email = ?', email)?.id as number | undefined)
      ?? Number(run('INSERT INTO officials (name, email, pin_hash, grade) VALUES (?,?,?,?)', `Practice referee ${fid}`, email, hashPin(PIN), 'Practice').lastInsertRowid);
    run(`UPDATE fixtures SET referee_id = ?, fourth_official_id = ?, recorded_by = 'fourth' WHERE id = ?`, ref, ref, fid);
    return fid;
  });
  const f = one('SELECT f.*, o.email FROM fixtures f JOIN officials o ON o.id = f.fourth_official_id WHERE f.id = ?', id);
  console.log(`
Match ${id}: JESS U19 v Hurricanes Men, ${new Date(f.kickoff).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', dateStyle: 'medium', timeStyle: 'short' })} (Dubai), ${f.venue}
  4th official app (the referee records here): ${base}/fourth/
    sign in: ${f.email}   PIN ${PIN}
  Be the camera (your phone):  ${base}/cam/${id}
  Match page (your iPad):      ${base}/matches/${id}
  Admin:                       ${base}/admin/fixtures/${id}
`);
} else if (cmd === 'remove' && Number(a1) > 0) {
  const fid = Number(a1);
  const f = one(`SELECT f.*, c.name AS comp FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.id = ?`, fid);
  if (!f || f.comp !== COMP) { console.log('That is not a practice match.'); process.exit(1); }
  tx(() => {
    for (const t of ['match_events', 'match_cameras', 'broadcasts', 'voice_clips', 'match_stats']) { try { run(`DELETE FROM ${t} WHERE fixture_id = ?`, fid); } catch {} }
    run('DELETE FROM fixtures WHERE id = ?', fid);
  });
  console.log(`Practice match ${fid} removed (its referee login stays, for its card reports, if any).`);
} else {
  console.log('Use: add [HH:MM] [YYYY-MM-DD]   or   remove <match id>');
}
void nowIso;
