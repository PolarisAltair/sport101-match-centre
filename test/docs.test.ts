// Documents: referees' World Rugby certificates, players' national IDs, the phone hand-off, expiry reminders and club colours.
process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { seed } = await import('../src/seed.ts');
const { app } = await import('../src/server.ts');
const { one, run, nowIso } = await import('../src/db.ts');
const { outbox } = await import('../src/mail.ts');
const D = await import('../src/docs.ts');
const { parseMRZ, checkDigit } = await import('../public/static/mrz.js');
const { readCertificate } = await import('../public/static/certread.js');
seed();
const ins = (sql: string, ...p: any[]) => Number(run(sql, ...p).lastInsertRowid);
const plusDays = (n: number) => new Date(Date.parse(D.todayLocal() + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64');

test('MRZ: an Emirates ID (TD1) and a passport (TD3) are read and checked; OCR slips are corrected', () => {
  const pad = (s: string, n: number) => (s + '<'.repeat(n)).slice(0, n);
  const doc = '208516402', l1 = pad(`IDARE${doc}${checkDigit(doc)}784200512345674`, 30);
  const b = pad(`050314${checkDigit('050314')}M261215${checkDigit('261215')}ARE`, 29), l2 = b + '0';
  const r = parseMRZ(['some header text', l1, l2, pad('SMITH<<JAMES<PETER', 30)].join('\n'))!;
  assert.equal(r.number, '784200512345674'); assert.equal(r.expiryDate, '2026-12-15'); assert.equal(r.birthDate, '2005-03-14');
  assert.equal(r.surname, 'SMITH'); assert.equal(r.given, 'JAMES PETER'); assert.equal(r.valid, true);
  const slip = parseMRZ([l1.replace('784', '7B4'), l2.replace('M261215', 'M26I2I5'), pad('SMITH<<JAMES<PETER', 30).replace('<<<<<', 'KK<KK')].join('\n'))!;
  assert.equal(slip.number, '784200512345674'); assert.equal(slip.expiryDate, '2026-12-15'); assert.equal(slip.given, 'JAMES PETER');
  const p1 = pad('P<GBRSMITH<<JOHN', 44), p2 = pad(`533401372${checkDigit('533401372')}GBR750412${checkDigit('750412')}M310228${checkDigit('310228')}`, 44);
  const pp = parseMRZ(`${p1}\n${p2}`)!; assert.equal(pp.type, 'passport'); assert.equal(pp.country, 'GBR'); assert.equal(pp.valid, true);
});

test("certificates: World Rugby's wording is read, including \"valid for two years\"", () => {
  const r = readCertificate('This is to certify that\nEmil Rademeyer\nhas successfully completed the online programme:\nRugby Ready (Online)\non this day\n2026-09-19\nThis awareness certificate is valid for two years after which time…\nWorld Rugby', 'Emil Rademeyer');
  assert.equal(r.name, 'Emil Rademeyer'); assert.equal(r.qualification, 'Rugby Ready (Online)');
  assert.equal(r.issuedOn, '2026-09-19'); assert.equal(r.expiresOn, '2028-09-19'); assert.equal(r.nameMatches, true);
  const q = readCertificate('Certificate\nThis is to certify that Daniel Okafor\nhas completed World Rugby Level 2 Refereeing 15s\nDate of issue: 12 March 2024\nValid until: 12/03/2027', 'Daniel Okafor');
  assert.equal(q.expiresOn, '2027-03-12'); assert.match(q.qualification, /Level 2 Refereeing/);
});

test('certificates: saved, checked against the profile, banner within a month, emails at 30/7/1/0 days', async () => {
  const o = one('SELECT id, name, email FROM officials ORDER BY id LIMIT 1');
  const read = (q: string, e: string) => JSON.stringify({ name: o.name, qualification: q, expiresOn: e });
  assert.match(D.addCert(o.id, { qualification: 'Level 1 Refereeing', holder_name: o.name, expires_on: plusDays(30), file: pdf, read: read('Level 1 Refereeing', plusDays(30)) }), /^Certificate saved\.$/);
  assert.match(D.addCert(o.id, { qualification: 'Rugby Ready', holder_name: 'Someone Else', expires_on: plusDays(200), file: pdf, read: '{}' }), /will check/);
  assert.throws(() => D.addCert(o.id, { qualification: 'X', file: pdf }), /expiry date/);
  const due = D.certsDue(o.id); assert.equal(due.length, 1); assert.equal(due[0].daysLeft, 30);
  // The referee app gets the banner data with the profile.
  const s = await app.inject({ method: 'POST', url: '/api/login', payload: { email: o.email, pin: '123456' } });
  const prof = await app.inject({ method: 'GET', url: '/api/profile', headers: { authorization: `Bearer ${s.json().token}` } });
  assert.equal(prof.json().certs.length, 1);
  outbox.length = 0;
  assert.equal(await D.runExpiryNotices('https://x'), 1); assert.equal(await D.runExpiryNotices('https://x'), 0);   // once per stage
  assert.match(outbox.at(-1)!.subject, /expires in 30 days/);
  // A week later it's the 7-day email; renewing stops them.
  run('UPDATE ref_certificates SET expires_on = ? WHERE qualification = ?', plusDays(7), 'Level 1 Refereeing');
  assert.equal(await D.runExpiryNotices('https://x'), 1); assert.match(outbox.at(-1)!.subject, /in 7 days/);
  run('UPDATE ref_certificates SET expires_on = ? WHERE qualification = ?', plusDays(0), 'Level 1 Refereeing');
  assert.equal(await D.runExpiryNotices('https://x'), 1); assert.match(outbox.at(-1)!.subject, /today/);
  D.addCert(o.id, { qualification: 'Level 1 Refereeing', holder_name: o.name, expires_on: plusDays(1100), file: pdf, read: '{}' });
  assert.equal(D.certsDue(o.id).length, 0);
});

test('national IDs: club country, expiry table, emails to player and parents, staff and member access', async () => {
  const club = one('SELECT id FROM clubs ORDER BY id LIMIT 1').id;
  const p = ins(`INSERT INTO players (club_id, first_name, last_name, email, parent_email, created_at) VALUES (?,?,?,?,?,?)`, club, 'James Peter', 'Smith', 'js@test.example', 'mum@test.example', nowIso());
  assert.throws(() => D.saveId(p, { doc_type: 'id', country: 'QAT', number: '28412345678', expires_on: plusDays(300) }, 'x'), /club plays in United Arab Emirates/);
  assert.equal(D.saveId(p, { doc_type: 'passport', country: 'GBR', number: '533401372', expires_on: plusDays(300), given: 'JAMES PETER', surname: 'SMITH' }, 'x'), 'ID saved.');
  D.saveId(p, { doc_type: 'id', country: 'ARE', number: '784-2005-1234567-4', given: 'JAMES PETER', surname: 'SMITH', expires_on: plusDays(1),
    read: JSON.stringify({ valid: true, number: '784200512345674', expiresOn: plusDays(1) }) }, 'x');
  const cur = D.currentId(p)!; assert.equal(cur.number, '784200512345674'); assert.equal(cur.read_ok, 1); assert.equal(cur.name_ok, 1);
  assert.equal(D.idAlerts([{ id: p, first_name: 'James Peter', last_name: 'Smith', club_id: club }]).length, 1);
  outbox.length = 0; await D.runExpiryNotices('https://x');
  assert.deepEqual(outbox.map(m => m.to).sort(), ['js@test.example', 'mum@test.example']); assert.match(outbox[0].subject, /ID expires tomorrow/);
  // A league that requires IDs makes missing ones show.
  const q = ins(`INSERT INTO players (club_id, first_name, last_name, created_at) VALUES (?,?,?,?)`, club, 'No', 'Id', nowIso());
  assert.equal(D.idAlerts([{ id: q, first_name: 'No', last_name: 'Id', club_id: club }]).length, 0);
  const org = ins(`INSERT INTO organisations (name, short, created_at, id_required) VALUES ('IDs league', 'IDL', ?, 1)`, nowIso());
  run('UPDATE competitions SET organisation_id = ? WHERE id IN (SELECT competition_id FROM teams WHERE club_id = ?)', org, club);
  assert.equal(D.idAlerts([{ id: q, first_name: 'No', last_name: 'Id', club_id: club }]).length, 1);
  // Pages: a stranger can't open the ID page; the phone hand-off returns the result once to the computer.
  assert.equal((await app.inject({ method: 'GET', url: `/team/id/${p}` })).statusCode, 302);
  const { token, key } = D.newScan('id', `player:${p}`, 'James');
  assert.equal((await app.inject({ method: 'GET', url: `/scan/${token}/result?key=${key}` })).json().state, 'waiting');
  assert.equal((await app.inject({ method: 'POST', url: `/scan/${token}`, payload: { read: { number: '1' } } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/scan/${token}/result?key=wrong` })).json().state, 'expired');
  assert.equal((await app.inject({ method: 'GET', url: `/scan/${token}/result?key=${key}` })).json().result.read.number, '1');
  assert.equal((await app.inject({ method: 'GET', url: `/scan/${token}/result?key=${key}` })).json().state, 'expired');
});

test('club colours: presets and own colours give readable Team page colours', () => {
  const club = one('SELECT id FROM clubs ORDER BY id LIMIT 1').id;
  D.saveClubColours(club, { palette: 'Navy' }); assert.match(D.clubStyle(club), /--g:#1b2a4a/);
  D.saveClubColours(club, { palette: 'custom', colour: '#ffd700', colour2: '#000000' });
  const g = /--g:(#[0-9a-f]{6})/.exec(D.clubStyle(club))![1]; assert.notEqual(g, '#ffd700');   // yellow darkened for white text
  D.saveClubColours(club, { palette: 'default' }); assert.equal(D.clubStyle(club), '');
});
