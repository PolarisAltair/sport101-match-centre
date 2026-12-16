process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
process.env.LIVEKIT_URL = 'wss://voice.test'; process.env.LIVEKIT_API_KEY = 'APItest'; process.env.LIVEKIT_API_SECRET = 'test-secret-for-voice-tokens-0123456789';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run, all } = await import('../src/db.ts');
const { standings, getFixture, summary } = await import('../src/derive.ts');
seed();

const timelineHas = (fid: number, id: string) => !!one('SELECT 1 AS k FROM match_events WHERE fixture_id = ? AND id = ?', fid, id);
const login = async (email: string) =>
  (await app.inject({ method: 'POST', url: '/api/login', payload: { email, pin: '123456' } })).json().token as string;
const ev = (fixtureId: number, seq: number, type: string, extra: any = {}) =>
  ({ id: randomUUID(), fixtureId, seq, type, period: 1, clockMs: seq * 60000, at: new Date().toISOString(), deviceId: 't', data: {}, ...extra });
// Each call takes a fresh scheduled fixture and appoints this referee to it.
const upcomingFor = (email: string) => {
  const free = one(`SELECT id FROM fixtures WHERE status = 'scheduled' AND id NOT IN (SELECT DISTINCT fixture_id FROM match_events) ORDER BY kickoff LIMIT 1`);
  // Out of unused demo matches: add a fresh one, copied from the first fixture.
  const id = (free?.id ?? Number(run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue)
    SELECT competition_id, home_team_id, away_team_id, ?, venue FROM fixtures ORDER BY id LIMIT 1`, new Date().toISOString()).lastInsertRowid)) as number;
  run('UPDATE fixtures SET referee_id = (SELECT id FROM officials WHERE email = ?) WHERE id = ?', email, id);
  return id;
};

test('wrong PIN is refused', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '000000' } });
  assert.equal(r.statusCode, 401);
});

test('uploads are idempotent: resending the same batch never double-counts', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const batch = [ev(fid, 0, 'period_start'), ev(fid, 1, 'score', { team: 'home', player: 11, data: { kind: 'try' } }), ev(fid, 2, 'score', { team: 'home', data: { kind: 'conversion' } })];
  for (let i = 0; i < 3; i++) {
    const r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: batch } });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.json().score, [7, 0]);
  }
  assert.equal(one('SELECT COUNT(*) AS n FROM match_events WHERE fixture_id = ?', fid).n, 3);
});

test('a void removes an event from the score', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com') ?? 0;
  const pen = ev(fid, 10, 'score', { team: 'away', player: 10, data: { kind: 'penalty_goal' } });
  let r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [pen] } });
  const before = r.json().score[1];
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ev(fid, 11, 'void', { data: { target: pen.id } })] } });
  assert.equal(r.json().score[1], before - 3);
});

test('only the appointed referee can upload to a match', async () => {
  const fid = upcomingFor('sara.ref@example.com');
  const other = await login('mark.ref@example.com');
  const r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${other}` }, payload: { events: [ev(fid, 0, 'period_start')] } });
  assert.equal(r.statusCode, 403);
  const anon = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, payload: { events: [] } });
  assert.equal(anon.statusCode, 401);
});

test('invalid events are rejected, valid ones in the same batch still land', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com') ?? 0;
  const good = ev(fid, 20, 'score', { team: 'home', data: { kind: 'drop_goal' } });
  const bad = ev(fid, 21, 'score', { team: 'home', data: { kind: 'touchdown' } });
  const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [good, bad] } })).json();
  assert.deepEqual(r.accepted, [good.id]);
  assert.equal(r.rejected[0].reason, 'invalid_data.kind');
});

test('submit refuses if the server is missing events the device recorded', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com') ?? 0;
  const r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { expectedEvents: 999 } });
  assert.equal(r.statusCode, 409);
});

test('watch pairing: a one-time code becomes a token, and only once', async () => {
  const token = await login('faisal.ref@example.com');
  const { code } = (await app.inject({ method: 'POST', url: '/api/pair', headers: { authorization: `Bearer ${token}` }, payload: {} })).json();
  const claim = await app.inject({ method: 'POST', url: '/api/pair/claim', payload: { code } });
  assert.equal(claim.statusCode, 200);
  assert.equal(claim.json().official.name, 'Faisal Rahman');
  const again = await app.inject({ method: 'POST', url: '/api/pair/claim', payload: { code } });
  assert.equal(again.statusCode, 401);
  const list = await app.inject({ method: 'GET', url: '/api/fixtures', headers: { authorization: `Bearer ${claim.json().token}` } });
  assert.ok(Array.isArray(list.json()));
});

test('Garmin watch list: a small object, the matches the referee records, no team sheets', async () => {
  const token = await login('sara.ref@example.com');
  const { code } = (await app.inject({ method: 'POST', url: '/api/pair', headers: { authorization: `Bearer ${token}` }, payload: {} })).json();
  const watch = (await app.inject({ method: 'POST', url: '/api/pair/claim', payload: { code } })).json().token;
  const r = await app.inject({ method: 'GET', url: '/api/watch/fixtures', headers: { authorization: `Bearer ${watch}` } });
  assert.equal(r.statusCode, 200);
  const b = r.json();
  assert.equal(typeof b.official, 'string');
  assert.ok(Array.isArray(b.fixtures) && b.fixtures.length > 0);
  const f = b.fixtures[0];
  assert.ok(f.rules.scoring.try && f.rules.cards.yellow && b.presets['7s'].periodMinutes === 7);
  assert.equal(f.home.sheet, undefined);
  assert.ok(r.body.length < 4000 * b.fixtures.length);
  assert.equal((await app.inject({ method: 'GET', url: '/api/watch/fixtures' })).statusCode, 401);
  // Team sheets come per match: [shirt, short name, starter]
  const sh = await app.inject({ method: 'GET', url: `/api/watch/fixtures/${f.id}/sheet`, headers: { authorization: `Bearer ${watch}` } });
  assert.equal(sh.statusCode, 200);
  const both = sh.json();
  assert.ok(Array.isArray(both.home) && Array.isArray(both.away));
  if (both.home.length) { const [n, name, st] = both.home[0]; assert.equal(typeof n, 'number'); assert.ok(name.length <= 16); assert.ok(st === 0 || st === 1); }
  const other = one<{ id: number }>('SELECT id FROM fixtures WHERE referee_id IS NOT (SELECT id FROM officials WHERE email = ?) LIMIT 1', 'sara.ref@example.com');
  if (other) assert.equal((await app.inject({ method: 'GET', url: `/api/watch/fixtures/${other.id}/sheet`, headers: { authorization: `Bearer ${watch}` } })).statusCode, 404);
});

test('referee fitness: only for their own match, sane numbers, replaced on resend, private', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const start = new Date(Date.now() - 100 * 60_000).toISOString(), end = new Date().toISOString();
  const send = (b: any, id = fid) => app.inject({ method: 'POST', url: `/api/fixtures/${id}/fitness`, headers: { authorization: `Bearer ${token}` }, payload: b });
  assert.equal((await send({ start, end, steps: 9800, distanceM: 7600, hrMin: 92, hrMax: 186, hrAvg: 151, kcal: 820, source: 'apple-watch-workout' })).statusCode, 200);
  assert.equal((await send({ start, end, steps: 9900, distanceM: 7700, hrMin: 90, hrMax: 188, hrAvg: 150 })).statusCode, 200);   // replaced
  assert.equal((await send({ start, end, hrMin: 190, hrMax: 120 })).statusCode, 400);
  assert.equal((await send({ start, end, distanceM: 90000 })).statusCode, 400);
  const other = one(`SELECT id FROM fixtures WHERE COALESCE(referee_id, 0) != (SELECT id FROM officials WHERE email = 'sara.ref@example.com') LIMIT 1`).id;
  assert.equal((await send({ start, end, steps: 1 }, other)).statusCode, 404);
  const mine = (await app.inject({ method: 'GET', url: '/api/fitness', headers: { authorization: `Bearer ${token}` } })).json();
  const row = mine.matches.find((m: any) => m.fixtureId === fid);
  assert.equal(row.steps, 9900); assert.equal(row.hrMax, 188); assert.equal(row.minutes, 100);
  assert.equal((await app.inject({ method: 'GET', url: '/api/fitness' })).statusCode, 401);
});

test('league points: 4 for a win, try bonus at 4 tries, losing bonus within 7', async () => {
  const comp = one('SELECT id FROM competitions').id;
  const f = one(`SELECT * FROM fixtures WHERE status = 'scheduled' AND competition_id = ? ORDER BY kickoff DESC LIMIT 1`, comp);
  const before = Object.fromEntries(standings(comp).map(r => [r.teamId, r.pts]));
  // Home: 4 tries = 20. Away: 3 penalties + 1 try = 14 (lost by 6).
  const evs = [
    ...[1, 2, 3, 4].map(i => ev(f.id, i, 'score', { team: 'home', data: { kind: 'try' } })),
    ...[5, 6, 7].map(i => ev(f.id, i, 'score', { team: 'away', data: { kind: 'penalty_goal' } })),
    ev(f.id, 8, 'score', { team: 'away', data: { kind: 'try' } }),
  ];
  for (const e of evs) run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    e.id, f.id, e.seq, e.type, e.team, null, JSON.stringify(e.data), 1, e.clockMs, e.at, 't', e.at);
  run(`UPDATE fixtures SET status = 'submitted' WHERE id = ?`, f.id);
  const after = Object.fromEntries(standings(comp).map(r => [r.teamId, r.pts]));
  assert.equal(after[f.home_team_id] - before[f.home_team_id], 5); // win 4 + try bonus 1
  assert.equal(after[f.away_team_id] - before[f.away_team_id], 1); // losing bonus
});

test('public pages and PDF render', async () => {
  const fid = one(`SELECT id FROM fixtures WHERE status = 'submitted' LIMIT 1`).id;
  for (const url of ['/', '/table', '/discipline', '/referees', '/referees/1', `/matches/${fid}`, '/ref/'])
    assert.equal((await app.inject({ url })).statusCode, 200, url);
  const pdf = await app.inject({ url: `/matches/${fid}/report.pdf` });
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(pdf.rawPayload.subarray(0, 4).toString(), '%PDF');
});

test('admin pages need the admin key', async () => {
  assert.equal((await app.inject({ url: '/admin' })).statusCode, 302);
  const r = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  assert.equal((await app.inject({ url: '/admin', headers: { cookie } })).headers.location, '/admin/fixtures');
  for (const path of ['/admin/fixtures', '/admin/competitions', '/admin/clubs', '/admin/teams', '/admin/referees', '/admin/fixtures/1', '/admin/competitions/1', '/admin/clubs/1', '/admin/teams/1', '/admin/referees/1']) {
    assert.equal((await app.inject({ url: path })).statusCode, 302, `${path} without key`);
    assert.equal((await app.inject({ url: path, headers: { cookie } })).statusCode, 200, path);
  }
});

test('referee setup: 7s with custom half length changes the match minutes and squad', async () => {
  const { matchRules, getFixture, fmtClock } = await import('../src/derive.ts');
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const events = [
    ev(fid, 0, 'setup', { data: { format: '7s', periodMinutes: 10, homeColour: '#d32f2f', awayColour: '#111111' } }),
    ev(fid, 1, 'period_start'),
  ];
  const r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } });
  assert.equal(r.json().rejected.length, 0);
  const rules = matchRules(getFixture(fid)!);
  assert.equal(rules.format, '7s');
  assert.equal(rules.periodMinutes, 10);
  assert.equal(rules.squad.starters, 7);
  assert.equal(rules.cards.yellow!.minutes, 2);
  assert.equal(fmtClock(2, 2 * 60000, rules), "13'");
  const bad = ev(fid, 2, 'setup', { data: { format: '13s' } });
  const r2 = (await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [bad] } })).json();
  assert.equal(r2.rejected[0].reason, 'invalid_data.format');
});

test('missed conversions and penalty kicks record the kicker', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const events = [
    ev(fid, 0, 'conversion_missed', { team: 'home', player: 10 }),
    ev(fid, 1, 'penalty_missed', { team: 'away', player: 15 }),
  ];
  const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } })).json();
  assert.equal(r.accepted.length, 2);
  assert.deepEqual(r.score, [0, 0]);
  const page = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(page, /Conversion missed – .*#10/);
  assert.match(page, /Penalty kick missed – .*#15/);
});

test('devices get jersey colours and both rule presets', async () => {
  const token = await login('sara.ref@example.com');
  const list = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json();
  const f = list.find((x: any) => x.home.colour);
  assert.ok(f, 'a fixture with a home colour');
  assert.match(f.home.colour, /^#[0-9a-f]{6}$/i);
  assert.equal(f.presets['7s'].periodMinutes, 7);
  assert.equal(f.presets['15s'].conversionSeconds, 90);
  assert.ok(list.some((x: any) => x.rules.format === '7s'), 'the demo sevens match is listed');
});

test('admin can create a 7s competition and set jersey colours', async () => {
  const r = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  const form = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
  await app.inject({ method: 'POST', url: '/admin/competitions', headers: form, payload: 'name=Test+7s&season=2027&format=7s&periodMinutes=' });
  const comp = one(`SELECT ruleset FROM competitions WHERE name = 'Test 7s'`);
  assert.equal(JSON.parse(comp.ruleset).periodMinutes, 7);
  const fid = one(`SELECT id, kickoff FROM fixtures WHERE status = 'scheduled' LIMIT 1`);
  const local = new Date(Date.parse(fid.kickoff) + 4 * 3600_000).toISOString().slice(0, 16);
  await app.inject({ method: 'POST', url: `/admin/fixtures/${fid.id}`, headers: form,
    payload: `kickoff=${encodeURIComponent(local)}&venue=X&referee_id=&home_colour=%23d32f2f&away_colour=bad` });
  const after = one('SELECT home_colour, away_colour FROM fixtures WHERE id = ?', fid.id);
  assert.equal(after.home_colour, '#d32f2f');
  assert.equal(after.away_colour, null);
});

test('replacement types: tactical, injury, HIA, blood and return are accepted; others rejected', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const hia = ev(fid, 0, 'sub', { team: 'home', data: { kind: 'hia', off: 7, on: 22 } });
  const events = [hia,
    ev(fid, 1, 'sub', { team: 'away', data: { kind: 'blood', off: 4, on: 19 } }),
    ev(fid, 2, 'sub', { team: 'away', data: { kind: 'injury', off: 9, on: 21 } }),
    ev(fid, 3, 'sub', { team: 'home', data: { kind: 'return', off: 22, on: 7, ref: hia.id } }),
    ev(fid, 4, 'sub', { team: 'home', data: { kind: 'swap', off: 1, on: 2 } })];
  const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } })).json();
  assert.equal(r.accepted.length, 4);
  assert.equal(r.rejected[0].reason, 'invalid_data.kind');
  const page = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(page, /HIA replacement: #22 on, #7 off/);
  assert.match(page, /#7 returns, #22 off/);
});

test('referee can shorten sin bins for youth matches', async () => {
  const { matchRules, getFixture } = await import('../src/derive.ts');
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const r = (await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` },
    payload: { events: [ev(fid, 0, 'setup', { data: { format: '15s', periodMinutes: 30, yellowMinutes: 5, red20Minutes: 15 } }),
                        ev(fid, 1, 'setup', { data: { yellowMinutes: 99 } })] } })).json();
  assert.equal(r.accepted.length, 1);
  assert.equal(r.rejected[0].reason, 'invalid_data.yellowMinutes');
  const rules = matchRules(getFixture(fid)!);
  assert.equal(rules.cards.yellow!.minutes, 5);
  assert.equal(rules.cards.red20!.minutes, 15);
  assert.equal(rules.cards.red!.minutes, null);
});

test('one recorder per match: a second device is refused until the admin releases it', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const post = (events: any[]) => app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } }).then(r => r.json());
  const a = await post([ev(fid, 0, 'period_start', { deviceId: 'watch-A' }), ev(fid, 1, 'score', { team: 'home', data: { kind: 'try' }, deviceId: 'watch-A' })]);
  assert.equal(a.accepted.length, 2); assert.equal(a.recorder, 'watch-A');
  const b = await post([ev(fid, 2, 'score', { team: 'home', data: { kind: 'try' }, deviceId: 'phone-B' })]);
  assert.equal(b.rejected[0].reason, 'other_device');
  assert.deepEqual(b.score, [5, 0]);
  const list = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(list.find((f: any) => f.id === fid).recorder, 'watch-A');
  const r = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/release`, headers: { cookie: String(r.headers['set-cookie']).split(';')[0] } });
  const c = await post([ev(fid, 3, 'score', { team: 'home', data: { kind: 'try' }, deviceId: 'phone-B' })]);
  assert.equal(c.accepted.length, 1); assert.equal(c.recorder, 'phone-B');
});

test('youth tournament: sevens points, and player names hidden on the public site and PDF', async () => {
  const r = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  const form = (url: string, body: Record<string, string>) => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(),
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  await form('/admin/competitions', { name: 'DASSA U18 7s', season: '2026', format: '7s', public_names: 'initials' });
  const comp = one(`SELECT * FROM competitions WHERE name = 'DASSA U18 7s'`);
  assert.equal(comp.public_names, 'initials');
  assert.equal(JSON.parse(comp.ruleset).league.loss, 1, '7s gets sevens tournament points by default');
  for (const school of ['Dubai English Speaking School', 'Test School Two']) {
    await form('/admin/clubs', { name: school, short: school.slice(0, 4) });
    await form('/admin/teams', { club_id: String(one('SELECT id FROM clubs WHERE name = ?', school).id), name: `${school} U18`, competition_id: String(comp.id) });
  }
  const [h, a] = [0, 1].map(i => one(`SELECT id FROM teams WHERE competition_id = ? ORDER BY id LIMIT 1 OFFSET ${i}`, comp.id).id);
  await form('/admin/fixtures', { competition_id: String(comp.id), home_team_id: String(h), away_team_id: String(a), kickoff: '2026-11-12T09:00',
    referee_id: String(one(`SELECT id FROM officials WHERE email = 'faisal.ref@example.com'`).id) });
  const fid = one('SELECT id FROM fixtures WHERE competition_id = ?', comp.id).id;
  await form(`/admin/fixtures/${fid}/sheets`, { home: '3 Ahmed Kassem\n9 Liam Walker', away: '5 Omar Haddad' });

  const token = await login('faisal.ref@example.com');
  // The referee app still gets full names.
  const mine = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json().find((f: any) => f.id === fid);
  assert.equal(mine.home.sheet[0].name, 'Ahmed Kassem');
  const events = [ev(fid, 0, 'period_start'), ev(fid, 1, 'score', { team: 'home', player: 3, data: { kind: 'try' } }),
    ev(fid, 2, 'card', { team: 'away', player: 5, data: { colour: 'yellow' } }), ev(fid, 3, 'match_end')];
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events } });
  const sub = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { notes: '', expectedEvents: 4 } });
  assert.equal(sub.statusCode, 200);

  const table = standings(comp.id);
  assert.deepEqual(table.map(t => [t.w, t.l, t.bp, t.pts]), [[1, 0, 0, 3], [0, 1, 0, 1]], 'win 3, loss 1, no bonus');

  let page = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(page, /Ahmed K\./); assert.doesNotMatch(page, /Kassem|Haddad/);
  const disc = (await app.inject({ url: `/discipline?c=${comp.id}` })).body;
  assert.match(disc, /Omar H\./); assert.doesNotMatch(disc, /Haddad/);

  await form(`/admin/competitions/${comp.id}`, { public_names: 'numbers', points: 'sevens' });
  page = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.doesNotMatch(page, /Ahmed|Kassem|Omar/); assert.match(page, /#3/); assert.match(page, /Names are not published/);

  // Public PDF renders; the full-names PDF is for admins only.
  assert.equal((await app.inject({ url: `/matches/${fid}/report.pdf` })).statusCode, 200);
  assert.equal((await app.inject({ url: `/admin/fixtures/${fid}/report.pdf` })).statusCode, 302);
  const full = await app.inject({ url: `/admin/fixtures/${fid}/report.pdf`, headers: { cookie } });
  assert.equal(full.statusCode, 200); assert.equal(full.headers['content-type'], 'application/pdf');
  // 15s leagues keep league points.
  assert.equal(JSON.parse(one(`SELECT ruleset FROM competitions WHERE name LIKE 'UAE Premiership%'`).ruleset).league.win, 4);
});

test('admin can review, edit and safely delete everything they entered', async () => {
  const r = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  const form = async (url: string, body: Record<string, string>) => {
    const res = await app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
    return decodeURIComponent(String(res.headers.location ?? '').split('msg=')[1] ?? '');
  };
  // Competition: create, rename, switch to 7s, set names; listed with its settings.
  await form('/admin/competitions', { name: 'Edit Cup', season: '2026', format: '15s' });
  const comp = one(`SELECT id FROM competitions WHERE name = 'Edit Cup'`).id;
  assert.equal(await form(`/admin/competitions/${comp}`, { name: 'Edit Cup 7s', season: '2026/27', format: '7s', periodMinutes: '', points: 'sevens', public_names: 'initials' }), 'Competition saved.');
  const c = one('SELECT * FROM competitions WHERE id = ?', comp);
  assert.equal(c.name, 'Edit Cup 7s'); assert.equal(JSON.parse(c.ruleset).format, '7s'); assert.equal(JSON.parse(c.ruleset).periodMinutes, 7); assert.equal(c.public_names, 'initials');
  assert.match((await app.inject({ url: '/admin/competitions', headers: { cookie } })).body, /Edit Cup 7s[\s\S]*Sevens 3\/2\/1[\s\S]*First name and initial/);

  // Club and team: a team can't be added to a missing competition; names must be unique.
  assert.equal(await form('/admin/clubs', { name: 'Edit School', short: 'eds', city: 'Dubai' }), 'Added.');
  assert.equal(one(`SELECT short FROM clubs WHERE name = 'Edit School'`).short, 'EDS');
  assert.match(await form('/admin/clubs', { name: 'Edit School', short: 'X' }), /^Not saved: A club or school with that name already exists/);
  await form('/admin/teams', { club_id: String(one(`SELECT id FROM clubs WHERE name = 'Edit School'`).id), name: 'Edit School U18', competition_id: String(comp) });
  await form('/admin/clubs', { name: 'Brand New School', short: 'BNS' });
  await form('/admin/teams', { club_id: String(one(`SELECT id FROM clubs WHERE name = 'Brand New School'`).id), name: 'BNS U18', competition_id: String(comp) });
  const [t1, t2] = [one(`SELECT id FROM teams WHERE name = 'Edit School U18'`).id, one(`SELECT id FROM teams WHERE name = 'BNS U18'`).id];
  assert.equal(one(`SELECT short FROM clubs WHERE name = 'Brand New School'`).short, 'BNS');
  assert.equal(await form(`/admin/teams/${t1}`, { club_id: String(one(`SELECT id FROM clubs WHERE name = 'Edit School'`).id), name: 'Edit School First VII', competition_id: String(comp) }), 'Entry saved.');

  // Fixture: teams must be in the fixture's competition; then edit, copy sheets, delete.
  const other = one(`SELECT id FROM teams WHERE competition_id != ? LIMIT 1`, comp).id;
  assert.match(await form('/admin/fixtures', { competition_id: String(comp), home_team_id: String(t1), away_team_id: String(other), kickoff: '2026-11-12T09:00' }), /^Not saved: Both teams must be entered in/);
  assert.match(await form('/admin/fixtures', { competition_id: String(comp), home_team_id: String(t1), away_team_id: String(t2), kickoff: '' }), /^Not saved: Kick-off/);
  await form('/admin/fixtures', { competition_id: String(comp), home_team_id: String(t1), away_team_id: String(t2), kickoff: '2026-11-12T09:00' });
  await form('/admin/fixtures', { competition_id: String(comp), home_team_id: String(t2), away_team_id: String(t1), kickoff: '2026-11-12T09:30' });
  const [f1, f2] = all(`SELECT id FROM fixtures WHERE competition_id = ? ORDER BY kickoff`, comp).map((x: any) => x.id);
  await form(`/admin/fixtures/${f1}/sheets`, { home: '1 Sam One\n2 Sam Two', away: '1 Bo One' });
  assert.equal(await form(`/admin/fixtures/${f2}/copy-sheets`, {}), 'Copied the previous team sheets. Check them and save if you change anything.');
  assert.equal(one('SELECT COUNT(*) AS n FROM team_sheets WHERE fixture_id = ?', f2).n, 3);
  assert.match(await form(`/admin/fixtures/${f2}/copy-sheets`, {}), /^Not copied/);
  const ref = one(`SELECT id FROM officials WHERE email = 'mark.ref@example.com'`).id;
  assert.equal(await form(`/admin/fixtures/${f2}`, { competition_id: String(comp), home_team_id: String(t1), away_team_id: String(t2), kickoff: '2026-11-12T10:00', venue: 'Pitch 1', referee_id: String(ref) }), 'Saved.');
  const fx = one('SELECT * FROM fixtures WHERE id = ?', f2);
  assert.equal(fx.home_team_id, t1); assert.equal(fx.venue, 'Pitch 1'); assert.equal(fx.referee_id, ref);
  assert.match((await app.inject({ url: `/admin/fixtures?c=${comp}`, headers: { cookie } })).body, /Edit School First VII/);

  // Deleting is refused while something depends on it.
  assert.match(await form(`/admin/competitions/${comp}/delete`, {}), /^Not deleted: it still has entries or fixtures/);
  assert.match(await form(`/admin/teams/${t1}/delete`, {}), /^Not deleted: it has fixtures/);
  assert.match(await form(`/admin/referees/${ref}/delete`, {}), /^Not deleted: the referee is appointed/);
  run(`INSERT INTO match_events (id, fixture_id, seq, type, data, period, clock_ms, at, device_id, received_at) VALUES ('evt-x', ?, 0, 'period_start', '{}', 1, 0, ?, 't', ?)`, f1, new Date().toISOString(), new Date().toISOString());
  assert.match(await form(`/admin/fixtures/${f1}/delete`, {}), /^Not deleted: the referee has recorded events/);
  run(`DELETE FROM match_events WHERE id = 'evt-x'`);
  for (const f of [f1, f2]) assert.equal(await form(`/admin/fixtures/${f}/delete`, {}), 'Fixture deleted.');
  for (const t of [t1, t2]) assert.equal(await form(`/admin/teams/${t}/delete`, {}), 'Entry deleted.');
  assert.equal(await form(`/admin/competitions/${comp}/delete`, {}), 'Competition deleted.');
  // The club still has its own team (created by the entry), so remove that first.
  const es = one(`SELECT id FROM clubs WHERE name = 'Edit School'`).id;
  for (const ct of all('SELECT id FROM club_teams WHERE club_id = ?', es)) await form(`/admin/clubs/${es}/teams/${ct.id}/delete`, {});
  assert.equal(await form(`/admin/clubs/${es}/delete`, {}), 'Deleted.');

  // Referee: edit details, new PIN signs them out; email must be unique.
  await form('/admin/referees', { name: 'Temp Ref', email: 'temp.ref@example.com', pin: '111111' });
  const tr = one(`SELECT id FROM officials WHERE email = 'temp.ref@example.com'`).id;
  const tok = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'temp.ref@example.com', pin: '111111' } })).json().token;
  assert.match(await form(`/admin/referees/${tr}`, { name: 'Temp', email: 'sara.ref@example.com' }), /already uses that email/);
  assert.equal(await form(`/admin/referees/${tr}`, { name: 'Temp Referee', email: 'temp.ref@example.com', grade: 'Level 1', pin: '222222' }), 'Referee saved.');
  assert.equal((await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${tok}` } })).statusCode, 401, 'old sign-in ends after a PIN change');
  assert.equal((await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'temp.ref@example.com', pin: '222222' } })).statusCode, 200);
  assert.equal(await form(`/admin/referees/${tr}/delete`, {}), 'Referee deleted.');
});

test('disciplinary reports: the referee reports each card; the league reviews, returns and downloads it', async () => {
  const token = await login('mark.ref@example.com');
  const fid = upcomingFor('mark.ref@example.com');
  const card = ev(fid, 1, 'card', { team: 'away', player: 6, data: { colour: 'red', reason: 'Dangerous tackle' } });
  const yellow = ev(fid, 2, 'card', { team: 'home', player: 4, data: { colour: 'yellow' } });
  const voided = ev(fid, 3, 'card', { team: 'home', player: 5, data: { colour: 'yellow' } });
  const evs = [ev(fid, 0, 'period_start'), card, yellow, voided, ev(fid, 4, 'void', { data: { target: voided.id } }), ev(fid, 5, 'match_end')];
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: evs } });
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { notes: '', expectedEvents: evs.length } });
  const due = (await app.inject({ url: '/api/reports/due', headers: { authorization: `Bearer ${token}` } })).json().due;
  assert.ok(due >= 2, 'both cards (not the voided one) need reports');

  // The phone app hands its sign-in to the reports pages.
  const h = await app.inject({ method: 'POST', url: '/reports/handoff', payload: `token=${token}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const refCookie = String(h.headers['set-cookie']).split(';')[0];
  assert.match(refCookie, /^ref=/);
  const list = (await app.inject({ url: '/reports', headers: { cookie: refCookie } })).body;
  assert.match(list, /Disciplinary reports/); assert.match(list, /Write report/);
  assert.equal((await app.inject({ url: '/reports', headers: { cookie: 'ref=nonsense' } })).body.includes('Sign in'), true);

  const post = (id: string, body: Record<string, string>, cookie = refCookie) => app.inject({ method: 'POST', url: `/reports/${id}`,
    payload: new URLSearchParams(body).toString(), headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  // Submitting without the essentials keeps the draft and says what's missing.
  let r = await post(card.id, { offence: 'high_tackle', description: 'Too short', submit: '1' });
  assert.match(decodeURIComponent(String(r.headers.location)), /Please add a description.*who saw it.*confirmation/);
  assert.equal(one('SELECT status FROM discipline_reports WHERE event_id = ?', card.id).status, 'draft');
  r = await post(card.id, { offence: 'high_tackle', law: '9.13', detected_by: 'referee', location: 'Own 22, left', view: 'clear', distance: '8',
    description: 'Blue 6 tackled red 9 upright with no attempt to bend; his shoulder made direct contact with the jaw. Red 9 went down and was removed for an HIA.',
    head_contact: 'yes', victim: 'home #9', victim_injury: 'hia', reaction: 'accepted', confirm: 'yes', submit: '1' });
  assert.match(decodeURIComponent(String(r.headers.location)), /Report submitted/);
  assert.equal(one('SELECT status FROM discipline_reports WHERE event_id = ?', card.id).status, 'submitted');
  // Submitted reports are locked for the referee; another referee can't touch them.
  assert.match(decodeURIComponent(String((await post(card.id, { offence: 'other', description: 'x'.repeat(30), detected_by: 'referee', confirm: 'yes', submit: '1' })).headers.location)), /already been submitted/);
  const other = await app.inject({ method: 'POST', url: '/reports/login', payload: 'email=sara.ref%40example.com&pin=123456', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const saraCookie = String(other.headers['set-cookie']).split(';')[0];
  assert.equal((await app.inject({ url: `/reports/${card.id}`, headers: { cookie: saraCookie } })).statusCode, 404);
  assert.match(decodeURIComponent(String((await post(yellow.id, { offence: 'other' }, saraCookie)).headers.location)), /not in one of your matches/);

  // League: sees all cards with status, reads the report, gets a PDF, can return it with a note.
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const admin = String(a.headers['set-cookie']).split(';')[0];
  const page = (await app.inject({ url: '/admin/discipline', headers: { cookie: admin } })).body;
  assert.match(page, /Submitted/); assert.match(page, /To do|Overdue|Draft/);
  const view = (await app.inject({ url: `/admin/discipline/${card.id}`, headers: { cookie: admin } })).body;
  assert.match(view, /shoulder made direct contact/); assert.match(view, /Removed for HIA/);
  const pdf = await app.inject({ url: `/admin/discipline/${card.id}/report.pdf`, headers: { cookie: admin } });
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal((await app.inject({ url: `/admin/discipline/${card.id}/report.pdf` })).statusCode, 302, 'PDF is admin-only');
  await app.inject({ method: 'POST', url: `/admin/discipline/${card.id}/return`, payload: 'note=Please+add+the+time+on+the+clock', headers: { cookie: admin, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(one('SELECT status FROM discipline_reports WHERE event_id = ?', card.id).status, 'returned');
  assert.match((await app.inject({ url: `/reports/${card.id}`, headers: { cookie: refCookie } })).body, /Returned by the league: Please add the time/);
  // The public discipline page never shows report contents.
  assert.doesNotMatch((await app.inject({ url: '/discipline' })).body, /shoulder made direct contact/);
});

test('email sign-in: when switched on, visitors sign in by email link after accepting the terms', async () => {
  const { outbox } = await import('../src/mail.ts');
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const admin = String(a.headers['set-cookie']).split(';')[0];
  const form = (url: string, body: Record<string, string>, cookie = '') => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(),
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/x-www-form-urlencoded' } });

  // Off by default: the public site is open.
  assert.equal((await app.inject({ url: '/table' })).statusCode, 200);
  // Can't switch on without a contact email (the terms show it).
  assert.match(decodeURIComponent(String((await form('/admin/settings/access', { gate: 'on' }, admin)).headers.location)), /add a contact email/);
  await form('/admin/settings/contact', { email: 'info@sport101.ae' }, admin);
  await form('/admin/settings/access', { gate: 'on' }, admin);

  // Now public pages ask for sign-in; the referee app, API and admin don't.
  const r = await app.inject({ url: '/table' });
  assert.equal(r.statusCode, 302); assert.equal(r.headers.location, '/signin?next=%2Ftable');
  assert.equal((await app.inject({ url: '/matches/1' })).statusCode, 200, 'match pages stay open, so shared links work');
  assert.equal((await app.inject({ url: '/api/version?c=1' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/table', headers: { cookie: admin } })).statusCode, 200, 'admins can always look');
  assert.equal((await app.inject({ url: '/healthz' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/terms' })).statusCode, 200);
  assert.match((await app.inject({ url: '/privacy' })).body, /info@sport101\.ae/);
  const del = (await app.inject({ url: '/delete-data' })).body;
  assert.match(del, /Delete my data/); assert.match(del, /Sport101 Officials/); assert.match(del, /info@sport101\.ae/);
  const ref = await login('sara.ref@example.com');
  assert.equal((await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${ref}` } })).statusCode, 200);

  // Terms must be accepted and a role chosen.
  assert.match((await form('/signin', { email: 'parent@example.com', role: 'parent', next: '/matches/1' })).body, /accept the terms/);
  assert.match((await form('/signin', { email: 'not-an-email', role: 'parent', terms: 'yes' })).body, /valid email/);
  const sent = await form('/signin', { email: 'Parent@Example.com', role: 'parent', terms: 'yes', news: 'yes', next: '/matches/1' });
  assert.match(sent.body, /Check your email/);
  const mail = outbox.at(-1)!;
  assert.equal(mail.to, 'parent@example.com');
  const link = mail.text.match(/https?:\/\/\S+\/signin\/link\?t=(\S+)/)!;
  // Opening the link shows a button (so email scanners can't use it up); pressing it signs in.
  assert.match((await app.inject({ url: `/signin/link?t=${link[1]}` })).body, /Continue/);
  const ok = await form('/signin/link', { t: link[1] });
  assert.equal(ok.statusCode, 302); assert.equal(ok.headers.location, '/matches/1');
  const viewer = String(ok.headers['set-cookie']).split(';')[0];
  assert.equal((await app.inject({ url: '/matches/1', headers: { cookie: viewer } })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/version?c=1', headers: { cookie: viewer } })).statusCode, 200);
  // Links work once.
  assert.match((await form('/signin/link', { t: link[1] })).body, /expired or has already been used/);
  // Recorded with their choices and acceptance of the terms.
  const v = one(`SELECT * FROM viewers WHERE email = 'parent@example.com'`);
  assert.equal(v.role, 'parent'); assert.equal(v.marketing_opt_in, 1); assert.ok(v.terms_accepted_at); assert.equal(v.signins, 1);
  // Never sends people off-site after signing in.
  await form('/signin', { email: 'p2@example.com', role: 'player', terms: 'yes', next: '//evil.example/x' });
  const t2 = outbox.at(-1)!.text.match(/t=(\S+)/)![1];
  assert.equal((await form('/signin/link', { t: t2 })).headers.location, '/');

  // Admin: contacts list, CSV of those who want news, block.
  const contacts = (await app.inject({ url: '/admin/contacts', headers: { cookie: admin } })).body;
  assert.match(contacts, /parent@example\.com/); assert.match(contacts, /Parent or family member/);
  const csv = (await app.inject({ url: '/admin/contacts.csv?news=1', headers: { cookie: admin } })).body;
  assert.match(csv, /parent@example\.com/); assert.doesNotMatch(csv, /p2@example\.com/, 'only people who opted in');
  assert.equal((await app.inject({ url: '/admin/contacts.csv' })).statusCode, 302);
  await form(`/admin/contacts/${v.id}/block`, {}, admin);
  assert.equal((await app.inject({ url: '/table', headers: { cookie: viewer } })).statusCode, 302, 'blocked viewers are signed out');

  // Marketing site enquiries land in Contacts; the hidden spam trap is ignored.
  const lead = await form('/interest', { name: 'Ali', email: 'ali@club.example', organisation: 'Desert Club', role: 'Club official', country: 'UAE', message: 'Demo please', news: 'yes' });
  assert.equal(lead.headers.location, 'https://sport101.net/thanks.html');
  await form('/interest', { email: 'bot@spam.example', website: 'http://spam' });
  assert.equal(one(`SELECT COUNT(*) AS n FROM leads WHERE email = 'bot@spam.example'`).n, 0);
  assert.match((await app.inject({ url: '/admin/contacts?show=leads', headers: { cookie: admin } })).body, /Desert Club/);
  // With the page's open time: a thank-you email to them (no links they typed) and a notice to sport101 that replies to them.
  process.env.LEADS_TO = 'hello@sport101.example';
  const before = outbox.length;
  await form('/interest', { name: 'Sara Khan', email: 'sara@school.example', organisation: 'Gulf School', sports: 'netball, athletics', message: 'Pilot?', t: String(Date.now() - 20_000) });
  await new Promise(r => setTimeout(r, 20));
  const leadMail = outbox.slice(before);
  const thanks = leadMail.find(m => m.to === "sara@school.example")!, notice = leadMail.find(m => m.to === 'hello@sport101.example')!;
  assert.match(thanks.subject, /Thanks for getting in touch/); assert.match(thanks.text, /Hello Sara/); assert.equal(thanks.fromName, 'sport101');
  assert.match(notice.text, /Sports: netball, athletics/); assert.equal(notice.replyTo, 'sara@school.example');
  // Sent within 3 seconds of opening: a bot. Nothing kept, nothing sent.
  await form('/interest', { email: 'fast@bot.example', t: String(Date.now()) });
  assert.equal(one(`SELECT COUNT(*) AS n FROM leads WHERE email = 'fast@bot.example'`).n, 0);
  // No open time (no script): kept and sport101 told, but no thank-you email.
  const n2 = outbox.length;
  await form('/interest', { email: 'noscript@club.example' });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(!outbox.slice(n2).some(m => m.to === 'noscript@club.example'));
  delete process.env.LEADS_TO;

  await form('/admin/settings/access', { gate: 'off' }, admin);
  assert.equal((await app.inject({ url: '/table' })).statusCode, 200);
});

test('roles: UAERF, DASSA league admin, referee manager, school admin and team manager each see and do only their part', async () => {
  const { outbox } = await import('../src/mail.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const uaerf = String(a.headers['set-cookie']).split(';')[0];
  const post = (url: string, body: Record<string, string>, cookie: string) =>
    app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { ...ct, cookie } });
  const msg = (r: any) => decodeURIComponent(String(r.headers.location ?? '').split('msg=')[1]?.split('&')[0] ?? '');
  const get = (url: string, cookie: string) => app.inject({ url, headers: { cookie } });
  /** Invite someone, then accept the invite as them. Returns their signed-in cookie. */
  async function invite(by: string, name: string, email: string, role: string) {
    const r = await post('/admin/people', { name, email, role }, by);
    const link = decodeURIComponent(String(r.headers.location).split('link=')[1] ?? '');
    assert.ok(link.includes('/password?t='), `invite link for ${email}: ${msg(r)}`);
    assert.equal(outbox.at(-1)!.to, email);
    const t = link.split('t=')[1];
    assert.match((await post('/password', { t, password: 'short', confirm: 'short' }, '')).body, /at least 10/);
    const ok = await post('/password', { t, password: 'a-long-password-1', confirm: 'a-long-password-1' }, '');
    assert.equal(ok.statusCode, 302);
    return String(ok.headers['set-cookie']).split(';')[0];
  }

  // UAERF sets up the league bodies and a DASSA administrator.
  await post('/admin/bodies', { name: 'Dubai Schools Sport Association', short: 'dassa' }, uaerf);
  await post('/admin/bodies', { name: 'Rugby Consortium Management', short: 'RCM' }, uaerf);
  const dassa = one(`SELECT id FROM organisations WHERE short = 'DASSA'`).id, rcm = one(`SELECT id FROM organisations WHERE short = 'RCM'`).id;
  await post('/admin/competitions', { name: 'RCM Premiership', season: '2026/27', organisation_id: String(rcm), format: '15s' }, uaerf);
  const rcmComp = one(`SELECT id FROM competitions WHERE name = 'RCM Premiership'`).id;
  const leagueAdmin = await invite(uaerf, 'Dana Dassa', 'dana@dassa.example', `league_admin|org|${dassa}`);

  // Password sign-in works; wrong password doesn't.
  assert.equal((await post('/login', { email: 'dana@dassa.example', password: 'wrong-password' }, '')).statusCode, 401);
  assert.equal((await post('/login', { email: 'DANA@dassa.example', password: 'a-long-password-1' }, '')).statusCode, 302);

  // The DASSA admin runs DASSA competitions only.
  assert.equal(msg(await post('/admin/competitions', { name: 'DASSA U14 15s', season: '2026/27', organisation_id: String(dassa), format: '15s' }, leagueAdmin)), 'Competition added.');
  const comp = one(`SELECT id FROM competitions WHERE name = 'DASSA U14 15s'`).id;
  assert.equal((await post('/admin/competitions', { name: 'Sneaky', season: '1', organisation_id: String(rcm) }, leagueAdmin)).statusCode, 403);
  assert.equal((await get(`/admin/competitions/${rcmComp}`, leagueAdmin)).body.includes('No access'), true);
  const comps = (await get('/admin/competitions', leagueAdmin)).body;
  assert.match(comps, /DASSA U14 15s/); assert.doesNotMatch(comps, /RCM Premiership|UAE Premiership/);
  for (const path of ['/admin/bodies', '/admin/settings', '/admin/contacts', '/admin/referees']) assert.equal((await get(path, leagueAdmin)).statusCode, 403, path);

  // A new school proposed by DASSA waits for UAERF approval before it can be entered.
  await post('/admin/clubs', { name: 'Jumeirah English Speaking School', short: 'JESS' }, leagueAdmin);
  const jess = one(`SELECT * FROM clubs WHERE short = 'JESS'`);
  assert.equal(jess.status, 'pending');
  assert.match(msg(await post('/admin/teams', { club_id: String(jess.id), name: 'U14 Boys A', competition_id: String(comp) }, leagueAdmin)), /waiting for approval/);
  assert.equal((await post(`/admin/clubs/${jess.id}/approve`, {}, leagueAdmin)).statusCode, 403);
  await post(`/admin/clubs/${jess.id}/approve`, {}, uaerf);
  await post('/admin/clubs', { name: 'Dubai College', short: 'DC' }, uaerf);
  const dc = one(`SELECT id FROM clubs WHERE short = 'DC'`).id;
  for (const [club, name] of [[jess.id, 'U14 Boys A'], [dc, 'U14 Boys A']] as const)
    assert.equal(msg(await post('/admin/teams', { club_id: String(club), name, competition_id: String(comp) }, leagueAdmin)), 'Team entered.');
  const [eJess, eDc] = [jess.id, dc].map(c => one('SELECT id FROM teams WHERE club_id = ? AND competition_id = ?', c, comp).id);
  await post('/admin/fixtures', { competition_id: String(comp), home_team_id: String(eJess), away_team_id: String(eDc), kickoff: '2026-11-12T10:00' }, leagueAdmin);
  const fx = one('SELECT id FROM fixtures WHERE competition_id = ?', comp).id;

  // The school's administrator, appointed by DASSA, sets up the school.
  const schoolAdmin = await invite(leagueAdmin, 'Sam School', 'sam@jess.example', `club_admin|club|${jess.id}`);
  assert.equal((await get('/admin/clubs', schoolAdmin)).headers.location, `/admin/clubs/${jess.id}`);
  await post(`/admin/clubs/${jess.id}/groups`, { name: 'U14 Boys' }, schoolAdmin);
  const grp = one('SELECT id FROM age_groups WHERE club_id = ?', jess.id).id;
  await post(`/admin/clubs/${jess.id}/teams`, { name: 'U14 Boys B', age_group_id: String(grp) }, schoolAdmin);
  const teamA = one(`SELECT id FROM club_teams WHERE club_id = ? AND name = 'U14 Boys A'`, jess.id).id;
  assert.equal(msg(await post(`/admin/clubs/${jess.id}/teams/${teamA}`, { age_group_id: String(grp) }, schoolAdmin)), 'Age group saved.');
  await post(`/admin/clubs/${jess.id}/players/bulk`, { names: 'Ali Hassan\nBen Carter\nCal Doyle', age_group_id: String(grp) }, schoolAdmin);
  assert.equal(one('SELECT COUNT(*) AS n FROM players WHERE club_id = ?', jess.id).n, 3);
  assert.equal((await post(`/admin/clubs/${dc}/groups`, { name: 'Hack' }, schoolAdmin)).statusCode, 403, 'not their school');
  assert.equal((await get(`/admin/clubs/${dc}/players`, schoolAdmin)).body.includes('No access'), true);
  // Can't make themselves a league admin.
  assert.equal((await post('/admin/people', { name: 'X', email: 'x@x.example', role: `league_admin|org|${dassa}` }, schoolAdmin)).statusCode, 403);

  // A team manager for the whole U14 Boys age group picks the JESS team sheet from the player list.
  const coach = await invite(schoolAdmin, 'Coach Kim', 'kim@jess.example', `team_manager|group|${grp}`);
  const page = (await get(`/admin/fixtures/${fx}`, coach)).body;
  assert.match(page, /Ali Hassan/); assert.doesNotMatch(page, /Save Dubai College U14 Boys A team sheet|Save U14 Boys A team sheet.*Save U14 Boys A team sheet/s);
  const pl = all('SELECT id, first_name FROM players WHERE club_id = ? ORDER BY first_name', jess.id);
  assert.match(msg(await post(`/admin/fixtures/${fx}/sheet/home`, { [`p${pl[0].id}`]: '1', [`p${pl[1].id}`]: '1' }, coach)), /#1 is given to both/);
  assert.equal(msg(await post(`/admin/fixtures/${fx}/sheet/home`, { [`p${pl[0].id}`]: '1', [`p${pl[1].id}`]: '16', typed: '9 Guest Player' }, coach)), 'Team sheet saved.');
  const sheetRows = all('SELECT shirt, player_name, starter, player_id FROM team_sheets WHERE fixture_id = ? AND team_id = ? ORDER BY shirt', fx, eJess);
  assert.deepEqual(sheetRows.map((r: any) => [r.shirt, r.player_name, r.starter, !!r.player_id]), [[1, 'Ali Hassan', 1, true], [9, 'Guest Player', 1, false], [16, 'Ben Carter', 0, true]]);
  assert.equal((await post(`/admin/fixtures/${fx}/sheet/away`, { typed: '1 Not Mine' }, coach)).statusCode, 403, "can't touch the other team's sheet");
  assert.equal((await post(`/admin/fixtures/${fx}`, { kickoff: '2026-11-12T11:00' }, coach)).statusCode, 403, "can't change fixture details");
  const coachFixtures = (await get('/admin/fixtures', coach)).body;
  assert.match(coachFixtures, /Jumeirah English Speaking School|U14 Boys A/); assert.doesNotMatch(coachFixtures, /Marina Falcons/);
  // The referee app gets the picked names.
  assert.ok(all('SELECT player_name FROM team_sheets WHERE fixture_id = ?', fx).some((r: any) => r.player_name === 'Ali Hassan'));

  // The referee manager adds referees and appoints them, but can't change the fixture itself.
  const refMgr = await invite(uaerf, 'Rita Refs', 'rita@refs.example', 'referee_manager||');
  assert.equal(msg(await post('/admin/referees', { name: 'New Ref', email: 'new.ref@example.com', pin: '654321' }, refMgr)), 'Referee added.');
  const newRef = one(`SELECT id FROM officials WHERE email = 'new.ref@example.com'`).id;
  assert.equal(msg(await post(`/admin/fixtures/${fx}/referee`, { referee_id: String(newRef) }, refMgr)), 'Referee appointment saved.');
  assert.equal(one('SELECT referee_id FROM fixtures WHERE id = ?', fx).referee_id, newRef);
  assert.equal((await post(`/admin/fixtures/${fx}`, { kickoff: '2026-11-12T11:00' }, refMgr)).statusCode, 403);
  assert.equal((await post(`/admin/referees`, { name: 'Z', email: 'z@z.example', pin: '111111' }, leagueAdmin)).statusCode, 403);

  // Password reset by email, and turning access off.
  await post('/login/forgot', { email: 'kim@jess.example' }, '');
  const reset = outbox.at(-1)!.text.match(/\/password\?t=(\S+)/)![1];
  assert.equal((await post('/password', { t: reset, password: 'another-long-pass', confirm: 'another-long-pass' }, '')).statusCode, 302);
  assert.equal((await get('/admin/fixtures', coach)).statusCode, 302, 'old session ends after a password change');
  const kim = one(`SELECT id FROM users WHERE email = 'kim@jess.example'`).id;
  await post(`/admin/people/${kim}/deactivate`, {}, uaerf);
  assert.equal((await post('/login', { email: 'kim@jess.example', password: 'another-long-pass' }, '')).statusCode, 401);
});

test('at full time, the match report is emailed to the team, club, league and referee managers', async () => {
  const { outbox } = await import('../src/mail.ts');
  const { reportRecipients } = await import('../src/notify.ts');
  const fx = one(`SELECT f.id FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE c.name = 'DASSA U14 15s'`).id;
  const who = reportRecipients(fx).map(r => r.email);
  // DASSA admin, JESS school admin, the referee manager. Kim's access was turned off in the last test.
  assert.deepEqual(who, ['dana@dassa.example', 'rita@refs.example', 'sam@jess.example']);
  const ref = one('SELECT o.email FROM fixtures f JOIN officials o ON o.id = f.referee_id WHERE f.id = ?', fx).email;
  run(`UPDATE officials SET pin_hash = ? WHERE email = ?`, (await import('../src/auth.ts')).hashPin('123456'), ref);
  const token = await login(ref);
  const evs = [ev(fx, 0, 'period_start'), ev(fx, 1, 'score', { team: 'home', player: 1, data: { kind: 'try' } }), ev(fx, 2, 'match_end')];
  await app.inject({ method: 'POST', url: `/api/fixtures/${fx}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: evs } });
  const before = outbox.length;
  const r = await app.inject({ method: 'POST', url: `/api/fixtures/${fx}/submit`, headers: { authorization: `Bearer ${token}` }, payload: { notes: '', expectedEvents: 3 } });
  assert.equal(r.statusCode, 200);
  await new Promise(res => setTimeout(res, 50));
  const sent = outbox.slice(before);
  assert.deepEqual(sent.map(m => m.to).sort(), who);
  assert.match(sent[0].subject, /^Match report: .* 5–0 /);
  assert.match(sent[0].text, /\/admin\/fixtures\/\d+\/report\.pdf/);
  assert.doesNotMatch(sent[0].text, /Ali Hassan/, 'no player names in the email itself');
});

test('unscheduled match: recorded on the watch with no fixture, private to the referee and referee managers', async () => {
  const sara = await login('sara.ref@example.com');
  const mark = await login('mark.ref@example.com');
  const auth = (t: string) => ({ authorization: `Bearer ${t}` });
  const fixturesBefore = one('SELECT COUNT(*) AS n FROM fixtures').n;
  const qev = (seq: number, type: string, extra: any = {}) => ({ ...ev(-1730000000, seq, type, extra), period: extra.period ?? 1 });
  const tryEv = qev(2, 'score', { team: 'home', player: 4, data: { kind: 'try' } });
  const wrong = qev(5, 'score', { team: 'away', player: 9, data: { kind: 'penalty_goal' } });
  const events = [
    qev(0, 'setup', { data: { format: '7s', periodMinutes: 7, homeColour: '#d32f2f', awayColour: '#1e5bd6', yellowMinutes: 2 } }),
    qev(1, 'period_start'), tryEv, qev(3, 'score', { team: 'home', player: 4, data: { kind: 'conversion' } }),
    qev(4, 'card', { team: 'away', player: 6, data: { colour: 'yellow' } }), wrong,
    qev(6, 'void', { data: { target: wrong.id } }), qev(7, 'score', { team: 'away', player: 2, data: { kind: 'try' } }),
    qev(8, 'period_end'), qev(9, 'match_end', { period: 2 }),
  ];
  const body = { clientId: 'q-' + randomUUID().slice(0, 12), startedAt: new Date().toISOString(), notes: 'Pre-season friendly',
    home: { name: 'Red', colour: '#d32f2f' }, away: { name: 'Blue', colour: '#1e5bd6' }, events };
  // Sent twice (the watch retries until it hears back): stored once.
  for (let i = 0; i < 2; i++) {
    const r = await app.inject({ method: 'POST', url: '/api/quick-matches', headers: auth(sara), payload: body });
    assert.equal(r.statusCode, 200, r.body);
  }
  const mine = (await app.inject({ method: 'GET', url: '/api/quick-matches', headers: auth(sara) })).json();
  assert.equal(mine.length, 1);
  assert.equal(mine[0].home, 'Red'); assert.equal(mine[0].format, '7s');
  assert.deepEqual([mine[0].home_score, mine[0].away_score, mine[0].cards], [7, 5, 1]);   // the undone penalty doesn't count
  const detail = (await app.inject({ method: 'GET', url: `/api/quick-matches/${mine[0].id}`, headers: auth(sara) })).json();
  assert.ok(detail.timeline.some((r: any) => r.text === 'Yellow card – #6' && r.teamName === 'Blue'));
  assert.equal(detail.timeline.find((r: any) => r.type === 'score' && r.team === 'away').score, '7–5');
  // Another referee can't see it; nothing touches fixtures or the public site.
  assert.equal((await app.inject({ method: 'GET', url: '/api/quick-matches', headers: auth(mark) })).json().length, 0);
  assert.equal((await app.inject({ method: 'GET', url: `/api/quick-matches/${mine[0].id}`, headers: auth(mark) })).statusCode, 404);
  assert.equal(one('SELECT COUNT(*) AS n FROM fixtures').n, fixturesBefore);
  assert.ok(!(await app.inject({ method: 'GET', url: '/' })).body.includes('Pre-season friendly'));
  assert.equal((await app.inject({ method: 'POST', url: '/api/quick-matches', payload: body })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/quick-matches', headers: auth(sara), payload: { ...body, events: [] } })).statusCode, 400);
  // The referee manager (here: the authority) sees it in admin.
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const admin = String(a.headers['set-cookie']).split(';')[0];
  const list = await app.inject({ method: 'GET', url: '/admin/unscheduled', headers: { cookie: admin } });
  assert.ok(list.body.includes('Red v') && list.body.includes('7–5'));
  const page = await app.inject({ method: 'GET', url: `/admin/unscheduled/${mine[0].id}`, headers: { cookie: admin } });
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('Pre-season friendly') && page.body.includes('Yellow card'));
});

test('pools: snake seeding, round-robin, slot layout', async () => {
  const { snake, roundRobin, layout } = await import('../src/pools.ts');
  assert.deepEqual(snake([1, 2, 3, 4, 5, 6, 7, 8], 2), [[1, 4, 5, 8], [2, 3, 6, 7]]);
  assert.deepEqual(snake([1, 2, 3, 4, 5, 6], 3), [[1, 6], [2, 5], [3, 4]]);
  for (const n of [3, 4, 5, 6]) {
    const rounds = roundRobin(Array.from({ length: n }, (_, i) => i + 1));
    const pairs = rounds.flat().map(([a, b]) => [a, b].sort().join('-'));
    assert.equal(pairs.length, n * (n - 1) / 2, `every pairing once for ${n} teams`);
    assert.equal(new Set(pairs).size, pairs.length);
    for (const r of rounds) assert.equal(new Set(r.flat()).size, r.flat().length, 'nobody twice in a round');
  }
  // Two pools of 4 on 2 pitches: 12 matches in 6 slots, nobody twice in a slot.
  const slots = layout([{ poolId: 1, rounds: roundRobin([1, 2, 3, 4]) }, { poolId: 2, rounds: roundRobin([5, 6, 7, 8]) }], 2);
  assert.equal(slots.length, 12);
  for (let s = 0; s <= Math.max(...slots.map(x => x.slot)); s++) {
    const teams = slots.filter(x => x.slot === s).flatMap(x => [x.home, x.away]);
    assert.equal(new Set(teams).size, teams.length);
  }
  assert.equal(Math.max(...slots.map(x => x.slot)), 5);
});

test('pools: admin sets up pools, creates matches, tables use World Rugby 7s tie-breakers', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = (url: string, body: Record<string, string>) => app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(body).toString() });
  let r = await form('/admin/competitions', { name: 'U16 Cup', season: '2027', format: '7s', points: 'sevens', event: 'Dubai 7s Youth 2027', age_group: 'U16', division: 'A', organisation_id: '' });
  assert.equal(r.statusCode, 302);
  const comp = one(`SELECT * FROM competitions WHERE name = 'U16 Cup'`);
  assert.equal(comp.event, 'Dubai 7s Youth 2027');
  // A B division for the same age group copies the event and laws.
  r = await form(`/admin/competitions/${comp.id}/division`, { name: 'U16 Cup B', division: 'B' });
  const b = one(`SELECT * FROM competitions WHERE name = 'U16 Cup B'`);
  assert.deepEqual([b.event, b.age_group, b.division, b.ruleset], [comp.event, 'U16', 'B', comp.ruleset]);
  // Eight entries, seeded 1..8.
  const clubs = all(`SELECT id, name FROM clubs WHERE status = 'approved' ORDER BY id LIMIT 8`);
  assert.equal(clubs.length >= 6, true);
  const teamIds: number[] = [];
  clubs.slice(0, 8).forEach((c, i) => teamIds.push(Number(run('INSERT INTO teams (club_id, competition_id, name, seed) VALUES (?,?,?,?)', c.id, comp.id, `${c.name} U16`, i + 1).lastInsertRowid)));
  r = await form(`/admin/competitions/${comp.id}/pools`, { count: '2', spread: '1' });
  assert.match(String(r.headers.location), /msg=Pools%20set%20up.*#pools$/);
  const pools = all('SELECT * FROM pools WHERE competition_id = ? ORDER BY sort', comp.id);
  assert.deepEqual(pools.map(p => p.name), ['Pool A', 'Pool B']);
  const n = teamIds.length;
  const inA = all('SELECT seed FROM teams WHERE pool_id = ? ORDER BY seed', pools[0].id).map(t => t.seed);
  assert.deepEqual(inA, n === 8 ? [1, 4, 5, 8] : inA);
  r = await form(`/admin/competitions/${comp.id}/pools/schedule`, { start: '2027-01-20T09:00', slot: '22', pitches: '2', pitch_names: 'Pitch 3, Pitch 4' });
  assert.match(decodeURIComponent(String(r.headers.location)), /Pool matches created/);
  const fx = all('SELECT * FROM fixtures WHERE competition_id = ? ORDER BY kickoff, venue', comp.id);
  const sizes = pools.map(p => one('SELECT COUNT(*) AS n FROM teams WHERE pool_id = ?', p.id).n);
  assert.equal(fx.length, sizes.reduce((s, k) => s + k * (k - 1) / 2, 0));
  assert.equal(fx[0].kickoff, '2027-01-20T05:00:00.000Z');   // 09:00 Dubai
  assert.deepEqual([fx[0].venue, fx[1].venue], ['Pitch 3', 'Pitch 4']);
  // Running it again adds nothing.
  r = await form(`/admin/competitions/${comp.id}/pools/schedule`, { start: '2027-01-20T09:00', slot: '22', pitches: '2' });
  assert.match(decodeURIComponent(String(r.headers.location)), /already exists/);

  // Results in Pool A. Seeds 1 and 4 both end on 7 points; 4 beat 1 head-to-head, so 4 ranks first despite a worse points difference.
  const A = all('SELECT id, seed FROM teams WHERE pool_id = ? ORDER BY seed', pools[0].id);
  const bySeed = (s: number) => A.find(t => t.seed === s)!.id;
  const result = (h: number, a: number, hs: number, as: number) => {
    const f = one(`SELECT id, home_team_id FROM fixtures WHERE competition_id = ? AND ((home_team_id = ? AND away_team_id = ?) OR (home_team_id = ? AND away_team_id = ?))`, comp.id, h, a, a, h);
    const [home, away] = f.home_team_id === h ? [hs, as] : [as, hs];
    let seq = 0;
    const add = (team: string, pts: number) => {
      for (let i = 0; i < Math.floor(pts / 5); i++) run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        randomUUID(), f.id, seq++, 'score', team, 9, JSON.stringify({ kind: 'try' }), 1, seq * 1000, new Date().toISOString(), 't', new Date().toISOString());
    };
    add('home', home); add('away', away);
    run(`UPDATE fixtures SET status = 'submitted' WHERE id = ?`, f.id);
  };
  result(bySeed(1), bySeed(5), 50, 0); result(bySeed(1), bySeed(8), 50, 0); result(bySeed(4), bySeed(1), 10, 5);
  result(bySeed(4), bySeed(5), 10, 5); result(bySeed(4), bySeed(8), 5, 10); result(bySeed(5), bySeed(8), 10, 5);
  const { poolTables } = await import('../src/pools.ts');
  const tableA = poolTables(comp.id)[0].rows;
  assert.deepEqual(tableA.map(x => x.pts), [7, 7, 5, 5]);   // 3/2/1 points
  assert.equal(tableA[0].teamId, bySeed(4), 'head-to-head beats points difference when two are level');
  assert.equal(tableA[1].teamId, bySeed(1));
  // Seeds 5 and 8: level on points (5), 5 beat 8 head-to-head.
  assert.equal(tableA[2].teamId, bySeed(5));
  // Public pages show both pools and the pool label.
  const page = await app.inject({ method: 'GET', url: `/table?c=${comp.id}` });
  assert.ok(page.body.includes('Pool A') && page.body.includes('Pool B') && page.body.includes('World Rugby'));
  const home = await app.inject({ method: 'GET', url: `/?c=${comp.id}` });
  assert.ok(home.body.includes('pooltag') && home.body.includes('Dubai 7s Youth 2027'));
  // Spreading again is refused once pool matches have been played.
  r = await form(`/admin/competitions/${comp.id}/pools/spread`, {});
  assert.match(decodeURIComponent(String(r.headers.location)), /Not spread: pool matches have already been played/);
  // A pool with teams can't be deleted.
  r = await form(`/admin/competitions/${comp.id}/pools/${pools[0].id}/delete`, {});
  assert.match(decodeURIComponent(String(r.headers.location)), /still has teams/);
});

test('the same team can enter several competitions, but only once each', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = (url: string, body: Record<string, string>) => app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(body).toString() });
  const club = one(`SELECT id FROM clubs WHERE status = 'approved' ORDER BY id LIMIT 1`).id;
  const [c1, c2] = all('SELECT id FROM competitions ORDER BY id LIMIT 2').map(c => String(c.id));
  for (const c of [c1, c2]) {
    const r = await form('/admin/teams', { club_id: String(club), name: 'Multi Entry XV', competition_id: c });
    assert.match(decodeURIComponent(String(r.headers.location)), /msg=(?!Not)/);
  }
  assert.equal(one(`SELECT COUNT(*) AS n FROM teams WHERE name = 'Multi Entry XV'`).n, 2);
  assert.equal(one(`SELECT COUNT(*) AS n FROM club_teams WHERE name = 'Multi Entry XV'`).n, 1, 'one club team behind both entries');
  const dup = await form('/admin/teams', { club_id: String(club), name: 'multi entry xv', competition_id: c1 });
  assert.match(decodeURIComponent(String(dup.headers.location)), /already entered in this competition/);
});

// ---------- Knockouts ----------
const tries = (fid: number, team: 'home' | 'away', n: number) => { for (let i = 0; i < n; i++)
  run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    randomUUID(), fid, i + (team === 'away' ? 100 : 0), 'score', team, 7, JSON.stringify({ kind: 'try' }), 1, 1000 + i, new Date().toISOString(), 't', new Date().toISOString()); };
const finish = (fid: number, home: number, away: number) => { tries(fid, 'home', home); tries(fid, 'away', away); run(`UPDATE fixtures SET status = 'submitted' WHERE id = ?`, fid); };
const makeComp = async (name: string, teamCount: number, pools: number) => {
  const { PRESETS, SEVENS_TOURNAMENT_POINTS } = await import('../src/ruleset.ts');
  const { setUpPools, generatePoolMatches } = await import('../src/pools.ts');
  const cid = Number(run(`INSERT INTO competitions (name, season, ruleset) VALUES (?, '2027', ?)`, name, JSON.stringify({ ...PRESETS['7s'], league: SEVENS_TOURNAMENT_POINTS })).lastInsertRowid);
  const club = one(`SELECT id FROM clubs ORDER BY id LIMIT 1`).id;
  for (let i = 1; i <= teamCount; i++) run('INSERT INTO teams (club_id, competition_id, name, seed) VALUES (?,?,?,?)', club, cid, `${name} T${i}`, i);
  if (pools) { setUpPools(cid, pools, true); generatePoolMatches(cid, { start: '2027-01-20T05:00:00.000Z', slotMinutes: 22, pitches: 2, pitchNames: [] }); }
  return cid;
};

test('knockout plans: tiered cups, full placings, drops, best runners-up', async () => {
  const { planKnockouts, seedOrder } = await import('../src/knockout.ts');
  assert.deepEqual(seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  const c8 = await makeComp('KO8', 8, 2);
  const pools = all('SELECT id FROM pools WHERE competition_id = ? ORDER BY sort', c8).map(p => p.id);
  // Tiered, brackets of 4, no drop: Cup = top 2 of each pool, Plate = 3rd and 4th.
  let plan = planKnockouts(c8, { format: 'tiered', size: 4, third: false, drop: false, cups: [] });
  assert.deepEqual(plan.map(m => m.label), ['Cup SF1', 'Cup SF2', 'Cup Final', 'Plate SF1', 'Plate SF2', 'Plate Final']);
  assert.deepEqual([plan[0].home, plan[0].away], [`pos:${pools[0]}:1`, `pos:${pools[1]}:2`], 'A1 v B2');
  assert.deepEqual([plan[1].home, plan[1].away], [`pos:${pools[1]}:1`, `pos:${pools[0]}:2`], 'B1 v A2');
  assert.deepEqual([plan[2].home, plan[2].away], ['W:Cup SF1', 'W:Cup SF2']);
  // Full placings for 8: every team plays 3 knockout games; 12 matches, places 1, 3, 5, 7 decided.
  plan = planKnockouts(c8, { format: 'placings', size: 8, third: false, drop: false, cups: [] });
  assert.equal(plan.length, 12);
  assert.deepEqual(plan.filter(m => m.final).map(m => m.place).sort((a, b) => a! - b!), [1, 3, 5, 7]);
  assert.ok(plan.some(m => m.label === '5th place SF1') && plan.some(m => m.label === '7th place final'));
  // Tiered with drop, brackets of 8: Cup QF losers form the Plate.
  plan = planKnockouts(c8, { format: 'tiered', size: 8, third: false, drop: true, cups: [] });
  assert.deepEqual(plan.filter(m => m.cup === 'Plate').map(m => [m.label, m.home]), [['Plate SF1', 'L:Cup QF1'], ['Plate SF2', 'L:Cup QF3'], ['Plate Final', 'W:Plate SF1']]);
  // Straight knockout with a 3rd-place match.
  plan = planKnockouts(c8, { format: 'straight', size: 4, third: true, drop: false, cups: [] });
  assert.deepEqual(plan.map(m => m.label), ['SF1', 'SF2', '3rd place', 'Final']);
  // 3 pools of 4 into a quarter-final: the two best 3rd-placed teams go through.
  const c12 = await makeComp('KO12', 12, 3);
  plan = planKnockouts(c12, { format: 'straight', size: 8, third: false, drop: false, cups: [] });
  const srcs = plan.filter(m => m.label.startsWith('QF')).flatMap(m => [m.home, m.away]);
  assert.deepEqual(srcs.filter(s => s.startsWith('best:')).sort(), ['best:3:1', 'best:3:2']);
  // 12 teams don't fit brackets of 8 for everyone.
  assert.equal(planKnockouts(c12, { format: 'tiered', size: 8, third: false, drop: false, cups: [] }).filter(m => m.cup === 'Plate').length, 3, '12 teams: a Cup of 8 and a Plate of 4');
  assert.throws(() => planKnockouts(c12, { format: 'tiered', size: 16, third: false, drop: false, cups: [] }), /don't split into brackets of 16/);
  assert.equal(planKnockouts(c12, { format: 'tiered', size: 4, third: false, drop: false, cups: [] }).length, 9);
});

test('knockouts: teams fill in from pool results, fixtures appear, finals get longer halves, draws need a winner', async () => {
  const { createKnockouts, koMatches, advance, deleteKnockouts } = await import('../src/knockout.ts');
  const cid = await makeComp('KOFlow', 8, 2);
  const n = createKnockouts(cid, { format: 'tiered', size: 4, third: false, drop: false, cups: [], start: '2027-01-20T10:00:00.000Z', slotMinutes: 22, pitches: 2, pitchNames: [], finalMinutes: 10 });
  assert.equal(n, 6);
  let ko = koMatches(cid);
  assert.ok(ko.every(m => m.fixture_id == null), 'nothing known before the pools finish');
  // Main final is scheduled last; semis before finals.
  assert.equal(ko[ko.length - 1].label, 'Cup Final');
  assert.ok(Date.parse(ko.find(m => m.label === 'Cup SF1')!.kickoff!) < Date.parse(ko.find(m => m.label === 'Cup Final')!.kickoff!));
  // Appoint a referee to the Cup Final before its teams are known.
  const sara = one(`SELECT id FROM officials WHERE email = 'sara.ref@example.com'`).id;
  run(`UPDATE ko_matches SET referee_id = ? WHERE competition_id = ? AND label = 'Cup Final'`, sara, cid);
  // Pool results: in each pool the higher seed wins every match.
  for (const f of all(`SELECT f.id, h.seed AS hs, a.seed AS aws FROM fixtures f JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id WHERE f.competition_id = ? AND f.stage = 'pool'`, cid))
    finish(f.id, f.hs < f.aws ? 3 : 1, f.hs < f.aws ? 1 : 3);
  advance(cid);
  ko = koMatches(cid);
  assert.ok(['Cup SF1', 'Cup SF2', 'Plate SF1', 'Plate SF2'].every(l => ko.find(m => m.label === l)!.fixture_id), 'semi-finals are fixtures now');
  const sf1 = one('SELECT f.*, h.seed AS hs, a.seed AS aws FROM fixtures f JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id WHERE f.id = ?', ko.find(m => m.label === 'Cup SF1')!.fixture_id);
  assert.deepEqual([sf1.hs, sf1.aws, sf1.stage], [1, 3, 'knockout'], 'A1 (seed 1) v B2 (seed 3)');
  // Semi-finals played; the final appears with the referee and 10-minute halves.
  const sf2 = ko.find(m => m.label === 'Cup SF2')!.fixture_id!;
  finish(sf1.id, 2, 0); finish(sf2, 0, 1);
  advance(cid);
  const fin = koMatches(cid).find(m => m.label === 'Cup Final')!;
  assert.ok(fin.fixture_id);
  const fixture = one('SELECT * FROM fixtures WHERE id = ?', fin.fixture_id);
  assert.deepEqual([fixture.referee_id, fixture.period_minutes], [sara, 10]);
  const token = await login('sara.ref@example.com');
  const mine = (await app.inject({ method: 'GET', url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(mine.find((f: any) => f.id === fin.fixture_id).rules.periodMinutes, 10, 'the watch gets the longer halves');
  // A drawn final has no winner until the desk names one.
  finish(fin.fixture_id!, 1, 1);
  const { resolve } = await import('../src/knockout.ts');
  const byLabel = new Map(koMatches(cid).map(m => [m.label, m]));
  assert.equal(resolve(cid, 'W:Cup Final', byLabel), null);
  run('UPDATE ko_matches SET winner_override = ? WHERE id = ?', fixture.away_team_id, fin.id);
  assert.equal(resolve(cid, 'W:Cup Final', new Map(koMatches(cid).map(m => [m.label, m]))), fixture.away_team_id);
  // Public pages.
  const page = await app.inject({ method: 'GET', url: `/bracket?c=${cid}` });
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('Cup Final') && page.body.includes('Plate SF1'));
  const home = await app.inject({ method: 'GET', url: `/?c=${cid}` });
  assert.ok(home.body.includes('Plate Final') || home.body.includes('Knockout stage'));
  // Played knockout matches protect the plan; a knockout fixture can't be deleted on its own.
  assert.throws(() => deleteKnockouts(cid), /already been played/);
});

test('knockouts: admin creates the plan from the competition page, and a submitted result advances it', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = (url: string, body: Record<string, string>) => app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(body).toString() });
  const cid = await makeComp('KOAdmin', 4, 0);   // a league of 4 with no pools: top-4 play-off
  const page = await app.inject({ method: 'GET', url: `/admin/competitions/${cid}`, headers: { cookie } });
  assert.ok(page.body.includes('Knockout stage') && page.body.includes('Top-4 play-off'));
  // League matches: everyone plays everyone once; seed order decides.
  const t = all('SELECT id, seed FROM teams WHERE competition_id = ? ORDER BY seed', cid);
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    const fid = Number(run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff) VALUES (?,?,?,?)`, cid, t[i].id, t[j].id, '2027-01-19T05:00:00.000Z').lastInsertRowid);
    finish(fid, 2, 1);
  }
  let r = await form(`/admin/competitions/${cid}/knockouts`, { format: 'top4', size: '4', cups: 'Cup', start: '2027-01-20T09:00', slot: '22', pitches: '1', pitch_names: '', final_minutes: '' });
  assert.match(decodeURIComponent(String(r.headers.location)), /Knockout matches planned/);
  const { koMatches } = await import('../src/knockout.ts');
  const sf1 = koMatches(cid).find(m => m.label === 'SF1')!;
  assert.ok(sf1.fixture_id, 'the league is finished, so the semi-finals are fixtures at once');
  const f = one('SELECT * FROM fixtures WHERE id = ?', sf1.fixture_id);
  assert.deepEqual([f.home_team_id, f.away_team_id], [t[0].id, t[3].id], '1st v 4th');
  // The referee submits SF1 through the API; the final picks up the winner without anyone touching admin.
  const sara = one(`SELECT id FROM officials WHERE email = 'sara.ref@example.com'`).id;
  run('UPDATE fixtures SET referee_id = ? WHERE id = ?', sara, f.id);
  const token = await login('sara.ref@example.com');
  const auth = { authorization: `Bearer ${token}` };
  await app.inject({ method: 'POST', url: `/api/fixtures/${f.id}/events`, headers: auth, payload: { events: [ev(f.id, 0, 'period_start'), ev(f.id, 1, 'score', { team: 'away', player: 5, data: { kind: 'try' } }), ev(f.id, 2, 'match_end', { period: 2 })] } });
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${f.id}/submit`, headers: auth, payload: { notes: '', expectedEvents: 3 } });
  assert.equal(r.statusCode, 200, r.body);
  const sf2 = koMatches(cid).find(m => m.label === 'SF2')!;
  finish(sf2.fixture_id!, 3, 0);
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${sf2.fixture_id}/submit`, headers: auth, payload: {} });   // already submitted: harmless
  const { advance } = await import('../src/knockout.ts'); advance(cid);
  const fin = koMatches(cid).find(m => m.label === 'Final')!;
  const ff = one('SELECT * FROM fixtures WHERE id = ?', fin.fixture_id);
  assert.equal(ff.home_team_id, t[3].id, '4th beat 1st in SF1 and is in the final');
  // A knockout fixture can't be deleted on its own.
  r = await form(`/admin/fixtures/${ff.id}/delete`, {});
  assert.match(decodeURIComponent(String(r.headers.location)), /knockout match/);
  // Editing a planned match: put a team in by hand.
  r = await form(`/admin/knockouts/${fin.id}`, { home_override: String(t[2].id), away_override: '' });
  assert.deepEqual(Object.values(one('SELECT home_team_id, away_team_id FROM fixtures WHERE id = ?', ff.id)), [t[2].id, t[1].id]);
});

test('extra time: shorter periods, minutes continue, labelled in the record, sent to devices', async () => {
  const { fmtClock, periodText } = await import('../src/derive.ts');
  const { PRESETS, validateEvent } = await import('../src/ruleset.ts');
  const r7 = PRESETS['7s'];
  assert.equal(r7.extraTimeMinutes, 5); assert.equal(PRESETS['15s'].extraTimeMinutes, 10);
  assert.equal(fmtClock(3, 0, r7), "15'");            // 7 + 7, then extra time starts at the 15th minute
  assert.equal(fmtClock(4, 4 * 60000, r7), "24'");     // 14 + 5 + 5th minute
  assert.equal(fmtClock(3, 6 * 60000, r7), "19+2'");   // added time in extra time
  assert.equal(periodText('period_start', 3, r7), 'Extra time 1 starts');
  assert.equal(periodText('period_end', 2, r7), 'End of normal time');
  assert.equal(validateEvent({ id: randomUUID(), fixtureId: 1, seq: 1, type: 'period_start', period: 4, clockMs: 0, at: new Date().toISOString(), deviceId: 'd', data: {} } as any, r7), null);
  const token = await login('sara.ref@example.com');
  const list = (await app.inject({ method: 'GET', url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json();
  assert.ok(list.every((f: any) => Number.isInteger(f.rules.extraTimeMinutes)));
});

// ---------- Event schedule ----------
test('scheduler: shared pitches, rest, breaks, pitch limits and knockout order', async () => {
  const { scheduleItems, windowsOf } = await import('../src/schedule.ts');
  const windows = windowsOf([{ date: '2027-01-20', start: '09:00', end: '12:00', breakFrom: '10:00', breakTo: '10:30' }]);
  assert.equal(windows.length, 2);
  const t9 = Date.parse('2027-01-20T09:00:00+04:00');
  const item = (key: string, teams: number[], extra: any = {}) => ({ key, comp: 1, len: 20, teams, deps: [], afterPools: false, pitches: [], ...extra });
  const r = scheduleItems([
    item('a', [1, 2]), item('b', [3, 4]), item('c', [1, 3]),               // c must wait for 1 and 3 to rest
    item('d', [5, 6], { pitches: ['P2'] }),                               // only on P2
    item('k', [], { deps: ['c'], afterPools: true, key: 'k:1' }),          // knockout after c and the pool stage
  ], [], { pitches: ['P1', 'P2'], windows, rest: 20 });
  const at = (k: string) => r.placed.find(p => p.key === k)!;
  assert.deepEqual([at('a').pitch, at('a').start], ['P1', t9]);
  assert.deepEqual([at('b').pitch, at('b').start], ['P2', t9]);
  assert.equal(at('c').start, t9 + 40 * 60000, 'a and b end 9:20, plus 20 min rest');
  assert.equal(at('d').pitch, 'P2');
  // c would end at 10:00 exactly; nothing may cross the 10:00–10:30 break.
  for (const p of r.placed) assert.ok(!(p.start < Date.parse('2027-01-20T10:30:00+04:00') && p.end > Date.parse('2027-01-20T10:00:00+04:00')), `${p.key} crosses the break`);
  assert.ok(at('k:1').start >= at('c').end + 20 * 60000, 'knockout waits for its source plus rest');
  // No pitch double-booked.
  for (const a of r.placed) for (const b of r.placed) if (a !== b && a.pitch === b.pitch) assert.ok(a.end <= b.start || b.end <= a.start);
  // Too much for the time: reported, not squeezed in.
  const many = scheduleItems(Array.from({ length: 20 }, (_, i) => item(`x${i}`, [100 + i * 2, 101 + i * 2])), [], { pitches: ['P1'], windows, rest: 0 });
  assert.ok(many.unplaced.length > 0 && many.placed.length === 7);   // 3 in the morning + 4 after the break... minus fit
});

test('event schedule: two age groups share the pitches, knockouts after pools, applied to fixtures', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const { createKnockouts } = await import('../src/knockout.ts');
  const u16 = await makeComp('EvU16', 8, 2), u19 = await makeComp('EvU19', 6, 2);
  run(`UPDATE competitions SET event = 'Test Sevens 2027', age_group = CASE id WHEN ? THEN 'U16' ELSE 'U19' END WHERE id IN (?, ?)`, u16, u16, u19);
  createKnockouts(u16, { format: 'tiered', size: 4, third: false, drop: false, cups: [], start: '2027-01-20T12:00:00.000Z', slotMinutes: 22, pitches: 1, pitchNames: [], finalMinutes: 10 });
  const ev = encodeURIComponent('Test Sevens 2027');
  // The page lists the event and shows the settings.
  let page = await app.inject({ method: 'GET', url: '/admin/schedule', headers: { cookie } });
  assert.ok(page.body.includes('Test Sevens 2027'));
  const body = { pitches: 'Pitch 3, Pitch 4', rest: '22', day0: '2027-01-20', start0: '08:00', end0: '17:00', bf0: '12:00', bt0: '12:44',
    [`slot_${u16}`]: '22', [`slot_${u19}`]: '22', [`pitches_${u16}`]: '', [`pitches_${u19}`]: 'Pitch 4' };
  page = await app.inject({ method: 'POST', url: `/admin/schedule?event=${ev}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ ...body, do: 'preview' }).toString() });
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('Preview') && page.body.includes('Everything fits') && page.body.includes('Cup Final'));
  const before = one(`SELECT kickoff FROM fixtures WHERE competition_id = ? ORDER BY id LIMIT 1`, u19).kickoff;
  assert.equal(one(`SELECT kickoff FROM fixtures WHERE competition_id = ? ORDER BY id LIMIT 1`, u19).kickoff, before, 'preview saves nothing');
  const r = await app.inject({ method: 'POST', url: `/admin/schedule?event=${ev}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ ...body, do: 'apply' }).toString() });
  assert.match(decodeURIComponent(String(r.headers.location)), /Schedule applied: \d+ matches timed\./);
  // Check the result: no pitch clash, U19 only on Pitch 4, nothing in the break, team rest, knockouts after the pools.
  const fx = all(`SELECT id, competition_id, home_team_id, away_team_id, kickoff, venue FROM fixtures WHERE competition_id IN (?, ?)`, u16, u19);
  const ko = all(`SELECT * FROM ko_matches WHERE competition_id = ?`, u16);
  const slots = [...fx.map(f => ({ s: Date.parse(f.kickoff), p: f.venue, teams: [f.home_team_id, f.away_team_id], c: f.competition_id, ko: false })),
    ...ko.filter(k => !k.fixture_id).map(k => ({ s: Date.parse(k.kickoff), p: k.venue, teams: [], c: u16, ko: true }))];
  const len = (x: any) => x.ko && ko.find(k => Date.parse(k.kickoff) === x.s && k.label === 'Cup Final') ? 22 + 2 * 3 : 22;
  for (const x of slots) for (const y of slots) if (x !== y && x.p === y.p) assert.ok(x.s + 22 * 60000 <= y.s || y.s + 22 * 60000 <= x.s, 'pitch clash');
  assert.ok(fx.filter(f => f.competition_id === u19).every(f => f.venue === 'Pitch 4'));
  const bStart = Date.parse('2027-01-20T12:00:00+04:00'), bEnd = Date.parse('2027-01-20T12:44:00+04:00');
  assert.ok(slots.every(x => !(x.s < bEnd && x.s + len(x) * 60000 > bStart)), 'nothing in the break');
  const lastPool16 = Math.max(...fx.filter(f => f.competition_id === u16).map(f => Date.parse(f.kickoff)));
  assert.ok(ko.every(k => Date.parse(k.kickoff) >= lastPool16 + 44 * 60000), 'knockouts start after the pool stage plus rest');
  for (const t of all('SELECT id FROM teams WHERE competition_id IN (?, ?)', u16, u19).map(t => t.id)) {
    const mine = fx.filter(f => f.home_team_id === t || f.away_team_id === t).map(f => Date.parse(f.kickoff)).sort((p, q) => p - q);
    for (let i = 1; i < mine.length; i++) assert.ok(mine[i] - mine[i - 1] >= 44 * 60000, 'a match plus 22 minutes rest between games');
  }
  assert.ok(one(`SELECT settings FROM event_schedules WHERE event = 'Test Sevens 2027'`), 'settings saved for next time');
});

// ---------- Referee appointments ----------
test('appointments: auto-fill respects rest, saves, warns on clashes, knockouts and emails', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
  const { createKnockouts } = await import('../src/knockout.ts');
  const { outbox } = await import('../src/mail.ts');
  const { hashPin } = await import('../src/auth.ts');
  const cid = await makeComp('ApptU16', 8, 2);   // 12 pool matches, 09:00 Dubai, 2 pitches, 22 min slots
  run(`UPDATE competitions SET event = 'Appt Sevens', age_group = 'U16' WHERE id = ?`, cid);
  createKnockouts(cid, { format: 'tiered', size: 4, third: false, drop: false, cups: [], start: '2027-01-20T08:00:00.000Z', slotMinutes: 22, pitches: 2, pitchNames: [], finalMinutes: null as any });
  const refs = ['Appt Ref A', 'Appt Ref B', 'Appt Ref C', 'Appt Ref D'].map((n, i) =>
    Number(run('INSERT INTO officials (name, email, pin_hash) VALUES (?,?,?)', n, `appt${i}@example.com`, hashPin('123456')).lastInsertRowid));
  const scope = encodeURIComponent('e:Appt Sevens');
  let page = await app.inject({ method: 'GET', url: `/admin/appointments?scope=${scope}`, headers: { cookie } });
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('Cup Final') && page.body.includes('without a referee'), 'planned knockouts listed, empty slots counted');
  const day = '2027-01-20';
  const url = `/admin/appointments?scope=${scope}&day=${day}`;
  // Propose with all four referees and 20 minutes rest: nothing saved yet.
  const opts = { rest: '20', ...Object.fromEntries(refs.map(r => [`use_${r}`, '1'])) };
  page = await app.inject({ method: 'POST', url, headers: form, payload: new URLSearchParams({ ...opts, do: 'auto' }).toString() });
  assert.match(page.body, /Proposal ready: \d+ matches filled/);
  assert.equal(one(`SELECT COUNT(*) AS n FROM fixtures WHERE competition_id = ? AND referee_id IS NOT NULL`, cid).n, 0, 'proposal saves nothing');
  const chosen: Record<string, string> = {};
  for (const m of page.body.matchAll(/<select name="(ref_[^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) chosen[m[1]] = /value="(\d+)" selected/.exec(m[2])?.[1] ?? '';
  assert.ok(Object.values(chosen).every(Boolean), 'every match filled');
  assert.ok(!page.body.includes('clashnote'), 'no clash or short rest in the proposal');
  const r = await app.inject({ method: 'POST', url, headers: form, payload: new URLSearchParams({ ...opts, ...chosen, do: 'save' }).toString() });
  assert.match(decodeURIComponent(String(r.headers.location)), /Saved: \d+ appointments changed/);
  const fx = all(`SELECT referee_id, kickoff FROM fixtures WHERE competition_id = ?`, cid);
  assert.ok(fx.every(f => f.referee_id), 'all pool matches appointed');
  for (const ref of refs) {   // 22 min slot + 20 min rest between a referee's matches
    const t = fx.filter(f => f.referee_id === ref).map(f => Date.parse(f.kickoff)).sort((p, q) => p - q);
    for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] >= 42 * 60000);
  }
  const counts = refs.map(ref => fx.filter(f => f.referee_id === ref).length);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `fair share ${counts}`);
  assert.ok(all(`SELECT referee_id FROM ko_matches WHERE competition_id = ?`, cid).every(k => k.referee_id), 'planned knockouts appointed');
  // Two matches at the same time for one referee: warned on Check.
  const [m1, m2] = all(`SELECT id FROM fixtures WHERE competition_id = ? ORDER BY kickoff, id LIMIT 2`, cid);
  page = await app.inject({ method: 'POST', url, headers: form, payload: new URLSearchParams({ ...opts, [`ref_f:${m1.id}`]: String(refs[0]), [`ref_f:${m2.id}`]: String(refs[0]), do: 'check' }).toString() });
  assert.ok(page.body.includes('Double-booked'));
  // A started match can't be changed.
  run(`UPDATE fixtures SET status = 'live' WHERE id = ?`, m1.id);
  const before = one('SELECT referee_id FROM fixtures WHERE id = ?', m1.id).referee_id;
  await app.inject({ method: 'POST', url, headers: form, payload: new URLSearchParams({ ...opts, [`ref_f:${m1.id}`]: String(refs[3] === before ? refs[2] : refs[3]), do: 'save' }).toString() });
  assert.equal(one('SELECT referee_id FROM fixtures WHERE id = ?', m1.id).referee_id, before);
  run(`UPDATE fixtures SET status = 'scheduled' WHERE id = ?`, m1.id);
  // Emails: each appointed referee once; a second "changed only" send skips them all.
  const n0 = outbox.length;
  let e = await app.inject({ method: 'POST', url, headers: form, payload: 'do=email&who=changed' });
  assert.match(decodeURIComponent(String(e.headers.location)), /Emails sent to 4 referees/);
  const mail = outbox.slice(n0).find(m => m.to === 'appt0@example.com')!;
  assert.ok(mail.subject.includes('Appt Sevens') && /\d\d:\d\d/.test(mail.text) && mail.text.includes('/ref/'));
  e = await app.inject({ method: 'POST', url, headers: form, payload: 'do=email&who=changed' });
  assert.match(decodeURIComponent(String(e.headers.location)), /No emails sent: no referee's list has changed/);
  // The referee carries over when a knockout fixture is created.
  const sf = one(`SELECT * FROM ko_matches WHERE competition_id = ? AND label = 'Cup SF1'`, cid);
  for (const f of all(`SELECT id FROM fixtures WHERE competition_id = ? AND stage = 'pool'`, cid)) finish(f.id, 1, 0);
  const { advance } = await import('../src/knockout.ts');
  advance(cid);
  const ko = one('SELECT fixture_id FROM ko_matches WHERE id = ?', sf.id);
  assert.equal(one('SELECT referee_id FROM fixtures WHERE id = ?', ko.fixture_id).referee_id, sf.referee_id);
});

// ---------- Tournament page and big screen ----------
test('tournament page and big screen: live, next, pools, knockouts; screen link works with sign-in on', async () => {
  const { createKnockouts } = await import('../src/knockout.ts');
  const { setSetting } = await import('../src/viewers.ts');
  const { newScreenKey } = await import('../src/tournament.ts');
  const cid = await makeComp('TourU19', 6, 2);
  run(`UPDATE competitions SET event = 'Tour Sevens 2027', age_group = 'U19', division = 'A' WHERE id = ?`, cid);
  createKnockouts(cid, { format: 'position', size: 2, third: false, drop: false, cups: [], start: '2027-01-20T09:00:00.000Z', slotMinutes: 22, pitches: 1, pitchNames: [], finalMinutes: null as any });
  const [f1, f2] = all(`SELECT id FROM fixtures WHERE competition_id = ? ORDER BY kickoff, id`, cid);
  finish(f1.id, 3, 1);
  tries(f2.id, 'home', 1); run(`UPDATE fixtures SET status = 'live' WHERE id = ?`, f2.id);
  let r = await app.inject({ method: 'GET', url: '/t/tour-sevens-2027' });
  assert.equal(r.statusCode, 200);
  for (const s of ['Live now', 'Next on each pitch', 'Latest results', 'Pool A', 'U19 A', '15', '5']) assert.ok(r.body.includes(s), s);
  r = await app.inject({ method: 'GET', url: '/t/tour-sevens-2027/screen' });
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.includes('U19 A: pools') && r.body.includes('Latest results') && r.body.includes('sc-card live'));
  r = await app.inject({ method: 'GET', url: '/t/tour-sevens-2027/screen?p=now' });
  assert.ok(!r.body.includes('U19 A: pools'), 'pinned to live and next');
  assert.equal((await app.inject({ method: 'GET', url: '/t/no-such-event' })).statusCode, 404);
  const v1 = (await app.inject({ method: 'GET', url: '/api/version?e=Tour%20Sevens%202027' })).json().v;
  tries(f2.id, 'away', 1);
  assert.notEqual((await app.inject({ method: 'GET', url: '/api/version?e=Tour%20Sevens%202027' })).json().v, v1, 'version changes with a new event');
  // With viewer sign-in on: the page needs sign-in, the screen works only with its secret link.
  setSetting('viewer_gate', 'on');
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/t/tour-sevens-2027' })).statusCode, 302);
    assert.equal((await app.inject({ method: 'GET', url: '/t/tour-sevens-2027/screen' })).statusCode, 302);
    const k = newScreenKey('Tour Sevens 2027');
    assert.equal((await app.inject({ method: 'GET', url: '/t/tour-sevens-2027/screen?k=wrong-key-wrong-key' })).statusCode, 302);
    r = await app.inject({ method: 'GET', url: `/t/tour-sevens-2027/screen?k=${k}` });
    assert.equal(r.statusCode, 200);
    assert.ok(r.body.includes(`k=${k}`), 'live updates carry the key');
    assert.equal((await app.inject({ method: 'GET', url: `/api/version?e=Tour%20Sevens%202027&k=${k}` })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: `/api/version?c=${cid}&k=${k}` })).statusCode, 401, 'the key opens only this event');
    const k2 = newScreenKey('Tour Sevens 2027');
    assert.equal((await app.inject({ method: 'GET', url: `/t/tour-sevens-2027/screen?k=${k}` })).statusCode, 302, 'old link stops working');
    assert.equal((await app.inject({ method: 'GET', url: `/t/tour-sevens-2027/screen?k=${k2}` })).statusCode, 200);
  } finally { setSetting('viewer_gate', 'off'); }
});

// ---------- Demo tournament ----------
test('demo tournament: adds a full scheduled, appointed event and removes exactly what it added', async () => {
  const { addDemo, removeDemo } = await import('../src/demo-event.ts');
  const tables = ['clubs', 'officials', 'players', 'teams', 'fixtures', 'competitions', 'team_sheets', 'age_groups', 'club_teams', 'pools', 'ko_matches', 'event_schedules', 'settings'];
  const count = () => tables.map(t => one(`SELECT COUNT(*) AS n FROM ${t}`).n);
  const before = count();
  const r = addDemo('2026-11-21');
  assert.equal(r.matches, 80); assert.equal(r.unplaced, 0); assert.equal(r.unfilled, 0); assert.equal(r.players, 360);
  assert.throws(() => addDemo('2026-11-21'), /already there/);
  const page = await app.inject({ method: 'GET', url: '/t/youth-sevens-demo-2026' });
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.includes('Next on each pitch') && page.body.includes('Cup Final'));
  assert.deepEqual(removeDemo(), { removed: true });
  assert.deepEqual(count(), before);
});

// ---------- Availability, reports list, 4th official ----------
test('availability: referee marks days in the app; appointments warn and the automatic fill skips them', async () => {
  const token = await login('mark.ref@example.com');
  const auth = { authorization: `Bearer ${token}` };
  let r = await app.inject({ method: 'POST', url: '/api/availability', headers: auth, payload: { from: '2027-02-10', to: '2027-02-11', note: 'Away' } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().unavailable.map((d: any) => d.day), ['2027-02-10', '2027-02-11']);
  r = await app.inject({ method: 'POST', url: '/api/availability', headers: auth, payload: { from: '2027-02-11', unavailable: false } });
  assert.deepEqual(r.json().unavailable.map((d: any) => d.day), ['2027-02-10']);
  assert.equal((await app.inject({ method: 'POST', url: '/api/availability', headers: auth, payload: { from: 'nope' } })).statusCode, 400);
  // Appointments on that day.
  const { autoFill, check, itemsOf } = await import('../src/appointments.ts');
  const { AUTHORITY_KEY } = await import('../src/staff.ts');
  const mark = one(`SELECT id FROM officials WHERE email = 'mark.ref@example.com'`).id, sara = one(`SELECT id FROM officials WHERE email = 'sara.ref@example.com'`).id;
  const cid = await makeComp('AvailComp', 4, 1);
  run(`UPDATE fixtures SET kickoff = '2027-02-10T06:00:00.000Z' WHERE competition_id = ?`, cid);
  const items = itemsOf(AUTHORITY_KEY, { kind: 'c', value: String(cid) }, '2027-02-10');
  const filled = autoFill(items, [mark, sara], '2027-02-10', 0, null);
  assert.ok(filled.items.every(i => i.referee !== mark), 'never filled with an unavailable referee');
  const warned = check(items.map((i, k) => k === 0 ? { ...i, referee: mark } : i), '2027-02-10', 20, null);
  assert.equal(warned.warnings.get(items[0].key), 'Marked unavailable on this day');
  // The referee manager can mark days too.
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  await app.inject({ method: 'POST', url: `/admin/referees/${sara}/availability`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'from=2027-03-01&to=2027-03-03&note=Holiday' });
  assert.equal(one('SELECT COUNT(*) AS n FROM referee_unavailable WHERE official_id = ? AND note = ?', sara, 'Holiday').n, 3);
  const page = await app.inject({ method: 'GET', url: `/admin/referees/${sara}`, headers: { cookie } });
  assert.ok(page.body.includes('Holiday') || page.body.includes('No unavailable days ahead'));
});

test('4th official: records the match on their own app; the referee and the watch stay out; card reports stay with the referee', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const fid = upcomingFor('sara.ref@example.com');
  const fourth = one(`SELECT id FROM officials WHERE email = 'faisal.ref@example.com'`).id;
  const sara = one(`SELECT id FROM officials WHERE email = 'sara.ref@example.com'`).id;
  // Appointed in the referee box of the fixture page.
  let r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: `referee_id=${sara}&fourth_official_id=${sara}` });
  assert.match(decodeURIComponent(String(r.headers.location)), /must be different people/);
  r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: `referee_id=${sara}&fourth_official_id=${fourth}` });
  assert.equal(one('SELECT fourth_official_id AS x FROM fixtures WHERE id = ?', fid).x, fourth);
  const refTok = await login('sara.ref@example.com'), fourthTok = await login('faisal.ref@example.com');
  // Referee's phone: listed, marked as recorded by the 4th official. 4th official app: listed with ?as=fourth.
  const refList = (await app.inject({ method: 'GET', url: '/api/fixtures', headers: { authorization: `Bearer ${refTok}` } })).json();
  assert.equal(refList.find((f: any) => f.id === fid).recordedBy, 'fourth');
  const fourthList = (await app.inject({ method: 'GET', url: '/api/fixtures?as=fourth', headers: { authorization: `Bearer ${fourthTok}` } })).json();
  assert.ok(fourthList.some((f: any) => f.id === fid && f.role === 'fourth' && f.referee));
  // A paired watch doesn't get the match at all.
  const code = (await app.inject({ method: 'POST', url: '/api/pair', headers: { authorization: `Bearer ${refTok}` } })).json().code;
  const watchTok = (await app.inject({ method: 'POST', url: '/api/pair/claim', payload: { code } })).json().token;
  const watchList = (await app.inject({ method: 'GET', url: '/api/fixtures', headers: { authorization: `Bearer ${watchTok}` } })).json();
  assert.ok(!watchList.some((f: any) => f.id === fid));
  // Only the 4th official can record and submit.
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${refTok}` }, payload: { events: [ev(fid, 0, 'period_start')] } });
  assert.equal(r.statusCode, 403); assert.equal(r.json().error, 'recorded_by_fourth_official');
  const events = [ev(fid, 0, 'period_start'), ev(fid, 1, 'card', { team: 'away', player: 6, data: { colour: 'yellow' } }), ev(fid, 2, 'match_end')];
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${fourthTok}` }, payload: { events } });
  assert.equal(r.statusCode, 200); assert.equal(r.json().accepted.length, 3);
  // Who records can't change once recorded.
  r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: `referee_id=${sara}&fourth_official_id=` });
  assert.match(decodeURIComponent(String(r.headers.location)), /can't change/);
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/submit`, headers: { authorization: `Bearer ${fourthTok}` }, payload: { notes: 'Good match', expectedEvents: 3 } });
  assert.equal(r.statusCode, 200);
  // The card report is the referee's.
  const due = (await app.inject({ method: 'GET', url: '/api/reports/due', headers: { authorization: `Bearer ${refTok}` } })).json().due;
  const dueFourth = (await app.inject({ method: 'GET', url: '/api/reports/due', headers: { authorization: `Bearer ${fourthTok}` } })).json().due;
  assert.ok(due >= 1);
  assert.equal(dueFourth, one(`SELECT COUNT(*) AS n FROM match_events e JOIN fixtures f ON f.id = e.fixture_id WHERE e.type = 'card' AND f.referee_id = ? AND e.id NOT IN (SELECT event_id FROM discipline_reports WHERE status = 'submitted')`, fourth).n);
  // The match page names the 4th official; the 4th official app is served under /fourth/.
  assert.ok((await app.inject({ method: 'GET', url: `/matches/${fid}` })).body.includes('4th official'));
  const fa = await app.inject({ method: 'GET', url: '/fourth/' });
  assert.equal(fa.statusCode, 200); assert.ok(fa.body.includes('4th Official'));
  assert.equal((await app.inject({ method: 'GET', url: '/fourth/manifest.webmanifest' })).json().start_url, '/fourth/');
  assert.equal((await app.inject({ method: 'GET', url: '/fourth/app.js' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/fourth/../server.ts' })).statusCode, 404);
});

test('reports list: match and card reports for the referee manager', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  // A match that kicked off 5 hours ago and was never submitted is overdue.
  const fid = upcomingFor('mark.ref@example.com');
  run(`UPDATE fixtures SET kickoff = ? WHERE id = ?`, new Date(Date.now() - 5 * 3600_000).toISOString(), fid);
  let r = await app.inject({ method: 'GET', url: '/admin/reports', headers: { cookie } });
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.includes('Match reports') && r.body.includes('Card reports') && r.body.includes('Overdue'));
  r = await app.inject({ method: 'GET', url: '/admin/reports?status=done&days=365', headers: { cookie } });
  assert.ok(r.body.includes('Submitted'));
  const mark = one(`SELECT id FROM officials WHERE email = 'mark.ref@example.com'`).id;
  r = await app.inject({ method: 'GET', url: `/admin/reports?ref=${mark}&status=all`, headers: { cookie } });
  assert.equal(r.statusCode, 200);
});

test('assistant referees: appointed with the referee, all different people, clashes count every role, listed on their phone', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
  const id = (email: string) => one('SELECT id FROM officials WHERE email = ?', email).id;
  const [sara, mark, faisal] = ['sara.ref@example.com', 'mark.ref@example.com', 'faisal.ref@example.com'].map(id);
  const fid = upcomingFor('sara.ref@example.com');
  let r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${sara}&ar1_id=${mark}&ar2_id=${mark}&fourth_official_id=` });
  assert.match(decodeURIComponent(String(r.headers.location)), /all be different people/);
  r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${sara}&ar1_id=${mark}&ar2_id=${faisal}&fourth_official_id=` });
  const f = one('SELECT referee_id, ar1_id, ar2_id FROM fixtures WHERE id = ?', fid);
  assert.deepEqual([f.referee_id, f.ar1_id, f.ar2_id], [sara, mark, faisal]);
  // The AR sees the match on the phone (not to record), the match page lists the ARs.
  const tok = await login('mark.ref@example.com');
  const list = (await app.inject({ method: 'GET', url: '/api/fixtures', headers: { authorization: `Bearer ${tok}` } })).json();
  assert.equal(list.find((x: any) => x.id === fid)?.role, 'ar1');
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${tok}` }, payload: { events: [ev(fid, 0, 'period_start')] } });
  assert.equal(r.statusCode, 403);
  assert.ok((await app.inject({ method: 'GET', url: `/matches/${fid}` })).body.includes(' · AR '));
  // Appointments: an AR on one pitch can't referee on another at the same time.
  const { check, withChoices, saveAppointments, itemsOf } = await import('../src/appointments.ts');
  const { AUTHORITY_KEY } = await import('../src/staff.ts');
  const cid = await makeComp('CrewComp', 4, 1);
  const items = itemsOf(AUTHORITY_KEY, { kind: 'c', value: String(cid) }, '');
  const same = items.filter(i => i.start === items[0].start);
  assert.ok(same.length >= 2, 'two matches at the same time on two pitches');
  const b = { [`ref_${same[0].key}`]: String(sara), [`ar1_${same[0].key}`]: String(mark), [`ref_${same[1].key}`]: String(mark) };
  const c = check(withChoices(items, b), '', 20, null);
  assert.match(c.warnings.get(same[1].key) ?? c.warnings.get(same[0].key) ?? '', /Double-booked/);
  assert.match(check(withChoices(items, { [`ref_${same[0].key}`]: String(sara), [`ar2_${same[0].key}`]: String(sara) }), '', 20, null).warnings.get(same[0].key)!, /Same person as Ref and AR2/);
  assert.equal(saveAppointments(AUTHORITY_KEY, items, { [`ar1_${same[0].key}`]: String(faisal) }), 1);
  assert.equal(one('SELECT ar1_id AS x FROM fixtures WHERE id = ?', Number(same[0].key.slice(2))).x, faisal);
  const page = await app.inject({ method: 'GET', url: `/admin/appointments?scope=c:${cid}&day=&crew=1`, headers: { cookie } });
  assert.ok(page.body.includes(`name="ar2_${same[0].key}"`) && page.body.includes('Referees only'));
});

test('referee coach: marked on the referee, appointed like the other officials, sees the match on the phone', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
  const id = (email: string) => one('SELECT id FROM officials WHERE email = ?', email).id;
  const [sara, mark] = ['sara.ref@example.com', 'mark.ref@example.com'].map(id);
  const fid = upcomingFor('sara.ref@example.com');
  run('UPDATE fixtures SET ar1_id = NULL, ar2_id = NULL, fourth_official_id = NULL, coach_id = NULL WHERE id = ?', fid);   // reused by earlier tests
  // Not a coach yet: refused.
  let r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${sara}&coach_id=${mark}` });
  assert.match(decodeURIComponent(String(r.headers.location)), /not marked as a referee coach/);
  // The referee manager marks Mark as a coach, in addition to his level.
  const m = one('SELECT * FROM officials WHERE id = ?', mark);
  await app.inject({ method: 'POST', url: `/admin/referees/${mark}`, headers: form, payload: new URLSearchParams({ name: m.name, email: m.email, grade: m.grade ?? 'Level 2', is_coach: '1', coach_grade: 'Level 2 coach' }).toString() });
  assert.deepEqual({ ...one<any>('SELECT is_coach, coach_grade FROM officials WHERE id = ?', mark) }, { is_coach: 1, coach_grade: 'Level 2 coach' });
  r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${sara}&coach_id=${mark}` });
  assert.equal(one('SELECT coach_id AS x FROM fixtures WHERE id = ?', fid).x, mark);
  r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${mark}&coach_id=${mark}` });
  assert.match(decodeURIComponent(String(r.headers.location)), /all be different people/);
  const list = (await app.inject({ method: 'GET', url: '/api/fixtures', headers: { authorization: `Bearer ${await login('mark.ref@example.com')}` } })).json();
  assert.equal(list.find((x: any) => x.id === fid)?.role, 'coach');
  // Coach on the Appointments page: the coach picker lists coaches only.
  const page = await app.inject({ method: 'GET', url: `/admin/appointments?scope=c:${one('SELECT competition_id AS c FROM fixtures WHERE id = ?', fid).c}&day=&crew=1`, headers: { cookie } });
  const sel = new RegExp(`<select name="coach_f:${fid}"[^>]*>([\\s\\S]*?)</select>`).exec(page.body)![1];
  assert.ok(sel.includes('Level 2 coach') && !sel.includes('Sara'));
  // Not shown publicly.
  assert.ok(!(await app.inject({ method: 'GET', url: `/matches/${fid}` })).body.includes('coach'));
});

test('availability: part of a day, and marking time you are appointed asks first, then takes you off and lists the place to fill', async () => {
  const { outbox } = await import('../src/mail.ts');
  const tok = await login('faisal.ref@example.com'), auth = { authorization: `Bearer ${tok}` };
  const faisal = one(`SELECT id FROM officials WHERE email = 'faisal.ref@example.com'`).id;
  const cid = await makeComp('WithdrawComp', 4, 1);
  // Two matches on 2027-04-10: 09:00 and 15:00 Dubai. Faisal referees the first and is AR1 on the second.
  const [m1, m2] = all(`SELECT id FROM fixtures WHERE competition_id = ? ORDER BY id LIMIT 2`, cid).map(f => f.id);
  run(`UPDATE fixtures SET kickoff = '2027-04-10T05:00:00.000Z', referee_id = ? WHERE id = ?`, faisal, m1);
  run(`UPDATE fixtures SET kickoff = '2027-04-10T11:00:00.000Z', ar1_id = ? WHERE id = ?`, faisal, m2);
  // 13:00–14:00 clashes with nothing: saved straight away.
  let r = await app.inject({ method: 'POST', url: '/api/availability', headers: auth, payload: { from: '2027-04-10', fromTime: '13:00', toTime: '14:00' } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual([r.json().unavailable[0].from_min, r.json().unavailable[0].to_min], [780, 840]);
  assert.equal((await app.inject({ method: 'POST', url: '/api/availability', headers: auth, payload: { from: '2027-04-10', fromTime: '15:00', toTime: '14:00' } })).statusCode, 400);
  // 14:30–18:00 clashes with the AR appointment: asked first, nothing changed.
  r = await app.inject({ method: 'POST', url: '/api/availability', headers: auth, payload: { from: '2027-04-10', fromTime: '14:30', toTime: '18:00', note: 'Work' } });
  assert.equal(r.statusCode, 409);
  assert.deepEqual(r.json().clashes.map((c: any) => c.role), ['AR1']);
  assert.equal(one('SELECT ar1_id AS x FROM fixtures WHERE id = ?', m2).x, faisal);
  // Confirmed: taken off the AR1 place only, the referee managers are emailed, the place is listed to fill.
  const n0 = outbox.length;
  r = await app.inject({ method: 'POST', url: '/api/availability', headers: auth, payload: { from: '2027-04-10', fromTime: '14:30', toTime: '18:00', note: 'Work', confirm: true } });
  assert.equal(r.json().withdrawn, 1);
  assert.equal(one('SELECT ar1_id AS x FROM fixtures WHERE id = ?', m2).x, null);
  assert.equal(one('SELECT referee_id AS x FROM fixtures WHERE id = ?', m1).x, faisal, 'the morning match is untouched');
  await new Promise(res => setTimeout(res, 50));
  const managers = one(`SELECT COUNT(DISTINCT u.id) AS n FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.active = 1 AND r.role IN ('referee_manager', 'authority')`).n;
  assert.equal(outbox.slice(n0).filter(m => /New appointment needed/.test(m.subject) && m.text.includes('AR1')).length, managers, `one email per referee manager (${managers})`);
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  let page = await app.inject({ method: 'GET', url: '/admin/referees', headers: { cookie } });
  assert.ok(page.body.includes('New appointments needed') && page.body.includes('AR1'));
  // Filling the place clears it from the list.
  run('UPDATE fixtures SET ar1_id = (SELECT id FROM officials WHERE email = ?) WHERE id = ?', 'sara.ref@example.com', m2);
  page = await app.inject({ method: 'GET', url: '/admin/referees', headers: { cookie } });
  assert.ok(!page.body.includes('New appointments needed'));
  // Appointments respect the window: available in the morning, not in the afternoon.
  const { autoFill, itemsOf } = await import('../src/appointments.ts');
  const { AUTHORITY_KEY } = await import('../src/staff.ts');
  run('UPDATE fixtures SET referee_id = NULL WHERE id IN (?, ?)', m1, m2);
  const items = itemsOf(AUTHORITY_KEY, { kind: 'c', value: String(cid) }, '2027-04-10').filter(i => [m1, m2].includes(Number(i.key.slice(2))));
  const filled = autoFill(items, [faisal], '2027-04-10', 0, null).items;
  assert.equal(filled.find(i => i.key === `f:${m1}`)!.referee, faisal);
  assert.equal(filled.find(i => i.key === `f:${m2}`)!.referee, null);
});

test('5th official: records the match when chosen; the 4th official sees it but cannot record', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
  const id = (email: string) => one('SELECT id FROM officials WHERE email = ?', email).id;
  const [sara, mark, faisal] = ['sara.ref@example.com', 'mark.ref@example.com', 'faisal.ref@example.com'].map(id);
  const cid = await makeComp('FifthComp', 2, 1);
  const fid = all('SELECT id FROM fixtures WHERE competition_id = ?', cid)[0].id;
  let r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${sara}&fourth_official_id=${mark}&recorded_by=fifth` });
  assert.match(decodeURIComponent(String(r.headers.location)), /choose the 5th official/);
  await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${sara}&fourth_official_id=${mark}&fifth_official_id=${faisal}&recorded_by=fifth` });
  assert.deepEqual({ ...one<any>('SELECT fourth_official_id AS a, fifth_official_id AS b, recorded_by AS c FROM fixtures WHERE id = ?', fid) }, { a: mark, b: faisal, c: 'fifth' });
  const markTok = await login('mark.ref@example.com'), faisalTok = await login('faisal.ref@example.com'), saraTok = await login('sara.ref@example.com');
  const list4 = (await app.inject({ method: 'GET', url: '/api/fixtures?as=fourth', headers: { authorization: `Bearer ${markTok}` } })).json();
  const f4 = list4.find((x: any) => x.id === fid);
  assert.equal(f4.role, 'fourth'); assert.equal(f4.recordedBy, 'fifth'); assert.ok(f4.recorderName);
  assert.equal((await app.inject({ method: 'GET', url: '/api/fixtures?as=fourth', headers: { authorization: `Bearer ${faisalTok}` } })).json().find((x: any) => x.id === fid).role, 'fifth');
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${saraTok}` }, payload: { events: [ev(fid, 0, 'period_start')] } });
  assert.equal(r.statusCode, 403); assert.equal(r.json().error, 'recorded_by_fifth_official');
  // The 4th official is in replacements mode: anything but a replacement is refused.
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${markTok}` }, payload: { events: [ev(fid, 0, 'period_start')] } });
  assert.equal(r.statusCode, 200); assert.deepEqual(r.json().rejected.map((x: any) => x.reason), ['replacements_only']);
  const start = ev(fid, 0, 'period_start');
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${faisalTok}` }, payload: { events: [start] } });
  assert.equal(r.statusCode, 200);
  // Replacements from the 4th official's own device are accepted alongside the 5th official's recording.
  const sub = { ...ev(fid, 0, 'sub', { team: 'home', data: { kind: 'tactical', off: 3, on: 17 } }), deviceId: 'mark-phone', clockMs: 300000 };
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${markTok}` }, payload: { events: [sub, { ...ev(fid, 1, 'void', { data: { target: start.id } }), deviceId: 'mark-phone' }] } });
  assert.deepEqual(r.json().accepted, [sub.id]); assert.equal(r.json().rejected[0].reason, 'replacements_only');
  const st4 = (await app.inject({ url: `/api/fixtures/${fid}/state`, headers: { authorization: `Bearer ${markTok}` } })).json();
  assert.equal(st4.running, true); assert.equal(st4.period, 1); assert.equal(st4.events.some((e: any) => e.id === sub.id), false, 'own replacements are not sent back');
  const st5 = (await app.inject({ url: `/api/fixtures/${fid}/state`, headers: { authorization: `Bearer ${faisalTok}` } })).json();
  assert.deepEqual(st5.events.map((e: any) => e.id), [sub.id], 'the recorder sees the 4th official\'s replacement');
  assert.ok(timelineHas(fid, sub.id));
  // The 4th official can undo their own replacement.
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${markTok}` }, payload: { events: [{ ...ev(fid, 2, 'void', { data: { target: sub.id } }), deviceId: 'mark-phone' }] } });
  assert.equal(r.json().accepted.length, 1);
  r = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/referee`, headers: form, payload: `referee_id=${sara}&fourth_official_id=${mark}&fifth_official_id=${faisal}&recorded_by=fourth` });
  assert.match(decodeURIComponent(String(r.headers.location)), /can't change/);
  assert.ok((await app.inject({ method: 'GET', url: `/matches/${fid}` })).body.includes('5th official'));
});

test('manual result: totals and cards entered after the match count like a recorded match', async () => {
  const fid = upcomingFor('mark.ref@example.com');
  run('UPDATE fixtures SET ar1_id = NULL, ar2_id = NULL, fourth_official_id = NULL, fifth_official_id = NULL, recorded_by = NULL, coach_id = NULL WHERE id = ?', fid);
  const tok = await login('mark.ref@example.com'), auth = { authorization: `Bearer ${tok}` };
  const m = (type: string, seq: number, extra: any = {}) => ev(fid, seq, type, { ...extra, data: { manual: true, ...(extra.data ?? {}) } });
  const events = [m('setup', 0, { data: { format: '15s', periodMinutes: 40 } }), m('period_start', 1),
    m('score', 2, { team: 'home', data: { kind: 'try' } }), m('score', 3, { team: 'home', data: { kind: 'conversion' } }), m('score', 4, { team: 'home', data: { kind: 'penalty_try' } }),
    m('score', 5, { team: 'away', data: { kind: 'penalty_goal' } }), m('score', 6, { team: 'away', data: { kind: 'drop_goal' } }),
    m('card', 7, { team: 'away', player: 6, period: 2, clockMs: 4 * 60000, data: { colour: 'yellow', minute: 45 } }), m('match_end', 8)];
  let r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: auth, payload: { events } });
  assert.equal(r.json().accepted.length, events.length);
  r = await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/submit`, headers: auth, payload: { notes: 'Recorded on paper', expectedEvents: events.length, manual: true } });
  assert.equal(r.statusCode, 200);
  const f = getFixture(fid)!;
  assert.equal(f.manual_entry, 1); assert.equal(f.status, 'submitted');
  assert.deepEqual(summary(f), { home: 14, away: 6, homeTries: 2, awayTries: 0, homeShots: 0, awayShots: 0, homeMade: 0, awayMade: 0, pens: null, won: "home" });
  const page = await app.inject({ method: 'GET', url: `/matches/${fid}` });
  assert.ok(page.body.includes('Result entered after the match'), 'marked'); assert.match(page.body, /45(&#39;|&#x27;|')/, 'card minute kept');
  const due = (await app.inject({ method: 'GET', url: '/api/reports/due', headers: auth })).json().due;
  assert.ok(due >= 1, 'the card still needs its report');
  assert.equal((await app.inject({ method: 'GET', url: `/matches/${fid}/report.pdf` })).statusCode, 200);
});

test('expenses: fees from appointments, in/out of emirate and tournaments, payments, dues in the app', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const form = { cookie, 'content-type': 'application/x-www-form-urlencoded' };
  const { dues, balance, venueKey } = await import('../src/expenses.ts');
  const { hashPin } = await import('../src/auth.ts');
  const ref = Number(run(`INSERT INTO officials (name, email, pin_hash, home_emirate) VALUES ('Fee Ref', 'fee.ref@example.com', ?, 'Dubai')`, hashPin('123456')).lastInsertRowid);
  const ar = Number(run(`INSERT INTO officials (name, email, pin_hash, home_emirate) VALUES ('Fee AR', 'fee.ar@example.com', ?, 'Abu Dhabi')`, hashPin('123456')).lastInsertRowid);
  // A league match in Dubai: in-Emirate for the Dubai referee, out-of-Emirate for the Abu Dhabi AR.
  const league = await makeComp('FeeLeague', 2, 1);
  const lf = all('SELECT id FROM fixtures WHERE competition_id = ?', league)[0].id;
  run(`UPDATE fixtures SET venue = 'Fee Park', kickoff = '2030-10-04T06:00:00.000Z', referee_id = ?, ar1_id = ? WHERE id = ?`, ref, ar, lf);
  await app.inject({ method: 'POST', url: '/admin/expenses/venues', headers: form, payload: `${venueKey('Fee Park')}=Dubai` });
  // A tournament: two matches for the referee earn one tournament fee.
  const tour = await makeComp('FeeTour', 4, 1);
  run(`UPDATE competitions SET event = 'Fee Sevens 2030' WHERE id = ?`, tour);
  const [t1, t2] = all('SELECT id FROM fixtures WHERE competition_id = ? ORDER BY id LIMIT 2', tour).map(f => f.id);
  run(`UPDATE fixtures SET referee_id = ?, kickoff = '2030-10-05T06:00:00.000Z' WHERE id IN (?, ?)`, ref, t1, t2);
  const period = { from: '2030-10-01T00:00:00.000Z', to: '2030-11-01T00:00:00.000Z' };
  let lines = dues(period);
  const mine = lines.filter(l => l.officialId === ref), arLines = lines.filter(l => l.officialId === ar);
  assert.deepEqual(mine.map(l => [l.type, l.amount, l.status]).sort(), [['in', 180, 'expected'], ['tournament', 380, 'expected']]);
  assert.deepEqual(arLines.map(l => [l.type, l.amount]), [['out', 280]]);
  // Completing matches turns them into earned; a payment reduces the outstanding balance.
  finish(lf, 2, 1); finish(t1, 1, 0);
  lines = dues(period).filter(l => l.officialId === ref);
  assert.ok(lines.every(l => l.status === 'earned'));
  let r = await app.inject({ method: 'POST', url: `/admin/expenses/official/${ref}/pay`, headers: form, payload: 'amount=200&paid_on=2030-10-10&reference=TX1' });
  assert.match(decodeURIComponent(String(r.headers.location)), /Payment recorded/);
  run('UPDATE officials SET association_member = 0 WHERE id IN (?, ?)', ref, ar);   // membership is tested separately
  { const b = balance(ref); assert.deepEqual({ earned: b.earned, paid: b.paid, outstanding: b.outstanding }, { earned: 560, paid: 200, outstanding: 360 }); }
  // Fee rules: the tournament fee per match instead.
  await app.inject({ method: 'POST', url: '/admin/expenses/settings', headers: form, payload: 'inEmirate=180&outEmirate=280&tournament=380&tournamentBasis=match&role_referee=1&role_ar1=1&role_ar2=1&role_fourth=1&role_fifth=1' });
  assert.equal(dues(period).filter(l => l.officialId === ref && l.type === 'tournament').length, 2);
  await app.inject({ method: 'POST', url: '/admin/expenses/settings', headers: form, payload: 'inEmirate=180&outEmirate=280&tournament=380&tournamentBasis=tournament&role_referee=1&role_ar1=1&role_ar2=1&role_fourth=1&role_fifth=1' });
  // Pages and the referee's own view.
  for (const url of ['/admin/expenses?period=all', '/admin/expenses?period=all&by=league', '/admin/expenses?period=all&by=tournament', `/admin/expenses/official/${ref}?period=all`, '/admin/expenses/settings']) {
    r = await app.inject({ method: 'GET', url, headers: { cookie } });
    assert.equal(r.statusCode, 200, url);
  }
  r = await app.inject({ method: 'GET', url: '/admin/expenses.csv?period=all', headers: { cookie } });
  assert.ok(r.body.startsWith('Date,Time,Official') && r.body.includes('Fee Ref'));
  const tok = await login('fee.ref@example.com');
  const d = (await app.inject({ method: 'GET', url: '/api/dues', headers: { authorization: `Bearer ${tok}` } })).json();
  assert.deepEqual({ earned: d.balance.earned, paid: d.balance.paid, outstanding: d.balance.outstanding }, { earned: 560, paid: 200, outstanding: 360 });
  assert.equal(d.payments[0].amount, 200);
  // Not for other roles.
  assert.equal((await app.inject({ method: 'GET', url: '/api/dues' })).statusCode, 401);
});

test('streaming: keys per event, JSON feed for a match and a pitch, overlay page, push stream, withdrawal', async () => {
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const cid = await makeComp('StreamU19', 4, 1);
  run(`UPDATE competitions SET event = 'Stream Sevens 2030', public_names = 'initials' WHERE id = ?`, cid);
  const other = await makeComp('OtherComp', 2, 1);
  const [f1] = all('SELECT id FROM fixtures WHERE competition_id = ? ORDER BY kickoff, id', cid).map(f => f.id);
  run(`UPDATE fixtures SET venue = 'Pitch 9' WHERE competition_id = ?`, cid);
  run(`UPDATE fixtures SET venue = 'Pitch 8' WHERE id = ?`, f1);
  // Make a key in the admin: the page shows it once, with the links.
  let r = await app.inject({ method: 'POST', url: `/admin/schedule/stream-key?event=${encodeURIComponent('Stream Sevens 2030')}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'label=Test+Media' });
  const key = /<code>(s101_[A-Za-z0-9_-]+)<\/code>/.exec(r.body)?.[1];
  assert.ok(key && r.body.includes('/overlay?pitch=Pitch%208'));
  // A live match: score, running clock, a yellow card in the sin bin.
  run(`UPDATE fixtures SET status = 'live' WHERE id = ?`, f1);
  const sheetName = one('SELECT player_name FROM team_sheets WHERE fixture_id = ? AND team_id = (SELECT away_team_id FROM fixtures WHERE id = ?) AND shirt = 6', f1, f1)?.player_name;
  for (const e of [ev(f1, 0, 'period_start'), ev(f1, 1, 'score', { team: 'home', player: 11, clockMs: 120000, data: { kind: 'try' } }), ev(f1, 2, 'card', { team: 'away', player: 6, clockMs: 180000, data: { colour: 'yellow' } })])
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      e.id, f1, e.seq, e.type, e.team ?? null, e.player ?? null, JSON.stringify(e.data ?? {}), e.period ?? 1, e.clockMs ?? 0, e.at, 'd', new Date().toISOString());
  r = await app.inject({ method: 'GET', url: `/api/live/match/${f1}?k=${key}` });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['access-control-allow-origin'], '*');
  const st = r.json();
  assert.equal(st.home.score, 5); assert.equal(st.clock.running, true); assert.equal(st.clock.ms, 180000);
  assert.equal(st.sinBins.length, 1); assert.equal(st.sinBins[0].returnsAtMs, 180000 + 2 * 60000);
  if (sheetName && sheetName.includes(' ')) assert.ok(!JSON.stringify(st).includes(sheetName), 'names follow the privacy setting');
  // The pitch link follows the live match; another event's match is refused; no key, no data.
  assert.equal((await app.inject({ method: 'GET', url: `/api/live/pitch?pitch=pitch%208&k=${key}` })).json().id, f1);
  assert.equal((await app.inject({ method: 'GET', url: `/api/live/match/${all('SELECT id FROM fixtures WHERE competition_id = ?', other)[0].id}?k=${key}` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: `/api/live/match/${f1}` })).statusCode, 401);
  const evs = (await app.inject({ method: 'GET', url: `/api/live/event?k=${key}` })).json();
  assert.deepEqual(evs.pitches.map((p: any) => p.pitch), ['Pitch 8', 'Pitch 9']);
  // The overlay page carries no data itself.
  r = await app.inject({ method: 'GET', url: `/overlay?pitch=Pitch%208&k=${key}&delay=20` });
  assert.ok(r.body.includes('/api/live/pitch?pitch=Pitch%208') && r.body.includes('delay = 20000'));
  // Withdraw: the feed stops.
  const kid = one(`SELECT id FROM stream_keys WHERE event = 'Stream Sevens 2030'`).id;
  await app.inject({ method: 'POST', url: `/admin/schedule/stream-key/${kid}/revoke?event=${encodeURIComponent('Stream Sevens 2030')}`, headers: { cookie } });
  assert.equal((await app.inject({ method: 'GET', url: `/api/live/match/${f1}?k=${key}` })).statusCode, 401);
});

test('competition manager: sets up competitions and fixtures, but no appointments, clubs or referees', async () => {
  const { hashPin } = await import('../src/auth.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const uid = Number(run(`INSERT INTO users (email, name, password_hash, created_at) VALUES ('cm@example.com', 'Cara Comp', ?, ?)`, hashPin('a-long-password-1'), new Date().toISOString()).lastInsertRowid);
  run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?, 'competition_manager', NULL, NULL, ?)`, uid, new Date().toISOString());
  const s = await app.inject({ method: 'POST', url: '/login', payload: 'email=cm@example.com&password=a-long-password-1', headers: ct });
  const cookie = String(s.headers['set-cookie']).split(';')[0];
  const get = (url: string) => app.inject({ url, headers: { cookie } });
  const post = (url: string, body: Record<string, string>) => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { ...ct, cookie } });
  for (const p of ['/admin/competitions', '/admin/teams', '/admin/schedule']) assert.equal((await get(p)).statusCode, 200, p);
  for (const p of ['/admin/referees', '/admin/appointments', '/admin/clubs', '/admin/people', '/admin/expenses', '/admin/settings']) assert.equal((await get(p)).statusCode, 403, p);
  assert.match(String((await post('/admin/competitions', { name: 'CM Cup', season: '2027', format: '7s' })).headers.location), /Competition%20added/);
  const cid = one(`SELECT id FROM competitions WHERE name = 'CM Cup'`).id;
  const club = one('SELECT id FROM clubs ORDER BY id LIMIT 1').id;
  const t1 = Number(run(`INSERT INTO teams (club_id, competition_id, name) VALUES (?, ?, 'CM A')`, club, cid).lastInsertRowid);
  const t2 = Number(run(`INSERT INTO teams (club_id, competition_id, name) VALUES (?, ?, 'CM B')`, club, cid).lastInsertRowid);
  const ref = one(`SELECT id FROM officials ORDER BY id LIMIT 1`).id;
  // A referee in the form is ignored: appointing is the referee managers' job.
  await post('/admin/fixtures', { competition_id: String(cid), home_team_id: String(t1), away_team_id: String(t2), kickoff: '2031-03-01T10:00', venue: 'Pitch 9', referee_id: String(ref) });
  const f = one('SELECT id, referee_id FROM fixtures WHERE competition_id = ?', cid);
  assert.ok(f, 'fixture added');
  assert.equal(f.referee_id, null);
  assert.doesNotMatch((await get(`/admin/fixtures/${f.id}`)).body, /name="referee_id"/);
  assert.equal((await post(`/admin/fixtures/${f.id}/referee`, { referee_id: String(ref) })).statusCode, 403);
  // Menu: Competitions, no Officials group.
  const page = (await get('/admin/competitions')).body;
  assert.match(page, /Event schedules|Competitions/); assert.doesNotMatch(page, /href="\/admin\/appointments"/);
});

test('settings: who may see match reports', async () => {
  const { hashPin } = await import('../src/auth.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const admin = String(a.headers['set-cookie']).split(';')[0];
  const uid = Number(run(`INSERT INTO users (email, name, password_hash, created_at) VALUES ('rm.rep@example.com', 'Rita Reports', ?, ?)`, hashPin('a-long-password-1'), new Date().toISOString()).lastInsertRowid);
  run(`INSERT INTO user_roles (user_id, role, created_at) VALUES (?, 'referee_manager', ?)`, uid, new Date().toISOString());
  const s = await app.inject({ method: 'POST', url: '/login', payload: 'email=rm.rep@example.com&password=a-long-password-1', headers: ct });
  const cookie = String(s.headers['set-cookie']).split(';')[0];
  assert.equal((await app.inject({ url: '/admin/reports', headers: { cookie } })).statusCode, 200);
  assert.match((await app.inject({ url: '/admin/settings', headers: { cookie: admin } })).body, /Who can see match reports/);
  // Only league administrators: the referee manager loses the Reports page.
  await app.inject({ method: 'POST', url: '/admin/settings/reports', payload: 'league_admin=1', headers: { ...ct, cookie: admin } });
  assert.equal((await app.inject({ url: '/admin/reports', headers: { cookie } })).statusCode, 403);
  assert.equal((await app.inject({ url: '/admin/reports', headers: { cookie: admin } })).statusCode, 200, 'UAERF always can');
  await app.inject({ method: 'POST', url: '/admin/settings/reports', payload: 'referee_manager=1&league_admin=1&competition_manager=1&club_admin=1&team_manager=1', headers: { ...ct, cookie: admin } });
  assert.equal((await app.inject({ url: '/admin/reports', headers: { cookie } })).statusCode, 200);
});

test('team managers see their players\' cards; red-card hearings are arranged, notified and decided', async () => {
  const { hashPin } = await import('../src/auth.ts');
  const { outbox } = await import('../src/mail.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const now = new Date().toISOString();
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const f = getFixture(fid)!;
  // The away entry is a club team with a team manager.
  const awayClub = one('SELECT club_id FROM teams WHERE id = ?', f.away_team_id).club_id;
  const ctm = Number(run(`INSERT INTO club_teams (club_id, name) VALUES (?, 'Hearing XV')`, awayClub).lastInsertRowid);
  run('UPDATE teams SET club_team_id = ? WHERE id = ?', ctm, f.away_team_id);
  const uid = Number(run(`INSERT INTO users (email, name, password_hash, created_at) VALUES ('tm.hear@example.com', 'Tom Manager', ?, ?)`, hashPin('a-long-password-1'), now).lastInsertRowid);
  run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?, 'team_manager', ?, 'team', ?)`, uid, ctm, now);
  const red = ev(fid, 1, 'card', { team: 'away', player: 6, data: { colour: 'red', reason: 'Dangerous tackle' } });
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ev(fid, 0, 'period_start'), red, ev(fid, 2, 'match_end')] } });
  const s = await app.inject({ method: 'POST', url: '/login', payload: 'email=tm.hear@example.com&password=a-long-password-1', headers: ct });
  const tm = String(s.headers['set-cookie']).split(';')[0];
  const list = await app.inject({ url: '/admin/discipline', headers: { cookie: tm } });
  assert.equal(list.statusCode, 200);
  assert.match(list.body, new RegExp(`/admin/discipline/${red.id}`));
  assert.match(list.body, /Hearing to arrange/);
  const page = await app.inject({ url: `/admin/discipline/${red.id}`, headers: { cookie: tm } });
  assert.match(page.body, /The league will set the date/);
  assert.doesNotMatch(page.body, /Return to the referee/);
  // The team manager can't arrange it; UAERF can.
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const admin = String(a.headers['set-cookie']).split(';')[0];
  const form = (cookie: string, url: string, body: Record<string, string>) => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { ...ct, cookie } });
  const body = { date: '2031-01-10', time: '18:00', place: 'UAERF office', p0_role: 'judicial', p0_name: 'Judge Jo', p0_email: 'jo@judicial.example',
    p1_role: 'manager', p1_name: 'Tom Manager', p1_email: 'tm.hear@example.com', p2_role: 'referee', p2_name: 'Sara', p2_email: 'sara.ref@example.com',
    p3_role: 'player', p3_name: 'Player Six', p3_email: '', p4_role: 'coach', p4_name: 'Coach C', p4_email: 'coach@club.example', notify: '1' };
  assert.match(decodeURIComponent(String((await form(tm, `/admin/discipline/${red.id}/hearing`, body)).headers.location)), /Not saved: Only the league/);
  const before = outbox.length;
  assert.match(decodeURIComponent(String((await form(admin, `/admin/discipline/${red.id}/hearing`, body)).headers.location)), /4 people emailed/);
  assert.deepEqual(outbox.slice(before).map(m => m.to).sort(), ['coach@club.example', 'jo@judicial.example', 'sara.ref@example.com', 'tm.hear@example.com']);
  assert.match(outbox.at(-1)!.text, /UAERF office/);
  const h = one('SELECT * FROM hearings WHERE event_id = ?', red.id);
  assert.equal(h.starts_at, '2031-01-10T14:00:00.000Z');
  assert.match((await app.inject({ url: `/admin/discipline/${red.id}`, headers: { cookie: tm } })).body, /UAERF office[\s\S]*Judge Jo/);
  await form(admin, `/admin/discipline/${red.id}/hearing/outcome`, { finding: 'upheld', weeks: '3', sanction: '3 weeks', notify: '1' });
  assert.equal(one('SELECT status FROM hearings WHERE event_id = ?', red.id).status, 'held');
  assert.match(outbox.at(-1)!.subject, /Hearing outcome/);
  assert.match((await app.inject({ url: '/admin/discipline', headers: { cookie: tm } })).body, /Red card upheld, 3 wk/);
});

test('membership fee, venue address and the official\'s own profile', async () => {
  const { balance, membership, venueKey } = await import('../src/expenses.ts');
  const { hashPin } = await import('../src/auth.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const admin = String(a.headers['set-cookie']).split(';')[0];
  const id = Number(run(`INSERT INTO officials (name, email, pin_hash) VALUES ('Member Mo', 'member.mo@example.com', ?)`, hashPin('123456')).lastInsertRowid);
  // A member is charged this season's AED 500; by default it comes off the fees owed.
  assert.equal(membership(id).charged, 500);
  assert.equal(balance(id).outstanding, -500);
  await app.inject({ method: 'POST', url: '/admin/expenses/settings', payload: 'inEmirate=180&outEmirate=280&tournament=380&tournamentBasis=tournament&role_referee=1&membershipFee=500&membershipMode=separate', headers: { ...ct, cookie: admin } });
  assert.equal(balance(id).outstanding, 0);
  assert.equal(membership(id).owed, 500);
  await app.inject({ method: 'POST', url: `/admin/expenses/official/${id}/pay`, payload: 'kind=membership&amount=500&paid_on=2026-11-01', headers: { ...ct, cookie: admin } });
  assert.equal(membership(id).owed, 0);
  assert.equal(balance(id).paid, 0, 'membership received is not a payment to the official');
  run('UPDATE officials SET association_member = 0 WHERE id = ?', id);
  assert.equal(membership(id).charged, 0);
  await app.inject({ method: 'POST', url: '/admin/expenses/settings', payload: 'inEmirate=180&outEmirate=280&tournament=380&tournamentBasis=tournament&role_referee=1&role_ar1=1&role_ar2=1&role_fourth=1&role_fifth=1&membershipFee=500&membershipMode=deduct', headers: { ...ct, cookie: admin } });
  // The official fills in their profile in the app.
  const token = await login('member.mo@example.com');
  const auth = { authorization: `Bearer ${token}` };
  assert.equal((await app.inject({ url: '/api/profile', headers: auth })).json().complete, false);
  assert.equal((await app.inject({ method: 'POST', url: '/api/profile', headers: auth, payload: { homeAddress: '', homeEmirate: 'Dubai' } })).statusCode, 400);
  const p = (await app.inject({ method: 'POST', url: '/api/profile', headers: auth, payload: { homeAddress: 'Villa 3, Arabian Ranches', homeEmirate: 'Sharjah', phone: '+971 50 123 4567' } })).json();
  assert.equal(p.complete, true);
  assert.equal(one('SELECT home_emirate FROM officials WHERE id = ?', id).home_emirate, 'Sharjah');
  // A venue address reaches the referee app with the match.
  const fid = upcomingFor('member.mo@example.com');
  run(`UPDATE fixtures SET venue = 'Address Park' WHERE id = ?`, fid);
  const k = venueKey('Address Park').slice(6);
  await app.inject({ method: 'POST', url: '/admin/expenses/venues', payload: `${venueKey('Address Park')}=Dubai&addr_${k}=${encodeURIComponent('Al Nasr Club, Oud Metha')}`, headers: { ...ct, cookie: admin } });
  const fx = (await app.inject({ url: '/api/fixtures', headers: auth })).json().find((x: any) => x.id === fid);
  assert.equal(fx.venueAddress, 'Al Nasr Club, Oud Metha');
});

test('sponsors: added to an event with a logo, shown on the tournament page, big screen and live feed', async () => {
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const cookie = String(a.headers['set-cookie']).split(';')[0];
  const ev = 'Sponsor Sevens 2031';
  const cid = await makeComp('SponsorComp', 4, 1);
  run('UPDATE competitions SET event = ? WHERE id = ?', ev, cid);
  const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
  const post = (url: string, body: Record<string, string>) => app.inject({ method: 'POST', url: `${url}?event=${encodeURIComponent(ev)}`, payload: new URLSearchParams(body).toString(), headers: { ...ct, cookie } });
  // Only real pictures: an SVG or a renamed text file is refused.
  let r = await post('/admin/schedule/sponsors', { name: 'Bad', logo: 'data:image/svg+xml;base64,' + Buffer.from('<svg onload="x()"/>').toString('base64') });
  assert.match(decodeURIComponent(String(r.headers.location)), /must be a PNG, JPEG or WebP/);
  r = await post('/admin/schedule/sponsors', { name: 'Desert Bank', url: 'desertbank.example', tier: 'headline', logo: png });
  assert.match(decodeURIComponent(String(r.headers.location)), /Sponsor added/);
  await post('/admin/schedule/sponsors', { name: 'Oasis Water', tier: 'partner', logo: png });
  const list = all('SELECT id, name, url, tier FROM sponsors WHERE event = ? ORDER BY id', ev);
  assert.equal(list.length, 2); assert.equal(list[0].url, 'https://desertbank.example/');
  const logo = await app.inject({ url: `/sponsors/${list[0].id}/logo` });
  assert.equal(logo.headers['content-type'], 'image/png');
  const { slugOf } = await import('../src/tournament.ts');
  const page = (await app.inject({ url: `/t/${slugOf(ev)}` })).body;
  assert.match(page, /Headline sponsor[\s\S]*Desert Bank[\s\S]*Partners[\s\S]*Oasis Water/);
  assert.match((await app.inject({ url: `/t/${slugOf(ev)}/screen` })).body, /Our sponsors/);
  // The live feed carries them for the stream provider.
  await app.inject({ method: 'POST', url: `/admin/schedule/stream-key?event=${encodeURIComponent(ev)}`, payload: 'label=Test', headers: { ...ct, cookie } });
  const { createStreamKey } = await import('../src/live.ts');
  const key = createStreamKey(ev, 'Feed');
  const feed = (await app.inject({ url: `/api/live/sponsors?k=${key}` })).json();
  assert.deepEqual(feed.sponsors.map((s: any) => s.name), ['Desert Bank', 'Oasis Water']);
  // Overlay air time: equal by default; hand-set shares must add up to 100%.
  assert.deepEqual(feed.sponsors.map((s: any) => s.share), [50, 50]); assert.equal(feed.on, true);
  r = await post('/admin/schedule/sponsors/overlay', { on: '1', showPct: '40', seconds: '8', equal: 'custom', [`share_${list[0].id}`]: '70', [`share_${list[1].id}`]: '20' });
  assert.match(decodeURIComponent(String(r.headers.location)), /add up to 90%/);
  r = await post('/admin/schedule/sponsors/overlay', { on: '1', showPct: '40', seconds: '8', equal: 'custom', [`share_${list[0].id}`]: '70', [`share_${list[1].id}`]: '30' });
  assert.match(decodeURIComponent(String(r.headers.location)), /Overlay settings saved/);
  const feed2 = (await app.inject({ url: `/api/live/sponsors?k=${key}` })).json();
  assert.deepEqual([feed2.showPct, feed2.seconds, feed2.equal], [40, 8, false]);
  assert.deepEqual(feed2.sponsors.map((s: any) => s.share), [70, 30]);
  assert.match((await app.inject({ url: `/admin/media?event=${encodeURIComponent(ev)}`, headers: { cookie } })).body, /≈ 16\.8 min per hour/);
  const media = (await app.inject({ url: `/admin/media?event=${encodeURIComponent(ev)}`, headers: { cookie } })).body;
  assert.match(media, /id="screen"[\s\S]*id="stream"[\s\S]*id="sponsors"/, 'big screen, stream overlay and sponsors on one page');
  assert.doesNotMatch((await app.inject({ url: `/admin/schedule?event=${encodeURIComponent(ev)}`, headers: { cookie } })).body, /id="sponsors"/, 'no longer on the schedule page');
  await post(`/admin/schedule/sponsors/${list[1].id}/delete`, {});
  assert.equal(all('SELECT id FROM sponsors WHERE event = ?', ev).length, 1);
});

test('stats app: coaches chart team stats for their own matches, safely resent, with undo and totals', async () => {
  const { hashPin } = await import('../src/auth.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const now = new Date().toISOString();
  const fid = upcomingFor('sara.ref@example.com');
  run('UPDATE fixtures SET kickoff = ? WHERE id = ?', now, fid);
  const f = getFixture(fid)!;
  const club = one('SELECT club_id FROM teams WHERE id = ?', f.home_team_id).club_id;
  const uid = Number(run(`INSERT INTO users (email, name, password_hash, created_at) VALUES ('analyst@example.com', 'Ana Lyst', ?, ?)`, hashPin('a-long-password-1'), now).lastInsertRowid);
  run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?, 'stats_analyst', ?, 'club', ?)`, uid, club, now);
  const s = await app.inject({ method: 'POST', url: '/login', payload: 'email=analyst@example.com&password=a-long-password-1&next=%2Fstats%2F', headers: ct });
  assert.equal(s.headers.location, '/stats/');
  const cookie = String(s.headers['set-cookie']).split(';')[0];
  const json = { cookie, 'content-type': 'application/json' };
  assert.equal((await app.inject({ url: '/api/stats/me' })).statusCode, 401);
  assert.match((await app.inject({ url: '/stats/' })).body, /Stats · Match Centre/);
  const me = (await app.inject({ url: '/api/stats/me', headers: { cookie } })).json();
  assert.ok(me.matches.some((m: any) => m.id === fid));
  const taps = [
    { id: randomUUID(), team: 'home', kind: 'lineout', outcome: 'won_clean', period: 1 },
    { id: randomUUID(), team: 'home', kind: 'lineout', outcome: 'lost', period: 1 },
    { id: randomUUID(), team: 'away', kind: 'tackle', outcome: 'missed', period: 2 },
    { id: randomUUID(), team: 'away', kind: 'tackle', outcome: 'dominant', period: 2 },
    { id: randomUUID(), team: 'away', kind: 'scrum', outcome: 'nonsense' },
  ];
  for (let i = 0; i < 2; i++) {
    const r = (await app.inject({ method: 'POST', url: `/api/stats/${fid}`, headers: json, payload: { entries: taps, device: 'tab1' } })).json();
    assert.equal(r.accepted.length, 4); assert.equal(r.rejected[0].reason, 'kind');
  }
  let d = (await app.inject({ url: `/api/stats/${fid}`, headers: { cookie } })).json();
  assert.equal(d.rows.length, 4, 'sent twice, counted once');
  assert.deepEqual(d.summary.home.lineout, { total: 2, good: 1, rate: 50, by: { won_clean: 1, won_scrappy: 0, lost: 1 } });
  assert.equal(d.summary.away.tackle.rate, 50);
  await app.inject({ method: 'POST', url: `/api/stats/${fid}/delete`, headers: json, payload: { ids: [taps[1].id] } });
  d = (await app.inject({ url: `/api/stats/${fid}`, headers: { cookie } })).json();
  assert.equal(d.summary.home.lineout.rate, 100);
  assert.match((await app.inject({ url: `/api/stats/${fid}.csv`, headers: { cookie } })).body, /Line-outs,Won clean/);
  // The fixture page shows the totals; someone with no link to either club can't chart it.
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  assert.match((await app.inject({ url: `/admin/fixtures/${fid}`, headers: { cookie: String(a.headers['set-cookie']).split(';')[0] } })).body, /Team stats[\s\S]*1\/1/);
  const other = one('SELECT id FROM clubs WHERE id NOT IN (SELECT club_id FROM teams WHERE id IN (?, ?)) LIMIT 1', f.home_team_id, f.away_team_id);
  if (other) {
    run('UPDATE user_roles SET scope_id = ? WHERE user_id = ?', other.id, uid);
    assert.equal((await app.inject({ url: `/api/stats/${fid}`, headers: { cookie } })).statusCode, 404);
  }
});


test('voice comms: switched on per match; open mic for the referee, push-to-talk for ARs and the 4th, listen for the rest; recordings', async () => {
  const { createHmac } = await import('node:crypto');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const admin = String(a.headers['set-cookie']).split(';')[0];
  const fid = upcomingFor('sara.ref@example.com');
  const id = (e: string) => one('SELECT id FROM officials WHERE email = ?', e).id;
  run('UPDATE fixtures SET ar1_id = ?, fifth_official_id = ?, fourth_official_id = NULL, ar2_id = NULL, coach_id = NULL, recorded_by = NULL WHERE id = ?', id('mark.ref@example.com'), id('faisal.ref@example.com'), fid);
  const [sara, mark, faisal] = await Promise.all(['sara.ref@example.com', 'mark.ref@example.com', 'faisal.ref@example.com'].map(login));
  const join = (tok: string) => app.inject({ url: `/api/voice/${fid}/join`, headers: { authorization: `Bearer ${tok}` } });
  assert.equal((await join(sara)).statusCode, 409, 'voice is off until the league switches it on');
  await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/voice`, payload: 'on=1', headers: { ...ct, cookie: admin } });
  const decode = (t: string) => { const [h, b, sig] = t.split('.'); assert.equal(createHmac('sha256', 'test-secret-for-voice-tokens-0123456789').update(`${h}.${b}`).digest('base64url'), sig); return JSON.parse(Buffer.from(b, 'base64url').toString()); };
  const ref = (await join(sara)).json(), ar = (await join(mark)).json(), fifth = (await join(faisal)).json();
  assert.deepEqual([ref.mode, ar.mode, fifth.mode], ['open', 'ptt', 'listen']);
  assert.equal(decode(ref.token).video.room, `match-${fid}`);
  assert.equal(decode(ar.token).video.canPublish, true); assert.equal(decode(fifth.token).video.canPublish, false);
  // The pitch hub link: shown once, then it signs the hub in as the referee's open mic.
  const page = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/voice/hub`, headers: { cookie: admin } });
  const k = page.body.match(/hub\.html\?f=\d+&amp;k=([\w-]+)/)![1];
  assert.equal((await app.inject({ url: `/api/voice/${fid}/hub?k=wrong-key-123` })).statusCode, 401);
  const hub = (await app.inject({ url: `/api/voice/${fid}/hub?k=${k}` })).json();
  assert.equal(hub.mode, 'open'); assert.equal(decode(hub.token).sub, `hub-${fid}`);
  // Listening: signed-in league and referee managers; nobody else.
  assert.equal((await app.inject({ url: `/api/voice/${fid}/listen` })).statusCode, 401);
  assert.equal((await app.inject({ url: `/api/voice/${fid}/listen`, headers: { cookie: admin } })).json().mode, 'listen');
  // Recordings: push-to-talk turns and the hub's open mic; listeners can't upload.
  const clip = (q: string, tok?: string) => app.inject({ method: 'POST', url: `/api/voice/${fid}/clips?${q}`, payload: Buffer.alloc(2000, 1), headers: { 'content-type': 'audio/webm', ...(tok ? { authorization: `Bearer ${tok}` } : {}) } });
  assert.equal((await clip('kind=ptt&ms=3000', mark)).statusCode, 200);
  assert.equal((await clip('kind=ptt', faisal)).statusCode, 403);
  assert.equal((await clip(`k=${k}&kind=open&ms=60000`)).statusCode, 200);
  const fx = (await app.inject({ url: `/admin/fixtures/${fid}`, headers: { cookie: admin } })).body;
  assert.match(fx, /Recordings \(2\)/);
  const cid = Number(fx.match(/\/admin\/voice\/clips\/(\d+)/)![1]);
  const audio = await app.inject({ url: `/admin/voice/clips/${cid}`, headers: { cookie: admin } });
  assert.equal(audio.headers['content-type'], 'audio/webm'); assert.equal(audio.rawPayload.length, 2000);
  // The referee app learns the match has voice.
  assert.equal((await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${mark}` } })).json().find((x: any) => x.id === fid).voice, true);
  run('UPDATE fixtures SET ar1_id = NULL, fifth_official_id = NULL, voice_on = 0 WHERE id = ?', fid);
});


test('live feed: a sin bin carries over half time', async () => {
  const { liveState } = await import('../src/live.ts');
  const fid = upcomingFor('mark.ref@example.com');
  const token = await login('mark.ref@example.com');
  const f0 = getFixture(fid)!;
  const yellow = (rules => rules)(JSON.parse(one('SELECT ruleset FROM competitions WHERE id = ?', f0.competition_id).ruleset));
  const at = (p: number, ms: number) => ({ period: p, clockMs: ms });
  // Yellow with 1 minute of the first half left; the half ends; the second half starts.
  const half = (yellow.periodMinutes ?? 40) * 60_000, bin = (yellow.cards?.yellow?.minutes ?? 10) * 60_000;
  const card = { ...ev(fid, 1, 'card', { team: 'away', player: 7, data: { colour: 'yellow' } }), ...at(1, half - 60_000) };
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [
    { ...ev(fid, 0, 'period_start'), ...at(1, 0) }, card, { ...ev(fid, 2, 'period_end'), ...at(1, half) }, { ...ev(fid, 3, 'period_start'), ...at(2, 0) }] } });
  const st = liveState(getFixture(fid)!);
  assert.equal(st.period, 2);
  assert.equal(st.sinBins.length, 1, 'still in the bin in the second half');
  assert.equal(st.sinBins[0].returnsAtMs, bin - 60_000, 'returns after the rest of the time, on the second-half clock');
  // Replacements, a HIA and a blood replacement, one player back on, and the yellow card withdrawn.
  const tac = { ...ev(fid, 4, 'sub', { team: 'home', data: { kind: 'tactical', off: 9, on: 21 } }), ...at(2, 60_000) };
  const hia = { ...ev(fid, 5, 'sub', { team: 'home', data: { kind: 'hia', off: 4, on: 19 } }), ...at(2, 90_000) };
  const blood = { ...ev(fid, 6, 'sub', { team: 'away', data: { kind: 'blood', off: 2, on: 16 } }), ...at(2, 120_000) };
  const back = { ...ev(fid, 7, 'sub', { team: 'away', data: { kind: 'return', off: 16, on: 2, ref: blood.id } }), ...at(2, 180_000) };
  const undo = { ...ev(fid, 8, 'void', { data: { target: card.id } }), ...at(2, 200_000) };
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [tac, hia, blood, back, undo] } });
  const st2 = liveState(getFixture(fid)!);
  const byId = (id: string) => st2.events.find(e => e.id === id)!;
  assert.equal(byId(tac.id).text, 'Replacement'); assert.equal(byId(tac.id).detail, '#21 on for #9');
  assert.equal(byId(hia.id).text, 'HIA replacement'); assert.equal(byId(back.id).text, 'Back on');
  assert.deepEqual(st2.tempOff.map(t => [t.kind, t.off]), [['hia', 4]], 'the blood player is back; the HIA player is still off');
  assert.equal(st2.sinBins.length, 0, 'the withdrawn card leaves the sin bin');
  assert.equal(st2.events.at(-1)!.type, 'card_withdrawn'); assert.equal(st2.events.at(-1)!.text, 'Yellow card withdrawn');
});


test('installed app: its pages may call the API from inside the app (CORS), nothing else', async () => {
  for (const origin of ['capacitor://localhost', 'https://localhost']) {
    const pre = await app.inject({ method: 'OPTIONS', url: '/api/fixtures', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
    assert.equal(pre.statusCode, 204); assert.equal(pre.headers['access-control-allow-origin'], origin);
    assert.match(String(pre.headers['access-control-allow-headers']), /Authorization/);
  }
  const token = await login('sara.ref@example.com');
  const r = await app.inject({ url: '/api/fixtures', headers: { origin: 'capacitor://localhost', authorization: `Bearer ${token}` } });
  assert.equal(r.statusCode, 200); assert.equal(r.headers['access-control-allow-origin'], 'capacitor://localhost');
  const other = await app.inject({ url: '/api/fixtures', headers: { origin: 'https://evil.example', authorization: `Bearer ${token}` } });
  assert.equal(other.headers['access-control-allow-origin'], undefined);
  const admin = await app.inject({ url: '/admin', headers: { origin: 'capacitor://localhost' } });
  assert.equal(admin.headers['access-control-allow-origin'], undefined, 'only the API');
});

test('broadcast: crew role, stream kit with its own overlay key, video on the match page, new link stops the old', async () => {
  const { hashPin } = await import('../src/auth.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const now = new Date().toISOString();
  const fid = upcomingFor('sara.ref@example.com');
  run('UPDATE fixtures SET kickoff = ? WHERE id = ?', new Date(Date.now() + 3600_000).toISOString(), fid);
  const f = getFixture(fid)!;
  const club = one('SELECT club_id FROM teams WHERE id = ?', f.home_team_id).club_id;
  // A club administrator adds a crew member for their club's matches.
  const aid = Number(run(`INSERT INTO users (email, name, password_hash, created_at) VALUES ('castclub@example.com', 'Cleo Club', ?, ?)`, hashPin('a-long-password-1'), now).lastInsertRowid);
  run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?, 'club_admin', ?, 'club', ?)`, aid, club, now);
  const signIn = async (email: string, next = '') => {
    const s = await app.inject({ method: 'POST', url: '/login', payload: `email=${encodeURIComponent(email)}&password=a-long-password-1${next ? `&next=${encodeURIComponent(next)}` : ''}`, headers: ct });
    return { cookie: String(s.headers['set-cookie']).split(';')[0], to: String(s.headers.location) };
  };
  const admin = await signIn('castclub@example.com');
  const post = (cookie: string, url: string, body: Record<string, string>) => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { ...ct, cookie } });
  const crewPage = await app.inject({ url: '/broadcast/crew', headers: { cookie: admin.cookie } });
  assert.equal(crewPage.statusCode, 200);
  assert.match(crewPage.body, new RegExp(`value="club\\|${club}"`));
  assert.doesNotMatch(crewPage.body, /value="all"/, 'only UAERF gives "all matches"');
  assert.equal((await post(admin.cookie, '/broadcast/crew', { name: 'Cam Era', email: 'cam@example.com', scope: 'all' })).statusCode, 403);
  const add = await post(admin.cookie, '/broadcast/crew', { name: 'Cam Era', email: 'cam@example.com', scope: `club|${club}` });
  assert.match(String(add.headers.location), /invited|could%20not%20be%20sent/i);
  const cam = one(`SELECT id FROM users WHERE email = 'cam@example.com'`).id;
  run('UPDATE users SET password_hash = ? WHERE id = ?', hashPin('a-long-password-1'), cam);
  // The crew member lands in Broadcast, sees the match, and can't use the admin pages.
  const crew = await signIn('cam@example.com');
  assert.equal(crew.to, '/broadcast');
  const home = await app.inject({ url: '/broadcast', headers: { cookie: crew.cookie } });
  assert.match(home.body, new RegExp(`/broadcast/match/${fid}`));
  assert.doesNotMatch(home.body, /href="\/admin"/);
  assert.equal((await app.inject({ url: '/admin/competitions', headers: { cookie: crew.cookie } })).statusCode, 403);
  assert.equal((await app.inject({ url: '/broadcast/crew', headers: { cookie: crew.cookie } })).statusCode, 403);
  assert.equal((await app.inject({ url: '/broadcast/setup', headers: { cookie: crew.cookie } })).statusCode, 200);
  // Stream kit: an overlay link with this match's own key; it reads this match, nothing else.
  const kit = await app.inject({ url: `/broadcast/match/${fid}`, headers: { cookie: crew.cookie } });
  assert.equal(kit.statusCode, 200);
  const key = /overlay\?match=\d+&amp;k=(s101m_[\w-]+)/.exec(kit.body)![1];
  assert.equal((await app.inject({ url: `/api/live/match/${fid}?k=${key}` })).json().id, fid);
  assert.equal((await app.inject({ url: `/api/live/match/${fid + 1}?k=${key}` })).statusCode, 404);
  assert.equal((await app.inject({ url: `/api/live/event?k=${key}` })).statusCode, 403);
  assert.equal((await app.inject({ url: `/api/live/sponsors?k=${key}` })).statusCode, 200);
  assert.equal((await app.inject({ url: `/overlay?match=${fid}&k=${key}` })).headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal((await app.inject({ url: `/broadcast/match/${fid}`, headers: { cookie: crew.cookie } })).body.includes(key), true, 'same link next time');
  // Video link: checked, then shown on the public match page as a YouTube player.
  assert.match(String((await post(crew.cookie, `/broadcast/match/${fid}/video`, { url: 'javascript:alert(1)' })).headers.location), /Not%20saved/);
  assert.match(String((await post(crew.cookie, `/broadcast/match/${fid}/video`, { url: 'https://www.youtube.com/channel/UCabc' })).headers.location), /Not%20saved/);
  await post(crew.cookie, `/broadcast/match/${fid}/video`, { url: 'https://youtube.com/live/AbCdEfGhIjK?feature=share' });
  const pub = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(pub, /youtube-nocookie\.com\/embed\/AbCdEfGhIjK/);
  assert.match(pub, /id="m-board" data-live/);
  await post(crew.cookie, `/broadcast/match/${fid}/video`, { url: 'https://stream.example.com/live/1' });
  assert.match((await app.inject({ url: `/matches/${fid}` })).body, /Watch on the stream site/);
  // A new link stops the old one.
  await post(crew.cookie, `/broadcast/match/${fid}/newlink`, {});
  assert.equal((await app.inject({ url: `/api/live/match/${fid}?k=${key}` })).statusCode, 401);
  // Another club's match is not theirs.
  const other = one('SELECT f.id FROM fixtures f JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id WHERE h.club_id != ? AND a.club_id != ? LIMIT 1', club, club);
  if (other) assert.equal((await app.inject({ url: `/broadcast/match/${other.id}`, headers: { cookie: crew.cookie } })).statusCode, 403);
  // Removing them from the crew ends their access.
  const rid = one(`SELECT id FROM user_roles WHERE user_id = ? AND role = 'broadcaster'`, cam).id;
  await post(admin.cookie, `/broadcast/crew/${rid}/remove`, {});
  assert.equal((await app.inject({ url: '/broadcast', headers: { cookie: crew.cookie } })).statusCode, 403);
  // Not signed in: to the sign-in page, and back afterwards.
  assert.equal((await app.inject({ url: '/broadcast/setup' })).headers.location, '/login?next=%2Fbroadcast%2Fsetup');
});

test('be the camera: pitch QR opens the match, up to 4 screens, own camera changed or stopped, organisers remove, shared links open', async () => {
  const { hashPin } = await import('../src/auth.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const now = new Date().toISOString();
  const fid = upcomingFor('sara.ref@example.com');
  run(`UPDATE fixtures SET kickoff = ?, venue = 'Camera Pitch 7', status = 'scheduled' WHERE id = ?`, new Date(Date.now() + 20 * 60_000).toISOString(), fid);
  run('DELETE FROM broadcasts WHERE fixture_id = ?', fid);
  // The pitch QR opens this match.
  assert.equal((await app.inject({ url: '/cam?p=camera%20pitch%207' })).headers.location, `/cam/${fid}`);
  assert.match((await app.inject({ url: '/cam?p=Nowhere' })).body, /No match on/);
  const page = await app.inject({ url: `/cam/${fid}` });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /4 of 4<\/b> cameras free|<b>4 of 4<\/b>/);
  assert.match(page.body, /overlay\?match=\d+&amp;k=s101m_/);
  // Parent 1: a Facebook live. Checks: name, the rules, a real video site.
  const add = (cookie: string | undefined, body: Record<string, string>) => app.inject({ method: 'POST', url: `/cam/${fid}`, payload: new URLSearchParams(body).toString(), headers: { ...ct, ...(cookie ? { cookie } : {}), 'x-forwarded-for': `10.0.0.${Math.floor(Math.random() * 200)}` } });
  let r = await add(undefined, { name: 'Sara', url: 'https://evil.example.com/x', agree: '1' });
  assert.match(String(r.headers.location), /Not%20saved.*YouTube%2C%20Facebook/);
  const c1 = String(r.headers['set-cookie']).split(';')[0];
  assert.match(String((await add(c1, { name: 'Sara', url: 'https://www.facebook.com/sara/videos/123' })).headers.location), /tick/);
  assert.match(String((await add(c1, { name: 'Sara', url: 'https://www.youtube.com/@sarachannel', agree: '1' })).headers.location), /channel/);
  assert.match(String((await add(c1, { name: 'Sara, Falcons parent', url: 'https://www.facebook.com/sara/videos/123', agree: '1' })).headers.location), /on%20the%20match%20page/);
  // Changing it keeps one camera for that phone.
  await add(c1, { name: 'Sara, Falcons mum', url: 'https://www.facebook.com/sara/videos/124', agree: '1' });
  assert.equal(one('SELECT COUNT(*) AS n FROM match_cameras WHERE fixture_id = ? AND stopped_at IS NULL', fid).n, 1);
  assert.match((await app.inject({ url: `/cam/${fid}`, headers: { cookie: c1 } })).body, /You're camera 1/);
  // Others fill the places: the official stream plus three cameras = 4 screens; a fifth is refused.
  run(`INSERT OR REPLACE INTO broadcasts (fixture_id, video_url, updated_at) VALUES (?, 'https://youtube.com/live/AbCdEfGhIjK', ?)`, fid, now);
  const others: string[] = [];
  for (const [i, u] of ['https://www.youtube.com/watch?v=ZZZZZZZZZZ1', 'https://www.instagram.com/p/xyz/', 'https://www.twitch.tv/somedad'].entries()) {
    const x = await add(undefined, { name: `Parent ${i}`, url: u, agree: '1' }); others.push(String(x.headers['set-cookie']).split(';')[0]);
    if (i < 2) assert.match(String(x.headers.location), /on%20the%20match%20page/, u); else assert.match(String(x.headers.location), /taken/);
  }
  const pub = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(pub, /class="screens n4"/);
  assert.match(pub, /youtube-nocookie\.com\/embed\/AbCdEfGhIjK/);
  assert.match(pub, /facebook\.com\/plugins\/video\.php/);
  assert.match(pub, /Watch on Instagram/);
  assert.match(pub, /data-path="\/m\/\d+"/, 'share bar');
  assert.match(pub, /og:title" content="[^"]+v[^"]+"/);
  assert.doesNotMatch(pub, /Be the camera/, 'no free places');
  // The version changes when screens change (the page then swaps the videos in).
  const v1 = (await app.inject({ url: `/api/version?f=${fid}` })).json().v;
  // Sara stops her camera: a place is free again.
  await app.inject({ method: 'POST', url: `/cam/${fid}/stop`, headers: { cookie: c1 } });
  assert.notEqual((await app.inject({ url: `/api/version?f=${fid}` })).json().v, v1);
  assert.match((await app.inject({ url: `/matches/${fid}` })).body, /Be the camera/);
  // A team manager of either team removes a camera; that phone can't add another to this match.
  const f = getFixture(fid)!;
  const ctid = one('SELECT club_team_id FROM teams WHERE id = ?', f.home_team_id)?.club_team_id
    ?? Number(run(`INSERT INTO club_teams (club_id, name) SELECT club_id, 'Cam test team' FROM teams WHERE id = ?`, f.home_team_id).lastInsertRowid);
  run('UPDATE teams SET club_team_id = ? WHERE id = ?', ctid, f.home_team_id);
  const uid = Number(run(`INSERT INTO users (email, name, password_hash, created_at) VALUES ('camtm@example.com', 'Tom Manager', ?, ?)`, hashPin('a-long-password-1'), now).lastInsertRowid);
  run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?, 'team_manager', ?, 'team', ?)`, uid, ctid, now);
  const s = await app.inject({ method: 'POST', url: '/login', payload: 'email=camtm@example.com&password=a-long-password-1', headers: ct });
  const tm = String(s.headers['set-cookie']).split(';')[0];
  const camPage = (await app.inject({ url: `/cam/${fid}`, headers: { cookie: tm } })).body;
  const cid = Number(/\/cam\/\d+\/remove\/(\d+)/.exec(camPage)![1]);
  const victim = one('SELECT owner_hash FROM match_cameras WHERE id = ?', cid).owner_hash;
  assert.equal((await app.inject({ method: 'POST', url: `/cam/${fid}/remove/${cid}`, headers: { cookie: others[0] } })).statusCode, 302, 'not signed in: to sign-in');
  assert.ok(!one('SELECT removed_at FROM match_cameras WHERE id = ?', cid).removed_at);
  await app.inject({ method: 'POST', url: `/cam/${fid}/remove/${cid}`, headers: { cookie: tm } });
  assert.ok(one('SELECT removed_at FROM match_cameras WHERE id = ?', cid).removed_at);
  const { ownerHash } = await import('../src/cameras.ts');
  const vc = others.find(c => ownerHash(c.split('=')[1]) === victim)!;
  assert.match(String((await add(vc, { name: 'Again', url: 'https://www.facebook.com/x/videos/999', agree: '1' })).headers.location), /organisers%20removed/);
  // Match pages stay open to anyone when viewer sign-in is on; the rest of the site doesn't.
  const { gateOn, setSetting } = await import('../src/viewers.ts');
  setSetting('viewer_gate', 'on');
  assert.ok(gateOn());
  {
    assert.equal((await app.inject({ url: `/matches/${fid}` })).statusCode, 200);
    assert.equal((await app.inject({ url: `/m/${fid}` })).statusCode, 200);
    assert.equal((await app.inject({ url: `/api/version?f=${fid}` })).statusCode, 200);
    assert.equal((await app.inject({ url: '/table' })).statusCode, 302);
  }
  setSetting('viewer_gate', 'off');
  // Signs: printable A4 sheet for the pitch, for the broadcast crew.
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const ak = String(a.headers['set-cookie']).split(';')[0];
  const signs = (await app.inject({ url: '/broadcast/signs', headers: { cookie: ak } })).body;
  const print = /href="(\/broadcast\/signs\/print\?[^"]*p=Camera\+Pitch\+7[^"]*)"/.exec(signs)![1].replace(/&amp;/g, '&');
  const sheet = (await app.inject({ url: print, headers: { cookie: ak } })).body;
  assert.match(sheet, /1 sign\./);
  const qr = /data-url="([^"]+)"/.exec(sheet)![1].replace(/&amp;/g, '&');
  assert.equal((await app.inject({ url: new URL(qr).pathname + new URL(qr).search })).headers.location, `/cam/${fid}`, 'the sign opens the match');
});

test('live cameras: film from the camera page; a place while the phone beats; viewers get a watch-only token; removal ends it', async () => {
  const fid = upcomingFor('sara.ref@example.com');
  run(`UPDATE fixtures SET kickoff = ?, status = 'scheduled' WHERE id = ?`, new Date(Date.now() + 20 * 60_000).toISOString(), fid);
  run('DELETE FROM broadcasts WHERE fixture_id = ?', fid);
  const json = (cookie?: string) => ({ 'content-type': 'application/json', ...(cookie ? { cookie } : {}) });
  assert.match((await app.inject({ url: `/cam/${fid}` })).body, /Film from this phone/);
  let r = await app.inject({ method: 'POST', url: `/cam/${fid}/live`, headers: json(), payload: { name: 'Sara' } });
  assert.equal(r.statusCode, 400); assert.match(r.json().error, /tick/);
  r = await app.inject({ method: 'POST', url: `/cam/${fid}/live`, headers: json(), payload: { name: 'Sara, Falcons mum', agree: true } });
  assert.equal(r.statusCode, 200);
  const cookie = String(r.headers['set-cookie']).split(';')[0];
  const j = r.json();
  assert.equal(j.room, `cams-${fid}`); assert.match(j.identity, /^cam-\d+$/);
  const claims = JSON.parse(Buffer.from(j.token.split('.')[1], 'base64url').toString());
  assert.deepEqual(claims.video.canPublishSources, ['camera', 'microphone']);
  assert.ok(claims.exp - claims.nbf <= 16 * 60, 'short-lived join token');
  // On the match page as a live tile; viewers get a watch-only token.
  const pub = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(pub, new RegExp(`data-cam="${j.identity}"`)); assert.match(pub, /livekit-client\.umd\.js/);
  const w = (await app.inject({ url: `/cam/${fid}/watch` })).json();
  const wc = JSON.parse(Buffer.from(w.token.split('.')[1], 'base64url').toString());
  assert.equal(wc.video.canPublish, false); assert.equal(wc.video.room, `cams-${fid}`); assert.deepEqual(w.cameras, [j.identity]);
  // The heartbeat keeps the place; without it the place frees after a minute.
  assert.equal((await app.inject({ method: 'POST', url: `/cam/${fid}/live/beat`, headers: json(cookie), payload: {} })).json().state, 'live');
  run(`UPDATE match_cameras SET last_seen = ? WHERE fixture_id = ?`, new Date(Date.now() - 2 * 60_000).toISOString(), fid);
  assert.doesNotMatch((await app.inject({ url: `/matches/${fid}` })).body, /data-cam=/);
  // Starting again takes the same record back.
  r = await app.inject({ method: 'POST', url: `/cam/${fid}/live`, headers: json(cookie), payload: { name: 'Sara again', agree: true } });
  assert.equal(r.json().identity, j.identity);
  // Removed by the organisers: the heartbeat says so and it can't start again.
  const id = Number(j.identity.slice(4));
  run(`UPDATE match_cameras SET removed_at = ?, removed_by = 'test' WHERE id = ?`, new Date().toISOString(), id);
  assert.equal((await app.inject({ method: 'POST', url: `/cam/${fid}/live/beat`, headers: json(cookie), payload: {} })).json().state, 'removed');
  r = await app.inject({ method: 'POST', url: `/cam/${fid}/live`, headers: json(cookie), payload: { name: 'Sara', agree: true } });
  assert.equal(r.statusCode, 400); assert.match(r.json().error, /removed/);
});

test('full time blown but the report not yet submitted: shown as Full time, not Live', async () => {
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ev(fid, 0, 'period_start')] } });
  assert.match((await app.inject({ url: `/matches/${fid}` })).body, /badge live">Live</);
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` }, payload: { events: [ev(fid, 1, 'period_end'), ev(fid, 2, 'match_end')] } });
  assert.equal(getFixture(fid)!.status, 'live', 'still waiting for the report');
  const page = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(page, /badge done" title="Waiting for the referee[^"]*">Full time</);
  assert.doesNotMatch(page, /badge live">Live</);
});

test('match stats official: appointed per match; possession from the tally, territory from zones over the referee clock; half-time card', async () => {
  const { hashPin } = await import('../src/auth.ts');
  const ct = { 'content-type': 'application/x-www-form-urlencoded' };
  const token = await login('sara.ref@example.com');
  const fid = upcomingFor('sara.ref@example.com');
  const T = Date.now() - 40 * 60_000, at = (min: number) => new Date(T + min * 60_000).toISOString();
  // The organisers appoint a new person: invited, and they land in the stats app.
  const a = await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct });
  const ak = String(a.headers['set-cookie']).split(';')[0];
  const page = await app.inject({ method: 'POST', url: `/admin/fixtures/${fid}/stats-official`, payload: 'name=Mo+Stats&email=mo.stats%40example.com', headers: { ...ct, cookie: ak } });
  assert.match(page.body, /Appointed/);
  assert.match(page.body, /Mo Stats/);
  const uid = one(`SELECT id FROM users WHERE email = 'mo.stats@example.com'`).id;
  assert.equal(getFixture(fid)!.stats_user_id, uid);
  run('UPDATE users SET password_hash = ? WHERE id = ?', hashPin('a-long-password-1'), uid);
  const s = await app.inject({ method: 'POST', url: '/login', payload: 'email=mo.stats@example.com&password=a-long-password-1', headers: ct });
  assert.equal(s.headers.location, '/stats/');
  const mo = String(s.headers['set-cookie']).split(';')[0];
  const me = (await app.inject({ url: '/api/stats/me', headers: { cookie: mo } })).json();
  assert.ok(me.matches.some((m: any) => m.id === fid));
  const pl = (await app.inject({ url: `/api/stats/${fid}`, headers: { cookie: mo } })).json();
  assert.equal(pl.match.canRecord, true); assert.equal(pl.match.mine, true);
  // The referee plays a first half of 20 minutes.
  await app.inject({ method: 'POST', url: `/api/fixtures/${fid}/events`, headers: { authorization: `Bearer ${token}` },
    payload: { events: [ev(fid, 0, 'period_start', { at: at(0), clockMs: 0 }), ev(fid, 1, 'period_end', { at: at(20), clockMs: 20 * 60_000 })] } });
  // The official records: home 2 line-outs won, a scrum lost; away a ruck won, a maul turned over. Play: home 22 for
  // 5 minutes, away half for 10, away 22 for 5.
  const e = (team: string, kind: string, outcome: string, min: number) => ({ id: randomUUID(), team, kind, outcome, period: 1, at: at(min) });
  const r = await app.inject({ method: 'POST', url: `/api/stats/${fid}`, headers: { cookie: mo, 'content-type': 'application/json' }, payload: { device: 'tab', entries: [
    e('home', 'zone', 'quarter', 0), e('away', 'zone', 'half', 5), e('away', 'zone', 'quarter', 15),
    e('home', 'm_lineout', 'won', 2), e('home', 'm_lineout', 'won', 8), e('home', 'm_scrum', 'lost', 9), e('away', 'm_ruck', 'won', 10), e('away', 'm_maul', 'lost', 16)] } });
  assert.equal(r.json().accepted.length, 8, JSON.stringify(r.json().rejected));
  const { matchStats } = await import('../src/matchstats.ts');
  const m = matchStats(getFixture(fid)!)!;
  assert.deepEqual(m.full.possession, { home: 60, away: 40 });
  assert.deepEqual(m.full.territory, { home: 75, away: 25 });
  assert.deepEqual(m.full.opp22, { home: 25, away: 25 });
  assert.equal(m.show, 'half');
  assert.deepEqual(m.full.counts.home.m_lineout, { won: 2, lost: 0 });
  // Shown on the match page, and as the half-time card on the overlay.
  const pub = (await app.inject({ url: `/matches/${fid}` })).body;
  assert.match(pub, /Match stats/); assert.match(pub, /<b>60%<\/b><span>Possession/); assert.match(pub, /<b>75%<\/b><span>Territory/);
  run(`INSERT OR REPLACE INTO broadcasts (fixture_id, overlay_key, updated_at) VALUES (?, 's101m_statstestkey1234567890', ?)`, fid, new Date().toISOString());
  const live = (await app.inject({ url: `/api/live/match/${fid}?k=s101m_statstestkey1234567890` })).json();
  assert.equal(live.stats.show, 'half'); assert.deepEqual(live.stats.half.possession, { home: 60, away: 40 });
  assert.match((await app.inject({ url: `/overlay?match=${fid}&k=x` })).body, /HALF-TIME STATS/);
  // A coach can't add to the official record (their own team stats still work).
  const coachId = Number(run(`INSERT INTO users (email, name, password_hash, created_at) VALUES ('coach.ms@example.com', 'Coach', ?, ?)`, hashPin('a-long-password-1'), new Date().toISOString()).lastInsertRowid);
  const club = one('SELECT club_id FROM teams WHERE id = ?', getFixture(fid)!.home_team_id).club_id;
  run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at) VALUES (?, 'stats_analyst', ?, 'club', ?)`, coachId, club, new Date().toISOString());
  const cs = await app.inject({ method: 'POST', url: '/login', payload: 'email=coach.ms@example.com&password=a-long-password-1', headers: ct });
  const coach = String(cs.headers['set-cookie']).split(';')[0];
  const cr = (await app.inject({ method: 'POST', url: `/api/stats/${fid}`, headers: { cookie: coach, 'content-type': 'application/json' }, payload: { entries: [
    e('home', 'm_lineout', 'won', 19), e('home', 'tackle', 'made', 19)] } })).json();
  assert.equal(cr.accepted.length, 1); assert.equal(cr.rejected[0].reason, 'not_the_stats_official');
  assert.match((await app.inject({ url: `/api/stats/${fid}.csv`, headers: { cookie: mo } })).body, /Play moved to/);
});
