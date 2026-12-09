// Schools across sports, for the school dashboard: one schools body running rugby, netball, athletics and
// swimming for the 16 demo schools of the youth sevens tournament. Part of the demo week (src/demo-week.ts):
// recorded in the same list, so "remove" takes it away again.
//
// Adds, under "Schools Sports Demo":
//  · the youth sevens tournament's four competitions (they count once they are played on the tournament day);
//  · U14 Boys Rugby 7s (autumn round): 6 schools, every match played;
//  · netball: U14 Girls (6 schools, league, all played), U16 Girls (8 schools, two pools played, semi-finals played,
//    final and 3rd place on the tournament day), U19 Girls (4 schools, half played; the rest on the tournament day);
//  · football: U14 Boys (6 schools, league, all played), U16 Boys (8 schools, two pools and semi-finals played, one semi
//    decided on penalties; final and 3rd place on the tournament day);
//  · cricket: U13 Boys 10 overs (6 schools, league, all played), U15 Boys T20 (4 schools, two rounds played, the last on
//    the tournament day), scored ball by ball;
//  · athletics and swimming: final placings only.
// Netball matches are umpired by the demo referees (PIN 246810); demo.ref01 umpires the U16 Girls final.
import { randomUUID } from 'node:crypto';
import { all, one, run, nowIso } from './db.ts';
import { NETBALL, BASKETBALL, FOOTBALL, CRICKET, RUGBY_SEVENS, SEVENS_TOURNAMENT_POINTS } from './ruleset.ts';
import { setUpPools, generatePoolMatches } from './pools.ts';
import { createKnockouts, advance } from './knockout.ts';
import { DEMO_EVENT, type Made } from './demo-event.ts';
import { hashPin } from './auth.ts';
/** The schools body's administrator: every sport of the body. */
export const DEMO_SCHOOLS_ADMIN = { email: 'demo.schoolsadmin@example.com', name: 'Demo Schools Sports Admin', password: 'Schools-123456' };

export const SCHOOLS_BODY = { name: 'Schools Sports Demo', short: 'Schools Demo' };
export const NETBALL_EVENT = 'Schools Netball Demo 2026';
export const BASKETBALL_EVENT = 'Schools Basketball Demo 2026';
export const FOOTBALL_EVENT = 'Schools Football Demo 2026';
export const CRICKET_EVENT = 'Schools Cricket Demo 2026';
const GIRLS = ['Mariam', 'Fatima', 'Noor', 'Layla', 'Aisha', 'Hessa', 'Sara', 'Amira', 'Emma', 'Olivia', 'Sophie', 'Chloe', 'Grace', 'Isla', 'Ava', 'Mia', 'Priya', 'Ananya',
  'Zara', 'Leah', 'Ella', 'Hannah', 'Lily', 'Ruby', 'Freya', 'Maya', 'Yasmin', 'Dana', 'Lina', 'Nadia', 'Ines', 'Elena', 'Tara', 'Kiera', 'Jade', 'Reem'];
const BOYS = ['Omar', 'Zayed', 'Hamdan', 'Rashid', 'Saif', 'Khalid', 'Yousef', 'Ali', 'Faris', 'Adam', 'Liam', 'Noah', 'Ethan', 'Lucas', 'Oliver', 'Jack', 'Arjun', 'Rohan'];
const SURNAMES = ['Al Mansoori', 'Al Hashimi', 'Al Suwaidi', 'Haddad', 'Khoury', 'Smith', 'Brown', 'Taylor', 'Wilson', 'Evans', 'Murphy', 'Kelly', 'Botha', 'Naidoo',
  'Pillay', 'Sharma', 'Menon', 'Patel', 'Fernandes', 'Costa', 'Rossi', 'Moreau', 'Schmidt', 'Walker', 'Hughes', 'Campbell', 'Rahman', 'Qureshi', 'Saleh', 'Nasser'];
const BIBS = ['#6d2fa6', '#e75a9b', '#1e5bd6', '#f2b705', '#2e7d32', '#d32f2f', '#111111', '#5aa9ff'];

function rng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; }
const dubai = (day: string, hhmm: string) => { const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), h - 4, m)).toISOString(); };
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
function roundRobin<T>(teams: T[]) {
  const ids = [...teams], rounds: [T, T][][] = [];
  for (let r = 0; r < ids.length - 1; r++) {
    rounds.push(Array.from({ length: ids.length / 2 }, (_, i) => (r % 2 ? [ids[ids.length - 1 - i], ids[i]] : [ids[i], ids[ids.length - 1 - i]]) as [T, T]));
    ids.splice(1, 0, ids.pop()!);
  }
  return rounds;
}

/** A netball match as the umpire's app would upload it: four quarters, goals and misses by GS and GA, the odd
 *  sanction and a change at an interval. `strength` is the home side's share of the shots. */
export function playNetball(fid: number, seed: number, umpireId: number, opts: { quarter?: number; strength?: number } = {}) {
  const rnd = rng(seed), q = opts.quarter ?? 10, strength = opts.strength ?? 0.35 + rnd() * 0.3;
  const f = one('SELECT kickoff FROM fixtures WHERE id = ?', fid), base = Date.parse(f.kickoff);
  const breaks = [3, 5, 3];
  const startOf = (p: number) => (p - 1) * q + breaks.slice(0, p - 1).reduce((a, b) => a + b, 0);
  const at = (p: number, min: number) => new Date(base + (startOf(p) + min) * 60_000).toISOString();
  let seq = 0;
  const ev = (type: string, p: number, min: number, team: string | null = null, player: number | null = null, data: object = {}) =>
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), fid, seq++, type, team, player, JSON.stringify(data), p, Math.round(min * 60_000), at(p, min), 'demo', umpireId, nowIso());
  ev('setup', 1, 0, null, null, { format: 'netball', periodMinutes: q, firstCentre: rnd() < 0.5 ? 'home' : 'away' });
  const acc = { home: 0.62 + rnd() * 0.25, away: 0.62 + rnd() * 0.25 };
  const ga = { home: 2, away: 2 };   // the GA's shirt (changes when a substitute comes on at GA)
  for (let p = 1; p <= 4; p++) {
    ev('period_start', p, 0);
    if (p === 3 && rnd() < 0.7) for (const t of ['home', 'away']) if (rnd() < 0.6) {   // a change at half time
      const pos = ['WA', 'GA', 'WD'][Math.floor(rnd() * 3)], off = { WA: 3, GA: ga[t as 'home'], WD: 5 }[pos]!, on = 8 + Math.floor(rnd() * 5);
      ev('sub', p, 0, t, null, { kind: 'tactical', on, off, pos }); if (pos === 'GA') ga[t as 'home'] = on;
    }
    let t = 0.2 + rnd() * 0.5;
    while (t < q - 0.15) {
      const team = rnd() < 1 - strength ? 'home' : 'away';
      const gs = rnd() < 0.66, pos = gs ? 'GS' : 'GA', shooter = gs ? 1 : ga[team as 'home'];
      if (rnd() < acc[team as 'home']) ev('score', p, t, team, shooter, { kind: 'goal', pos });
      else ev('shot_missed', p, t, team, shooter, { pos });
      if (rnd() < 0.025) ev('card', p, Math.min(q - 0.1, t + 0.1), rnd() < 0.5 ? 'home' : 'away', 3 + Math.floor(rnd() * 5),
        rnd() < 0.8 ? { colour: 'warning', reason: rnd() < 0.5 ? 'Contact' : 'Obstruction' } : { colour: 'caution', reason: 'Repeated infringements' });
      t += 0.35 + rnd() * 0.55;
    }
    ev('period_end', p, q + rnd() * 0.4);
  }
  ev('match_end', 4, q + 0.5);
  run(`UPDATE fixtures SET status = 'submitted', submitted_at = ? WHERE id = ?`, new Date(base + (4 * q + 14) * 60_000).toISOString(), fid);
}

/** A basketball game as the scorer's app would upload it: possessions alternate, 2s, 3s and free throws, fouls
 *  (a player stops at 4), a few timeouts; overtime until there is a winner. */
export function playBasketball(fid: number, seed: number, refId: number, q = 8) {
  const rnd = rng(seed), f = one('SELECT kickoff FROM fixtures WHERE id = ?', fid), base = Date.parse(f.kickoff);
  const shirts = { home: all('SELECT shirt FROM team_sheets WHERE fixture_id = ? AND team_id = (SELECT home_team_id FROM fixtures WHERE id = ?) ORDER BY shirt', fid, fid).map(r => r.shirt),
    away: all('SELECT shirt FROM team_sheets WHERE fixture_id = ? AND team_id = (SELECT away_team_id FROM fixtures WHERE id = ?) ORDER BY shirt', fid, fid).map(r => r.shirt) };
  let seq = 0, wall = 0;
  const ev = (type: string, p: number, min: number, team: string | null = null, player: number | null = null, data: object = {}) =>
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), fid, seq++, type, team, player, JSON.stringify(data), p, Math.round(min * 60_000), new Date(base + (wall + min * 1.6) * 60_000).toISOString(), 'demo', refId, nowIso());
  ev('setup', 1, 0, null, null, { format: 'basketball', periodMinutes: q });
  const strength = 0.4 + rnd() * 0.2, fouls: Record<string, number> = {}, pts = { home: 0, away: 0 };
  const pick = (t: 'home' | 'away') => { const list = shirts[t]; const starters = list.slice(0, 5); return rnd() < 0.75 ? starters[Math.floor(rnd() * starters.length)] : list[Math.floor(rnd() * list.length)]; };
  const playPeriod = (p: number, len: number) => {
    ev('period_start', p, 0);
    let t = 0.1, team: 'home' | 'away' = rnd() < 0.5 ? 'home' : 'away';
    while (t < len - 0.1) {
      const shooter = pick(team), r = rnd(), good = team === 'home' ? 1 - strength + 0.5 : strength + 0.5;
      if (r < 0.16) {   // fouled: free throws
        const other = team === 'home' ? 'away' : 'home', foul = pick(other);
        if ((fouls[other + foul] ?? 0) < 4) { fouls[other + foul] = (fouls[other + foul] ?? 0) + 1; ev('foul', p, t, other, foul, { kind: rnd() < 0.04 ? 'unsportsmanlike' : 'personal' }); }
        for (let i = 0; i < 2; i++) if (rnd() < 0.7) { ev('score', p, t, team, shooter, { kind: 'free_throw' }); pts[team]++; } else ev('shot_missed', p, t, team, shooter, { shot: 'ft' });
      } else if (r < 0.48) { if (rnd() < 0.33 * good) { ev('score', p, t, team, shooter, { kind: 'three' }); pts[team] += 3; } else ev('shot_missed', p, t, team, shooter, { shot: 'three' }); }
      else { if (rnd() < 0.5 * good) { ev('score', p, t, team, shooter, { kind: 'two' }); pts[team] += 2; } else ev('shot_missed', p, t, team, shooter, { shot: 'two' }); }
      if (rnd() < 0.06) { const o = team === 'home' ? 'away' : 'home', x = pick(o); if ((fouls[o + x] ?? 0) < 4) { fouls[o + x] = (fouls[o + x] ?? 0) + 1; ev('foul', p, t + 0.05, o, x, { kind: 'personal' }); } }
      if (rnd() < 0.025) ev('timeout', p, t + 0.05, rnd() < 0.5 ? 'home' : 'away');
      team = team === 'home' ? 'away' : 'home';
      t += 0.25 + rnd() * 0.25;
    }
    ev('period_end', p, len + 0.1); wall += len * 1.6 + (p === 2 ? 10 : 2);
  };
  for (let p = 1; p <= 4; p++) playPeriod(p, q);
  let p = 4; while (pts.home === pts.away && p < 10) playPeriod(++p, 5);
  ev('match_end', p, p > 4 ? 5.2 : q + 0.2);
  run(`UPDATE fixtures SET status = 'submitted', submitted_at = ? WHERE id = ?`, new Date(base + (wall + 10) * 60_000).toISOString(), fid);
}

/** A football match as the referee's app would upload it: two halves with added time, goals (the odd penalty or own
 *  goal), cautions, substitutions in the second half; a knockout match level at full time goes to penalties. */
export function playFootball(fid: number, seed: number, refId: number, opts: { half?: number; knockout?: boolean; level?: boolean } = {}) {
  const rnd = rng(seed), half = opts.half ?? 25, f = one('SELECT kickoff FROM fixtures WHERE id = ?', fid), base = Date.parse(f.kickoff);
  let seq = 0;
  const startOf = (p: number) => p === 1 ? 0 : p === 2 ? half + 2 + 10 : 2 * half + 25;
  const ev = (type: string, p: number, min: number, team: string | null = null, player: number | null = null, data: object = {}) =>
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), fid, seq++, type, team, player, JSON.stringify(data), p, Math.round(min * 60_000), new Date(base + (startOf(p) + min) * 60_000).toISOString(), 'demo', refId, nowIso());
  ev('setup', 1, 0, null, null, { format: 'football', periodMinutes: half });
  const strength = 0.35 + rnd() * 0.3, goals = { home: 0, away: 0 };
  const shirt = () => 2 + Math.floor(rnd() * 10);   // an outfield player of the starting eleven
  const poisson = (l: number) => { let k = 0, p = Math.exp(-l), c = p, u = rnd(); while (u > c && k < 8) { k++; p *= l / k; c += p; } return k; };
  for (let p = 1; p <= 2; p++) {
    ev('period_start', p, 0);
    if (p === 2) for (const t of ['home', 'away']) if (rnd() < 0.8) ev('sub', 2, 0, t, null, { kind: 'tactical', off: shirt(), on: 12 + Math.floor(rnd() * 4) });
    const items: [number, () => void][] = [];
    for (const t of ['home', 'away'] as const) {
      const n = opts.level ? 1 : poisson((t === 'home' ? 1 - strength : strength) * 2.6);
      for (let i = 0; i < n; i++) items.push([rnd() * half, () => { const r = rnd(); goals[t]++;
        if (r < 0.06) ev('score', p, x, t, shirt(), { kind: 'goal', og: true }); else ev('score', p, x, t, r < 0.16 ? 9 : shirt(), { kind: 'goal', ...(r < 0.16 ? { pen: true } : {}) }); }]);
      if (rnd() < 0.55) items.push([rnd() * half, () => ev('card', p, x, t, shirt(), { colour: 'yellow', reason: ['Unsporting behaviour', 'Dissent', 'Persistent offences'][Math.floor(rnd() * 3)] })]);
    }
    let x = 0;
    for (const [at, fn] of items.sort((a, b) => a[0] - b[0])) { x = at; fn(); }
    ev('period_end', p, half + 0.5 + rnd() * 2.5);
  }
  if (opts.knockout && goals.home === goals.away) {
    ev('period_start', 5, 0);
    const scored = { home: 0, away: 0 }, taken = { home: 0, away: 0 };
    for (let k = 0; k < 30; k++) {
      const t = k % 2 ? 'away' : 'home', s = rnd() < (t === 'home' ? 0.78 : 0.7);
      taken[t]++; if (s) scored[t]++;
      ev('shootout', 5, 0, t, [9, 10, 8, 7, 11, 6, 5, 4, 3, 2, 1][(taken[t] - 1) % 11], { scored: s });
      const done = (taken.home <= 5 && taken.away <= 5 && (scored.home > scored.away + 5 - taken.away || scored.away > scored.home + 5 - taken.home))
        || (taken.home === taken.away && taken.home >= 5 && scored.home !== scored.away);
      if (done) break;
    }
    ev('match_end', 5, 0);
  } else ev('match_end', 2, half + 3);
  run(`UPDATE fixtures SET status = 'submitted', submitted_at = ? WHERE id = ?`, new Date(base + (2 * half + 30) * 60_000).toISOString(), fid);
}

/** A cricket match as the scorer's app would upload it: every ball, the openers, new batters and each over's bowler.
 *  The side batting second stops when it passes the target. Batting order 1–11, bowlers 7–11 (and 6). */
export function playCricket(fid: number, seed: number, umpireId: number, overs = 20, opts: { stopAfterFirst?: boolean } = {}) {
  const rnd = rng(seed), f = one('SELECT kickoff FROM fixtures WHERE id = ?', fid), base = Date.parse(f.kickoff);
  let seq = 0, wall = 0;
  const ev = (type: string, p: number, ms: number, team: string | null = null, player: number | null = null, data: object = {}) =>
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), fid, seq++, type, team, player, JSON.stringify(data), p, Math.round(ms), new Date(base + wall + ms).toISOString(), 'demo', umpireId, nowIso());
  const first = rnd() < 0.5 ? 'home' : 'away', second = first === 'home' ? 'away' : 'home';
  ev('setup', 1, 0, null, null, { format: 'cricket', overs, battingFirst: first });
  let target = 0;
  for (const p of [1, 2]) {
    const bat = p === 1 ? first : second, skill = 0.85 + rnd() * 0.3;
    let striker = 1, non = 2, next = 3, wkts = 0, runs = 0, legal = 0, ms = 0, bowler = 7, last = 0, needBowler = false;
    const bowlers = [7, 8, 9, 10, 11, 6], spells: Record<number, number> = {};
    ev('period_start', p, 0);
    ev('note', p, 0, null, null, { kind: 'ck_openers', striker, nonStriker: non, bowler });
    while (legal < overs * 6 && wkts < 10 && !(p === 2 && runs >= target)) {
      if (needBowler) {   // a new over: the next bowler with overs left, not the last one
        needBowler = false;
        const can = bowlers.filter(b => b !== last && (spells[b] ?? 0) < Math.ceil(overs / 5));
        bowler = can[Math.floor(rnd() * Math.min(can.length, 3))] ?? bowlers.find(b => b !== last)!;
        ev('note', p, ms, null, null, { kind: 'ck_bowler', bowler });
      }
      ms += 25_000 + rnd() * 15_000;
      const r = rnd(), pre = { striker, nonStriker: non, bowler };
      let d: any;
      if (r < 0.03) d = { runs: 0, extra: 'wd', extraRuns: 1 };
      else if (r < 0.04) d = { runs: rnd() < 0.7 ? 0 : 1, extra: 'nb', extraRuns: 1 };
      else if (r < 0.06) d = { runs: 0, extra: rnd() < 0.5 ? 'b' : 'lb', extraRuns: 1 };
      else if (rnd() < 0.05 / skill) { const k = ['bowled', 'caught', 'caught', 'caught', 'lbw', 'run_out', 'stumped'][Math.floor(rnd() * 7)];
        d = { runs: 0, wicket: { kind: k, out: striker, ...(k === 'caught' || k === 'stumped' || k === 'run_out' ? { fielder: k === 'stumped' ? 1 : 2 + Math.floor(rnd() * 9) } : {}) } }; }
      else { const x = rnd() / skill; d = x < 0.36 ? { runs: 0 } : x < 0.70 ? { runs: 1 } : x < 0.80 ? { runs: 2 } : x < 0.82 ? { runs: 3 } : x < 0.94 ? { runs: 4, boundary: true } : { runs: 6, boundary: true }; }
      ev('ball', p, ms, bat, striker, { ...pre, ...d });
      runs += (d.runs || 0) + (d.extraRuns || 0);
      const isLegal = d.extra !== 'wd' && d.extra !== 'nb';
      const ran = d.extra === 'wd' ? d.extraRuns - 1 : d.extra === 'b' || d.extra === 'lb' ? d.extraRuns : d.boundary ? 0 : d.runs || 0;
      if (ran % 2) [striker, non] = [non, striker];
      if (d.wicket) { wkts++; if (wkts < 10 && !(p === 2 && runs >= target)) { if (striker === d.wicket.out) striker = next; else non = next; ev('note', p, ms, null, null, { kind: 'ck_batter', in: next }); next++; } }
      if (isLegal) { legal++; if (legal % 6 === 0) { [striker, non] = [non, striker]; spells[bowler] = (spells[bowler] ?? 0) + 1; last = bowler; needBowler = true; } }
    }
    ev('period_end', p, ms + 10_000);
    wall += ms + 20 * 60_000;
    if (p === 1) { target = runs + 1; if (opts.stopAfterFirst) return; }
  }
  ev('match_end', 2, 0);
  run(`UPDATE fixtures SET status = 'submitted', submitted_at = ? WHERE id = ?`, new Date(base + wall).toISOString(), fid);
}

/** A played rugby sevens match for the autumn round: tries, conversions, the odd yellow card. */
function playSevens(fid: number, seed: number, refId: number) {
  const rnd = rng(seed), f = one('SELECT kickoff FROM fixtures WHERE id = ?', fid), base = Date.parse(f.kickoff);
  let seq = 0;
  const ev = (type: string, p: number, min: number, team: string | null = null, player: number | null = null, data: object = {}) =>
    run(`INSERT INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(), fid, seq++, type, team, player, JSON.stringify(data), p, Math.round(min * 60_000), new Date(base + ((p - 1) * 9 + min) * 60_000).toISOString(), 'demo', refId, nowIso());
  const strength = 0.3 + rnd() * 0.4;
  for (const p of [1, 2]) {
    ev('period_start', p, 0);
    let t = 0.8 + rnd();
    while (t < 6.6) {
      const team = rnd() < 1 - strength ? 'home' : 'away';
      if (rnd() < 0.8) { ev('score', p, t, team, 1 + Math.floor(rnd() * 7), { kind: 'try' });
        if (rnd() < 0.6) ev('score', p, t + 0.4, team, 3, { kind: 'conversion' }); else ev('conversion_missed', p, t + 0.4, team, 3); }
      else ev('card', p, t, team, 1 + Math.floor(rnd() * 7), { colour: 'yellow', reason: 'Repeated infringements' });
      t += 1.2 + rnd() * 1.8;
    }
    ev('period_end', p, 7 + rnd() * 0.5);
  }
  ev('match_end', 2, 7.6);
  run(`UPDATE fixtures SET status = 'submitted', submitted_at = ? WHERE id = ?`, new Date(base + 30 * 60_000).toISOString(), fid);
}

export function addDemoSchools(m: Made, save: () => void, day: string) {
  const rand = rng(2611), pick = <T>(l: T[]) => l[Math.floor(rand() * l.length)];
  const schools = all<{ id: number; name: string; short: string }>(`SELECT id, name, short FROM clubs WHERE id IN (${m.clubs.map(Number).join(',')}) ORDER BY id`).slice(0, 16)
    .map(s => ({ ...s, name: s.name.replace(/ \(demo\)$/, '') }));
  const refs = m.officials.map(Number), ref01 = one(`SELECT id FROM officials WHERE email = 'demo.ref01@example.com'`)?.id ?? refs[0];
  let r = 2; const umpire = () => refs[r++ % refs.length];

  // The schools body; the tournament's rugby competitions count for it too.
  const org = Number(run(`INSERT INTO organisations (name, short, kind, created_at) VALUES (?,?, 'league', ?)`, SCHOOLS_BODY.name, SCHOOLS_BODY.short, nowIso()).lastInsertRowid);
  (m.orgs ??= []).push(org); m.events = [...(m.events ?? []), NETBALL_EVENT]; save();
  run(`UPDATE competitions SET organisation_id = ? WHERE event = ?`, org, DEMO_EVENT);
  // Its administrator sees every sport the body runs (a multi-sport body, like DASSA).
  const admin = Number(run('INSERT INTO users (email, name, password_hash, active, created_at) VALUES (?,?,?,1,?)', DEMO_SCHOOLS_ADMIN.email, DEMO_SCHOOLS_ADMIN.name, hashPin(DEMO_SCHOOLS_ADMIN.password), nowIso()).lastInsertRowid);
  (m.users ??= []).push(admin); save();
  run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at, created_by, sport) VALUES (?, 'league_admin', ?, 'org', ?, 'demo', NULL)`, admin, org, nowIso());
  const comp = (name: string, sport: string, rules: object | null, age: string, event: string | null, sportName: string | null = null) => {
    const id = Number(run(`INSERT INTO competitions (name, season, ruleset, public_names, organisation_id, event, age_group, sport, sport_name) VALUES (?, '2026/27', ?, 'initials', ?, ?, ?, ?, ?)`,
      name, JSON.stringify(rules ?? NETBALL), org, event, age, sport, sportName).lastInsertRowid);
    m.competitions.push(id); save(); return id;
  };
  const enter = (cid: number, list: typeof schools, age: string, girls: boolean, squad = 12) => list.map((s, i) => {
    const team = Number(run('INSERT INTO teams (club_id, competition_id, name, seed) VALUES (?,?,?,?)', s.id, cid, `${s.name} ${age}`, i + 1).lastInsertRowid);
    const used = new Set<string>(), names: string[] = [];
    while (names.length < squad) { const n = `${pick(girls ? GIRLS : BOYS)} ${pick(SURNAMES)}`; if (!used.has(n)) { used.add(n); names.push(n); } }
    return { ...s, team, names, colour: BIBS[i % BIBS.length] };
  });
  type Entry = ReturnType<typeof enter>[number];
  const sheets = (fid: number, list: Entry[]) => { for (const e of list) e.names.forEach((n, i) =>
    run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', fid, e.team, i + 1, n, i < 7 ? 1 : 0)); };
  const fixture = (cid: number, h: Entry, a: Entry, kickoff: string, venue: string, ump: number) => {
    const fid = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour) VALUES (?,?,?,?,?,?,?,?)',
      cid, h.team, a.team, kickoff, venue, ump, h.colour, a.colour).lastInsertRowid);
    sheets(fid, [h, a]); return fid;
  };
  let played = 0, seed = 300;

  // Rugby: an autumn U14 Boys sevens round, all played.
  const rugbyAutumn = comp('U14 Boys Rugby 7s (autumn round)', 'rugby', { ...RUGBY_SEVENS, league: SEVENS_TOURNAMENT_POINTS }, 'U14 Boys', null);
  const r14 = enter(rugbyAutumn, schools.filter((_, i) => i % 3 === 0).slice(0, 6), 'U14 Boys', false);
  roundRobin(r14).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const mins = 9 * 60 + ri * 20 + (i >> 1) * 10;   // three matches a slot on two pitches, 20 minutes a round
    const fid = fixture(rugbyAutumn, h, a, dubai(addDays(day, -21), `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`), `Pitch ${1 + (i % 2)}`, umpire());
    playSevens(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id); played++;
  }));

  // Netball U14 Girls: a league of 6 on two Wednesday afternoons, all played.
  const n14 = comp('U14 Girls Netball', 'netball', { ...NETBALL, periodMinutes: 8 }, 'U14 Girls', NETBALL_EVENT);
  const e14 = enter(n14, schools.filter((_, i) => i % 2 === 1).slice(0, 6), 'U14 Girls', true);
  roundRobin(e14).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const d = addDays(day, ri < 3 ? -17 : -10), slot = (ri % 3) * 3 + i;
    const fid = fixture(n14, h, a, dubai(d, `${14 + Math.floor(slot * 50 / 60)}:${String((slot * 50) % 60).padStart(2, '0')}`), `Court ${1 + (i % 3)}`, umpire());
    playNetball(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, { quarter: 8 }); played++;
  }));

  // Netball U16 Girls: 8 schools, two pools (played), semi-finals (played), final and 3rd place on the tournament day.
  const n16 = comp('U16 Girls Netball', 'netball', { ...NETBALL, periodMinutes: 10 }, 'U16 Girls', NETBALL_EVENT);
  const e16 = enter(n16, schools.filter((_, i) => i % 2 === 0).slice(0, 8), 'U16 Girls', true);
  setUpPools(n16, 2, true);
  generatePoolMatches(n16, { start: dubai(addDays(day, -7), '09:00'), slotMinutes: 55, pitches: 3, pitchNames: ['Court 1', 'Court 2', 'Court 3'] });
  createKnockouts(n16, { format: 'straight', size: 4, third: true, drop: false, cups: [], start: dubai(addDays(day, -7), '14:30'), slotMinutes: 55, pitches: 2, pitchNames: ['Court 1', 'Court 2'], finalMinutes: null });
  const byTeam = new Map(e16.map(e => [e.team, e]));
  const playAll = (where: string) => { for (const f of all(`SELECT id, home_team_id, away_team_id FROM fixtures WHERE competition_id = ? AND status = 'scheduled' AND ${where} ORDER BY kickoff`, n16)) {
    run('UPDATE fixtures SET referee_id = ?, home_colour = ?, away_colour = ? WHERE id = ?', umpire(), byTeam.get(f.home_team_id)!.colour, byTeam.get(f.away_team_id)!.colour, f.id);
    if (!one('SELECT 1 AS k FROM team_sheets WHERE fixture_id = ?', f.id)) sheets(f.id, [byTeam.get(f.home_team_id)!, byTeam.get(f.away_team_id)!]);
    playNetball(f.id, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', f.id).referee_id, { quarter: 10 }); played++;
    // A drawn semi-final can't stand: replay it with a stronger favourite until there is a winner.
    let tries = 0;
    while (where.includes('knockout') && (() => { const s = all(`SELECT team, SUM(CASE WHEN json_extract(data, '$.kind') = 'goal' THEN 1 ELSE 0 END) AS g FROM match_events WHERE fixture_id = ? AND type = 'score' GROUP BY team`, f.id); return (s[0]?.g ?? 0) === (s[1]?.g ?? 0); })() && tries++ < 5) {
      run('DELETE FROM match_events WHERE fixture_id = ?', f.id); playNetball(f.id, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', f.id).referee_id, { quarter: 10, strength: 0.25 });
    }
  } };
  playAll(`COALESCE(stage, 'pool') = 'pool'`);
  advance(n16);
  // Semi-finals (round 1) played; the final and 3rd place move to the tournament day.
  const semis = all(`SELECT k.fixture_id FROM ko_matches k WHERE k.competition_id = ? AND k.round = 1 AND k.fixture_id IS NOT NULL`, n16).map(x => x.fixture_id);
  if (semis.length) playAll(`id IN (${semis.join(',')})`);
  advance(n16);
  const finals = all(`SELECT id, label, fixture_id FROM ko_matches WHERE competition_id = ? AND round > 1 ORDER BY place`, n16);
  finals.forEach((k, i) => {
    const kickoff = dubai(day, i === 0 ? '15:30' : '14:30');
    run('UPDATE ko_matches SET kickoff = ?, venue = ? WHERE id = ?', kickoff, 'Court 1', k.id);
    if (k.fixture_id) {
      const f = one('SELECT home_team_id, away_team_id FROM fixtures WHERE id = ?', k.fixture_id);
      run('UPDATE fixtures SET kickoff = ?, venue = ?, referee_id = ?, home_colour = ?, away_colour = ? WHERE id = ?', kickoff, 'Court 1', /final/i.test(k.label) && !/3rd/.test(k.label) ? ref01 : umpire(),
        byTeam.get(f.home_team_id)?.colour ?? null, byTeam.get(f.away_team_id)?.colour ?? null, k.fixture_id);
      if (!one('SELECT 1 AS k FROM team_sheets WHERE fixture_id = ?', k.fixture_id)) sheets(k.fixture_id, [byTeam.get(f.home_team_id)!, byTeam.get(f.away_team_id)!]);
    }
  });

  // Netball U19 Girls: 4 schools, round robin; the first two rounds played, the last on the tournament day.
  const n19 = comp('U19 Girls Netball', 'netball', { ...NETBALL, periodMinutes: 12 }, 'U19 Girls', NETBALL_EVENT);
  const e19 = enter(n19, [schools[1], schools[4], schools[9], schools[14]], 'U19 Girls', true);
  roundRobin(e19).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const d = ri < 2 ? addDays(day, -4 + ri) : day;
    const fid = fixture(n19, h, a, dubai(d, ri < 2 ? ['16:00', '16:00'][i] : ['11:00', '12:15'][i]), `Court ${i + 1}`, ri === 2 && i === 0 ? ref01 : umpire());
    if (ri < 2) { playNetball(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, { quarter: 12 }); played++; }
  }));

  // Basketball: U16 Boys league of 6, all played; U19 Boys 4 schools, two rounds played, the last on the tournament day.
  const jersey = (cid: number, list: typeof schools, age: string) => enter(cid, list, age, false).map(e => e);
  const bbSheets = (fid: number, list: Entry[]) => { for (const e of list) e.names.forEach((n, i) =>
    run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', fid, e.team, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15][i], n, i < 5 ? 1 : 0)); };
  const bbFixture = (cid: number, h: Entry, a: Entry, kickoff: string, venue: string, ref: number) => {
    const fid = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour) VALUES (?,?,?,?,?,?,?,?)',
      cid, h.team, a.team, kickoff, venue, ref, h.colour, a.colour).lastInsertRowid);
    bbSheets(fid, [h, a]); return fid;
  };
  const b16 = comp('U16 Boys Basketball', 'basketball', { ...BASKETBALL, periodMinutes: 8 }, 'U16 Boys', BASKETBALL_EVENT);
  const eb16 = jersey(b16, [1, 3, 4, 7, 10, 12].map(i => schools[i]), 'U16 Boys');
  roundRobin(eb16).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const d = addDays(day, ri < 3 ? -16 : -9), slot = (ri % 3) * 3 + i, mins = 15 * 60 + slot * 45;
    const fid = bbFixture(b16, h, a, dubai(d, `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`), `Court ${1 + (i % 2)}`, umpire());
    playBasketball(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, 8); played++;
  }));
  const b19 = comp('U19 Boys Basketball', 'basketball', { ...BASKETBALL, periodMinutes: 10 }, 'U19 Boys', BASKETBALL_EVENT);
  const eb19 = jersey(b19, [schools[0], schools[5], schools[8], schools[13]], 'U19 Boys');
  roundRobin(eb19).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const d = ri < 2 ? addDays(day, -5 + ri) : day;
    const fid = bbFixture(b19, h, a, dubai(d, ri < 2 ? '17:30' : ['13:30', '15:00'][i]), `Court ${i + 1}`, ri === 2 && i === 0 ? ref01 : umpire());
    if (ri < 2) { playBasketball(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, 10); played++; }
  }));
  m.events = [...(m.events ?? []), BASKETBALL_EVENT]; save();

  // Football: U14 Boys league of 6 (all played); U16 Boys 8 schools, two pools and semi-finals played (one semi level
  // at full time and decided on penalties), the final and 3rd place on the tournament day.
  const fbSheets = (fid: number, list: Entry[]) => { for (const e of list) e.names.forEach((n, i) =>
    run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', fid, e.team, i + 1, n, i < 11 ? 1 : 0)); };
  const f14 = comp('U14 Boys Football', 'football', { ...FOOTBALL, periodMinutes: 25 }, 'U14 Boys', FOOTBALL_EVENT);
  const ef14 = enter(f14, [0, 2, 5, 8, 11, 14].map(i => schools[i]), 'U14 Boys', false, 16);
  roundRobin(ef14).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const d = addDays(day, ri < 3 ? -15 : -8), slot = (ri % 3) * 3 + i, mins = 14 * 60 + slot * 30;
    const fid = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour) VALUES (?,?,?,?,?,?,?,?)',
      f14, h.team, a.team, dubai(d, `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`), `Pitch ${1 + (i % 3)}`, umpire(), h.colour, a.colour).lastInsertRowid);
    fbSheets(fid, [h, a]); playFootball(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, { half: 25 }); played++;
  }));
  const f16 = comp('U16 Boys Football', 'football', { ...FOOTBALL, periodMinutes: 30 }, 'U16 Boys', FOOTBALL_EVENT);
  const ef16 = enter(f16, [1, 3, 4, 6, 9, 10, 12, 15].map(i => schools[i]), 'U16 Boys', false, 16);
  const fbBy = new Map(ef16.map(e => [e.team, e]));
  setUpPools(f16, 2, true);
  generatePoolMatches(f16, { start: dubai(addDays(day, -6), '08:30'), slotMinutes: 70, pitches: 2, pitchNames: ['Pitch 1', 'Pitch 2'] });
  createKnockouts(f16, { format: 'straight', size: 4, third: true, drop: false, cups: [], start: dubai(addDays(day, -6), '15:30'), slotMinutes: 75, pitches: 2, pitchNames: ['Pitch 1', 'Pitch 2'], finalMinutes: null });
  const fbPlay = (where: string, knockout: boolean) => { let k = 0; for (const x of all(`SELECT id, home_team_id, away_team_id FROM fixtures WHERE competition_id = ? AND status = 'scheduled' AND ${where} ORDER BY kickoff`, f16)) {
    run('UPDATE fixtures SET referee_id = ?, home_colour = ?, away_colour = ? WHERE id = ?', umpire(), fbBy.get(x.home_team_id)!.colour, fbBy.get(x.away_team_id)!.colour, x.id);
    if (!one('SELECT 1 AS k FROM team_sheets WHERE fixture_id = ?', x.id)) fbSheets(x.id, [fbBy.get(x.home_team_id)!, fbBy.get(x.away_team_id)!]);
    // The first semi-final is level at full time and goes to penalties; the other is decided in normal time.
    let tries = 0;
    do {
      run('DELETE FROM match_events WHERE fixture_id = ?', x.id);
      playFootball(x.id, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', x.id).referee_id, { half: 30, knockout, level: knockout && k === 0 });
    } while (knockout && k > 0 && (() => { const g = all(`SELECT team, COUNT(*) AS n FROM match_events WHERE fixture_id = ? AND type = 'score' GROUP BY team`, x.id); return (g[0]?.n ?? 0) === (g[1]?.n ?? 0) && g.length !== 1; })() && tries++ < 8);
    k++; played++;
  } };
  fbPlay(`COALESCE(stage, 'pool') = 'pool'`, false);
  advance(f16);
  const fsemis = all(`SELECT fixture_id FROM ko_matches WHERE competition_id = ? AND round = 1 AND fixture_id IS NOT NULL ORDER BY id`, f16).map(x => x.fixture_id);
  if (fsemis.length) fbPlay(`id IN (${fsemis.join(',')})`, true);
  advance(f16);
  all(`SELECT id, label, fixture_id FROM ko_matches WHERE competition_id = ? AND round > 1 ORDER BY place`, f16).forEach((k, i) => {
    const kickoff = dubai(day, i === 0 ? '16:30' : '15:00');
    run('UPDATE ko_matches SET kickoff = ?, venue = ? WHERE id = ?', kickoff, 'Pitch 1', k.id);
    if (k.fixture_id) {
      const x = one('SELECT home_team_id, away_team_id FROM fixtures WHERE id = ?', k.fixture_id);
      run('UPDATE fixtures SET kickoff = ?, venue = ?, referee_id = ?, home_colour = ?, away_colour = ? WHERE id = ?', kickoff, 'Pitch 1', i === 0 ? ref01 : umpire(),
        fbBy.get(x.home_team_id)?.colour ?? null, fbBy.get(x.away_team_id)?.colour ?? null, k.fixture_id);
      if (!one('SELECT 1 AS k FROM team_sheets WHERE fixture_id = ?', k.fixture_id)) fbSheets(k.fixture_id, [fbBy.get(x.home_team_id)!, fbBy.get(x.away_team_id)!]);
    }
  });
  m.events = [...(m.events ?? []), FOOTBALL_EVENT]; save();

  // Cricket: U13 Boys 10 overs a side, a league of 6 (all played); U15 Boys T20, 4 schools, two rounds played.
  const ckSheets = (fid: number, list: Entry[]) => { for (const e of list) e.names.forEach((n, i) =>
    run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', fid, e.team, i + 1, n, i < 11 ? 1 : 0)); };
  const ckFixture = (cid: number, h: Entry, a: Entry, kickoff: string, venue: string, ump: number) => {
    const fid = Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour) VALUES (?,?,?,?,?,?,?,?)',
      cid, h.team, a.team, kickoff, venue, ump, '#f4f4f4', '#f4f4f4').lastInsertRowid);
    ckSheets(fid, [h, a]); return fid;
  };
  const c13 = comp('U13 Boys Cricket', 'cricket', { ...CRICKET, overs: 10, periodMinutes: 40 }, 'U13 Boys', CRICKET_EVENT);
  const ec13 = enter(c13, [2, 4, 6, 9, 11, 13].map(i => schools[i]), 'U13 Boys', false, 13);
  roundRobin(ec13).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const d = addDays(day, -20 + ri * 3), mins = 8 * 60 + i * 100;
    const fid = ckFixture(c13, h, a, dubai(d, `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`), `Oval ${1 + (i % 2)}`, umpire());
    playCricket(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, 10); played++;
  }));
  const c15 = comp('U15 Boys Cricket', 'cricket', { ...CRICKET, overs: 20, periodMinutes: 80 }, 'U15 Boys', CRICKET_EVENT);
  const ec15 = enter(c15, [0, 5, 7, 12].map(i => schools[i]), 'U15 Boys', false, 13);
  roundRobin(ec15).forEach((pairs, ri) => pairs.forEach(([h, a], i) => {
    const d = ri < 2 ? addDays(day, -12 + ri * 6) : day;
    const fid = ckFixture(c15, h, a, dubai(d, i === 0 ? '08:00' : '12:00'), `Oval ${i + 1}`, ri === 2 && i === 0 ? ref01 : umpire());
    if (ri < 2) { playCricket(fid, seed++, one('SELECT referee_id FROM fixtures WHERE id = ?', fid).referee_id, 20); played++; }
  }));
  m.events = [...(m.events ?? []), CRICKET_EVENT]; save();

  // Athletics and swimming: final placings only.
  const placings = (cid: number, list: typeof schools) => list.forEach((s, i) =>
    run('INSERT INTO placings (competition_id, club_id, place, by_whom, updated_at) VALUES (?,?,?,?,?)', cid, s.id, i + 1, 'demo', nowIso()));
  const shuffled = (n: number) => [...schools].sort(() => rand() - 0.5).slice(0, n);
  placings(comp('Athletics: U14 Championships', 'other', { ...RUGBY_SEVENS }, 'U14', null, 'Athletics'), shuffled(10));
  placings(comp('Athletics: U16 Championships', 'other', { ...RUGBY_SEVENS }, 'U16', null, 'Athletics'), shuffled(10));
  placings(comp('Swimming: Inter-school Gala', 'other', { ...RUGBY_SEVENS }, 'Open', null, 'Swimming'), shuffled(8));
  return { body: SCHOOLS_BODY.name, played, netballFinal: finals.length ? 'U16 Girls final on the tournament day, umpired by demo.ref01' : null };
}

/** One more netball (or basketball) match today, recorded by demo.ref01 on the app (for a live demo). */
export function addNetballToday(m: Made, hhmm?: string, sport: 'netball' | 'basketball' | 'football' | 'cricket' = 'netball') {
  const comp = one(`SELECT id FROM competitions WHERE name = ? AND id IN (${m.competitions.map(Number).join(',') || 'NULL'})`, ({ basketball: 'U19 Boys Basketball', football: 'U14 Boys Football', cricket: 'U13 Boys Cricket', netball: 'U19 Girls Netball' })[sport]);
  const ref = one(`SELECT id FROM officials WHERE email = 'demo.ref01@example.com'`);
  if (!comp || !ref) throw new Error('The schools demo is missing. Run: node src/demo-week.ts remove, then add.');
  const teams = all('SELECT id, name FROM teams WHERE competition_id = ? ORDER BY id LIMIT 2', comp.id);
  const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
  const when = hhmm ? dubai(today, hhmm) : new Date(Math.ceil((Date.now() + 25 * 60_000) / 300_000) * 300_000).toISOString();
  const fid = Number(run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, home_colour, away_colour) VALUES (?,?,?,?, 'Court 1', ?, ?, ?)`,
    comp.id, teams[0].id, teams[1].id, when, ref.id, ({ basketball: '#c2410c', football: '#1e5bd6', cricket: '#f4f4f4', netball: '#6d2fa6' })[sport], ({ basketball: '#1e5bd6', football: '#f4f4f4', cricket: '#f4f4f4', netball: '#f2b705' })[sport]).lastInsertRowid);
  // The same squads as their earlier match.
  for (const t of teams) {
    const prev = one('SELECT fixture_id FROM team_sheets WHERE team_id = ? ORDER BY fixture_id LIMIT 1', t.id);
    if (prev) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) SELECT ?, team_id, shirt, player_name, starter FROM team_sheets WHERE fixture_id = ? AND team_id = ?', fid, prev.fixture_id, t.id);
  }
  return { fixtureId: fid, match: `${teams[0].name} v ${teams[1].name}`, kickoff: when };
}
