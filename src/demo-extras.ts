// The newer features in the demo week (src/demo-week.ts calls this): a league body with its staff (league admin,
// competition manager, club admin, stats analyst, broadcast crew), national IDs and club colours, referees'
// certificates, game plans, a coach's review and a season plan, ARs and a referee coach on the matches, and a
// played 1st XV match with a front-row card, injury and blood replacements and a missed drop goal (player stats).
// Everything is invented. Expiry emails for demo documents are marked as already sent, so none go to example.com.
import { randomUUID } from 'node:crypto';
import { all, one, run, nowIso } from './db.ts';
import { hashPin } from './auth.ts';
import { saveGamePlan, saveDevPlan } from './refdev.ts';
import { PALETTES } from './docs.ts';
import type { Made } from './demo-event.ts';

export const DEMO_STAFF_MORE = [
  { email: 'demo.leagueadmin@example.com', name: 'Demo League Admin', password: 'League-123456', role: 'league_admin', kind: 'org' },
  { email: 'demo.compmanager@example.com', name: 'Demo Competition Manager', password: 'Comp-123456', role: 'competition_manager', kind: 'org' },
  { email: 'demo.clubadmin@example.com', name: 'Demo Club Admin', password: 'Club-123456', role: 'club_admin', kind: 'club' },
  { email: 'demo.analyst@example.com', name: 'Demo Stats Analyst', password: 'Analyst-123456', role: 'stats_analyst', kind: 'club' },
  { email: 'demo.broadcast@example.com', name: 'Demo Broadcast Crew', password: 'Cast-123456', role: 'broadcaster', kind: 'org' },
] as const;
export const DEMO_BODY = 'Demo Rugby Union';

const dayPlus = (n: number) => new Date(Date.now() + 4 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
const ins = (sql: string, ...p: any[]) => Number(run(sql, ...p).lastInsertRowid);
const STAGES = [0, 1, 7, 30];
const quiet = (kind: string, id: number) => { for (const s of STAGES) run('INSERT OR IGNORE INTO expiry_notices (kind, item_id, stage, sent_at) VALUES (?,?,?,?)', kind, id, s, nowIso()); };

/** A one-page PDF with a few lines of text (Helvetica), clearly marked as a demo. */
export function demoPdf(lines: string[]) {
  const esc = (s: string) => s.replace(/[\\()]/g, m => '\\' + m);
  const text = ['BT', '/F1 13 Tf', '72 760 Td', '18 TL', ...lines.flatMap((l, i) => [i === 0 ? `/F1 22 Tf (${esc(l)}) Tj` : i === 1 ? `/F1 13 Tf T* T* (${esc(l)}) Tj` : `T* (${esc(l)}) Tj`]), 'ET'].join('\n');
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`];
  let out = '%PDF-1.4\n'; const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out);
}

/** A made-up Emirates ID number in the real shape (784-YYYY-NNNNNNN-C, Luhn check digit). */
function emiratesId(year: number, n: number) {
  const base = `784${year}${String(1000000 + n * 7919).slice(-7)}`;
  let sum = 0; [...base].reverse().forEach((d, i) => { let v = Number(d) * (i % 2 === 0 ? 2 : 1); if (v > 9) v -= 9; sum += v; });
  return base + ((10 - (sum % 10)) % 10);
}

export function addDemoExtras(m: Made, save: () => void, o: { clubs: { id: number }[]; c15: number; c7: number; firstPlayed?: number; next15: number[]; entry15: number }) {
  m.users ??= []; m.orgs ??= [];
  // 1. A league body for the club league (and the tournament): players' IDs required, September season.
  const org = ins(`INSERT INTO organisations (name, short, kind, created_at, season_start, id_required) VALUES (?, 'DRU', 'league', ?, 9, 1)`, DEMO_BODY, nowIso());
  m.orgs.push(org); save();
  run(`UPDATE competitions SET organisation_id = ? WHERE id IN (${m.competitions.map(Number).join(',')})`, org);
  run(`UPDATE competitions SET game_plan = 'required' WHERE id = ?`, o.c15);
  const marina = o.clubs[0].id;
  // 2. More staff, one of each role.
  for (const s of DEMO_STAFF_MORE) {
    const uid = ins('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', s.email, s.name, hashPin(s.password), nowIso());
    // Rugby staff of a rugby body; the league administrator and club administrator cover all their sports.
    run('INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at, created_by, sport) VALUES (?,?,?,?,?,?,?)', uid, s.role, s.kind === 'org' ? org : marina, s.kind, nowIso(), 'demo',
      ['league_admin', 'club_admin'].includes(s.role) ? null : 'rugby');
    m.users.push(uid);
  }
  save();
  // 3. Club colours (the Team page) and ID country.
  const pal = ['Royal blue', 'Navy', 'Red', 'Black and gold', 'Green', null];
  o.clubs.forEach((c, i) => {
    const p = PALETTES.find(x => x[0] === pal[i]);
    run('UPDATE clubs SET colour = ?, colour2 = ?, country = ? WHERE id = ?', p?.[1] ?? '#f2b705', p?.[2] ?? '#111111', 'ARE', c.id);
  });
  // 4. Referees: profiles filled in; demo.ref01 referees the featured 1st XV match and next week's; ref03 is its coach; ref04/05 are ARs.
  const ref = (n: number) => one<{ id: number; name: string }>('SELECT id, name FROM officials WHERE email = ?', `demo.ref${String(n).padStart(2, '0')}@example.com`)!;
  const emirates = ['Dubai', 'Abu Dhabi', 'Sharjah', 'Dubai', 'Ajman'];
  m.officials.map(Number).forEach((id, i) => run(`UPDATE officials SET home_emirate = ?, home_address = ?, phone = ?, profile_updated_at = ? WHERE id = ? AND home_address IS NULL`,
    emirates[i % emirates.length], `Villa ${10 + i}, Demo Street`, `+97150000${String(1000 + i).slice(-4)}`, nowIso(), id));
  const [r1, r2, r3, r4, r5] = [1, 2, 3, 4, 5].map(ref);
  run(`UPDATE officials SET is_coach = 1, coach_grade = 'Level 2 coach' WHERE id = ?`, r3.id);
  const f = o.firstPlayed ? one<any>('SELECT * FROM fixtures WHERE id = ?', o.firstPlayed) : null;
  if (f) {
    run('UPDATE fixtures SET referee_id = ?, coach_id = ?, ar1_id = ?, ar2_id = ? WHERE id = ?', r1.id, r3.id, r4.id, r5.id, f.id);
    run('UPDATE match_events SET official_id = ? WHERE fixture_id = ?', r1.id, f.id);
  }
  const nextMarina = o.next15.map(id => one<any>('SELECT * FROM fixtures WHERE id = ?', id)).find(x => x.home_team_id === o.entry15 || x.away_team_id === o.entry15);
  if (nextMarina) run('UPDATE fixtures SET referee_id = ?, coach_id = ?, ar1_id = ?, ar2_id = ? WHERE id = ?', r1.id, r3.id, r4.id, r5.id, nextMarina.id);
  // Game plan for the played match (next week's is left to do: the referee app shows the reminder).
  if (f) {
    saveGamePlan(r1.id, f.id, {
      home_tackle: 'Big carriers; jackal threat at 7. Watch tackler release and entry through the gate.', away_tackle: 'Low tacklers, fast arrival. Hands in the ruck after the tackle.',
      home_scrum: 'Strong tighthead; early engagement. Use the cadence and be patient.', away_scrum: 'Will try to wheel on their own ball. Square and stable.',
      home_lineout: 'Maul after every 5 m line-out: watch the jumper and the sack.', away_lineout: 'Quick throws; check the line of touch.',
      home_other: 'Kick chase offside at the receiver.', away_other: 'Captain talks a lot; one channel only.',
      what: 'Breakdown speed, offside line at kicks, clear calls at the maul.', how: 'Talk early, position on the defensive side, AR support on kicks.', final: 'Stay calm, sell the decisions, manage the captains.' });
    // The coach's review (shared) with the referee's reflections.
    run(`INSERT INTO coach_reviews (fixture_id, coach_id, referee_id, video_link, tmo, cmo, summary, shared_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      f.id, r3.id, r1.id, 'https://example.com/demo-video', 'None', 'Dr Demo', 'Good control of a physical game. Breakdown accuracy improved in the second half; work on positioning at line-out mauls.', nowIso(), nowIso(), nowIso());
    const lines: [number, string, string, string, string, string | null, string | null][] = [
      [1, '04:12', 'home', 'PK', 'Correct: not releasing the tackled player.', 'PK', 'Good'],
      [1, '11:40', 'away', 'FK', 'Early engagement at the scrum. Correct.', 'FK', 'Good'],
      [1, '18:05', 'home', 'ND', 'Hands in the ruck missed: clear on video.', 'ND', 'Okay'],
      [1, '26:30', 'away', 'E', 'Knock-on given; ball went backwards.', 'E', 'Bad'],
      [1, '33:15', 'home', 'YC', 'Repeated infringements: right call, clear communication.', 'YC', null],
      [2, '07:50', 'away', 'PK', 'Offside at the kick: good AR support.', 'PK', null],
      [2, '22:00', 'home', 'RC', 'Dangerous tackle, head contact, high degree of danger: red correct.', 'RC', null],
      [2, '31:20', 'away', 'HID', 'Try awarded after a forward pass: high-impact error.', 'HID', null],
      [2, '36:45', 'home', 'Scrum', 'Patient with the reset; good management.', 'Scrum', null]];
    for (const [half, time, team, ev, comment, pr, refl] of lines)
      run(`INSERT INTO review_events (fixture_id, coach_id, half, time, team, ref_event, comment, pr_event, reflection, reflection_note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        f.id, r3.id, half, time, team, ev, comment, pr, refl, refl === 'Bad' ? 'Agree: I was screened. Move wider at the breakdown.' : null, nowIso(), nowIso());
  }
  saveDevPlan(r1.id, {
    ranking: 'Panel B; aiming for Panel A by the end of the season.', strengths: 'Communication, fitness, scrum management.', weaknesses: 'Breakdown positioning; offside at kicks.',
    opportunities: 'WAP appointments in the spring; sevens series.', threats: 'Injury; work travel in March.',
    start_goals: 'Pass the fitness tests; three Premiership matches.', start_actions: 'Two video reviews a month with the coach.', start_score: 7,
    mid_goals: 'Breakdown accuracy above 85%.', mid_actions: 'Clips of every penalty at the breakdown.', end_goals: 'Appointed to a final.',
    yoyo_target: '18.2', yoyo_start: '17.4', bronco_target: '4:50', bronco_start: '5:05' });
  // 5. World Rugby certificates (demo PDFs): one expiring in 12 days (the banner), one to check (name differs).
  const cert = (oid: number, name: string, holder: string, qual: string, issued: string, expires: string | null, readOk: boolean, checked = false) => {
    const pdf = demoPdf(['DEMO CERTIFICATE', 'Fictitious, for the Sport101 demo only', '', 'This is to certify that', holder, 'has successfully completed', qual, `on ${issued}`, expires ? `Valid until ${expires}` : 'No expiry date']);
    const id = ins(`INSERT INTO ref_certificates (official_id, qualification, holder_name, issued_on, expires_on, file, file_type, file_name, read_json, read_ok, name_ok, checked_by, checked_at, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, oid, qual, holder, issued, expires, pdf, 'application/pdf', `${qual.replace(/[^\w]+/g, '_')}.pdf`,
      JSON.stringify({ name: holder, qualification: qual, expiresOn: expires }), readOk ? 1 : 0, holder === name ? 1 : 0, checked ? 'Demo Referee Manager' : null, checked ? nowIso() : null, nowIso());
    quiet('cert', id);
  };
  cert(r1.id, r1.name, r1.name, 'Level 2 Refereeing 15s', dayPlus(-1083), dayPlus(12), true);
  cert(r1.id, r1.name, r1.name, 'Rugby Ready (Online)', dayPlus(-60), dayPlus(670), true);
  cert(r1.id, r1.name, r1.name, 'Concussion Management for the General Public', dayPlus(-200), dayPlus(530), false, true);
  cert(r2.id, r2.name, r2.name.split(' ')[0] + ' A. ' + r2.name.split(' ').slice(1).join(' '), 'Level 1 Refereeing', dayPlus(-400), dayPlus(695), false);
  for (const r of [r3, r4, r5]) cert(r.id, r.name, r.name, 'Level 2 Refereeing 15s', dayPlus(-300), dayPlus(795), true);
  // 6. National IDs for Marina Falcons: most on file, a few expiring or missing (the tables and banners).
  const players = all<{ id: number; first_name: string; last_name: string; date_of_birth: string | null; club_team_id: number }>(
    'SELECT id, first_name, last_name, date_of_birth, club_team_id FROM players WHERE club_id = ? AND active = 1 ORDER BY id', marina);
  const u16 = one<{ id: number }>(`SELECT id FROM club_teams WHERE club_id = ? AND name = 'U16 Boys'`, marina)?.id;
  const kids = players.filter(p => p.club_team_id === u16).map(p => p.id), xvs = players.filter(p => p.club_team_id !== u16).map(p => p.id);
  players.forEach((p, i) => {
    // Missing: every ninth player and demo.parent01's child (the first U16 player).
    if (i % 9 === 4 || p.id === kids[0]) return;
    const year = Number((p.date_of_birth ?? '2000').slice(0, 4));
    const passport = i % 11 === 7;
    // demo.player01's ID expires in 9 days (their banner); one expired last week; demo.parent02's child's in 20 days.
    const expires = p.id === xvs[0] ? dayPlus(9) : p.id === xvs[3] ? dayPlus(-5) : p.id === kids[1] ? dayPlus(20) : dayPlus(200 + (i * 47) % 900);
    const id = ins(`INSERT INTO player_ids (player_id, doc_type, country, number, surname, given, birth_date, expires_on, read_ok, name_ok, by_name, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, p.id, passport ? 'passport' : 'id', passport ? (i % 2 ? 'GBR' : 'ZAF') : 'ARE',
      passport ? `P${String(52340000 + i * 131)}` : emiratesId(year, i), p.last_name.toUpperCase(), p.first_name.toUpperCase(), p.date_of_birth, expires, i % 5 === 2 ? 0 : 1, 1, 'demo', nowIso());
    quiet('id', id);
  });
  // 7. The featured played match gets a front-row yellow (cover on, nominated player off, swap back), injury and
  //    blood replacements and drop goals, so the timeline, PDF and player stats show them.
  if (f) {
    const side = f.home_team_id === o.entry15 ? 'home' : 'away';
    const at = (period: number, min: number) => new Date(Date.parse(f.kickoff) + ((period - 1) * 55 + min) * 60_000).toISOString();
    let seq = (one<{ s: number }>('SELECT MAX(seq) AS s FROM match_events WHERE fixture_id = ?', f.id)?.s ?? 0) + 1;
    const ev = (type: string, period: number, min: number, player: number | null, data: object) => {
      const id = randomUUID();
      run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, f.id, seq++, type, side, player, JSON.stringify(data), period, Math.round(min * 60_000), at(period, min), 'demo', r1.id, nowIso());
      return id;
    };
    const yc = ev('card', 1, 14, 2, { colour: 'yellow', reason: 'Collapsing the scrum' });
    const cover = ev('sub', 1, 15, null, { kind: 'front_row', off: 7, on: 16, ref: yc, card: 'yellow' });
    ev('sub', 1, 24.5, null, { kind: 'return', off: 16, on: 7, ref: cover });
    ev('drop_missed', 1, 36, 10, {});
    ev('sub', 2, 9, null, { kind: 'injury', off: 6, on: 19 });
    const blood = ev('sub', 2, 18, null, { kind: 'blood', off: 9, on: 21 });
    ev('sub', 2, 27, null, { kind: 'return', off: 21, on: 9, ref: blood });
    ev('score', 2, 33, 10, { kind: 'drop_goal' });
  }
  return { body: DEMO_BODY, staff: DEMO_STAFF_MORE.length, featured: f?.id ?? null, next: nextMarina?.id ?? null };
}

// ---------- Officiating: answers, tournament invitations, a tournament referee manager, rankings, coach ratings ----------
export const DEMO_TOUR_MANAGER = { email: 'demo.tourmanager@example.com', name: 'Demo Tournament Referee Manager', password: 'Tour-123456' };
/** A UAERF (UAE Rugby Federation) administrator: everything in rugby, nothing else. */
export const DEMO_FEDERATION = { email: 'demo.uaerf@example.com', name: 'Demo UAERF Administrator', password: 'Uaerf-123456' };
/** A netball referee manager: sees netball umpires and matches only (sports kept apart). */
export const DEMO_NETBALL_MANAGER = { email: 'demo.netballmanager@example.com', name: 'Demo Netball Referee Manager', password: 'Netball-123456' };
/**
 * League: every upcoming appointment accepted, except demo.ref01's (they see "Accept or decline" in the app).
 * Tournament: every demo referee invited; all accepted except demo.ref01 (the invitation shows in the app).
 * A tournament referee manager for the tournament (knockouts). Last week's ranking saved; this week's not yet
 * (the referee manager sees the reminder). Coach ratings for the 1st XV's played matches.
 */
export function addDemoOfficiating(m: Made, save: () => void, o: { leagueComps: number[]; event: string; entry15: number }) {
  m.users ??= [];
  const refs = all<{ id: number; email: string }>(`SELECT id, email FROM officials WHERE id IN (${m.officials.map(Number).join(',') || 'NULL'}) ORDER BY email`);
  const ref01 = refs.find(r => r.email === 'demo.ref01@example.com')?.id;
  const now = nowIso();
  run(`UPDATE competitions SET kind = 'league' WHERE id IN (${o.leagueComps.map(Number).join(',') || 'NULL'})`);
  run(`UPDATE competitions SET kind = 'tournament' WHERE event = ?`, o.event);
  // League answers.
  const cols = ['referee_id', 'ar1_id', 'ar2_id', 'fourth_official_id', 'fifth_official_id', 'coach_id'];
  for (const f of all<any>(`SELECT * FROM fixtures WHERE competition_id IN (${o.leagueComps.map(Number).join(',') || 'NULL'}) AND status = 'scheduled'`))
    for (const c of cols) if (f[c] && f[c] !== ref01) run('INSERT OR IGNORE INTO appointment_answers (fixture_id, official_id, role_column, answer, at) VALUES (?,?,?,?,?)', f.id, f[c], c, 'accepted', now);
  // Tournament: invited and (but for demo.ref01) accepted.
  for (const r of refs) run(`INSERT OR IGNORE INTO tournament_officials (event, sport, official_id, status, invited_by, invited_at, answered_at) VALUES (?,'rugby',?,?,?,?,?)`,
    o.event, r.id, r.id === ref01 ? 'invited' : 'accepted', 'Demo Referee Manager', now, r.id === ref01 ? null : now);
  const tm = ins('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', DEMO_TOUR_MANAGER.email, DEMO_TOUR_MANAGER.name, hashPin(DEMO_TOUR_MANAGER.password), now);
  m.users.push(tm); save();
  run(`INSERT INTO tournament_managers (event, sport, user_id, created_by, created_at) VALUES (?, 'rugby', ?,?,?)`, o.event, tm, 'Demo Referee Manager', now);
  const nm = ins('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', DEMO_NETBALL_MANAGER.email, DEMO_NETBALL_MANAGER.name, hashPin(DEMO_NETBALL_MANAGER.password), now);
  m.users.push(nm); save();
  run(`INSERT INTO user_roles (user_id, role, created_at, created_by, sport) VALUES (?, 'referee_manager', ?, 'demo', 'netball')`, nm, now);
  const fed = one<{ id: number }>(`SELECT id FROM organisations WHERE kind = 'federation' AND upper(short) = 'UAERF'`);
  if (fed) {
    const fu = ins('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', DEMO_FEDERATION.email, DEMO_FEDERATION.name, hashPin(DEMO_FEDERATION.password), now);
    m.users.push(fu); save();
    run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at, created_by) VALUES (?, 'federation_admin', ?, 'org', ?, 'demo')`, fu, fed.id, now);
  }
  // Last week's ranking (this week's is for the demo).
  const t = new Date(Date.now() + 4 * 3600_000); t.setUTCDate(t.getUTCDate() - (t.getUTCDay() + 6) % 7 - 7);
  const lastWeek = t.toISOString().slice(0, 10);
  const order = [...refs].sort((a, b) => ((a.id * 7919) % 31) - ((b.id * 7919) % 31));
  order.forEach((r, i) => run(`INSERT OR IGNORE INTO referee_rankings (week, sport, official_id, rank, note, by_whom, updated_at) VALUES (?,'rugby',?,?,?,?,?)`,
    lastWeek, r.id, i + 1, i === 0 ? 'Excellent control in the derby' : null, 'Demo Referee Manager', now));
  // Coach ratings: the 1st XV coach rated the referee of each played match.
  const team = one<{ club_team_id: number | null }>('SELECT club_team_id FROM teams WHERE id = ?', o.entry15)?.club_team_id;
  const coach = one<{ id: number; name: string }>(`SELECT id, name FROM users WHERE email = 'demo.coach@example.com'`);
  const notes: [number, string, string][] = [
    [4, 'Clear communication at the breakdown; players knew where they stood.', 'Offside line at rucks drifted in the second half.'],
    [5, 'Excellent advantage play and calm management of a heated finish.', 'Positioning at line-outs: sometimes blocked the view of the 15 m line.'],
    [3, 'Consistent at the scrum.', 'Slow to award the penalty try; quicker decisions at the end of advantage.'],
  ];
  let n = 0;
  if (team) for (const f of all<{ id: number; referee_id: number }>(`SELECT id, referee_id FROM fixtures WHERE (home_team_id = ? OR away_team_id = ?) AND status = 'submitted' AND referee_id IS NOT NULL ORDER BY kickoff`, o.entry15, o.entry15)) {
    const [stars, good, better] = notes[n++ % notes.length];
    run('INSERT OR IGNORE INTO referee_ratings (fixture_id, club_team_id, official_id, user_id, by_name, stars, good, better, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      f.id, team, f.referee_id, coach?.id ?? null, coach?.name ?? 'Demo Coach', stars, good, better, now);
  }
  return { ratings: n, invited: refs.length };
}
