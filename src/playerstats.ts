// Player records for team staff: minutes played per match and season, scoring, discipline and medical history.
// Everything comes from the match record (append-only events) and the team sheets that link a shirt to a club player.
import { all, one } from './db.ts';
import { getFixture, timeline, matchRules, type FixtureRow, type TimelineEvent } from './derive.ts';
import { seasonStartYear, seasonLabel, siteSeasonStart } from './season.ts';
import { FINDINGS } from './hearings.ts';

type Side = 'home' | 'away';
export interface MatchLine {
  shirt: number; started: boolean; played: boolean; ms: number | null;   // ms null: result entered after the match (no times)
  tries: number; points: number;
  cards: { id: string; colour: string; reason: string | null; minute: number | null }[];
  subs: { id: string; kind: string; minute: number | null; cameBack: boolean }[];   // the player went off (injury, HIA, blood…)
}
interface Analysis { f: FixtureRow; totalMs: number | null; sides: Record<Side, Map<number, MatchLine>> }

const SUB_KIND: Record<string, string> = { tactical: 'Tactical', injury: 'Injury', hia: 'HIA', blood: 'Blood', front_row: 'Front row (nominated off)' };
export const subName = (k: string) => SUB_KIND[k] ?? k;
export const CARD_NAME: Record<string, string> = { yellow: 'Yellow', red20: '20-min red', red: 'Red' };

/** Minutes on the pitch for every shirt of both teams, worked out from kick-off, replacements and cards. */
export function analyse(f: FixtureRow, tl: TimelineEvent[] = timeline(f)): Analysis {
  const rules = matchRules(f);
  const manual = f.manual_entry === 1 || tl.some(e => e.data?.manual);
  const lens: number[] = [];
  for (const e of tl) if (e.type === 'period_end') lens[e.period - 1] = e.clockMs;
  const before = (p: number) => lens.slice(0, Math.max(0, p - 1)).reduce((a, b) => a + (b || 0), 0);
  const tOf = (e: TimelineEvent) => before(e.period) + e.clockMs;
  const last = tl.filter(e => e.type !== 'void').at(-1);
  const totalMs = manual || !tl.some(e => e.type === 'period_start') ? null : last ? (lens[last.period - 1] != null ? before(last.period + 1) : tOf(last)) : 0;   // ended: the halves' lengths; still live: up to the last event
  const sides = {} as Analysis['sides'];
  for (const side of ['home', 'away'] as Side[]) {
    const teamId = side === 'home' ? f.home_team_id : f.away_team_id;
    const lines = new Map<number, MatchLine>();
    const line = (shirt: number) => { let l = lines.get(shirt); if (!l) lines.set(shirt, l = { shirt, started: false, played: false, ms: manual ? null : 0, tries: 0, points: 0, cards: [], subs: [] }); return l; };
    for (const s of all<{ shirt: number; starter: number }>('SELECT shirt, starter FROM team_sheets WHERE fixture_id = ? AND team_id = ?', f.id, teamId)) {
      const l = line(s.shirt); l.started = !!s.starter; l.played = !!s.starter;
    }
    const on = new Map<number, number>();   // shirt → on the pitch since (match ms)
    const binned: { shirt: number; back: number }[] = [];
    const open = (shirt: number | null | undefined, t: number) => { if (shirt == null) return; const l = line(shirt); l.played = true; if (!on.has(shirt)) on.set(shirt, t); };
    const close = (shirt: number | null | undefined, t: number) => { if (shirt == null || !on.has(shirt)) return; const l = line(shirt); if (l.ms != null) l.ms += Math.max(0, t - on.get(shirt)!); on.delete(shirt); };
    const minute = (e: TimelineEvent) => manual ? (e.data?.minute ?? null) : Math.floor(tOf(e) / 60_000) + 1;
    const returned = new Set(tl.filter(e => e.type === 'sub' && e.team === side && e.data.kind === 'return').map(e => e.data.ref));
    let started = false;
    for (const e of tl) {
      const t = tOf(e);
      if (!manual) for (const b of binned.splice(0).sort((a, c) => a.back - c.back)) { if (b.back <= t) open(b.shirt, b.back); else binned.push(b); }
      if (!started && e.type === 'period_start') { started = true; for (const [shirt, l] of lines) if (l.started) open(shirt, t); }
      if (e.team !== side) continue;
      if (e.type === 'score' && e.player != null) { const l = line(e.player); l.points += rules.scoring[e.data.kind as keyof typeof rules.scoring] ?? 0; if (e.data.kind === 'try') l.tries++; }
      if (e.type === 'card' && e.player != null) {
        line(e.player).cards.push({ id: e.id, colour: e.data.colour, reason: e.data.reason ?? null, minute: minute(e) });
        if (manual) continue;
        close(e.player, t);
        const c = rules.cards[e.data.colour as keyof typeof rules.cards];
        if (c?.minutes && !c.replaceAfter) binned.push({ shirt: e.player, back: t + c.minutes * 60_000 });
      }
      if (e.type === 'sub') {
        if (e.data.kind === 'return') { close(e.data.off, t); open(e.data.on, t); continue; }
        if (e.data.off != null && (manual || on.has(e.data.off))) line(e.data.off).subs.push({ id: e.id, kind: e.data.kind, minute: minute(e), cameBack: returned.has(e.id) });
        close(e.data.off, t); open(e.data.on, t);
      }
    }
    if (totalMs != null) {
      for (const b of binned) if (b.back < totalMs) open(b.shirt, b.back);
      for (const shirt of [...on.keys()]) close(shirt, totalMs);
    }
    sides[side] = lines;
  }
  return { f, totalMs, sides };
}

export interface PlayerMatch extends MatchLine { f: FixtureRow; side: Side; opp: string; matchMs: number | null }
/** Every recorded match a player was in a team sheet for (any of the club's teams), newest first. */
export function playerMatches(playerId: number, cache = new Map<number, Analysis>()): PlayerMatch[] {
  const rows = all<{ fixture_id: number; team_id: number; shirt: number }>(
    `SELECT ts.fixture_id, ts.team_id, ts.shirt FROM team_sheets ts JOIN fixtures f ON f.id = ts.fixture_id
     WHERE ts.player_id = ? AND f.status != 'scheduled' ORDER BY f.kickoff DESC`, playerId);
  const out: PlayerMatch[] = [];
  for (const r of rows) {
    let a = cache.get(r.fixture_id);
    if (!a) { const f = getFixture(r.fixture_id); if (!f) continue; a = analyse(f); cache.set(r.fixture_id, a); }
    const side: Side = a.f.home_team_id === r.team_id ? 'home' : 'away';
    const l = a.sides[side].get(r.shirt); if (!l) continue;
    out.push({ ...l, f: a.f, side, opp: side === 'home' ? a.f.away : a.f.home, matchMs: a.totalMs });
  }
  return out;
}

export const seasonOf = (iso: string) => seasonStartYear(iso, siteSeasonStart());
export const seasonName = (y: number) => seasonLabel(y, siteSeasonStart());
/** Seasons with recorded matches for these players, newest first; always includes the current one. */
export function seasonsFor(matches: { f: FixtureRow }[]) {
  return [...new Set([seasonStartYear(new Date(), siteSeasonStart()), ...matches.map(m => seasonOf(m.f.kickoff))])].sort((a, b) => b - a);
}

export interface SeasonTotals { apps: number; starts: number; bench: number; unused: number; ms: number; possibleMs: number; timed: number; tries: number; points: number;
  yellow: number; red: number; hia: number; blood: number; injury: number }
export function totals(ms: PlayerMatch[]): SeasonTotals {
  const t: SeasonTotals = { apps: 0, starts: 0, bench: 0, unused: 0, ms: 0, possibleMs: 0, timed: 0, tries: 0, points: 0, yellow: 0, red: 0, hia: 0, blood: 0, injury: 0 };
  for (const m of ms) {
    if (!m.played) { t.unused++; continue; }
    t.apps++; m.started ? t.starts++ : t.bench++;
    if (m.ms != null && m.matchMs) { t.ms += m.ms; t.possibleMs += m.matchMs; t.timed++; }
    t.tries += m.tries; t.points += m.points;
    for (const c of m.cards) c.colour === 'yellow' ? t.yellow++ : t.red++;
    for (const s of m.subs) { if (s.kind === 'hia') t.hia++; if (s.kind === 'blood') t.blood++; if (s.kind === 'injury') t.injury++; }
  }
  return t;
}
export const mins = (ms: number) => Math.round(ms / 60_000);

/** Cards with the referee's report status and the hearing outcome. */
export function disciplineOf(ms: PlayerMatch[]) {
  return ms.flatMap(m => m.cards.map(c => {
    const rep = one<{ status: string }>('SELECT status FROM discipline_reports WHERE event_id = ?', c.id);
    const h = one<{ status: string; starts_at: string; finding: string | null; weeks: number | null; sanction: string | null }>('SELECT status, starts_at, finding, weeks, sanction FROM hearings WHERE event_id = ?', c.id);
    return { m, c, report: rep?.status ?? null, hearing: h ? { ...h, findingText: FINDINGS.find(([k]) => k === h.finding)?.[1] ?? null } : null };
  }));
}

/** HIA, blood and injury replacements (with the medic's HIA check), and every stand-down, cleared ones included. */
export function medicalOf(playerId: number, ms: PlayerMatch[]) {
  const events = ms.flatMap(m => m.subs.filter(s => ['hia', 'blood', 'injury'].includes(s.kind)).map(s => ({
    m, s, check: s.kind === 'hia' ? one<{ outcome: string; by_name: string | null; at: string }>('SELECT outcome, by_name, at FROM hia_checks WHERE event_id = ?', s.id) ?? null : null })));
  const downs = all<{ id: number; reason: string; note: string | null; starts_on: string; until: string; cleared_at: string | null; cleared_by: string | null; created_by: string | null; fixture_id: number | null }>(
    'SELECT * FROM stand_downs WHERE player_id = ? ORDER BY starts_on DESC', playerId);
  return { events, downs };
}

/** Matches in a season (by its start year; local dates). */
export const inSeason = (y: number) => (m: { f: FixtureRow }) => seasonOf(m.f.kickoff) === y;
