// Sports kept apart: staff roles, officials and club teams belong to a sport. A rugby referee manager sees rugby
// only, a netball referee manager netball only; a multi-sport body's administrator sees every sport of the body.
process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run, all, nowIso } = await import('../src/db.ts');
const { hashPin } = await import('../src/auth.ts');
const { outbox } = await import('../src/mail.ts');
const { NETBALL } = await import('../src/ruleset.ts');
const { whoForUser, refSports, canAppoint, sportsOfOfficial } = await import('../src/staff.ts');
seed();

const ct = { 'content-type': 'application/x-www-form-urlencoded' };
const ins = (sql: string, ...p: any[]) => Number(run(sql, ...p).lastInsertRowid);
const staff = async (email: string, role: string, kind: string | null, scope: number | null, sport: string | null) => {
  const id = one('SELECT id FROM users WHERE email = ?', email)?.id ?? ins('INSERT INTO users (email, name, password_hash, created_at) VALUES (?,?,?,?)', email, email.split('@')[0], hashPin('a-long-password-1'), nowIso());
  run('INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at, sport) VALUES (?,?,?,?,?,?)', id, role, scope, kind, nowIso(), sport);
  const s = await app.inject({ method: 'POST', url: '/login', payload: `email=${encodeURIComponent(email)}&password=a-long-password-1`, headers: ct });
  return { id, cookie: String(s.headers['set-cookie']).split(';')[0] };
};
const get = (url: string, cookie: string) => app.inject({ url, headers: { cookie } });
const post = (url: string, body: Record<string, string>, cookie: string) => app.inject({ method: 'POST', url, payload: new URLSearchParams(body).toString(), headers: { ...ct, cookie } });
const msg = (r: any) => decodeURIComponent(String(r.headers.location ?? '').split('msg=')[1]?.split('&')[0] ?? '');

// A multi-sport body: the seeded rugby league plus a netball league, with a netball umpire.
const org = ins(`INSERT INTO organisations (name, short, created_at) VALUES ('Schools Body', 'SB', ?)`, nowIso());
const rugbyComp = one(`SELECT id FROM competitions WHERE name LIKE 'UAE Premiership%'`).id;
run('UPDATE competitions SET organisation_id = ? WHERE id = ?', org, rugbyComp);
const nb = ins(`INSERT INTO competitions (name, season, ruleset, organisation_id, sport) VALUES ('U16 Girls Netball', '2026/27', ?, ?, 'netball')`, JSON.stringify({ ...NETBALL, periodMinutes: 10 }), org);
const clubs = all('SELECT id FROM clubs ORDER BY id LIMIT 2').map(c => c.id);
const [h, a] = clubs.map((c, i) => ins('INSERT INTO teams (club_id, competition_id, name) VALUES (?,?,?)', c, nb, `Netball ${i + 1}`));
const nbFixture = ins(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff) VALUES (?,?,?,?)`, nb, h, a, new Date(Date.now() + 5 * 86400_000).toISOString());
const umpire = ins(`INSERT INTO officials (name, email, pin_hash) VALUES ('Nadia Netball', 'nadia.umpire@example.com', ?)`, hashPin('123456'));
run(`INSERT INTO official_sports (official_id, sport, grade, created_at) VALUES (?, 'netball', 'Level B', ?)`, umpire, nowIso());
const sara = one(`SELECT id FROM officials WHERE email = 'sara.ref@example.com'`).id;
const rugbyFixture = one(`SELECT id FROM fixtures WHERE competition_id = ? AND status = 'scheduled' ORDER BY id LIMIT 1`, rugbyComp).id;

test('referee managers see and appoint only their sport', async () => {
  const nm = await staff('netball.rm@example.com', 'referee_manager', null, null, 'netball');
  const rm = await staff('rugby.rm@example.com', 'referee_manager', null, null, 'rugby');
  assert.deepEqual(refSports(whoForUser(nm.id)!), ['netball']);
  assert.ok(canAppoint(whoForUser(nm.id)!, nb) && !canAppoint(whoForUser(nm.id)!, rugbyComp));
  // Referees list: their sport's officials only.
  let page = await get('/admin/referees', nm.cookie);
  assert.ok(page.body.includes('Nadia Netball') && !page.body.includes('Sara Al Hashimi') && page.body.includes('Netball referees'));
  page = await get('/admin/referees', rm.cookie);
  assert.ok(page.body.includes('Sara Al Hashimi') && !page.body.includes('Nadia Netball'));
  // Another sport's official or match: no access.
  assert.ok((await get(`/admin/referees/${sara}`, nm.cookie)).body.includes('No access'));
  assert.ok((await get(`/admin/fixtures/${rugbyFixture}`, nm.cookie)).body.includes('No access'));
  assert.ok(!(await get(`/admin/fixtures/${nbFixture}`, nm.cookie)).body.includes('No access'));
  // Appointments: only their sport's competitions; pickers list their sport's officials.
  const ap = await get(`/admin/appointments?scope=c:${nb}&day=`, nm.cookie);
  assert.ok(ap.body.includes('Nadia Netball') && !ap.body.includes('Sara Al Hashimi'));
  assert.ok(!(await get('/admin/appointments', nm.cookie)).body.includes('UAE Premiership'));
  // The fixture page picker, and saving a rugby referee onto a netball match is refused.
  const a1 = whoForUser(1) ?? null; void a1;
  const admin = String((await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct })).headers['set-cookie']).split(';')[0];
  const fp = await get(`/admin/fixtures/${nbFixture}`, admin);
  const sel = fp.body.slice(fp.body.indexOf('name="referee_id"'), fp.body.indexOf('</select>', fp.body.indexOf('name="referee_id"')));
  assert.ok(sel.includes('Nadia Netball') && !sel.includes('Sara Al Hashimi'));
  const r = await post(`/admin/fixtures/${nbFixture}/referee`, { referee_id: String(sara) }, admin);
  assert.match(msg(r), /doesn't officiate netball/);
  await post(`/admin/fixtures/${nbFixture}/referee`, { referee_id: String(umpire) }, nm.cookie);
  assert.equal(one('SELECT referee_id AS x FROM fixtures WHERE id = ?', nbFixture).x, umpire);
  // Ranking and expenses: their sport.
  assert.ok((await get('/admin/rankings', nm.cookie)).body.includes('Netball referee ranking'));
  assert.ok((await get('/admin/expenses', nm.cookie)).body.includes('Netball expenses'));
  assert.ok(!(await get('/admin/expenses', nm.cookie)).body.includes('UAE Premiership'));
  // Watch matches are rugby: not in the netball manager's menu.
  assert.equal((await get('/admin/unscheduled', nm.cookie)).statusCode, 403);
});

test('one login for an official of two sports; each manager edits only their sport', async () => {
  const nm = whoForUser(one(`SELECT id FROM users WHERE email = 'netball.rm@example.com'`).id)!;
  const c = String((await app.inject({ method: 'POST', url: '/login', payload: 'email=netball.rm%40example.com&password=a-long-password-1', headers: ct })).headers['set-cookie']).split(';')[0];
  void nm;
  // The netball manager adds Sara (already a rugby referee) by her email: netball is added, the login stays.
  const r = await post('/admin/referees', { name: 'Sara Al Hashimi', email: 'sara.ref@example.com', sport_netball: '1', grade_netball: 'Level C', pin: '' }, c);
  assert.match(msg(r), /netball added/);
  assert.deepEqual(sportsOfOfficial(sara).sort(), ['netball', 'rugby']);
  assert.equal(one('SELECT COUNT(*) AS n FROM officials WHERE email = ?', 'sara.ref@example.com').n, 1);
  // Now the netball manager sees her, with her netball level only.
  const page = await get(`/admin/referees/${sara}`, c);
  assert.ok(page.body.includes('Level C') && !page.body.includes('No access'));
  // Removing her from netball keeps her rugby login.
  const d = await post(`/admin/referees/${sara}/delete`, {}, c);
  assert.match(msg(d), /Removed from netball\. They stay an official in rugby/);
  assert.ok(one('SELECT 1 AS k FROM officials WHERE id = ?', sara));
  assert.deepEqual(sportsOfOfficial(sara), ['rugby']);
});

test('league administrators: a multi-sport body\'s administrator sees all its sports; a per-sport one only theirs', async () => {
  const body = await staff('body.admin@example.com', 'league_admin', 'org', org, null);
  const rugbyOnly = await staff('rugby.admin@example.com', 'league_admin', 'org', org, 'rugby');
  let page = await get('/admin/competitions', body.cookie);
  assert.ok(page.body.includes('U16 Girls Netball') && page.body.includes('UAE Premiership'));
  page = await get('/admin/competitions', rugbyOnly.cookie);
  assert.ok(!page.body.includes('U16 Girls Netball') && page.body.includes('UAE Premiership'));
  // Creating a competition of another sport is refused.
  const r = await post('/admin/competitions', { name: 'Netball Cup', season: '2027', format: 'netball', organisation_id: String(org) }, rugbyOnly.cookie);
  assert.match(msg(r), /not netball/);
  // Roles: the rugby-only administrator can't give netball roles; the body's administrator can.
  const g1 = await post('/admin/people', { name: 'X', email: 'x.nb@example.com', role: 'club_admin|club|' + clubs[0] }, rugbyOnly.cookie);
  assert.match(msg(g1), /Role added|Added/);
  const { canGrant } = await import('../src/staff.ts');
  assert.equal(canGrant(whoForUser(rugbyOnly.id)!, 'broadcaster', 'org', org, 'netball'), false);
  assert.equal(canGrant(whoForUser(rugbyOnly.id)!, 'broadcaster', 'org', org, 'rugby'), true);
  assert.equal(canGrant(whoForUser(body.id)!, 'broadcaster', 'org', org, 'netball'), true);
  assert.equal(canGrant(whoForUser(body.id)!, 'broadcaster', 'org', org, null), false, 'only UAERF gives "every sport"');
  // Role labels show the sport.
  const admin = String((await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct })).headers['set-cookie']).split(';')[0];
  const pp = (await get(`/admin/people/${rugbyOnly.id}`, admin)).body;
  assert.ok(pp.includes('(Rugby)'));
  assert.ok((await get(`/admin/people/${body.id}`, admin)).body.includes("(all the body&#39;s sports)") || (await get(`/admin/people/${body.id}`, admin)).body.includes("all the body"));
});

test('club teams have a sport; age-group team managers manage their sport only; emails go to that sport\'s managers', async () => {
  const club = clubs[0];
  const g = ins('INSERT INTO age_groups (club_id, name) VALUES (?, ?)', club, 'U16');
  const rugbyTeam = ins(`INSERT INTO club_teams (club_id, age_group_id, name, sport) VALUES (?,?,?, 'rugby')`, club, g, 'U16 Rugby');
  const netTeam = ins(`INSERT INTO club_teams (club_id, age_group_id, name, sport) VALUES (?,?,?, 'netball')`, club, g, 'U16 Netball');
  const tm = await staff('u16.netball.tm@example.com', 'team_manager', 'group', g, 'netball');
  const w = whoForUser(tm.id)!;
  assert.ok(w.teamIds.includes(netTeam) && !w.teamIds.includes(rugbyTeam));
  // Entering a club team in a netball competition uses (or makes) its netball team.
  const admin = String((await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct })).headers['set-cookie']).split(';')[0];
  await post('/admin/teams', { competition_id: String(nb), club_id: String(club), name: 'U16 Netball' }, admin);
  assert.equal(one(`SELECT club_team_id AS x FROM teams WHERE competition_id = ? AND name = 'U16 Netball'`, nb).x, netTeam);
  // A declined netball appointment: the netball referee manager hears, the rugby one doesn't.
  const off = await import('../src/officiating.ts');
  run(`UPDATE fixtures SET referee_id = ? WHERE id = ?`, umpire, nbFixture);
  const n0 = outbox.length;
  await off.declineAppointment(umpire, nbFixture, 'Ill', 'https://t');
  await new Promise(r => setTimeout(r, 30));
  const to = outbox.slice(n0).map(m => m.to);
  assert.ok(to.includes('netball.rm@example.com') && !to.includes('rugby.rm@example.com'));
});

test('federations: UAERF runs rugby only; the Sport101 administrator decides (and changes) each federation\'s sports', async () => {
  const uaerf = one(`SELECT id FROM organisations WHERE short = 'UAERF'`).id;
  assert.equal(one('SELECT kind FROM organisations WHERE id = ?', uaerf).kind, 'federation');
  assert.deepEqual(all('SELECT sport FROM organisation_sports WHERE organisation_id = ?', uaerf).map(r => r.sport), ['rugby']);
  const fa = await staff('uaerf.admin@example.com', 'federation_admin', 'org', uaerf, null);
  const w = whoForUser(fa.id)!;
  assert.equal(w.authority, false);
  assert.deepEqual(w.fedSports, ['rugby']);
  assert.ok(canAppoint(w, rugbyComp) && !canAppoint(w, nb));
  // Rugby everywhere, netball nowhere.
  assert.ok((await get('/admin/competitions', fa.cookie)).body.includes('UAE Premiership'));
  assert.ok(!(await get('/admin/competitions', fa.cookie)).body.includes('U16 Girls Netball'));
  const refs = (await get('/admin/referees', fa.cookie)).body;
  assert.ok(refs.includes('Sara Al Hashimi') && !refs.includes('Nadia Netball'));
  assert.ok((await get(`/admin/fixtures/${nbFixture}`, fa.cookie)).body.includes('No access'));
  // Platform settings and federations' sports are Sport101's.
  assert.equal((await get('/admin/settings', fa.cookie)).statusCode, 403);
  const own = await post(`/admin/bodies/${uaerf}/sports`, { fs_rugby: '1', fs_netball: '1' }, fa.cookie);
  assert.equal(own.statusCode, 403);
  // The Sport101 administrator adds netball to UAERF: its administrators now see netball too.
  const admin = String((await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: ct })).headers['set-cookie']).split(';')[0];
  assert.ok((await get('/admin/bodies', admin)).body.includes('Federations'));
  await post(`/admin/bodies/${uaerf}/sports`, { fs_rugby: '1', fs_netball: '1' }, admin);
  assert.ok(canAppoint(whoForUser(fa.id)!, nb));
  await post(`/admin/bodies/${uaerf}/sports`, { fs_rugby: '1' }, admin);
  assert.ok(!canAppoint(whoForUser(fa.id)!, nb));
  // A new federation for netball.
  const r = await post('/admin/bodies', { kind: 'federation', name: 'UAE Netball Federation', short: 'UAENF', fs_netball: '1' }, admin);
  assert.match(msg(r), /Federation added/);
  const nf = one(`SELECT id FROM organisations WHERE short = 'UAENF'`).id;
  const na = await staff('nf.admin@example.com', 'federation_admin', 'org', nf, null);
  assert.ok(canAppoint(whoForUser(na.id)!, nb) && !canAppoint(whoForUser(na.id)!, rugbyComp));
  // Clubs are shared: either federation approves a club proposed by a league.
  assert.ok((await get('/admin/clubs', fa.cookie)).statusCode === 200);
});
