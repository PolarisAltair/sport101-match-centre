// Resets today's matches so they can be played again, keeping sign-ins,
// watch pairing, teams, referees and past results.
//   npm run reset
// Each match within 24 hours of now is replaced by a fresh copy with a new
// id (same teams, sheets, referee, colours) kicking off in 30 minutes. The
// new id means old match data still on a phone or watch is simply dropped.
import { run, all, tx } from './db.ts';

export function resetToday() {
  const now = Date.now();
  const from = new Date(now - 24 * 3600_000).toISOString();
  const to = new Date(now + 24 * 3600_000).toISOString();
  const list = all(`SELECT * FROM fixtures WHERE kickoff BETWEEN ? AND ? ORDER BY kickoff`, from, to);
  tx(() => {
    list.forEach((f, i) => {
      const kickoff = new Date(now + (30 + i * 90) * 60_000).toISOString();
      const id = Number(run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour)
        VALUES (?,?,?,?,?,?,?,?)`, f.competition_id, f.home_team_id, f.away_team_id, kickoff, f.venue, f.referee_id, f.home_colour, f.away_colour).lastInsertRowid);
      run(`INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter)
        SELECT ?, team_id, shirt, player_name, starter FROM team_sheets WHERE fixture_id = ?`, id, f.id);
      run('DELETE FROM match_events WHERE fixture_id = ?', f.id);
      run('DELETE FROM team_sheets WHERE fixture_id = ?', f.id);
      run('DELETE FROM fixtures WHERE id = ?', f.id);
    });
  });
  console.log(list.length
    ? `Reset ${list.length} match(es). Tap Refresh on the phone or watch; no need to pair again.`
    : 'No matches within 24 hours of now. Run npm run seed for fresh demo data.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Never wipe or rewrite a live database by accident.
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--i-know-this-is-live')) {
    console.error('This is the live server (NODE_ENV=production). Not running. Add --i-know-this-is-live if you really mean it.');
    process.exit(1);
  }
  resetToday();
}
