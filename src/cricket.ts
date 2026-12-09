// Cricket (limited overs, MCC Laws): the scorer records every ball as a "ball" event, team = the batting side:
//   data: { striker, nonStriker, bowler, runs,          // runs off the bat
//           extra?: 'wd' | 'nb' | 'b' | 'lb', extraRuns?, // wide / no-ball: the 1-run penalty plus any runs ran
//           wicket?: { kind, out, fielder? } }           // out = the dismissed batter's number
// Innings are periods: 1 = first innings, 2 = second innings. Everything below is worked out from those balls.
import type { Ruleset } from './ruleset.ts';

export const WICKET_KINDS: Record<string, string> = { bowled: 'b', caught: 'c', lbw: 'lbw', run_out: 'run out', stumped: 'st', hit_wicket: 'hit wicket', retired: 'retired', obstructing: 'obstructing the field', timed_out: 'timed out' };
/** Dismissals credited to the bowler. */
const BOWLER_WICKET = new Set(['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket']);
export const EXTRA_KINDS = ['wd', 'nb', 'b', 'lb'] as const;

type Ev = { type: string; team: 'home' | 'away' | null; period: number; data: any };
export const isLegal = (d: any) => d.extra !== 'wd' && d.extra !== 'nb';
export const ballRuns = (d: any) => (Number(d.runs) || 0) + (Number(d.extraRuns) || 0);
/** Runs charged to the bowler: everything except byes and leg byes. */
const bowlerRuns = (d: any) => d.extra === 'b' || d.extra === 'lb' ? Number(d.runs) || 0 : ballRuns(d);
export const oversText = (balls: number, per = 6) => `${Math.floor(balls / per)}${balls % per ? `.${balls % per}` : ''}`;

export interface Innings {
  team: 'home' | 'away'; runs: number; wickets: number; balls: number; allOut: boolean; closed: boolean;
  extras: { wd: number; nb: number; b: number; lb: number; total: number };
  batting: { n: number; runs: number; balls: number; fours: number; sixes: number; out: null | { kind: string; bowler: number | null; fielder: number | null } }[];
  bowling: { n: number; balls: number; runs: number; wickets: number; maidens: number; wd: number; nb: number }[];
  fow: { wicket: number; runs: number; balls: number; out: number }[];
}

/** The innings of a match, from its events (voided ones already removed). */
export function innings(tl: Ev[], rules: Pick<Ruleset, 'squad'> & { overs?: number; ballsPerOver?: number }, battingFirst: 'home' | 'away' = 'home'): Innings[] {
  const per = rules.ballsPerOver ?? 6, players = rules.squad.starters;
  const out: Innings[] = [];
  for (const p of [1, 2]) {
    const balls = tl.filter(e => (e.type === 'ball' || (e.type === 'note' && e.data?.kind === 'ck_retired')) && e.period === p);
    const started = tl.some(e => e.type === 'period_start' && e.period === p) || balls.length;
    if (!started) continue;
    const team = (balls.find(e => e.type === 'ball')?.team ?? (p === 1 ? battingFirst : battingFirst === 'home' ? 'away' : 'home')) as 'home' | 'away';
    const inn: Innings = { team, runs: 0, wickets: 0, balls: 0, allOut: false, closed: tl.some(e => e.type === 'period_end' && e.period === p),
      extras: { wd: 0, nb: 0, b: 0, lb: 0, total: 0 }, batting: [], bowling: [], fow: [] };
    const bat = (n: number) => inn.batting.find(x => x.n === n) ?? (inn.batting.push({ n, runs: 0, balls: 0, fours: 0, sixes: 0, out: null }), inn.batting.at(-1)!);
    const bowl = (n: number) => inn.bowling.find(x => x.n === n) ?? (inn.bowling.push({ n, balls: 0, runs: 0, wickets: 0, maidens: 0, wd: 0, nb: 0 }), inn.bowling.at(-1)!);
    let overRuns = 0, overBalls = 0, overBowler: number | null = null;
    for (const e of balls) {
      if (e.type === 'note') { bat(Number(e.data.out)).out = { kind: 'retired', bowler: null, fielder: null }; continue; }   // retired not out
      const d = e.data, legal = isLegal(d), r = ballRuns(d);
      if (d.striker != null) bat(d.striker); if (d.nonStriker != null) bat(d.nonStriker);
      inn.runs += r;
      if (d.extra) { const x = d.extra as 'wd'; inn.extras[x] += Number(d.extraRuns) || 0; inn.extras.total += Number(d.extraRuns) || 0; }
      if (d.striker != null) {
        const b = bat(d.striker);
        if (d.extra !== 'wd') b.balls++;
        if (d.extra !== 'b' && d.extra !== 'lb' && d.extra !== 'wd') { b.runs += Number(d.runs) || 0; if (d.runs === 4 && !d.ran) b.fours++; if (d.runs === 6) b.sixes++; }
      }
      if (d.bowler != null) {
        const w = bowl(d.bowler);
        if (legal) w.balls++;
        w.runs += bowlerRuns(d);
        if (d.extra === 'wd') w.wd++; if (d.extra === 'nb') w.nb++;
        if (overBowler !== d.bowler) { overBowler = d.bowler; overRuns = 0; overBalls = 0; }
        overRuns += bowlerRuns(d); if (legal) overBalls++;
        if (overBalls === per) { if (overRuns === 0) w.maidens++; overRuns = 0; overBalls = 0; overBowler = null; }
      }
      if (legal) inn.balls++;
      if (d.wicket) {
        const k = String(d.wicket.kind);
        if (k !== 'retired') inn.wickets++;
        const o = bat(Number(d.wicket.out ?? d.striker));
        o.out = { kind: k, bowler: BOWLER_WICKET.has(k) ? d.bowler ?? null : null, fielder: d.wicket.fielder ?? null };
        if (d.bowler != null && BOWLER_WICKET.has(k)) bowl(d.bowler).wickets++;
        if (k !== 'retired') inn.fow.push({ wicket: inn.wickets, runs: inn.runs, balls: inn.balls, out: o.n });
      }
    }
    inn.allOut = inn.wickets >= players - 1;
    out.push(inn);
  }
  return out;
}

/** How the match stands or ended: "Falcons won by 23 runs", "won by 4 wickets", "Match tied", or the target. */
export function cricketResult(inn: Innings[], names: { home: string; away: string }, rules: { overs?: number; ballsPerOver?: number; squad: { starters: number } }, finished: boolean) {
  const [a, b] = inn, per = rules.ballsPerOver ?? 6, quota = (rules.overs ?? 20) * per;
  if (!a) return { text: '', winner: null as null | 'home' | 'away' };
  if (!b) return { text: finished ? 'No result' : `${names[a.team]} batting first`, winner: null };
  const target = a.runs + 1;
  if (b.runs >= target) { const left = rules.squad.starters - 1 - b.wickets; return { text: `${names[b.team]} won by ${left} wicket${left === 1 ? '' : 's'}${b.balls < quota ? ` (${quota - b.balls} ball${quota - b.balls === 1 ? '' : 's'} left)` : ''}`, winner: b.team }; }
  const over = finished || b.allOut || b.balls >= quota || b.closed;
  if (!over) return { text: `${names[b.team]} need ${target - b.runs} run${target - b.runs === 1 ? '' : 's'} from ${quota - b.balls} ball${quota - b.balls === 1 ? '' : 's'}`, winner: null };
  if (b.runs === a.runs) return { text: 'Match tied', winner: null };
  const by = a.runs - b.runs;
  return { text: `${names[a.team]} won by ${by} run${by === 1 ? '' : 's'}`, winner: a.team };
}

/** Net run rate inputs for one innings: runs, and overs as a number (all out counts as the full quota). */
export function nrrPart(i: Innings, rules: { overs?: number; ballsPerOver?: number }) {
  const per = rules.ballsPerOver ?? 6;
  return { runs: i.runs, overs: (i.allOut ? (rules.overs ?? 20) * per : i.balls) / per };
}
export const describeOut = (o: Innings['batting'][number]['out'], name: (n: number | null) => string) => {
  if (!o) return 'not out';
  switch (o.kind) {
    case 'bowled': return `b ${name(o.bowler)}`;
    case 'caught': return o.fielder != null && o.fielder === o.bowler ? `c & b ${name(o.bowler)}` : `c ${name(o.fielder)} b ${name(o.bowler)}`;
    case 'lbw': return `lbw b ${name(o.bowler)}`;
    case 'stumped': return `st ${name(o.fielder)} b ${name(o.bowler)}`;
    case 'hit_wicket': return `hit wicket b ${name(o.bowler)}`;
    case 'run_out': return o.fielder != null ? `run out (${name(o.fielder)})` : 'run out';
    case 'retired': return 'retired not out';
    default: return WICKET_KINDS[o.kind] ?? o.kind;
  }
};
