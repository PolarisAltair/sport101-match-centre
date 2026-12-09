// The recorder (referee or scoring official) may delete any event or change its match time until the report is
// submitted; then nothing changes. Times are kept to the millisecond; public pages show the minute.
process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run } = await import('../src/db.ts');
const { getFixture, timeline, summary } = await import('../src/derive.ts');
seed();

test('delete any event and change times before submitting; locked after', async () => {
  const sara = one(`SELECT id FROM officials WHERE email = 'sara.ref@example.com'`).id;
  const f = one(`SELECT id FROM fixtures WHERE status = 'scheduled' ORDER BY id LIMIT 1`).id;
  run(`UPDATE fixtures SET referee_id = ?, kickoff = ? WHERE id = ?`, sara, new Date().toISOString(), f);
  const token = (await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'sara.ref@example.com', pin: '123456' } })).json().token;
  const auth = { authorization: `Bearer ${token}` };
  let seq = 0;
  const ev = (type: string, clockMs: number, extra: any = {}) => ({ id: randomUUID(), fixtureId: f, seq: seq++, type, team: null, player: null, data: {}, period: 1, clockMs, at: new Date().toISOString(), deviceId: 'phone-1', ...extra });
  const send = (events: any[]) => app.inject({ method: 'POST', url: `/api/fixtures/${f}/events`, headers: auth, payload: { events } });
  const start = ev('period_start', 0), tryA = ev('score', 61_500, { team: 'home', player: 11, data: { kind: 'try' } }), tryB = ev('score', 300_000, { team: 'away', player: 9, data: { kind: 'try' } });
  const card = ev('card', 420_250, { team: 'away', player: 4, data: { colour: 'yellow', reason: 'Offside' } });
  let r = await send([start, tryA, tryB, card]);
  assert.equal(r.json().accepted.length, 4);
  assert.deepEqual(r.json().score, [5, 5]);
  // Seconds are kept: 1:01.5 into the half.
  assert.equal(timeline(getFixture(f)!).find(e => e.id === tryA.id)!.clockMs, 61_500);
  // Move the home try to 8:30, after the away try; delete the away try (not the last event).
  r = await send([ev('retime', 500_000, { data: { target: tryA.id, clockMs: 510_000 } }), ev('void', 500_000, { data: { target: tryB.id } })]);
  assert.equal(r.json().accepted.length, 2);
  assert.deepEqual(r.json().score, [5, 0]);
  const tl = timeline(getFixture(f)!);
  assert.equal(tl.find(e => e.id === tryA.id)!.clockMs, 510_000);
  assert.deepEqual(tl.filter(e => e.type !== 'period_start').map(e => e.id), [card.id, tryA.id], 'reordered by the new time');
  assert.ok(!tl.some(e => e.type === 'retime' || e.id === tryB.id));
  assert.equal(JSON.parse(one(`SELECT data FROM match_events WHERE type = 'retime' AND fixture_id = ?`, f).data).from, 61_500, 'the old time stays in the log');
  // The clock's own events can't be moved.
  r = await send([ev('retime', 500_000, { data: { target: start.id, clockMs: 5000 } })]);
  assert.equal(r.json().rejected[0].reason, 'cannot_retime');
  // Another device (not the recorder) can't change anything.
  r = await send([ev('void', 500_000, { deviceId: 'phone-2', data: { target: card.id } })]);
  assert.equal(r.json().rejected[0].reason, 'other_device');
  // Submit: nothing changes after that.
  await send([ev('period_end', 2_400_000), ev('match_end', 2_400_000)]);
  const stored = one('SELECT COUNT(*) AS n FROM match_events WHERE fixture_id = ?', f).n;
  const sub = await app.inject({ method: 'POST', url: `/api/fixtures/${f}/submit`, headers: auth, payload: { expectedEvents: stored } });
  assert.equal(sub.statusCode, 200);
  r = await send([ev('void', 2_400_000, { data: { target: card.id } }), ev('retime', 2_400_000, { data: { target: tryA.id, clockMs: 1000 } })]);
  assert.deepEqual(r.json().rejected.map((x: any) => x.reason), ['match_submitted', 'match_submitted']);
  assert.deepEqual([summary(getFixture(f)!).home, summary(getFixture(f)!).away], [5, 0]);
  // The public match page shows the minute (9'), not seconds.
  const page = await app.inject({ url: `/matches/${f}` });
  assert.ok(page.body.includes("9'") || page.body.includes('9&#39;') || page.body.includes('9&#x27;'), 'minute shown');
  assert.ok(!page.body.includes('8:30'));
});
