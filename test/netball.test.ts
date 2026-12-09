// Netball next to rugby: the netball site, an umpire's match upload, tables, the watches staying rugby-only,
// final placings and the school rankings across sports.
process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run, all } = await import('../src/db.ts');
const { NETBALL } = await import('../src/ruleset.ts');
const { getFixture, summary, standings } = await import('../src/derive.ts');
const dash = await import('../src/dashboard.ts');
seed();
const ins = (sql: string, ...p: any[]) => Number(run(sql, ...p).lastInsertRowid);

const org = ins(`INSERT INTO organisations (name, short, kind, created_at) VALUES ('Schools Test', 'ST', 'league', '2026-01-01')`);
const nb = ins(`INSERT INTO competitions (name, season, ruleset, organisation_id, sport) VALUES ('U16 Girls Netball', '2026/27', ?, ?, 'netball')`, JSON.stringify({ ...NETBALL, periodMinutes: 10 }), org);
const clubs = ['Alpha School', 'Beta School', 'Gamma School', 'Delta School'].map((n, i) => ins('INSERT INTO clubs (name, short) VALUES (?,?)', n, `S${i}`));
const teams = clubs.map((c, i) => ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', c, nb, `Team ${i}`));
const ump = one(`SELECT id FROM officials WHERE email = 'sara.ref@example.com'`).id;
const fid = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, referee_id) VALUES (?,?,?,?,?)`, nb, teams[0], teams[1], new Date().toISOString(), ump);
for (const t of [teams[0], teams[1]]) for (let s = 1; s <= 12; s++) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', fid, t, s, `Player ${s}`, s <= 7 ? 1 : 0);

test('netball: the umpire uploads goals, missed shots and a suspension; the score and shooting are worked out', async () => {
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  const list = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json();
  const mine = list.find((f: any) => f.id === fid);
  assert.equal(mine.rules.sport, 'netball'); assert.equal(mine.rules.periods, 4); assert.equal(mine.rules.periodMinutes, 10);
  let seq = 0;
  const ev = (type: string, period: number, extra: object = {}) => ({ id: randomUUID(), fixtureId: fid, seq: seq++, type, period, clockMs: seq * 20_000, at: new Date().toISOString(), deviceId: 'test', data: {}, ...extra });
  const events = [ev('setup', 1, { data: { format: 'netball', periodMinutes: 10, firstCentre: 'home' } }), ev('period_start', 1),
    ev('score', 1, { team: 'home', player: 1, data: { kind: 'goal', pos: 'GS' } }), ev('score', 1, { team: 'away', player: 2, data: { kind: 'goal', pos: 'GA' } }),
    ev('score', 1, { team: 'home', player: 2, data: { kind: 'goal', pos: 'GA' } }), ev('shot_missed', 1, { team: 'away', player: 1, data: { pos: 'GS' } }),
    ev('card', 1, { team: 'away', player: 6, data: { colour: 'suspension', reason: 'Contact' } }), ev('card', 1, { team: 'home', player: 4, data: { colour: 'warning' } }),
    ev('sub', 1, { team: 'away', data: { kind: 'tactical', on: 9, off: 3, pos: 'WA' } }), ev('note', 1, { team: 'home', data: { kind: 'swap', a: 'GS', b: 'GA' } }),
    ev('period_end', 1), ev('match_end', 1)];
  const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } })).json();
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected)); assert.equal(r.accepted.length, events.length);
  // A rugby score kind is refused in a netball match.
  const bad = (await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ev('score', 1, { team: 'home', data: { kind: 'try' } })] } })).json();
  assert.equal(bad.rejected[0].reason, 'invalid_data.kind');
  assert.equal((await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { notes: '', expectedEvents: events.length } })).statusCode, 200);
  const s = summary(getFixture(fid)!);
  assert.deepEqual([s.home, s.away, s.homeShots, s.awayShots, s.homeMade, s.awayMade], [2, 1, 2, 2, 2, 1]);
  assert.equal(standings(nb)[0].teamId, teams[0]); assert.equal(standings(nb)[0].pts, 2);   // netball: 2 for a win
  // Only the suspension needs a report; the warning doesn't.
  const due = (await app.inject({ url: '/api/reports/due', headers: { authorization: `Bearer ${token}` } })).json().due;
  assert.ok(due >= 1);
});

test('netball site: netball.<domain> shows netball only, the rugby site rugby only; netball words on the match page', async () => {
  const nbHome = (await app.inject({ url: '/', headers: { host: 'netball.sport101.ae' } })).body;
  assert.match(nbHome, /UAE Netball Match Centre/); assert.match(nbHome, /U16 Girls Netball/);
  const rugbyHome = (await app.inject({ url: '/', headers: { host: 'app.sport101.ae' } })).body;
  assert.doesNotMatch(rugbyHome, /U16 Girls Netball/);
  const page = (await app.inject({ url: `/matches/${fid}`, headers: { host: 'netball.sport101.ae' } })).body;
  assert.match(page, /First centre pass/); assert.match(page, /2\/2 shots/); assert.match(page, /Suspension \(2 min\)/); assert.match(page, /10-min quarters/);
  assert.match(page, /<b>GS<\/b>/);   // starting positions on the team sheet
  const table = (await app.inject({ url: `/table?c=${nb}`, headers: { host: 'netball.sport101.ae' } })).body;
  assert.match(table, /<th>GD<\/th>/); assert.doesNotMatch(table, /<th>TF<\/th>/);
  const pdf = await app.inject({ url: `/matches/${fid}/report.pdf` });
  assert.equal(pdf.statusCode, 200);
});

test('watches only get rugby matches', async () => {
  const s = (await import('../src/auth.ts')).createSession({ officialId: ump, label: 'watch', days: 1 });
  const list = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${s.token}` } })).json();
  assert.ok(!list.some((f: any) => f.id === fid));
  const garmin = (await app.inject({ url: '/api/watch/fixtures', headers: { authorization: `Bearer ${s.token}` } })).json();
  assert.ok(!garmin.fixtures.some((f: any) => f.id === fid));
});

test('placings and school rankings: from results, by hand, and other sports', async () => {
  // Results: Alpha beat Beta; the other two have not played, so they rank after them on the table.
  const auto = dash.placingsOf(nb);
  assert.equal(auto.manual, false); assert.equal(auto.list[0].clubId, clubs[0]); assert.equal(auto.final, true);
  // Athletics: placings only.
  const ath = ins(`INSERT INTO competitions (name, season, ruleset, organisation_id, sport, sport_name, placing_points) VALUES ('Athletics', '2026/27', '{}', ?, 'other', 'Athletics', '[5,3,1]')`, org);
  dash.savePlacings(ath, { [`place_${clubs[1]}`]: '1', [`place_${clubs[0]}`]: '2', [`place_${clubs[2]}`]: '' }, 'test');
  const r = dash.rankings(org, '2026/27');
  assert.deepEqual(r.sports, ['Netball', 'Athletics']);
  const alpha = r.list.find(s => s.id === clubs[0])!, beta = r.list.find(s => s.id === clubs[1])!;
  assert.equal(alpha.bySport.Netball, 10); assert.equal(alpha.bySport.Athletics, 3); assert.equal(alpha.total, 13);
  assert.equal(beta.bySport.Athletics, 5); assert.ok(beta.bySport.Netball < 10); assert.equal(r.list[0].id, clubs[0]);
  // Set by hand, then back to the results.
  dash.savePlacings(nb, { [`place_${clubs[3]}`]: '1' }, 'test');
  assert.equal(dash.placingsOf(nb).list[0].clubId, clubs[3]);
  dash.savePlacings(nb, { mode: 'auto' }, 'test');
  assert.equal(dash.placingsOf(nb).manual, false);
  const html = (await app.inject({ url: `/schools?b=${org}` })).body;
  assert.match(html, /School rankings/); assert.match(html, /Alpha School/);
});

test('basketball: 2s, 3s, free throws, misses, fouls and timeouts; FIBA table points; the basketball site', async () => {
  const { BASKETBALL } = await import('../src/ruleset.ts');
  const { shooting, timeline } = await import('../src/derive.ts');
  const bb = ins(`INSERT INTO competitions (name, season, ruleset, organisation_id, sport) VALUES ('U16 Boys Basketball', '2026/27', ?, ?, 'basketball')`, JSON.stringify(BASKETBALL), org);
  const tA = ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubs[0], bb, 'Alpha U16 Boys');
  const tB = ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubs[1], bb, 'Beta U16 Boys');
  const g = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, referee_id) VALUES (?,?,?,?,?)`, bb, tA, tB, new Date().toISOString(), ump);
  for (const t of [tA, tB]) for (let s = 4; s <= 15; s++) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', g, t, s, `Player ${s}`, s <= 8 ? 1 : 0);
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  let seq = 0;
  const ev = (type: string, period: number, extra: object = {}) => ({ id: randomUUID(), fixtureId: g, seq: seq++, type, period, clockMs: seq * 10_000, at: new Date().toISOString(), deviceId: 'bb', data: {}, ...extra });
  const events = [ev('setup', 1, { data: { format: 'basketball', periodMinutes: 10 } }), ev('period_start', 1),
    ev('score', 1, { team: 'home', player: 4, data: { kind: 'two' } }), ev('score', 1, { team: 'home', player: 5, data: { kind: 'three' } }),
    ev('score', 1, { team: 'away', player: 7, data: { kind: 'free_throw' } }), ev('shot_missed', 1, { team: 'away', player: 7, data: { shot: 'ft' } }),
    ev('shot_missed', 1, { team: 'home', player: 4, data: { shot: 'three' } }), ev('foul', 1, { team: 'away', player: 9, data: { kind: 'personal' } }),
    ev('foul', 1, { team: 'away', player: 9, data: { kind: 'disqualifying' } }), ev('timeout', 1, { team: 'home' }),
    ev('period_end', 1), ev('period_start', 5), ev('period_end', 5), ev('match_end', 5)];   // overtime periods are allowed
  const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${g}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } })).json();
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
  const badFoul = (await app.inject({ method: 'POST', url: `/api/fixtures/${g}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ev('foul', 1, { team: 'home', player: 4, data: { kind: 'yellow' } })] } })).json();
  assert.equal(badFoul.rejected.length, 1);
  await app.inject({ method: 'POST', url: `/api/fixtures/${g}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { notes: '', expectedEvents: events.length } });
  const f = getFixture(g)!, s = summary(f);
  assert.deepEqual([s.home, s.away], [5, 1]);
  assert.deepEqual(shooting(timeline(f), 'home'), { fg: [2, 3], three: [1, 2], ft: [0, 0] });
  const table = standings(bb); assert.equal(table[0].pts, 2); assert.equal(table[1].pts, 1);   // FIBA: 2 for a win, 1 for a loss
  const page = (await app.inject({ url: `/matches/${g}`, headers: { host: 'basketball.sport101.ae' } })).body;
  assert.match(page, /UAE Basketball Match Centre/); assert.match(page, /Box score/); assert.match(page, /Disqualifying foul/); assert.match(page, /FG 2\/3/);
  assert.doesNotMatch((await app.inject({ url: '/', headers: { host: 'netball.sport101.ae' } })).body, /U16 Boys Basketball/);
  // The disqualifying foul needs a report; the personal foul doesn't.
  const disc = await import('../src/discipline.ts');
  assert.equal(disc.allCards().filter((c: any) => c.fixture.id === g).length, 1);
  assert.equal((await app.inject({ url: `/matches/${g}/report.pdf` })).statusCode, 200);
  // Watches never see it.
  const w = (await import('../src/auth.ts')).createSession({ officialId: ump, label: 'watch', days: 1 });
  assert.ok(!(await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${w.token}` } })).json().some((x: any) => x.id === g));
});

test('football: goals (penalty, own goal), a second yellow sends off, extra time and a penalty shootout decide a knockout; 3/1/0 table; the football site', async () => {
  const { FOOTBALL } = await import('../src/ruleset.ts');
  const { timeline } = await import('../src/derive.ts');
  const fbc = ins(`INSERT INTO competitions (name, season, ruleset, organisation_id, sport) VALUES ('U16 Boys Football', '2026/27', ?, ?, 'football')`, JSON.stringify({ ...FOOTBALL, periodMinutes: 30 }), org);
  const tA = ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubs[0], fbc, 'Alpha U16 Football');
  const tB = ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubs[1], fbc, 'Beta U16 Football');
  const mk = (stage: string | null) => { const id = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, referee_id, stage) VALUES (?,?,?,?,?,?)`, fbc, tA, tB, new Date().toISOString(), ump, stage);
    for (const t of [tA, tB]) for (let s = 1; s <= 16; s++) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', id, t, s, `Player ${s}`, s <= 11 ? 1 : 0);
    return id; };
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  const send = async (g: number, events: object[]) => {
    const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${g}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } })).json();
    assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
    await app.inject({ method: 'POST', url: `/api/fixtures/${g}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { notes: '', expectedEvents: events.length } });
  };
  // A league match: 2–1 with a penalty and an own goal; a second yellow becomes a red.
  const g1 = mk(null); let seq = 0;
  const ev = (g: number, type: string, period: number, extra: object = {}) => ({ id: randomUUID(), fixtureId: g, seq: seq++, type, period, clockMs: seq * 60_000, at: new Date().toISOString(), deviceId: 'fb', data: {}, ...extra });
  await send(g1, [ev(g1, 'setup', 1, { data: { format: 'football', periodMinutes: 30 } }), ev(g1, 'period_start', 1),
    ev(g1, 'score', 1, { team: 'home', player: 9, data: { kind: 'goal', pen: true } }), ev(g1, 'score', 1, { team: 'home', player: 4, data: { kind: 'goal', og: true } }),
    ev(g1, 'score', 1, { team: 'away', player: 10, data: { kind: 'goal' } }), ev(g1, 'card', 1, { team: 'away', player: 5, data: { colour: 'yellow', reason: 'Dissent' } }),
    ev(g1, 'period_end', 1), ev(g1, 'period_start', 2), ev(g1, 'card', 2, { team: 'away', player: 5, data: { colour: 'yellow' } }),
    ev(g1, 'card', 2, { team: 'away', player: 5, data: { colour: 'red', secondYellow: true, reason: 'Second caution' } }),
    ev(g1, 'sub', 2, { team: 'home', data: { kind: 'tactical', off: 7, on: 14 } }), ev(g1, 'period_end', 2), ev(g1, 'match_end', 2)]);
  const s1 = summary(getFixture(g1)!);
  assert.deepEqual([s1.home, s1.away, s1.won], [2, 1, 'home']);
  const og = timeline(getFixture(g1)!).find(e => e.data.og)!;
  assert.equal(og.playerName, 'Player 4', 'an own goal names the player of the other team');
  assert.deepEqual(standings(fbc).map(r => r.pts), [3, 0]);   // 3 for a win
  // Only the sending off needs a report, not the cautions.
  const disc = await import('../src/discipline.ts');
  assert.deepEqual(disc.allCards().filter((c: any) => c.fixture.id === g1).map((c: any) => c.colour), ['red']);
  const page = (await app.inject({ url: `/matches/${g1}`, headers: { host: 'football.sport101.ae' } })).body;
  assert.match(page, /UAE Football Match Centre/); assert.match(page, /Goal \(penalty\)/); assert.match(page, /Own goal/); assert.match(page, /Player 9 1&#39; \(pen\)|Player 9 \d+&#39;/);
  assert.match((await app.inject({ url: '/table', headers: { host: 'football.sport101.ae' } })).body, /<th>GD<\/th>/);
  assert.doesNotMatch((await app.inject({ url: '/', headers: { host: 'football.sport101.ae' } })).body, /U16 Girls Netball/);
  assert.match((await app.inject({ url: '/', headers: { host: 'football.sport101.ae' } })).body, /U16 Boys Football/);

  // A knockout match: 1–1, extra time, then 4–3 on penalties. The shootout is not in the score, but decides the winner.
  const g2 = mk('knockout');
  const kicks = [true, true, true, false, true, true, false, true, true, false].map((scored, i) => ev(g2, 'shootout', 5, { team: i % 2 ? 'away' : 'home', player: 9, data: { scored } }));
  await send(g2, [ev(g2, 'setup', 1, { data: { format: 'football', periodMinutes: 30 } }), ev(g2, 'period_start', 1), ev(g2, 'score', 1, { team: 'away', player: 9, data: { kind: 'goal' } }),
    ev(g2, 'period_end', 1), ev(g2, 'period_start', 2), ev(g2, 'score', 2, { team: 'home', player: 11, data: { kind: 'goal' } }), ev(g2, 'period_end', 2),
    ev(g2, 'period_start', 3), ev(g2, 'period_end', 3), ev(g2, 'period_start', 4), ev(g2, 'period_end', 4), ev(g2, 'period_start', 5), ...kicks, ev(g2, 'match_end', 5)]);
  const s2 = summary(getFixture(g2)!);
  assert.deepEqual([s2.home, s2.away], [1, 1]); assert.deepEqual(s2.pens, { home: 4, away: 3 }); assert.equal(s2.won, 'home');
  const p2 = (await app.inject({ url: `/matches/${g2}` })).body;
  assert.match(p2, /4–3 on penalties/); assert.match(p2, /After extra time/); assert.match(p2, /Penalty missed/);
  const bad = (await app.inject({ method: 'POST', url: `/api/fixtures/${g2}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ev(g2, 'shootout', 5, { team: 'home', data: {} })] } })).json();
  assert.equal(bad.rejected.length, 1, 'a kick must say scored or not');
  assert.equal((await app.inject({ url: `/matches/${g2}/report.pdf` })).statusCode, 200);
  assert.equal(standings(fbc)[0].p, 1, 'knockout matches are not in the table');
});

test('cricket: ball by ball (runs, extras, wickets), the scorecard, the result by wickets or runs, net run rate; the cricket site', async () => {
  const { CRICKET } = await import('../src/ruleset.ts');
  const { innings, cricketResult } = await import('../src/cricket.ts');
  const { timeline, matchRules } = await import('../src/derive.ts');
  const cc = ins(`INSERT INTO competitions (name, season, ruleset, organisation_id, sport) VALUES ('U15 Boys Cricket', '2026/27', ?, ?, 'cricket')`, JSON.stringify({ ...CRICKET, overs: 2 }), org);
  const tA = ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubs[0], cc, 'Alpha U15 Cricket');
  const tB = ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubs[1], cc, 'Beta U15 Cricket');
  const tC = ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', clubs[2], cc, 'Gamma U15 Cricket');
  const mk = (h: number, a: number) => { const id = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, referee_id) VALUES (?,?,?,?,?)`, cc, h, a, new Date().toISOString(), ump);
    for (const t of [h, a]) for (let s = 1; s <= 11; s++) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', id, t, s, `Cricketer ${s}`, 1);
    return id; };
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  let seq = 0;
  const ev = (g: number, type: string, period: number, extra: object = {}) => ({ id: randomUUID(), fixtureId: g, seq: seq++, type, period, clockMs: seq * 30_000, at: new Date().toISOString(), deviceId: 'ck', data: {}, ...extra });
  const ball = (g: number, p: number, team: string, d: object) => ev(g, 'ball', p, { team, player: (d as any).striker, data: d });
  // Home bat first: 2 overs. 4, 1, wide, 0, W (bowled), 6 | 2, 1 (lb), 0, nb (+1 off the bat), 1, 0, W (caught)  →  4+1+1+6 + 2+1+2+1 = 18/2.
  const g1 = mk(tA, tB), H = 'home', A = 'away';
  const inn1 = [ball(g1, 1, H, { striker: 1, nonStriker: 2, bowler: 7, runs: 4, boundary: true }), ball(g1, 1, H, { striker: 1, nonStriker: 2, bowler: 7, runs: 1 }),
    ball(g1, 1, H, { striker: 2, nonStriker: 1, bowler: 7, runs: 0, extra: 'wd', extraRuns: 1 }), ball(g1, 1, H, { striker: 2, nonStriker: 1, bowler: 7, runs: 0 }),
    ball(g1, 1, H, { striker: 2, nonStriker: 1, bowler: 7, runs: 0, wicket: { kind: 'bowled', out: 2 } }), ball(g1, 1, H, { striker: 3, nonStriker: 1, bowler: 7, runs: 6, boundary: true }),
    ball(g1, 1, H, { striker: 3, nonStriker: 1, bowler: 7, runs: 2 }),
    ball(g1, 1, H, { striker: 1, nonStriker: 3, bowler: 8, runs: 0, extra: 'lb', extraRuns: 1 }), ball(g1, 1, H, { striker: 3, nonStriker: 1, bowler: 8, runs: 0 }),
    ball(g1, 1, H, { striker: 3, nonStriker: 1, bowler: 8, runs: 1, extra: 'nb', extraRuns: 1 }), ball(g1, 1, H, { striker: 1, nonStriker: 3, bowler: 8, runs: 1 }),
    ball(g1, 1, H, { striker: 3, nonStriker: 1, bowler: 8, runs: 0 }), ball(g1, 1, H, { striker: 3, nonStriker: 1, bowler: 8, runs: 0, wicket: { kind: 'caught', out: 3, fielder: 4 } })];
  // Away chase 19: 6, 6, 6, 1 = 19 in 4 balls, no wicket down.
  const inn2 = [6, 6, 6, 1].map(r => ball(g1, 2, A, { striker: 1, nonStriker: 2, bowler: 9, runs: r, ...(r === 6 ? { boundary: true } : {}) }));
  const send = async (g: number, events: object[]) => {
    const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${g}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } })).json();
    assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
    await app.inject({ method: 'POST', url: `/api/fixtures/${g}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { notes: '', expectedEvents: events.length } });
  };
  await send(g1, [ev(g1, 'setup', 1, { data: { format: 'cricket', overs: 2, battingFirst: 'home' } }), ev(g1, 'period_start', 1), ...inn1, ev(g1, 'period_end', 1), ev(g1, 'period_start', 2), ...inn2, ev(g1, 'period_end', 2), ev(g1, 'match_end', 2)]);
  const f1 = getFixture(g1)!, rules = matchRules(f1), [a, b] = innings(timeline(f1), rules);
  assert.equal(rules.overs, 2);
  assert.deepEqual([a.runs, a.wickets, a.balls], [18, 2, 11]); assert.deepEqual(a.extras, { wd: 1, nb: 1, b: 0, lb: 1, total: 3 });
  assert.deepEqual(a.batting.find(x => x.n === 1), { n: 1, runs: 6, balls: 4, fours: 1, sixes: 0, out: null });
  assert.equal(a.bowling.find(x => x.n === 7)!.runs, 14); assert.equal(a.bowling.find(x => x.n === 8)!.wickets, 1);   // byes and leg byes aren't the bowler's
  assert.deepEqual([b.runs, b.wickets, b.balls], [19, 0, 4]);
  assert.equal(cricketResult([a, b], { home: 'Alpha', away: 'Beta' }, rules, true).text, 'Beta won by 10 wickets (8 balls left)');
  assert.deepEqual([summary(f1).home, summary(f1).away, summary(f1).won], [18, 19, 'away']);
  // A second match won by runs, then the table: 2 for a win, net run rate.
  const g2 = mk(tC, tA);
  await send(g2, [ev(g2, 'period_start', 1), ...[4, 4, 4].map(r => ball(g2, 1, H, { striker: 1, nonStriker: 2, bowler: 7, runs: r, boundary: true })), ev(g2, 'period_end', 1),
    ev(g2, 'period_start', 2), ...[1, 1, 0].map(r => ball(g2, 2, A, { striker: 1, nonStriker: 2, bowler: 7, runs: r })), ev(g2, 'period_end', 2), ev(g2, 'match_end', 2)]);
  const g2inn = innings(timeline(getFixture(g2)!), rules);
  assert.equal(cricketResult(g2inn, { home: 'Gamma', away: 'Alpha' }, rules, true).text, 'Gamma won by 10 runs');
  const t = standings(cc);
  assert.deepEqual(t.map(r => [r.team, r.pts]), [['Gamma U15 Cricket', 2], ['Beta U15 Cricket', 2], ['Alpha U15 Cricket', 0]]);   // Gamma's NRR is higher
  assert.ok((t[0].nrr ?? 0) > (t[1].nrr ?? 0));
  // Validation: runs and extras are checked.
  const bad = (await app.inject({ method: 'POST', url: `/api/fixtures/${g1}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ball(g1, 2, A, { runs: 9 }), ball(g1, 2, A, { runs: 1, extra: 'x' }), ball(g1, 2, A, { runs: 0, wicket: { kind: 'thrown' } })] } })).json();
  assert.equal(bad.rejected.length, 3);
  // The cricket site: scorecard, table with NRR, no discipline page link; the PDF scorecard.
  const page = (await app.inject({ url: `/matches/${g1}`, headers: { host: 'cricket.sport101.ae' } })).body;
  assert.match(page, /UAE Cricket Match Centre/); assert.match(page, /Beta U15 Cricket won by 10 wickets/); assert.match(page, /c Cricketer 4 b Cricketer 8/); assert.match(page, /Fall of wickets/);
  assert.match((await app.inject({ url: `/table?c=${cc}`, headers: { host: 'cricket.sport101.ae' } })).body, /<th>NRR<\/th>/);
  assert.doesNotMatch((await app.inject({ url: '/', headers: { host: 'cricket.sport101.ae' } })).body, /href="\/discipline"/);
  assert.equal((await app.inject({ url: `/matches/${g1}/report.pdf` })).statusCode, 200);
});
