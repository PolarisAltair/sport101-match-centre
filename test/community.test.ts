// The Team page: players and parents, announcements, availability, selection, match day, suspensions and HIA,
// stats sharing and the managers' messages.
process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run, all, nowIso } = await import('../src/db.ts');
const { whoForUser } = await import('../src/staff.ts');
const { hashPin } = await import('../src/auth.ts');
const { outbox } = await import('../src/mail.ts');
const C = await import('../src/community.ts');
seed();

// A club team linked to the home side of an upcoming match, with four players and staff.
const f = one(`SELECT * FROM fixtures WHERE status = 'scheduled' ORDER BY kickoff LIMIT 1`);
run('UPDATE fixtures SET kickoff = ? WHERE id = ?', new Date(Date.now() + 5 * 86400_000).toISOString(), f.id);
const entry = f.home_team_id, oppEntry = f.away_team_id;
const club = one('SELECT club_id FROM teams WHERE id = ?', entry).club_id, oppClub = one('SELECT club_id FROM teams WHERE id = ?', oppEntry).club_id;
const ins = (sql: string, ...p: any[]) => Number(run(sql, ...p).lastInsertRowid);
const group = ins('INSERT INTO age_groups (club_id, name) VALUES (?, ?)', club, 'Test seniors');
const team = ins('INSERT INTO club_teams (club_id, age_group_id, name) VALUES (?,?,?)', club, group, 'Test XV');
run('UPDATE teams SET club_team_id = ? WHERE id = ?', team, entry);
const player = (first: string, dob: string, email: string | null, parent: string | null) =>
  ins(`INSERT INTO players (club_id, age_group_id, first_name, last_name, date_of_birth, email, parent_email, club_team_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    club, group, first, 'Tester', dob, email, parent, team, nowIso());
const adult = player('Adam', '1995-01-01', 'adam@test.example', null);
const kid = player('Kai', `${new Date().getUTCFullYear() - 14}-01-01`, 'kai@test.example', 'parent@test.example');
const third = player('Ben', '1996-03-03', 'ben@test.example', null);
const fourth = player('Cal', '1997-04-04', 'cal@test.example', null);
const user = (email: string, role: string, kind: string, scope: number) => {
  const id = ins('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', email, email.split('@')[0], hashPin('Password-1234'), nowIso());
  run('INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?,?,?,?,?)', id, role, scope, kind, nowIso());
  return id;
};
const managerId = user('tm@test.example', 'team_manager', 'team', team);
const coachId = user('coach@test.example', 'coach', 'team', team);
const medicId = user('medic@test.example', 'medic', 'team', team);
const oppAnalyst = user('opp@test.example', 'stats_analyst', 'club', oppClub);
const W = (id: number) => whoForUser(id)!;
const ctx = (id: number) => C.matchCtx(W(id), f.id, entry)!;
const base = 'https://test.example';

test('roles: manager, coach and medic of the team; others none', () => {
  assert.equal(C.teamRole(W(managerId), team), 'manager');
  assert.equal(C.teamRole(W(coachId), team), 'coach');
  assert.equal(C.teamRole(W(medicId), team), 'medic');
  assert.equal(C.teamRole(W(oppAnalyst), team), null);
  assert.equal(C.roster(team).length, 4);
});

test('sign-in: a link only for emails a club has listed, and the Team page shows their players', async () => {
  outbox.length = 0;
  const r1 = await app.inject({ method: 'POST', url: '/team/signin', payload: 'email=stranger@test.example&terms=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r1.statusCode, 200); assert.equal(outbox.length, 0);
  await app.inject({ method: 'POST', url: '/team/signin', payload: 'email=parent@test.example&terms=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const t = outbox.at(-1)!.text.match(/\/team\/link\?t=([\w-]+)/)![1];
  const r2 = await app.inject({ method: 'POST', url: '/team/link', payload: `t=${t}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r2.statusCode, 302);
  const cookie = String(r2.headers['set-cookie']).split(';')[0];
  const home = await app.inject({ method: 'GET', url: '/team', headers: { cookie } });
  assert.match(home.body, /Kai Tester/);
  // The link works once.
  const again = await app.inject({ method: 'POST', url: '/team/link', payload: `t=${t}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(again.statusCode, 400);
});

test('announcements: Yes / No by the player, or by a parent below the club age; changeable', async () => {
  const id = await C.createAnnouncement(W(coachId), team, { kind: 'training', title: 'Training', day: C.dayIn(new Date(Date.now() + 2 * 86400_000).toISOString()), time: '18:00', place: 'Pitch 2' }, base);
  assert.throws(() => C.answer('kai@test.example', id, kid, 'yes'), /only for yourself/);   // 14: the parent answers
  C.answer('parent@test.example', id, kid, 'yes');
  C.answer('adam@test.example', id, adult, 'no');
  C.answer('adam@test.example', id, adult, 'yes');   // changed their mind
  assert.throws(() => C.answer('adam@test.example', id, kid, 'yes'), /only for yourself/);
  const a = C.answersOf(id);
  assert.equal(a.get(kid).answer, 'yes'); assert.equal(a.get(adult).answer, 'yes'); assert.equal(a.size, 2);
  await assert.rejects(C.createAnnouncement(W(medicId), team, { title: 'x', day: '2030-01-01', time: '10:00' }, base), /team manager or a coach/);
});

test('the club sets the age players answer for themselves (e.g. 12)', () => {
  const ann = C.availabilityAnn(f.id, entry) ?? { id: Number(run(`INSERT INTO announcements (club_team_id, kind, title, starts_at, ask, created_at) VALUES (?, 'training', 'T', ?, 1, ?)`, team, new Date(Date.now() + 86400_000).toISOString(), nowIso()).lastInsertRowid) };
  run('UPDATE clubs SET parent_age = 12 WHERE id = ?', club);
  C.answer('kai@test.example', ann.id, kid, 'yes');   // 14, club age 12: answers himself
  C.answer('parent@test.example', ann.id, kid, 'no'); // a parent still can
  run('UPDATE clubs SET parent_age = 18 WHERE id = ?', club);
  assert.throws(() => C.answer('kai@test.example', ann.id, kid, 'yes'), /only for yourself/);
  run('DELETE FROM announcement_answers WHERE announcement_id = ?', ann.id);
});

test('selection: only available players, not suspended or stood down; start from the last team drops the rest', async () => {
  await C.askAvailability(W(coachId), f.id, entry, base);
  const ann = C.availabilityAnn(f.id, entry);
  C.answer('adam@test.example', ann.id, adult, 'yes');
  C.answer('ben@test.example', ann.id, third, 'yes');
  C.answer('cal@test.example', ann.id, fourth, 'no');
  // Ben was stood down by the medic.
  C.addStandDown(W(medicId), team, { player: third, days: 10, reason: 'other', note: 'Ankle' });
  assert.throws(() => C.saveSelection(W(coachId), ctx(coachId), { [`p${third}`]: '2' }), /Only players who are available/);
  assert.throws(() => C.saveSelection(W(coachId), ctx(coachId), { [`p${fourth}`]: '3' }), /Only players who are available/);
  assert.equal(C.saveSelection(W(coachId), ctx(coachId), { [`p${adult}`]: '10' }), 1);
  // A previous match with all four in the team: starting from it keeps only Adam.
  const prev = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, status) VALUES (?,?,?,?,?, 'submitted')`, f.competition_id, entry, oppEntry, new Date(Date.now() - 7 * 86400_000).toISOString(), 'X');
  [[adult, 9], [third, 1], [fourth, 2], [kid, 3]].forEach(([p, s]) => run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id) VALUES (?,?,?,?,1,?)', prev, entry, s, 'x', p));
  const r = C.startFromLast(W(coachId), ctx(coachId));
  assert.equal(r.kept, 1); assert.equal(r.left.length, 3);
  assert.equal(one('SELECT shirt FROM team_sheets WHERE fixture_id = ? AND player_id = ?', f.id, adult).shirt, 9);
});

test('send the team: the player accepts, then declines, and the coach hears about it', async () => {
  const r = await C.publishTeam(W(coachId), ctx(coachId), base);
  assert.equal(r.told, 1);
  await C.answerSelection('adam@test.example', f.id, adult, 'accepted', base);
  outbox.length = 0;
  await C.answerSelection('adam@test.example', f.id, adult, 'declined', base);
  assert.ok(outbox.some(m => m.to === 'coach@test.example' && /declined/.test(m.subject)));
  await assert.rejects(C.answerSelection('ben@test.example', f.id, third, 'accepted', base), /not in the team/);
});

test('match day: only the picked players and the team staff', async () => {
  C.saveSelection(W(coachId), ctx(coachId), { [`p${adult}`]: '9' });
  await C.answerSelection('adam@test.example', f.id, adult, 'accepted', base);
  outbox.length = 0;
  await C.sendMatchday(W(coachId), ctx(coachId), { meet: '13:00', place: 'Car park', notes: 'Home kit' }, base);
  const to = outbox.map(m => m.to).sort();
  assert.ok(to.includes('adam@test.example') && to.includes('tm@test.example') && to.includes('coach@test.example') && to.includes('medic@test.example'));
  assert.ok(!to.includes('ben@test.example') && !to.includes('parent@test.example'));
  assert.match(outbox[0].text, /Meet at 13:00, Car park/);
});

test('red card: blocked until the hearing, then for the weeks suspended', () => {
  const g = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, status) VALUES (?,?,?,?,?, 'submitted')`, f.competition_id, entry, oppEntry, new Date(Date.now() - 3 * 86400_000).toISOString(), 'X');
  run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id) VALUES (?,?,?,?,1,?)', g, entry, 5, 'Cal Tester', fourth);
  const ev = randomUUID();
  run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,0,'card','home',5,?,1,600000,?,'t',?)`, ev, g, JSON.stringify({ colour: 'red' }), nowIso(), nowIso());
  assert.equal(C.blocks([fourth]).get(fourth)?.kind, 'hearing');
  run(`INSERT INTO hearings (event_id, fixture_id, starts_at, place, status, finding, weeks, created_at, updated_at) VALUES (?,?,?,?, 'held', 'upheld', 2, ?, ?)`, ev, g, nowIso(), 'HQ', nowIso(), nowIso());
  const b = C.blocks([fourth]).get(fourth)!;
  assert.equal(b.kind, 'suspended'); assert.ok(b.until! > new Date(Date.now() + 13 * 86400_000).toISOString());
  run(`UPDATE hearings SET finding = 'not_upheld', weeks = 0 WHERE event_id = ?`, ev);
  assert.equal(C.blocks([fourth]).has(fourth), false);
});

test('HIA: a replacement who never came back on is checked by the medic; failed stands them down for the club days', () => {
  const g = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, status) VALUES (?,?,?,?,?, 'submitted')`, f.competition_id, entry, oppEntry, new Date(Date.now() - 86400_000).toISOString(), 'X');
  run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id) VALUES (?,?,?,?,1,?)', g, entry, 12, 'Adam Tester', adult);
  const ev = randomUUID();
  run(`INSERT INTO match_events (id, fixture_id, seq, type, team, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,0,'sub','home',?,1,900000,?,'t',?)`, ev, g, JSON.stringify({ off: 12, on: 22, kind: 'hia' }), nowIso(), nowIso());
  const todo = C.hiaToCheck(team);
  assert.ok(todo.some(x => x.eventId === ev && x.playerId === adult));
  assert.throws(() => C.checkHia(W(coachId), team, ev, 'failed'), /medic or manager/);
  C.checkHia(W(medicId), team, ev, 'failed');
  const b = C.blocks([adult]).get(adult)!;
  assert.equal(b.kind, 'standdown');
  assert.ok(b.until! > new Date(Date.now() + 12 * 86400_000).toISOString());   // 14 days from the match
  assert.equal(C.hiaToCheck(team).some(x => x.eventId === ev), false);
});

test('team stats: our own records; the other team sees only what we recorded about them, once shared', () => {
  const stat = (team: string, uid: number) => run(`INSERT INTO match_stats (id, fixture_id, team, kind, outcome, period, at, user_id, received_at) VALUES (?,?,?,?,?,1,?,?,?)`,
    randomUUID(), f.id, team, 'tackle', 'made', nowIso(), uid, nowIso());
  stat('home', coachId); stat('away', coachId); stat('away', coachId);   // we charted both teams
  stat('home', oppAnalyst); stat('away', oppAnalyst);                    // they charted both teams
  let s = C.teamStatsFor(ctx(coachId));
  assert.equal(s.mine.n, 3); assert.equal(s.shared, null);
  // The other club shares: we see their records about us (home) only.
  run(`INSERT INTO selections (fixture_id, entry_id, share_stats) VALUES (?,?,1) ON CONFLICT(fixture_id, entry_id) DO UPDATE SET share_stats = 1`, f.id, oppEntry);
  s = C.teamStatsFor(ctx(coachId));
  assert.equal(s.shared!.n, 1); assert.equal(s.shared!.us.tackle.total, 1);
});

test('messages: only the team managers of the two teams', async () => {
  await assert.rejects(C.postMessage(W(coachId), ctx(coachId), 'hello', base), /team managers/);
  await C.postMessage(W(managerId), ctx(managerId), 'We wear blue.', base);
  assert.equal(C.messages(f.id).at(-1).body, 'We wear blue.');
  const page = await app.inject({ method: 'GET', url: `/team/m/${f.id}/${entry}?tab=chat` });
  assert.equal(page.statusCode, 302);   // not signed in
});

test('team pages need a role in the team', async () => {
  const login = await app.inject({ method: 'POST', url: '/login', payload: 'email=opp%40test.example&password=Password-1234', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(login.headers['set-cookie']).split(';')[0];
  assert.equal((await app.inject({ method: 'GET', url: `/team/t/${team}`, headers: { cookie } })).statusCode, 404);
  const c2 = String((await app.inject({ method: 'POST', url: '/login', payload: 'email=coach%40test.example&password=Password-1234', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).headers['set-cookie']).split(';')[0];
  const r = await app.inject({ method: 'GET', url: `/team/m/${f.id}/${entry}`, headers: { cookie: c2 } });
  assert.equal(r.statusCode, 200); assert.match(r.body, /Pick the team/);
  // Every team page has a way home and a way out.
  for (const url of [`/team/m/${f.id}/${entry}`, `/team/t/${team}`, '/team?staff=1']) {
    const p = await app.inject({ method: 'GET', url, headers: { cookie: c2 } });
    assert.match(p.body, /action="\/admin\/logout"/, url);
  }
  assert.match((await app.inject({ method: 'GET', url: `/team/t/${team}`, headers: { cookie: c2 } })).body, /class="hm" href="[^"]+">Home</);
  // A coach with no admin role is sent to their teams, not an empty admin.
  const a = await app.inject({ method: 'GET', url: '/admin', headers: { cookie: c2 } });
  assert.equal(a.headers.location, '/team?staff=1');
});

test('player stats: minutes from replacements and cards; discipline and medical record for team staff', async () => {
  const P = await import('../src/playerstats.ts');
  const ko = new Date(Date.now() - 2 * 86400_000).toISOString();
  const fx = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, status) VALUES (?,?,?,?, 'submitted')`, f.competition_id, entry, oppEntry, ko);
  for (const [shirt, pid, starter] of [[1, adult, 1], [2, third, 1], [16, fourth, 0], [17, kid, 0]])
    run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id) VALUES (?,?,?,?,?,?)', fx, entry, shirt, `P${shirt}`, starter, pid);
  let seq = 0; const M = 60_000;
  const ev = (type: string, period: number, ms: number, data: any = {}, player: number | null = null, team: string | null = 'home') => {
    const id = randomUUID();
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, fx, ++seq, type, team, player, JSON.stringify(data), period, ms, new Date(Date.parse(ko) + seq * 1000).toISOString(), 'd1', nowIso());
    return id;
  };
  ev('period_start', 1, 0, {}, null, null);
  ev('score', 1, 5 * M, { kind: 'try' }, 1);
  ev('card', 1, 10 * M, { colour: 'yellow', reason: 'Dissent' }, 2);
  const hia = ev('sub', 1, 30 * M, { kind: 'hia', off: 1, on: 16 });
  ev('sub', 1, 35 * M, { kind: 'return', ref: hia, on: 1, off: 16 });
  ev('period_end', 1, 40 * M, {}, null, null);
  ev('period_start', 2, 0, {}, null, null);
  ev('sub', 2, 10 * M, { kind: 'injury', off: 2, on: 16 });
  ev('period_end', 2, 40 * M, {}, null, null); ev('match_end', 2, 40 * M, {}, null, null);
  const line = (pid: number) => P.playerMatches(pid).find(m => m.f.id === fx)!;
  assert.equal(P.mins(line(adult).ms!), 75); assert.equal(line(adult).points, 5);
  assert.equal(P.mins(line(third).ms!), 40);   // 10 minutes in the sin bin, then off injured at 50'
  assert.equal(P.mins(line(fourth).ms!), 35);  // 5 minutes as the HIA replacement, then the last 30
  assert.equal(line(kid).played, false);
  const t = P.totals([line(third)]); assert.equal(t.yellow, 1); assert.equal(t.injury, 1);
  // Pages: the coach sees the team table and the player's record; someone outside the team doesn't.
  const c = String((await app.inject({ method: 'POST', url: '/login', payload: 'email=coach%40test.example&password=Password-1234', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).headers['set-cookie']).split(';')[0];
  const tab = await app.inject({ method: 'GET', url: `/team/t/${team}?tab=stats`, headers: { cookie: c } });
  assert.equal(tab.statusCode, 200); assert.match(tab.body, /Player stats/); assert.match(tab.body, />75</);
  const pg = await app.inject({ method: 'GET', url: `/team/t/${team}/p/${third}`, headers: { cookie: c } });
  assert.equal(pg.statusCode, 200); assert.match(pg.body, /Dissent/); assert.match(pg.body, /Injury<\/span> replacement/);
  const o = String((await app.inject({ method: 'POST', url: '/login', payload: 'email=opp%40test.example&password=Password-1234', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).headers['set-cookie']).split(';')[0];
  assert.equal((await app.inject({ method: 'GET', url: `/team/t/${team}/p/${third}`, headers: { cookie: o } })).statusCode, 404);
});

test('front row: the nominated-player replacement and uncontested scrums are valid match events', async () => {
  const R = await import('../src/ruleset.ts');
  const base = { id: randomUUID(), fixtureId: 1, seq: 1, period: 1, clockMs: 1000, at: nowIso(), deviceId: 'd' };
  assert.equal(R.validateEvent({ ...base, type: 'sub', team: 'home', data: { kind: 'front_row', off: 6, on: 17, ref: 'x', card: 'yellow' } } as any, R.RUGBY_UNION_15S), null);
  assert.equal(R.validateEvent({ ...base, type: 'note', team: 'away', data: { kind: 'uncontested', ref: 'x' } } as any, R.RUGBY_UNION_15S), null);
});
