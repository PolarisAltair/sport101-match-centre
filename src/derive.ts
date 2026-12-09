// Everything the site shows is derived from the match event log.
import { all, one } from './db.ts';
import { ballRuns, innings, nrrPart } from './cricket.ts';
import { normaliseRules, applySetup, shootoutPeriod, type Ruleset, type ScoreKind, type CardColour } from './ruleset.ts';

export interface FixtureRow {
  id: number; competition_id: number; competition: string; season: string; ruleset: string;
  kickoff: string; venue: string | null; status: string;
  home_team_id: number; away_team_id: number; home: string; away: string;
  home_short: string; away_short: string;
  referee_id: number | null; referee: string | null;
  fourth_official_id: number | null; fourth_official: string | null;
  fifth_official_id: number | null; fifth_official: string | null; recorded_by: string | null; manual_entry: number;
  ar1_id: number | null; ar1: string | null; ar2_id: number | null; ar2: string | null;   // assistant referees
  coach_id: number | null; coach: string | null;   // referee coach (internal: not shown publicly)
  referee_notes: string | null; submitted_at: string | null;
  home_colour: string | null; away_colour: string | null; recorder_device: string | null; stats_user_id?: number | null;
  public_names: string | null;   // competition setting: full | initials | numbers
  pool: string | null; stage: string | null;   // pool name when both teams are in the same pool
  ko: string | null; period_minutes: number | null;   // knockout label (e.g. Cup Final) and match half length
}

const FIXTURE_SQL = `
SELECT f.*, c.name AS competition, c.season, c.ruleset, c.public_names,
  ht.name AS home, at.name AS away, hc.short AS home_short, ac.short AS away_short,
  o.name AS referee, (SELECT name FROM officials o4 WHERE o4.id = f.fourth_official_id) AS fourth_official, (SELECT name FROM officials o5 WHERE o5.id = f.fifth_official_id) AS fifth_official,
  (SELECT name FROM officials x1 WHERE x1.id = f.ar1_id) AS ar1, (SELECT name FROM officials xc WHERE xc.id = f.coach_id) AS coach, (SELECT name FROM officials x2 WHERE x2.id = f.ar2_id) AS ar2, CASE WHEN COALESCE(f.stage, 'pool') = 'pool' AND ht.pool_id = at.pool_id THEN hp.name END AS pool,
  (SELECT k.label FROM ko_matches k WHERE k.fixture_id = f.id) AS ko
FROM fixtures f
JOIN competitions c ON c.id = f.competition_id
JOIN teams ht ON ht.id = f.home_team_id JOIN clubs hc ON hc.id = ht.club_id
JOIN teams at ON at.id = f.away_team_id JOIN clubs ac ON ac.id = at.club_id
LEFT JOIN officials o ON o.id = f.referee_id
LEFT JOIN pools hp ON hp.id = ht.pool_id`;

/** Extra time was played (a football penalty shootout on its own is not extra time). */
export const playedExtraTime = (tl: { period: number }[], rules: Ruleset) => tl.some(e => e.period > rules.periods && !(rules.sport === 'football' && e.period === shootoutPeriod(rules)));
/** A knockout match (cup, plate, final, play-off…): only these go to extra time and golden try when level. Pool and league matches can be drawn. */
export const isKnockout = (f: { ko?: string | null; stage?: string | null }) => !!f.ko || (f.stage ?? 'pool') !== 'pool';
export const getFixture = (id: number) => one<FixtureRow>(`${FIXTURE_SQL} WHERE f.id = ?`, id);
export const listFixtures = (where = '1=1', ...p: any[]) =>
  all<FixtureRow>(`${FIXTURE_SQL} WHERE ${where} ORDER BY f.kickoff`, ...p);
/** How player names may appear publicly (youth competitions hide full names). */
export const NAME_MODES: Record<string, string> = {
  full: 'Full names',
  initials: 'First name and initial (e.g. Ahmed K.) — for youth',
  numbers: 'Shirt numbers only — no names',
};
/** A player's name as the public site and public PDF may show it; null means show the shirt number only. */
export function shownName(name: string | null | undefined, mode: string | null | undefined): string | null {
  if (!name) return null;
  if (mode === 'numbers') return null;
  if (mode === 'initials') {
    const parts = name.trim().split(/\s+/);
    return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
  }
  return name;
}

/** The competition's rules. */
/** Competition rules, with this match's own half length if it has one (e.g. longer finals). */
export const rulesOf = (f: { ruleset: string; period_minutes?: number | null }) => {
  const r = normaliseRules(JSON.parse(f.ruleset));
  return f.period_minutes ? { ...r, periodMinutes: f.period_minutes } : r;
};

/** The rules used in this match: competition rules plus the referee's setup (7s/15s, half length). */
export function matchRules(f: FixtureRow): Ruleset {
  const rows = all(`SELECT id, data FROM match_events WHERE fixture_id = ? AND type IN ('setup', 'void') ORDER BY period, clock_ms, at, seq`, f.id);
  const voided = new Set(rows.map(r => JSON.parse(r.data).target).filter(Boolean));
  const setup = rows.filter(r => !voided.has(r.id) && !JSON.parse(r.data).target).map(r => JSON.parse(r.data)).pop();
  return applySetup(rulesOf(f), setup);
}

export interface TimelineEvent {
  id: string; seq: number; type: string; team: 'home' | 'away' | null; player: number | null;
  playerName: string | null; data: any; period: number; clockMs: number; at: string; points: number;
}

export function sheet(fixtureId: number, teamId: number) {
  return all<{ shirt: number; player_name: string; starter: number }>(
    'SELECT shirt, player_name, starter FROM team_sheets WHERE fixture_id = ? AND team_id = ? ORDER BY shirt',
    fixtureId, teamId);
}

/** The referee has blown full time (the match record ends) but not yet submitted the report: still "live" until then. */
export const fullTimeBlown = (f: FixtureRow, tl?: TimelineEvent[]) => f.status === 'live' && (tl ?? timeline(f)).some(e => e.type === 'match_end');
export function timeline(f: FixtureRow): TimelineEvent[] {
  const rules = matchRules(f);
  const rows = all(`SELECT * FROM match_events WHERE fixture_id = ? ORDER BY period, clock_ms, at, seq`, f.id);
  const voided = new Set(rows.filter(r => r.type === 'void').map(r => JSON.parse(r.data).target));
  const names = {
    home: new Map(sheet(f.id, f.home_team_id).map(s => [s.shirt, s.player_name])),
    away: new Map(sheet(f.id, f.away_team_id).map(s => [s.shirt, s.player_name])),
  };
  // Times changed by the recorder before submitting: the target takes the latest one (the stored time is updated too).
  const retimed = new Map<string, number>();
  for (const r of rows.filter(r => r.type === 'retime').sort((a, b) => a.seq - b.seq)) { const d = JSON.parse(r.data); retimed.set(d.target, Math.round(d.clockMs)); }
  return rows.filter(r => r.type !== 'void' && r.type !== 'retime' && !voided.has(r.id)).map(r => retimed.has(r.id) ? { ...r, clock_ms: retimed.get(r.id) } : r)
    .sort((a, b) => a.period - b.period || a.clock_ms - b.clock_ms || String(a.at).localeCompare(String(b.at)) || a.seq - b.seq).map(r => {
    const data = JSON.parse(r.data);
    const team = r.team as 'home' | 'away' | null;
    // Football own goal: the goal counts for one team, the player is on the other.
    const nameTeam = team && data.og ? (team === 'home' ? 'away' : 'home') : team;
    return {
      id: r.id, seq: r.seq, type: r.type, team, player: r.player,
      playerName: nameTeam && r.player != null ? names[nameTeam].get(r.player) ?? null : null,
      data, period: r.period, clockMs: r.clock_ms, at: r.at,
      points: r.type === 'score' ? rules.scoring[data.kind as ScoreKind] ?? 0 : r.type === 'ball' ? ballRuns(data) : 0,
    };
  });
}

export function summary(f: FixtureRow, tl = timeline(f)) {
  // Netball: shots at goal (goals and Super Shots scored, plus misses) for the shooting percentage.
  // Football: kicks from the penalty mark (shootout) decide a level knockout match; they never count in the score.
  const s = { home: 0, away: 0, homeTries: 0, awayTries: 0, homeShots: 0, awayShots: 0, homeMade: 0, awayMade: 0,
    pens: null as null | { home: number; away: number }, won: null as null | 'home' | 'away' };
  for (const e of tl) {
    if (!e.team) continue;
    if (e.type === 'shootout') { s.pens ??= { home: 0, away: 0 }; if (e.data.scored) s.pens[e.team]++; continue; }
    if (e.type === 'ball') { s[e.team] += e.points; continue; }   // cricket: runs
    if (e.type === 'shot_missed') { e.team === 'home' ? s.homeShots++ : s.awayShots++; continue; }
    if (e.type !== 'score') continue;
    s[e.team] += e.points;
    if (e.data.kind === 'try' || e.data.kind === 'penalty_try') e.team === 'home' ? s.homeTries++ : s.awayTries++;
    if (e.data.kind === 'goal' || e.data.kind === 'super_shot') e.team === 'home' ? (s.homeShots++, s.homeMade++) : (s.awayShots++, s.awayMade++);
  }
  s.won = s.home > s.away ? 'home' : s.away > s.home ? 'away' : s.pens && s.pens.home !== s.pens.away ? (s.pens.home > s.pens.away ? 'home' : 'away') : null;
  return s;
}

export function fmtClock(period: number, ms: number, rules: Ruleset) {
  // Display as cumulative match minutes, e.g. 40+3 in added time. Extra time continues the count (7s: 15', 16'…).
  const extra = period > rules.periods, et = rules.extraTimeMinutes ?? (rules.format === '7s' ? 5 : 10);
  const len = extra ? et : rules.periodMinutes;
  const base = extra ? rules.periods * rules.periodMinutes + (period - rules.periods - 1) * et : (period - 1) * rules.periodMinutes;
  const min = Math.floor(ms / 60000);
  if (min >= len) return `${base + len}+${min - len + 1}'`;
  return `${base + min + 1}'`;
}

/** "Kick-off", "Half time", "Extra time 1 starts"… for the match record. */
/** Basketball shooting for one team: field goals (2s and 3s), 3-pointers and free throws, made / attempted. */
export function shooting(tl: TimelineEvent[], team: 'home' | 'away') {
  const r = { fg: [0, 0], three: [0, 0], ft: [0, 0] };
  for (const e of tl) {
    if (e.team !== team) continue;
    const kind = e.type === 'score' ? e.data.kind : e.type === 'shot_missed' ? e.data.shot : null, made = e.type === 'score' ? 1 : 0;
    if (kind === 'two' || kind === 'three') { r.fg[0] += made; r.fg[1]++; }
    if (kind === 'three') { r.three[0] += made; r.three[1]++; }
    if (kind === 'free_throw' || kind === 'ft') { r.ft[0] += made; r.ft[1]++; }
  }
  return r;
}

/** Basketball box score for one team: per shirt, points, field goals, 3-pointers, free throws (made, attempted), fouls. */
export function boxScore(f: FixtureRow, tl: TimelineEvent[], team: 'home' | 'away') {
  const rows = new Map<number, { shirt: number; name: string | null; pts: number; fg: number[]; three: number[]; ft: number[]; pf: number }>();
  const of = (n: number, name: string | null = null) => rows.get(n) ?? (rows.set(n, { shirt: n, name, pts: 0, fg: [0, 0], three: [0, 0], ft: [0, 0], pf: 0 }), rows.get(n)!);
  for (const p of sheet(f.id, team === 'home' ? f.home_team_id : f.away_team_id)) of(p.shirt, p.player_name);
  for (const e of tl) {
    if (e.team !== team || e.player == null) continue;
    const k = e.type === 'score' ? e.data.kind : e.type === 'shot_missed' ? e.data.shot : null, x = of(e.player), made = e.type === 'score' ? 1 : 0;
    if (e.type === 'score') x.pts += e.points;
    if (k === 'two' || k === 'three') { x.fg[0] += made; x.fg[1]++; }
    if (k === 'three') { x.three[0] += made; x.three[1]++; }
    if (k === 'free_throw' || k === 'ft') { x.ft[0] += made; x.ft[1]++; }
    if (e.type === 'foul') x.pf++;
  }
  return [...rows.values()].sort((a, b) => a.shirt - b.shirt);
}

export function periodText(type: 'period_start' | 'period_end', period: number, rules: Ruleset) {
  if (rules.sport === 'cricket') return type === 'period_start' ? (period === 1 ? 'First innings' : 'Second innings') : period === 1 ? 'Innings break' : 'End of the second innings';
  if (rules.sport === 'football') {
    if (period === shootoutPeriod(rules)) return type === 'period_start' ? 'Penalty shootout' : 'End of the shootout';
    if (period > rules.periods) return type === 'period_start' ? `Extra time ${period === rules.periods + 1 ? 'first' : 'second'} half starts` : period === rules.periods + 1 ? 'Extra time: half time' : 'End of extra time';
    if (type === 'period_start') return period === 1 ? 'Kick-off' : 'Second half starts';
    return period === 1 ? 'Half time' : 'End of normal time';
  }
  if (rules.sport === 'basketball') {
    if (period > rules.periods) return type === 'period_start' ? `Overtime ${period - rules.periods > 1 ? period - rules.periods + ' ' : ''}starts` : `End of overtime${period - rules.periods > 1 ? ' ' + (period - rules.periods) : ''}`;
    if (type === 'period_start') return period === 1 ? 'Tip-off' : `Quarter ${period} starts`;
    return period === 2 ? 'Half time' : `End of quarter ${period}`;
  }
  if (rules.sport === 'netball' && period <= rules.periods) {
    if (type === 'period_start') return period === 1 ? 'First centre pass' : `Quarter ${period} starts`;
    return ['Quarter time', 'Half time', 'Three-quarter time', 'End of quarter 4'][period - 1] ?? `End of quarter ${period}`;
  }
  if (period > rules.periods) return `${type === 'period_start' ? 'Extra time' : 'End of extra time'} ${period - rules.periods}${type === 'period_start' ? ' starts' : ''}`;
  if (type === 'period_start') return period === 1 ? 'Kick-off' : rules.periods === 2 ? 'Second half starts' : `Period ${period} starts`;
  return period === 1 && rules.periods === 2 ? 'Half time' : period === rules.periods ? 'End of normal time' : `End of period ${period}`;
}

export interface StandingRow {
  teamId: number; team: string; short: string; p: number; w: number; d: number; l: number;
  pf: number; pa: number; tf: number; ta: number; bp: number; pts: number;
  /** Cricket: net run rate (runs a over scored minus runs a over conceded). */
  nrr?: number;
  /** Still level after every tie-breaker: decided by a coin toss or the organiser. */
  tied?: boolean;
}

/**
 * League or pool table. With poolId, only that pool's teams and the pool matches between them count.
 * Sevens (3/2/1) tables use World Rugby's tournament tie-breakers: match points, then the match between
 * two tied teams, points difference, tries difference, points scored, tries scored. League tables:
 * points, points difference, points scored.
 */
export function standings(competitionId: number, poolId?: number): StandingRow[] {
  const comp = one('SELECT * FROM competitions WHERE id = ?', competitionId);
  if (!comp) return [];
  const compRules = normaliseRules(JSON.parse(comp.ruleset)), L = compRules.league, ck = compRules.sport === 'cricket';
  const runRate = new Map<number, { rf: number; of: number; ra: number; ob: number }>();
  const sevens = L.win === 3 && L.draw === 2 && L.loss === 1;
  const table = new Map<number, StandingRow>();
  for (const t of all(`SELECT t.id, t.name, c.short FROM teams t JOIN clubs c ON c.id = t.club_id WHERE competition_id = ? ${poolId ? 'AND t.pool_id = ?' : ''}`,
    competitionId, ...(poolId ? [poolId] : [])))
    table.set(t.id, { teamId: t.id, team: t.name, short: t.short, p: 0, w: 0, d: 0, l: 0, pf: 0, pa: 0, tf: 0, ta: 0, bp: 0, pts: 0 });
  const h2h = new Map<string, number>();   // "a-b" -> points difference for a against b
  for (const f of listFixtures(`f.competition_id = ? AND f.status = 'submitted' AND COALESCE(f.stage, 'pool') = 'pool'`, competitionId)) {
    if (!table.has(f.home_team_id) || !table.has(f.away_team_id)) continue;
    const s = summary(f);
    if (ck) {   // net run rate: each side's runs and overs, batting and bowling
      const r = matchRules(f);
      for (const i of innings(timeline(f), r)) {
        const bat = i.team === 'home' ? f.home_team_id : f.away_team_id, bowl = i.team === 'home' ? f.away_team_id : f.home_team_id, x = nrrPart(i, r);
        const a = runRate.get(bat) ?? { rf: 0, of: 0, ra: 0, ob: 0 }, b = runRate.get(bowl) ?? { rf: 0, of: 0, ra: 0, ob: 0 };
        a.rf += x.runs; a.of += x.overs; b.ra += x.runs; b.ob += x.overs; runRate.set(bat, a); runRate.set(bowl, b);
      }
    }
    h2h.set(`${f.home_team_id}-${f.away_team_id}`, (h2h.get(`${f.home_team_id}-${f.away_team_id}`) ?? 0) + s.home - s.away);
    h2h.set(`${f.away_team_id}-${f.home_team_id}`, (h2h.get(`${f.away_team_id}-${f.home_team_id}`) ?? 0) + s.away - s.home);
    const sides = [[f.home_team_id, s.home, s.away, s.homeTries, s.awayTries], [f.away_team_id, s.away, s.home, s.awayTries, s.homeTries]] as const;
    for (const [id, pf, pa, tf, ta] of sides) {
      const r = table.get(id)!;
      r.p++; r.pf += pf; r.pa += pa; r.tf += tf; r.ta += ta;
      if (pf > pa) { r.w++; r.pts += L.win; } else if (pf === pa) { r.d++; r.pts += L.draw; } else {
        r.l++; r.pts += L.loss;
        if (pa - pf <= L.losingBonusWithin) { r.bp += L.losingBonusPoints; r.pts += L.losingBonusPoints; }
      }
      if (tf >= L.tryBonusAt) { r.bp += L.tryBonusPoints; r.pts += L.tryBonusPoints; }
    }
  }
  const rows = [...table.values()];
  if (ck) for (const r of rows) { const x = runRate.get(r.teamId); r.nrr = x && x.of && x.ob ? x.rf / x.of - x.ra / x.ob : 0; }
  const after = (a: StandingRow, b: StandingRow) => ck ? (b.nrr ?? 0) - (a.nrr ?? 0) : sevens
    ? (b.pf - b.pa) - (a.pf - a.pa) || (b.tf - b.ta) - (a.tf - a.ta) || b.pf - a.pf || b.tf - a.tf
    : (b.pf - b.pa) - (a.pf - a.pa) || b.pf - a.pf;
  const level = new Map<number, number>();
  for (const r of rows) level.set(r.pts, (level.get(r.pts) ?? 0) + 1);
  const cmp = (a: StandingRow, b: StandingRow) => {
    if (b.pts !== a.pts) return b.pts - a.pts;
    // Head-to-head decides only when exactly two teams are level on points (World Rugby 7s).
    if (sevens && level.get(a.pts) === 2) { const d = h2h.get(`${b.teamId}-${a.teamId}`) ?? 0; if (d) return d; }
    return after(a, b);
  };
  rows.sort((a, b) => cmp(a, b) || a.team.localeCompare(b.team));
  for (let i = 0; i < rows.length; i++) {
    const level2 = (j: number) => j >= 0 && j < rows.length && rows[j].p > 0 && cmp(rows[i], rows[j]) === 0;
    if (rows[i].p > 0 && (level2(i - 1) || level2(i + 1))) rows[i].tied = true;
  }
  return rows;
}

export interface CardRow {
  fixtureId: number; kickoff: string; match: string; team: string; player: number | null;
  playerName: string | null; colour: CardColour; reason: string | null; minute: string; referee: string | null;
}

export function cards(competitionId?: number): CardRow[] {
  const out: CardRow[] = [];
  const fixtures = competitionId ? listFixtures('f.competition_id = ? AND f.status != ?', competitionId, 'scheduled')
    : listFixtures(`f.status != 'scheduled'`);
  for (const f of fixtures) {
    const rules = matchRules(f);
    for (const e of timeline(f)) if (e.team && (e.type === 'card' || (e.type === 'foul' && e.data.kind !== 'personal'))) out.push({
      fixtureId: f.id, kickoff: f.kickoff, match: `${f.home} v ${f.away}`,
      team: e.team === 'home' ? f.home : f.away, player: e.player, playerName: shownName(e.playerName, f.public_names),
      colour: e.type === 'foul' ? e.data.kind : e.data.colour, reason: e.data.reason ?? null, minute: eventMinute(e, rules), referee: f.referee,
    });
  }
  return out.sort((a, b) => b.kickoff.localeCompare(a.kickoff));
}

/** Who records a match: 'referee', 'fourth' or 'fifth'. Older rows without a choice: the 4th official if one is set. */
export const recorderRole = (f: { recorded_by?: string | null; fourth_official_id?: number | null }) =>
  (f.recorded_by as 'referee' | 'fourth' | 'fifth' | null) ?? (f.fourth_official_id ? 'fourth' : 'referee');
/** The official whose device records the match. */
export const recorderId = (f: { recorded_by?: string | null; referee_id: number | null; fourth_official_id?: number | null; fifth_official_id?: number | null }) => {
  const r = recorderRole(f);
  return r === 'fourth' ? f.fourth_official_id ?? null : r === 'fifth' ? f.fifth_official_id ?? null : f.referee_id;
};
export const RECORDER_NAMES = { referee: 'Referee', fourth: '4th official', fifth: '5th official' } as const;

/** Match time in minutes and seconds ("23:41", "40:00+1:23"), for the referee and the scoring official. Quarters: time into the quarter. */
export function fmtClockSecs(period: number, ms: number, rules: Ruleset) {
  const mmss = (x: number) => { const t = Math.max(0, Math.floor(x / 1000)); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
  if (rules.sport === 'netball' || rules.sport === 'basketball') return `${period > rules.periods ? `OT${period - rules.periods}` : `Q${period}`} ${mmss(ms)}`;
  const extra = period > rules.periods, et = rules.extraTimeMinutes ?? (rules.format === '7s' ? 5 : 10);
  const len = (extra ? et : rules.periodMinutes) * 60000;
  const base = (extra ? rules.periods * rules.periodMinutes + (period - rules.periods - 1) * et : (period - 1) * rules.periodMinutes) * 60000;
  return ms > len ? `${mmss(base + len)}+${mmss(ms - len)}` : mmss(base + ms);
}
/** The minute shown for an event. A result entered after the match has no clock: only the minute the referee gave (cards), if any. */
export function eventMinute(e: { period: number; clockMs: number; data: any }, rules: Ruleset) {
  if (e.data?.manual) return e.data.minute ? `${e.data.minute}'` : '';
  if (rules.sport === 'football' && e.period === shootoutPeriod(rules)) return 'Pens';
  return fmtClock(e.period, e.clockMs, rules);
}
