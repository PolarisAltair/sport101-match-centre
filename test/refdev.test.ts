process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run } = await import('../src/db.ts');
const { reviewStats, seasonOf } = await import('../src/refdev.ts');
const { outbox } = await import('../src/mail.ts');
seed();

const form = { 'content-type': 'application/x-www-form-urlencoded' };
const enc = (b: Record<string, string>) => new URLSearchParams(b).toString();
const oid = (email: string) => one('SELECT id FROM officials WHERE email = ?', email).id as number;
async function webLogin(email: string) {
  const r = await app.inject({ method: 'POST', url: '/reports/login', headers: form, payload: enc({ email, pin: '123456' }) });
  return String(r.headers['set-cookie']).split(';')[0];
}
const sara = oid('sara.ref@example.com'), mark = oid('mark.ref@example.com');
const fid = one(`SELECT id FROM fixtures WHERE status = 'scheduled' ORDER BY kickoff LIMIT 1`).id as number;
run('UPDATE fixtures SET referee_id = ?, coach_id = ?, ar1_id = NULL, ar2_id = NULL WHERE id = ?', sara, mark, fid);
run('UPDATE officials SET is_coach = 1 WHERE id = ?', mark);
const adminCookie = async () => String((await app.inject({ method: 'POST', url: '/admin/login', payload: 'key=test-admin', headers: form })).headers['set-cookie']).split(';')[0];

test('the spreadsheet accuracy formulas', () => {
  const e = (ref_event: string, team = 'home') => ({ ref_event, team });
  const s = reviewStats([e('PK'), e('PK', 'away'), e('FK'), e('E'), e('ND'), e('HID', 'away'), e('Scrum')]);
  assert.equal(s.counts.PK.total, 2); assert.equal(s.counts.PK.away, 1);
  assert.equal(s.penaltyAccuracy, 60);        // 3 / (3 + 2)
  assert.equal(s.decisionAccuracy, 50);       // 3 / (3 + 1 + 2)
  assert.equal(reviewStats([]).penaltyAccuracy, null);
  assert.equal(seasonOf(new Date('2026-11-23T10:00:00Z')), '2026/27');
  assert.equal(seasonOf(new Date('2027-03-01T10:00:00Z')), '2026/27');
  assert.equal(seasonOf(new Date('2027-09-02T10:00:00Z')), '2027/28');
});

test('game plan: the referee writes it, the coach reads it, the app shows when one is required', async () => {
  const cid = one('SELECT competition_id AS c FROM fixtures WHERE id = ?', fid).c;
  run("UPDATE competitions SET game_plan = 'required' WHERE id = ?", cid);
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  let list = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json();
  assert.deepEqual(list.find((f: any) => f.id === fid).gamePlan, { required: true, done: false });

  const ref = await webLogin('sara.ref@example.com');
  assert.match((await app.inject({ url: '/reports/matches', headers: { cookie: ref } })).body, /Write the game plan \(required\)/);
  const r = await app.inject({ method: 'POST', url: `/reports/game-plan/${fid}`, headers: { ...form, cookie: ref },
    payload: enc({ home_tackle: 'Home jackal early, clear the ball fast', away_scrum: 'Away loosehead bores in', what: 'Offside line at the ruck', how: 'AR help on the far side', final: 'Stay calm' }) });
  assert.match(String(r.headers.location), /Game%20plan%20saved/);
  list = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(list.find((f: any) => f.id === fid).gamePlan.done, true);

  const coach = await webLogin('mark.ref@example.com');
  const seen = (await app.inject({ url: `/reports/game-plan/${fid}`, headers: { cookie: coach } })).body;
  assert.match(seen, /Away loosehead bores in/);
  assert.doesNotMatch(seen, /<textarea/);   // read-only for the coach
  const no = await app.inject({ method: 'POST', url: `/reports/game-plan/${fid}`, headers: { ...form, cookie: coach }, payload: enc({ what: 'x' }) });
  assert.match(String(no.headers.location), /only%20the%20match%20referee/);
  // Someone not on the match sees nothing.
  const other = await webLogin('faisal.ref@example.com');
  assert.equal((await app.inject({ url: `/reports/game-plan/${fid}`, headers: { cookie: other } })).statusCode, 404);
  run("UPDATE competitions SET game_plan = 'optional' WHERE id = ?", cid);
});

test('coach review: lines, accuracy, share, the referee reflects', async () => {
  const coach = await webLogin('mark.ref@example.com'), ref = await webLogin('sara.ref@example.com');
  const add = (b: Record<string, string>) => app.inject({ method: 'POST', url: `/reports/review/${fid}/event`, headers: { ...form, cookie: coach }, payload: enc(b) });
  await add({ half: '1', time: '3:10', team: 'home', ref_event: 'PK', comment: 'Not rolling away', pr_event: 'PK' });
  await add({ half: '1', time: '12:40', team: 'away', ref_event: 'E', comment: 'Penalised the wrong side', clip_link: 'https://youtu.be/abc?t=760', pr_event: 'FK' });
  await add({ half: '2', time: '55:00', team: 'away', ref_event: 'FK' });
  const bad = await add({ half: '1', time: 'soon', ref_event: 'PK' });
  assert.match(String(bad.headers.location), /minutes%3Aseconds/);
  await app.inject({ method: 'POST', url: `/reports/review/${fid}/header`, headers: { ...form, cookie: coach }, payload: enc({ video_link: 'https://youtu.be/abc', tmo: 'Ali', summary: 'Good positioning, work on ruck timing.' }) });

  // Before sharing, the referee can't see it.
  assert.equal((await app.inject({ url: `/reports/review/${fid}`, headers: { cookie: ref } })).statusCode, 404);
  const page = (await app.inject({ url: `/reports/review/${fid}`, headers: { cookie: coach } })).body;
  assert.match(page, /66\.7%/);   // penalty accuracy: 2 / (2 + 1)
  assert.match(page, /Share with the referee/);
  // The referee can't write lines.
  const sneaky = await app.inject({ method: 'POST', url: `/reports/review/${fid}/event`, headers: { ...form, cookie: ref }, payload: enc({ half: '1', ref_event: 'PK' }) });
  assert.match(String(sneaky.headers.location), /only%20the%20referee%20coach/);

  outbox.length = 0;
  await app.inject({ method: 'POST', url: `/reports/review/${fid}/share`, headers: { ...form, cookie: coach }, payload: '' });
  assert.ok(outbox.some(m => /match review/.test(m.subject)));
  const mine = (await app.inject({ url: `/reports/review/${fid}`, headers: { cookie: ref } })).body;
  assert.match(mine, /work on ruck timing/);
  const eid = one("SELECT id FROM review_events WHERE fixture_id = ? AND ref_event = 'E'", fid).id;
  await app.inject({ method: 'POST', url: `/reports/review/${fid}/reflect/${eid}`, headers: { ...form, cookie: ref }, payload: enc({ reflection: 'Bad', reflection_note: 'Lost sight of the 9' }) });
  assert.equal(one('SELECT reflection FROM review_events WHERE id = ?', eid).reflection, 'Bad');
  // The coach edits and removes lines.
  await app.inject({ method: 'POST', url: `/reports/review/${fid}/event/${eid}`, headers: { ...form, cookie: coach }, payload: enc({ delete: '1' }) });
  assert.equal(one('SELECT COUNT(*) AS n FROM review_events WHERE fixture_id = ?', fid).n, 2);
  // Referee managers see both on the match page.
  const admin = (await app.inject({ url: `/admin/fixtures/${fid}`, headers: { cookie: await adminCookie() } })).body;
  assert.match(admin, /Referee development/);
});

test('season plan: written, updated, self-scored; coaches and managers can read it', async () => {
  const ref = await webLogin('sara.ref@example.com');
  assert.match((await app.inject({ url: '/reports/plan', headers: { cookie: ref } })).body, /My season plan/);
  let r = await app.inject({ method: 'POST', url: '/reports/plan', headers: { ...form, cookie: ref },
    payload: enc({ ranking: 'Panel 2', strengths: 'Communication', start_goals: 'Referee WAP by December', yoyo_target: '18.2' }) });
  assert.match(String(r.headers.location), /saved/);
  r = await app.inject({ method: 'POST', url: '/reports/plan', headers: { ...form, cookie: ref },
    payload: enc({ ranking: 'Panel 2', strengths: 'Communication', start_goals: 'Referee WAP by December', start_score: '8', yoyo_target: '18.2', yoyo_end: '18.4', overall_score: '7', overall_note: 'Big step up' }) });
  const plan = JSON.parse(one('SELECT data FROM dev_plans WHERE official_id = ?', sara).data);
  assert.equal(plan.stages.start.score, 8); assert.equal(plan.overall.score, 7); assert.equal(plan.fitness.yoyo.end, '18.4');
  const bad = await app.inject({ method: 'POST', url: '/reports/plan', headers: { ...form, cookie: ref }, payload: enc({ overall_score: '11' }) });
  assert.match(String(bad.headers.location), /1%20to%2010/);
  const admin = (await app.inject({ url: `/admin/referees/${sara}`, headers: { cookie: await adminCookie() } })).body;
  assert.match(admin, /self-score 7\/10/);
  // The phone app opens the pages at the right place.
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  const h = await app.inject({ method: 'POST', url: '/reports/handoff', headers: form, payload: enc({ token, next: '/reports/plan' }) });
  assert.equal(h.headers.location, '/reports/plan');
  const evil = await app.inject({ method: 'POST', url: '/reports/handoff', headers: form, payload: enc({ token, next: 'https://evil.example/' }) });
  assert.equal(evil.headers.location, '/reports');
});

test('competition setting: game plan required or optional', async () => {
  const cid = one('SELECT competition_id AS c FROM fixtures WHERE id = ?', fid).c;
  const r = await app.inject({ method: 'POST', url: `/admin/competitions/${cid}`, headers: { ...form, cookie: await adminCookie() }, payload: enc({ game_plan: 'required' }) });
  assert.ok(r.statusCode < 400);
  assert.equal(one('SELECT game_plan FROM competitions WHERE id = ?', cid).game_plan, 'required');
});

test('each sport and league sets its own season', async () => {
  const { seasonLabel, currentSeason, orgSeasonStart, seasonSpan } = await import('../src/season.ts');
  const admin = await adminCookie();
  assert.equal(currentSeason(9, new Date('2027-02-01T10:00:00Z')), '2026/27');
  assert.equal(currentSeason(1, new Date('2027-02-01T10:00:00Z')), '2027');
  assert.equal(seasonSpan(9), '1 September – 31 August'); assert.equal(seasonSpan(1), '1 January – 31 December');
  // The site's season (the sport): January–December.
  await app.inject({ method: 'POST', url: '/admin/settings/season', headers: { ...form, cookie: admin }, payload: 'month=1' });
  assert.equal(seasonOf(new Date('2027-02-01T10:00:00Z')), '2027');
  const ref = await webLogin('sara.ref@example.com');
  const page = (await app.inject({ url: '/reports/plan', headers: { cookie: ref } })).body;
  assert.match(page, /My season plan <small>\d{4}<\/small>/); assert.match(page, /end of June/);
  // A body keeps its own September season.
  const org = one('SELECT id FROM organisations ORDER BY id LIMIT 1')?.id ?? Number(run(`INSERT INTO organisations (name, short, created_at) VALUES ('Test body', 'TB', '2026-01-01')`).lastInsertRowid);
  await app.inject({ method: 'POST', url: `/admin/bodies/${org}/season`, headers: { ...form, cookie: admin }, payload: 'month=9' });
  assert.equal(orgSeasonStart(org), 9);
  assert.equal(seasonLabel(2026, orgSeasonStart(org)), '2026/27');
  await app.inject({ method: 'POST', url: '/admin/settings/season', headers: { ...form, cookie: admin }, payload: 'month=9' });
});

test('extra time only in knockout matches: the apps are told which', async () => {
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  run("UPDATE fixtures SET stage = NULL WHERE id = ?", fid);
  let f = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json().find((x: any) => x.id === fid);
  assert.equal(f.knockout, false);
  run("UPDATE fixtures SET stage = 'knockout' WHERE id = ?", fid);
  f = (await app.inject({ url: '/api/fixtures', headers: { authorization: `Bearer ${token}` } })).json().find((x: any) => x.id === fid);
  assert.equal(f.knockout, true);
  run("UPDATE fixtures SET stage = NULL WHERE id = ?", fid);
});
