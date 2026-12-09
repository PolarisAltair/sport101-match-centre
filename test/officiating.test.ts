// Officiating: league answers, tournament invitations and tournament referee managers, the weekly ranking,
// coach ratings after the match, and player records per season for club and league staff.
process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run, all, nowIso } = await import('../src/db.ts');
const { hashPin } = await import('../src/auth.ts');
const { outbox } = await import('../src/mail.ts');
const { whoForUser, AUTHORITY_KEY } = await import('../src/staff.ts');
const off = await import('../src/officiating.ts');
seed();

const ct = { 'content-type': 'application/x-www-form-urlencoded' };
const ins = (sql: string, ...p: any[]) => Number(run(sql, ...p).lastInsertRowid);
const refLogin = async (email: string) => (await app.inject({ method: 'POST', url: '/api/login', payload: { email, pin: '123456' } })).json().token as string;
/** The referee web pages (/reports), signed in through the app's hand-off. */
const refCookie = async (email: string) => {
  const r = await app.inject({ method: 'POST', url: '/reports/handoff', payload: new URLSearchParams({ token: await refLogin(email) }).toString(), headers: ct });
  return String([r.headers['set-cookie']].flat()[0]).split(';')[0];
};
const staff = async (email: string, role: string, kind: string | null, scope: number | null) => {
  const id = one('SELECT id FROM users WHERE email = ?', email)?.id ?? ins('INSERT INTO users (email, name, password_hash, created_at) VALUES (?,?,?,?)', email, email.split('@')[0], hashPin('a-long-password-1'), nowIso());
  if (role) run('INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?,?,?,?,?)', id, role, scope, kind, nowIso());
  const s = await app.inject({ method: 'POST', url: '/login', payload: `email=${encodeURIComponent(email)}&password=a-long-password-1`, headers: ct });
  return { id, cookie: String(s.headers['set-cookie']).split(';')[0] };
};
const get = (url: string, cookie: string) => app.inject({ url, headers: { cookie } });
const post = (url: string, body: Record<string, string>, cookie: string) => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { ...ct, cookie } });
const msg = (r: any) => decodeURIComponent(String(r.headers.location ?? '').split('msg=')[1]?.split('&')[0] ?? '');
const admin = async () => String((await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct })).headers['set-cookie']).split(';')[0];
const offId = (email: string) => one('SELECT id FROM officials WHERE email = ?', email).id as number;
// A referee manager account, so the managers' emails have somewhere to go.
await staff('rm.off@example.com', 'referee_manager', null, null);

test('league matches: each official accepts or declines; a decline takes them off and tells the referee managers', async () => {
  const sara = offId('sara.ref@example.com'), mark = offId('mark.ref@example.com');
  const league = one(`SELECT id FROM competitions WHERE name LIKE 'UAE Premiership%'`).id;
  assert.equal(off.compKind(league), 'league');
  const [f1, f2] = all(`SELECT id FROM fixtures WHERE competition_id = ? AND status = 'scheduled' ORDER BY id LIMIT 2`, league).map(f => f.id);
  const later = new Date(Date.now() + 7 * 86400_000).toISOString();
  run('UPDATE fixtures SET kickoff = ?, referee_id = ?, ar1_id = ? WHERE id = ?', later, sara, mark, f1);
  run('UPDATE fixtures SET kickoff = ?, referee_id = ? WHERE id = ?', later, sara, f2);
  // The app shows the answer per match and the number to answer.
  const auth = { authorization: `Bearer ${await refLogin('sara.ref@example.com')}` };
  const list = (await app.inject({ url: '/api/fixtures', headers: auth })).json();
  assert.equal(list.find((f: any) => f.id === f1).answer, 'pending');
  const due0 = (await app.inject({ url: '/api/reports/due', headers: auth })).json().answers;
  assert.ok(due0 >= 2);
  // Accept the first on the web page.
  const c = await refCookie('sara.ref@example.com');
  const page = await get('/reports/appointments', c);
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('To answer') && page.body.includes('Decline'));
  let r = await post(`/reports/appointments/${f1}`, { accept: '1' }, c);
  assert.match(msg(r), /^Accepted/);
  assert.equal(off.answerOf(one('SELECT * FROM fixtures WHERE id = ?', f1), sara), 'accepted');
  assert.equal(off.answerOf(one('SELECT * FROM fixtures WHERE id = ?', f1), mark), 'pending', 'each official answers for themselves');
  // Declining needs a reason; then they're off, the place is listed and the managers are emailed.
  r = await post(`/reports/appointments/${f2}`, { accept: '0', note: '' }, c);
  assert.match(msg(r), /why/);
  const n0 = outbox.length;
  r = await post(`/reports/appointments/${f2}`, { accept: '0', note: 'Away that weekend' }, c);
  assert.match(msg(r), /^Declined/);
  assert.equal(one('SELECT referee_id AS x FROM fixtures WHERE id = ?', f2).x, null);
  assert.equal(one(`SELECT by_whom FROM referee_withdrawals WHERE fixture_id = ?`, f2).by_whom, 'declined');
  await new Promise(res => setTimeout(res, 30));
  assert.ok(outbox.slice(n0).some(m => /declined/.test(m.subject) && m.text.includes('Away that weekend')));
  const a = await admin();
  const refs = await get('/admin/referees', a);
  assert.ok(refs.body.includes('New appointments needed') && refs.body.includes('declined'));
  // The appointments page and the fixture page show who still has to answer.
  const ap = await get(`/admin/appointments?scope=c:${league}&day=&crew=1`, a);
  assert.ok(ap.body.includes('waiting for answer'));
  const fp = await get(`/admin/fixtures/${f1}`, a);
  assert.ok(fp.body.includes('accepted ✓') && fp.body.includes('waiting for answer'));
  // Moved to another role: asked again.
  run('UPDATE fixtures SET referee_id = NULL, ar2_id = ? WHERE id = ?', sara, f1);
  assert.equal(off.answerOf(one('SELECT * FROM fixtures WHERE id = ?', f1), sara), 'pending');
  // A competition set as a tournament has no per-match answers.
  run(`UPDATE competitions SET kind = 'tournament' WHERE id = ?`, league);
  assert.equal(off.answerOf(one('SELECT * FROM fixtures WHERE id = ?', f1), sara), null);
  run(`UPDATE competitions SET kind = NULL WHERE id = ?`, league);
});

test('tournaments: invited once for the whole tournament; tournament referee managers appoint only the knockouts', async () => {
  const { PRESETS } = await import('../src/ruleset.ts');
  const { setUpPools, generatePoolMatches } = await import('../src/pools.ts');
  const { itemsOf, saveAppointments } = await import('../src/appointments.ts');
  const ev = 'Test Sevens 2027';
  const cid = ins(`INSERT INTO competitions (name, season, ruleset, event) VALUES ('Test 7s U18', '2027', ?, ?)`, JSON.stringify(PRESETS['7s']), ev);
  const club = one('SELECT id FROM clubs ORDER BY id LIMIT 1').id;
  for (let i = 1; i <= 4; i++) run('INSERT INTO teams (club_id, competition_id, name, seed) VALUES (?,?,?,?)', club, cid, `T7 ${i}`, i);
  setUpPools(cid, 1, true);
  generatePoolMatches(cid, { start: new Date(Date.now() + 10 * 86400_000).toISOString(), slotMinutes: 22, pitches: 1, pitchNames: [] });
  assert.equal(off.compKind(cid), 'tournament');
  const pool = all('SELECT id FROM fixtures WHERE competition_id = ? ORDER BY id', cid).map(f => f.id);
  const ko = pool.pop()!; run(`UPDATE fixtures SET stage = 'knockout' WHERE id = ?`, ko);   // one match treated as a knockout
  const sara = offId('sara.ref@example.com'), faisal = offId('faisal.ref@example.com');
  const a = await admin();
  // The referee manager invites Sara and Faisal: an email each.
  const n0 = outbox.length;
  let r = await post(`/admin/tournaments/invite?event=${encodeURIComponent(ev)}`, { [`o_${sara}`]: '1', [`o_${faisal}`]: '1' }, a);
  assert.match(msg(r), /2 invitations sent/);
  await new Promise(res => setTimeout(res, 30));
  assert.equal(outbox.slice(n0).filter(m => m.subject.includes(ev)).length, 2);
  assert.ok((await get(`/admin/tournaments?event=${encodeURIComponent(ev)}`, a)).body.includes('Waiting'));
  // Appointed to a pool match by the referee manager: no per-match answer, the tournament invitation is what counts.
  run('UPDATE fixtures SET referee_id = ? WHERE id = ?', faisal, pool[0]);
  assert.equal(off.answerOf(one('SELECT * FROM fixtures WHERE id = ?', pool[0]), faisal), null);
  assert.equal(off.statusFor(cid, null, faisal)!.text, 'tournament invitation not answered');
  // Sara accepts the tournament; Faisal declines it and is taken off its matches.
  const cs = await refCookie('sara.ref@example.com');
  assert.ok((await get('/reports/appointments', cs)).body.includes('Accept the tournament'));
  r = await post(`/reports/appointments/tournament?event=${encodeURIComponent(ev)}`, { accept: '1' }, cs);
  assert.match(msg(r), /Thank you/);
  assert.equal(off.tourStatus(ev, 'rugby', sara)!.status, 'accepted');
  const cf = await refCookie('faisal.ref@example.com');
  r = await post(`/reports/appointments/tournament?event=${encodeURIComponent(ev)}`, { accept: '0', note: 'Injured' }, cf);
  assert.match(msg(r), /Declined/);
  assert.equal(one('SELECT referee_id AS x FROM fixtures WHERE id = ?', pool[0]).x, null);
  // A tournament referee manager, appointed by the referee manager.
  r = await post(`/admin/tournaments/manager?event=${encodeURIComponent(ev)}`, { name: 'Tina Tour', email: 'tina.tour@example.com' }, a);
  assert.match(msg(r), /Added/);
  const tina = one(`SELECT id FROM users WHERE email = 'tina.tour@example.com'`).id;
  run('UPDATE users SET password_hash = ? WHERE id = ?', hashPin('a-long-password-1'), tina);
  const w = whoForUser(tina)!;
  assert.deepEqual(w.tourEvents, [`${ev}|rugby`]);
  const items = itemsOf(w, { kind: 'e', value: ev }, '');
  assert.equal(items.find(i => i.key === `f:${ko}`)!.editable, true, 'knockouts: theirs');
  assert.equal(items.find(i => i.key === `f:${pool[1]}`)!.editable, false, 'pool matches: the referee managers');
  // Their appointment needs no answer: saved straight onto the list, the pool match unchanged.
  const n = saveAppointments(w, items, { [`ref_f:${ko}`]: String(sara), [`ref_f:${pool[1]}`]: String(sara) });
  assert.equal(n, 1);
  assert.equal(one('SELECT referee_id AS x FROM fixtures WHERE id = ?', ko).x, sara);
  assert.equal(one('SELECT referee_id AS x FROM fixtures WHERE id = ?', pool[1]).x, null);
  assert.equal(off.answerOf(one('SELECT * FROM fixtures WHERE id = ?', ko), sara), null);
  // Signed in: the Appointments and Tournaments pages, but not referees or the ranking.
  const s = await app.inject({ method: 'POST', url: '/login', payload: 'email=tina.tour%40example.com&password=a-long-password-1', headers: ct });
  const tc = String(s.headers['set-cookie']).split(';')[0];
  assert.equal((await get(`/admin/appointments?scope=${encodeURIComponent(`e:${ev}`)}`, tc)).statusCode, 200);
  assert.equal((await get(`/admin/tournaments?event=${encodeURIComponent(ev)}`, tc)).statusCode, 200);
  for (const p of ['/admin/referees', '/admin/rankings']) assert.equal((await get(p, tc)).statusCode, 403, p);
  assert.ok((await get('/admin/tournaments?event=Other', tc)).body.includes('No access'));
  // Appointing a pool match through the page is refused for them (not editable), so nothing changes.
  await post(`/admin/appointments?scope=${encodeURIComponent(`e:${ev}`)}&day=`, { do: 'save', [`ref_f:${pool[1]}`]: String(sara) }, tc);
  assert.equal(one('SELECT referee_id AS x FROM fixtures WHERE id = ?', pool[1]).x, null);
});

test('weekly ranking: last week is the starting point; move up and down, positions and notes; history and reminder', async () => {
  const a = await admin();
  const week = off.weekOf(), last = off.addDays(week, -7);
  assert.ok(off.rankingDue());
  assert.ok((await get('/admin/referees', a)).body.includes('Weekly ranking not reviewed yet'));
  // Last week: saved in name order.
  let r = await post(`/admin/rankings?week=${last}`, {}, a);
  assert.match(msg(r), /Ranking saved/);
  const lastOrder = off.rankingOf(last).rows.map(x => x.id);
  // This week starts from last week's order, not reviewed yet.
  let cur = off.rankingOf(week);
  assert.equal(cur.saved, false);
  assert.deepEqual(cur.rows.map(x => x.id), lastOrder);
  const third = lastOrder[2];
  r = await post(`/admin/rankings?week=${week}`, { move: `${third}:up` }, a);
  assert.match(msg(r), /Moved/);
  cur = off.rankingOf(week);
  assert.equal(cur.rows[1].id, third);
  assert.equal(cur.rows[1].prev, 3, 'movement against last week');
  // Type a position and a note.
  const bottom = cur.rows.at(-1)!.id;
  await post(`/admin/rankings?week=${week}`, { [`pos_${bottom}`]: '1', [`note_${bottom}`]: 'Excellent final' }, a);
  cur = off.rankingOf(week);
  assert.equal(cur.rows[0].id, bottom);
  assert.equal(cur.rows[0].note, 'Excellent final');
  assert.ok(!off.rankingDue());
  const page = await get('/admin/rankings', a);
  assert.ok(page.body.includes('Reviewed') && page.body.includes('▲'));
  assert.ok((await get(`/admin/referees/${bottom}`, a)).body.includes('Excellent final'));
  // Monday reminder to the referee managers, once a week (when not reviewed).
  run('DELETE FROM referee_rankings WHERE week = ?', week);
  const { getSetting } = await import('../src/viewers.ts');
  await off.runOfficiatingNotices('https://test', () => {});
  const hour = new Date(Date.now() + 4 * 3600_000).getUTCHours();
  if (hour >= 8) assert.ok(getSetting(`rank_mail:${week}:rugby`));
  // Only referee managers.
  const club = await staff('club.rank@example.com', 'club_admin', 'club', one('SELECT id FROM clubs LIMIT 1').id);
  assert.equal((await get('/admin/rankings', club.cookie)).statusCode, 403);
});

test('coach ratings: a to-do after the match, once per team, within 48 hours; seen by the referee and the managers', async () => {
  const sara = offId('sara.ref@example.com');
  const f = one(`SELECT * FROM fixtures WHERE status = 'scheduled' AND referee_id IS NULL ORDER BY id DESC LIMIT 1`) ?? one(`SELECT * FROM fixtures ORDER BY id DESC LIMIT 1`);
  const club = one('SELECT club_id FROM teams WHERE id = ?', f.home_team_id).club_id;
  const team = ins('INSERT INTO club_teams (club_id, name) VALUES (?, ?)', club, 'Rating XV');
  run('UPDATE teams SET club_team_id = ? WHERE id = ?', team, f.home_team_id);
  // Played yesterday.
  run(`UPDATE fixtures SET referee_id = ?, kickoff = ?, status = 'submitted', submitted_at = ? WHERE id = ?`, sara, new Date(Date.now() - 26 * 3600_000).toISOString(), new Date(Date.now() - 24 * 3600_000).toISOString(), f.id);
  const coach = await staff('coach.rate@example.com', 'coach', 'team', team);
  // On the coach's Team page and their home: a to-do.
  let page = await get(`/team/t/${team}`, coach.cookie);
  assert.ok(page.body.includes('To do: rate the referee') && page.body.includes(`/team/rate/${f.id}/${team}`));
  assert.ok((await get('/team?staff=1', coach.cookie)).body.includes('rate the referee'));
  // The form; stars and both comments needed.
  assert.ok((await get(`/team/rate/${f.id}/${team}`, coach.cookie)).body.includes('What could be better'));
  let r = await post(`/team/rate/${f.id}/${team}`, { stars: '4', good: 'Clear signals', better: '' }, coach.cookie);
  assert.match(decodeURIComponent(String(r.headers.location)), /what could be better/i);
  const n0 = outbox.length;
  r = await post(`/team/rate/${f.id}/${team}`, { stars: '4', good: 'Clear signals', better: 'Offside line at rucks' }, coach.cookie);
  assert.match(decodeURIComponent(String(r.headers.location)), /Thank you/);
  await new Promise(res => setTimeout(res, 30));
  const sent = outbox.slice(n0);
  assert.ok(sent.some(m => m.to === 'sara.ref@example.com' && m.text.includes('Offside line at rucks') && !m.text.includes('coach.rate')), 'the referee sees the team, not the coach');
  assert.ok(sent.some(m => m.to !== 'sara.ref@example.com' && /Coach rating for/.test(m.subject) && m.text.includes('coach.rate')), 'the managers see who rated');
  // Once per team: the to-do is gone and a second rating is refused.
  assert.ok(!(await get(`/team/t/${team}`, coach.cookie)).body.includes('To do: rate the referee'));
  r = await post(`/team/rate/${f.id}/${team}`, { stars: '1', good: 'x', better: 'y' }, coach.cookie);
  assert.match(decodeURIComponent(String(r.headers.location)), /each team rates once/);
  // The referee's feedback page, and the referee manager's view.
  const c = await refCookie('sara.ref@example.com');
  const fb = await get('/reports/feedback', c);
  assert.ok(fb.body.includes('Offside line at rucks') && fb.body.includes('Rating XV') && !fb.body.includes('coach.rate'));
  const a = await admin();
  assert.ok((await get(`/admin/referees/${sara}`, a)).body.includes('Coach ratings'));
  assert.ok((await get('/admin/rankings', a)).body.includes('4.0'));
  // Older than 48 hours after the match: closed.
  run(`UPDATE fixtures SET kickoff = ?, submitted_at = ? WHERE id = ?`, new Date(Date.now() - 80 * 3600_000).toISOString(), new Date(Date.now() - 78 * 3600_000).toISOString(), f.id);
  run('DELETE FROM referee_ratings WHERE fixture_id = ?', f.id);
  assert.equal(off.ratingsDue(whoForUser(coach.id)!).length, 0);
  // Not the coach of this team: no access.
  const other = await staff('other.coach@example.com', 'coach', 'team', ins('INSERT INTO club_teams (club_id, name) VALUES (?, ?)', club, 'Other XV'));
  assert.equal((await get(`/team/rate/${f.id}/${team}`, other.cookie)).statusCode, 404);
});

test('player records: playing time and discipline per season, past seasons kept; club, team and league staff', async () => {
  const f = one(`SELECT * FROM fixtures ORDER BY id LIMIT 1`);
  const club = one('SELECT club_id FROM teams WHERE id = ?', f.home_team_id).club_id;
  const pid = ins(`INSERT INTO players (club_id, first_name, last_name, created_at) VALUES (?, 'Rory', 'Record', ?)`, club, nowIso());
  // Played two seasons ago, a yellow card in that match.
  const old = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, status) VALUES (?,?,?,?,'submitted')`, f.competition_id, f.home_team_id, f.away_team_id, '2024-10-12T10:00:00.000Z');
  run(`INSERT INTO team_sheets (fixture_id, team_id, player_id, shirt, player_name, starter) VALUES (?,?,?,?,?,1)`, old, f.home_team_id, pid, 7, 'Rory Record');
  const e = (seq: number, type: string, extra: any = {}) => run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    randomUUID(), old, seq, type, extra.team ?? null, extra.player ?? null, JSON.stringify(extra.data ?? {}), extra.period ?? 1, extra.clock ?? 0, '2024-10-12T10:00:00.000Z', 't', nowIso());
  e(1, 'period_start'); e(2, 'card', { team: 'home', player: 7, data: { colour: 'yellow', reason: 'Offside' }, clock: 600000 });
  e(3, 'period_end', { clock: 2400000 }); e(4, 'period_start', { period: 2 }); e(5, 'period_end', { period: 2, clock: 2400000 }); e(6, 'match_end', { period: 2, clock: 2400000 });
  // Club administrator: the record with every season, and the medical section.
  const ca = await staff('club.rec@example.com', 'club_admin', 'club', club);
  let page = await get(`/admin/players/${pid}/record`, ca.cookie);
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('Season by season') && page.body.includes('Medical'));
  const { seasonName, seasonOf } = await import('../src/playerstats.ts');
  const oldSeason = seasonOf('2024-10-12T10:00:00.000Z');
  page = await get(`/admin/players/${pid}/record?season=${oldSeason}`, ca.cookie);
  assert.ok(page.body.includes(seasonName(oldSeason)) && page.body.includes('Yellow') && page.body.includes('Offside'));
  assert.ok((await get(`/admin/players?club=${club}`, ca.cookie)).body.includes('Rory Record'));
  // League administrator of a body whose competition the club plays in: playing time and discipline, no medical.
  const org = ins(`INSERT INTO organisations (name, short, created_at) VALUES ('Records League', 'RL', ?)`, nowIso());
  run('UPDATE competitions SET organisation_id = ? WHERE id = ?', org, f.competition_id);
  const la = await staff('league.rec@example.com', 'league_admin', 'org', org);
  page = await get(`/admin/players/${pid}/record?season=${oldSeason}`, la.cookie);
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('Offside') && !page.body.includes('<h2>Medical'));
  assert.ok((await get(`/admin/players?q=Rory`, la.cookie)).body.includes('Rory Record'));
  // A league body the club doesn't play in: no access.
  const org2 = ins(`INSERT INTO organisations (name, short, created_at) VALUES ('Other League', 'OL', ?)`, nowIso());
  const lb = await staff('league2.rec@example.com', 'league_admin', 'org', org2);
  assert.ok((await get(`/admin/players/${pid}/record`, lb.cookie)).body.includes('No access'));
  // Team manager and coach (Team page) still see it there, with the season-by-season table.
  const team = ins('INSERT INTO club_teams (club_id, name) VALUES (?, ?)', club, 'Records XV');
  run('UPDATE players SET club_team_id = ? WHERE id = ?', team, pid);
  const tm = await staff('tm.rec@example.com', 'team_manager', 'team', team);
  page = await get(`/team/t/${team}/p/${pid}?season=${oldSeason}`, tm.cookie);
  assert.ok(page.body.includes('Season by season') && page.body.includes('Offside'));
  const co = await staff('coach.rec@example.com', 'coach', 'team', team);
  assert.equal((await get(`/admin/players/${pid}/record`, co.cookie)).statusCode, 200);
});
