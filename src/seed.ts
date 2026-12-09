// Demo data: a fictional UAE league so the site, reports and apps can be
// tried end to end. Run with `npm run seed` (wipes the demo database first).
import { randomUUID } from 'node:crypto';
import { db, run, one, all, tx, nowIso } from './db.ts';
import { hashPin } from './auth.ts';
import { RUGBY_UNION_15S, RUGBY_SEVENS, type MatchEvent } from './ruleset.ts';

const CLUBS = [
  ['Marina Falcons RFC', 'MFAL', 'Dubai', '#5aa9ff'], ['Saadiyat Sharks RFC', 'SSHK', 'Abu Dhabi', '#1b2a4a'],
  ['Hatta Hawks RFC', 'HHAW', 'Dubai', '#d32f2f'], ['Jumeirah Jets RFC', 'JJET', 'Dubai', '#111111'],
  ['Al Ain Oryx RFC', 'AAOR', 'Al Ain', '#2e7d32'], ['Sharjah Scorpions RFC', 'SSCO', 'Sharjah', '#f2b705'],
];
const FIRST = ['Omar', 'James', 'Liam', 'Tevita', 'Rashid', 'Callum', 'Pieter', 'Sami', 'Ben', 'Josh', 'Ahmed', 'Ruan', 'Finn', 'Kofi', 'Marco', 'Tom', 'Viliami', 'Hamza', 'Dan', 'Niko', 'Jack', 'Yusuf', 'Sean'];
const LAST = ['Haddad', 'Walker', 'Botha', 'Fifita', 'Al Mansoori', 'Reid', 'du Plessis', 'Nasser', 'Clarke', 'Murray', 'Kassem', 'van Wyk', 'Byrne', 'Mensah', 'Rossi', 'Price', 'Tonga', 'Saleh', 'Evans', 'Petrov', 'Hughes', 'Kareem', 'Doyle'];

export function resetDb() {
  db.exec('DELETE FROM match_events; DELETE FROM team_sheets; DELETE FROM fixtures; DELETE FROM pair_codes; DELETE FROM sessions; DELETE FROM teams; DELETE FROM clubs; DELETE FROM officials; DELETE FROM competitions;');
}

// Builds a plausible match record, as a referee's device would upload it.
export function simulateMatch(fixtureId: number, seed: number): MatchEvent[] {
  let s = seed; const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const ev: MatchEvent[] = []; let seq = 0;
  const base = Date.parse(one('SELECT kickoff FROM fixtures WHERE id = ?', fixtureId).kickoff);
  const push = (type: MatchEvent['type'], period: number, min: number, extra: Partial<MatchEvent> = {}) =>
    ev.push({ id: randomUUID(), fixtureId, seq: seq++, type, period, clockMs: Math.round(min * 60000), data: {},
      at: new Date(base + ((period - 1) * 50 + min) * 60000).toISOString(), deviceId: 'seed', team: null, player: null, ...extra });
  for (const period of [1, 2]) {
    push('period_start', period, 0);
    let t = 2 + rnd() * 4;
    while (t < 39) {
      const team = rnd() < 0.5 ? 'home' : 'away';
      const r = rnd();
      if (r < 0.45) {
        push('score', period, t, { team, player: 1 + Math.floor(rnd() * 15), data: { kind: 'try' } });
        if (rnd() < 0.7) push('score', period, t + 1.3, { team, player: 10, data: { kind: 'conversion' } });
        else push('conversion_missed', period, t + 1.3, { team, player: 10 });
      } else if (r < 0.75) push('score', period, t, { team, player: 10, data: { kind: 'penalty_goal' } });
      else if (r < 0.83) push('card', period, t, { team, player: 1 + Math.floor(rnd() * 15), data: { colour: rnd() < 0.85 ? 'yellow' : 'red', reason: rnd() < 0.5 ? 'Repeated infringements' : 'Dangerous tackle' } });
      else if (period === 2) push('sub', period, t, { team, data: { off: 1 + Math.floor(rnd() * 15), on: 16 + Math.floor(rnd() * 8), kind: 'tactical' } });
      t += 3 + rnd() * 7;
    }
    push('period_end', period, 40 + rnd() * 3);
  }
  push('match_end', 2, 43);
  return ev;
}

export function seed() {
  tx(() => {
    resetDb();
    const comp = Number(run('INSERT INTO competitions (name, season, ruleset) VALUES (?,?,?)', 'UAE Premiership (demo)', '2026/27', JSON.stringify(RUGBY_UNION_15S)).lastInsertRowid);
    const colourOf = new Map<number, string>();
    const clubIds: number[] = [];
    const teams = CLUBS.map(([name, short, city, colour]) => {
      const club = Number(run('INSERT INTO clubs (name, short, city) VALUES (?,?,?)', name, short, city).lastInsertRowid);
      clubIds.push(club);
      const team = Number(run('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', club, comp, name.replace(' RFC', '') + ' 1st XV').lastInsertRowid);
      colourOf.set(team, colour);
      return team;
    });
    const refs = [['Sara Al Hashimi', 'sara.ref@example.com', 'Level 3'], ['Mark Bennett', 'mark.ref@example.com', 'Level 2'], ['Faisal Rahman', 'faisal.ref@example.com', 'Level 2']]
      .map(([n, e, g]) => Number(run('INSERT INTO officials (name, email, pin_hash, grade) VALUES (?,?,?,?)', n, e, hashPin('123456'), g).lastInsertRowid));
    const venues = ['The Sevens Stadium, Dubai', 'Zayed Sports City, Abu Dhabi', 'Al Ain Rugby Ground', 'Sharjah Club Pitch'];
    // Round robin over 5 weekends; the first 3 weekends are played.
    const ids = [...teams]; const fixtures: number[] = [];
    const firstSat = Date.parse('2026-10-10T15:00:00Z');
    for (let round = 0; round < 5; round++) {
      for (let i = 0; i < 3; i++) {
        const h = ids[i], a = ids[5 - i];
        const kickoff = new Date(firstSat + round * 7 * 86400_000 + i * 2 * 3600_000).toISOString();
        const fid = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour) VALUES (?,?,?,?,?,?,?,?)',
          comp, h, a, kickoff, venues[(round + i) % venues.length], refs[(round + i) % refs.length], colourOf.get(h), colourOf.get(a)).lastInsertRowid);
        fixtures.push(fid);
        let n = 0;
        for (const team of [h, a]) for (let shirt = 1; shirt <= 23; shirt++)
          run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', fid, team, shirt,
            `${FIRST[(shirt + team * 3) % FIRST.length]} ${LAST[(shirt * 7 + team) % LAST.length]}`, shirt <= 15 ? 1 : 0), n++;
      }
      ids.splice(1, 0, ids.pop()!);
    }
    fixtures.slice(0, 9).forEach((fid, i) => {
      for (const e of simulateMatch(fid, 17 + i * 31))
        run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          e.id, fid, e.seq, e.type, e.team, e.player, JSON.stringify(e.data), e.period, e.clockMs, e.at, e.deviceId, null, nowIso());
      run(`UPDATE fixtures SET status = 'submitted', submitted_at = ?, referee_notes = ? WHERE id = ?`, nowIso(),
        i % 3 === 0 ? 'Good spirit from both sides. Touch judges were club volunteers.' : null, fid);
    });
    // Move one upcoming fixture to "now" so the referee app has a match to run today.
    run('UPDATE fixtures SET kickoff = ? WHERE id = ?', new Date(Date.now() + 30 * 60_000).toISOString(), fixtures[9]);

    // A sevens competition with one match today, to try the 7s setup.
    const sevens = Number(run('INSERT INTO competitions (name, season, ruleset) VALUES (?,?,?)', 'UAE Sevens (demo)', '2026/27', JSON.stringify(RUGBY_SEVENS)).lastInsertRowid);
    const s1 = Number(run('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubIds[0], sevens, 'Marina Falcons 7s').lastInsertRowid);
    const s2 = Number(run('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubIds[1], sevens, 'Saadiyat Sharks 7s').lastInsertRowid);
    const sf = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id) VALUES (?,?,?,?,?,?)',
      sevens, s1, s2, new Date(Date.now() + 2 * 3600_000).toISOString(), 'The Sevens Stadium, Dubai', refs[0]).lastInsertRowid);
    for (const team of [s1, s2]) for (let shirt = 1; shirt <= 12; shirt++)
      run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', sf, team, shirt,
        `${FIRST[(shirt * 3 + team) % FIRST.length]} ${LAST[(shirt * 5 + team) % LAST.length]}`, shirt <= 7 ? 1 : 0);
  });
  console.log(`Seeded: ${all('SELECT id FROM fixtures').length} fixtures. Referees sign in with sara.ref@example.com / mark.ref@example.com / faisal.ref@example.com, PIN 123456.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Never wipe or rewrite a live database by accident.
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--i-know-this-is-live')) {
    console.error('This is the live server (NODE_ENV=production). Not running. Add --i-know-this-is-live if you really mean it.');
    process.exit(1);
  }
  seed();
}
