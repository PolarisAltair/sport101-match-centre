// Two sevens matches today for trying a referee watch (Garmin, Apple, Android) with your own referee account:
//   node src/watch-test.ts add <referee email> [HH:MM]     (default: in about 10 minutes, Dubai time)
// Match 1 is a league match (a draw stands: no extra time); match 2 a knockout (level at full time: extra time, golden try).
// Both are in the competition "Watch test" between two invented clubs, recorded by the referee (phone or watch).
// Remove them with the clean-up, which picks up anything named "test":
//   node src/cleanup.ts list   then   node src/cleanup.ts apply
import { one, run, tx } from './db.ts';
import { PRESETS } from './ruleset.ts';
import { currentSeason } from './season.ts';

const COMP = 'Watch test';
const FIRST = ['Omar', 'Liam', 'Yusuf', 'Ethan', 'Karim', 'Noah', 'Rayan', 'Jack', 'Adam', 'Leo', 'Zayed', 'Max'];
const LAST = ['Haddad', 'Smith', 'Khan', 'Brown', 'Nasser', 'Taylor', 'Farouk', 'Wilson', 'Saleh', 'Evans', 'Aziz', 'Clark'];

function club(name: string, short: string) {
  const c = one('SELECT id FROM clubs WHERE name = ?', name);
  return c ? c.id as number : Number(run(`INSERT INTO clubs (name, short, city, status) VALUES (?, ?, 'Dubai', 'approved')`, name, short).lastInsertRowid);
}
function entry(clubId: number, compId: number, name: string) {
  const t = one('SELECT id FROM teams WHERE competition_id = ? AND name = ?', compId, name);
  return t ? t.id as number : Number(run('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubId, compId, name).lastInsertRowid);
}
function dubaiToday(hhmm: string) {
  if (!/^\d{1,2}:\d{2}$/.test(hhmm)) throw new Error('Time as HH:MM (Dubai), e.g. 18:30.');
  const d = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), h - 4, m)).toISOString();
}

export function addWatchTest(email: string, hhmm?: string) {
  const ref = one('SELECT id, name FROM officials WHERE lower(email) = lower(?)', email.trim());
  if (!ref) throw new Error(`No referee with the email ${email}. Use the email you sign in to the referee app with.`);
  const first = hhmm ? dubaiToday(hhmm) : new Date(Math.ceil((Date.now() + 10 * 60_000) / 300_000) * 300_000).toISOString();
  const second = new Date(Date.parse(first) + 30 * 60_000).toISOString();
  return tx(() => {
    const comp = (one('SELECT id FROM competitions WHERE name = ?', COMP)?.id as number | undefined)
      ?? Number(run(`INSERT INTO competitions (name, season, ruleset, public_names, age_group) VALUES (?, ?, ?, 'numbers', 'Test')`, COMP, currentSeason(), JSON.stringify(PRESETS['7s'])).lastInsertRowid);
    const home = entry(club('Watch Test Lions', 'WTL'), comp, 'Lions');
    const away = entry(club('Watch Test Hawks', 'WTH'), comp, 'Hawks');
    const make = (kickoff: string, stage: string | null) => {
      const id = Number(run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour, recorded_by, stage)
        VALUES (?,?,?,?,?,?,?,?, 'referee', ?)`, comp, home, away, kickoff, 'Test pitch', ref.id, '#1e88e5', '#c62828', stage).lastInsertRowid);
      for (const t of [home, away]) for (let shirt = 1; shirt <= 12; shirt++)
        run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', id, t, shirt,
          `${FIRST[(shirt + t) % 12]} ${LAST[(shirt * 5 + t) % 12]}`, shirt <= 7 ? 1 : 0);
      return id;
    };
    return { referee: ref.name as string, league: { id: make(first, null), kickoff: first }, knockout: { id: make(second, 'knockout'), kickoff: second } };
  });
}

if (import.meta.main ?? process.argv[1]?.endsWith('watch-test.ts')) {
  const [cmd, email, hhmm] = process.argv.slice(2);
  try {
    if (cmd !== 'add' || !email) { console.log('Usage: node src/watch-test.ts add <referee email> [HH:MM]'); process.exit(1); }
    const r = addWatchTest(email, hhmm);
    const t = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', timeStyle: 'short' });
    console.log(`
Two sevens matches today for ${r.referee}, Lions v Hawks on "Test pitch" (Watch test):
  Match ${r.league.id} at ${t(r.league.kickoff)}: LEAGUE match. Level at full time = draw, no extra time offered.
  Match ${r.knockout.id} at ${t(r.knockout.kickoff)}: KNOCKOUT match. Level at full time = extra time offered (golden try).
On the watch: refresh the match list (or re-open the app). Remove later: node src/cleanup.ts list, then apply.`);
  } catch (e: any) { console.error(`Failed: ${e.message}`); process.exit(1); }
}
