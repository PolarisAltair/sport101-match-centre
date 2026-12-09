// Knockout stage: one generator for every format (tiered cups, full placings, straight knockout,
// position finals, top-4 play-off). Each planned match says where its teams come from; when both are
// known a real fixture is created, so scoring, watches, reports and tables work as for any match.
import { all, one, run, tx } from './db.ts';
import { standings, summary, getFixture, type StandingRow } from './derive.ts';
import { poolsOf } from './pools.ts';

export interface KoMatch {
  id: number; competition_id: number; label: string; cup: string; round: number; place: number | null; sort: number;
  home_src: string; away_src: string; home_override: number | null; away_override: number | null; winner_override: number | null;
  kickoff: string | null; venue: string | null; referee_id: number | null; period_minutes: number | null; fixture_id: number | null;
}

export const koMatches = (competitionId: number) =>
  all<KoMatch>('SELECT * FROM ko_matches WHERE competition_id = ? ORDER BY sort', competitionId);

// ---------- Templates ----------

export const FORMATS = {
  tiered: { name: 'Tiered cups', help: 'Teams are split into cups by pool finish: Cup, Plate, Bowl, Shield. Optionally, first-round losers drop into the next cup.' },
  placings: { name: 'Full placings', help: 'Every team plays on to a final position (1st, 3rd, 5th, 7th…). Equal games for all: good for youth.' },
  straight: { name: 'Straight knockout', help: 'Only the top teams go through: quarter-finals, semi-finals and final, with an optional 3rd-place match.' },
  position: { name: 'Position finals', help: 'With two pools: 1st A v 1st B for the title, 2nd v 2nd for 3rd place, and so on.' },
  top4: { name: 'Top-4 play-off', help: 'After a league with no pools: semi-finals 1 v 4 and 2 v 3, then a final.' },
} as const;
export type FormatKey = keyof typeof FORMATS;

export interface KoOptions {
  format: FormatKey; size: number; third: boolean; drop: boolean; cups: string[];
  start: string; slotMinutes: number; pitches: number; pitchNames: string[]; finalMinutes: number | null;
}

/** Standard bracket order, so seed 1 meets seed 2 only in the final: 8 → 1,8,4,5,2,7,3,6. */
export function seedOrder(n: number): number[] {
  let order = [1, 2];
  while (order.length < n) { const m = order.length * 2; order = order.flatMap(s => [s, m + 1 - s]); }
  return order;
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const isPow2 = (n: number) => n >= 2 && (n & (n - 1)) === 0;
const roundName = (n: number) => n === 2 ? 'Final' : n === 4 ? 'SF' : n === 8 ? 'QF' : `R${n}`;

/** Every team's knockout entry point, strongest first: A1, B1, C1, A2, B2… or the league table. */
function seedSources(competitionId: number, size: number, onlyFirst: boolean): string[] {
  const pools = poolsOf(competitionId);
  if (!pools.length) {
    const n = one('SELECT COUNT(*) AS n FROM teams WHERE competition_id = ?', competitionId).n;
    return Array.from({ length: n }, (_, i) => `table:${i + 1}`);
  }
  const sizes = pools.map(p => one('SELECT COUNT(*) AS n FROM teams WHERE pool_id = ?', p.id).n as number);
  const levels: string[][] = [];
  for (let pos = 1; pos <= Math.max(0, ...sizes); pos++) levels.push(pools.filter((_, i) => sizes[i] >= pos).map(p => `pos:${p.id}:${pos}`));
  // A finishing position split across two brackets (or cut off) is ranked across pools: "best 2nd", "2nd-best 2nd"…
  const out: string[] = [];
  const total = onlyFirst ? size : levels.flat().length;
  for (const [i, level] of levels.entries()) {
    const start = out.length, end = start + level.length;
    if (start >= total) break;
    const split = Math.floor(start / size) !== Math.floor((end - 1) / size) || end > total;
    const take = Math.min(level.length, total - start);
    out.push(...(split ? Array.from({ length: take }, (_, k) => `best:${i + 1}:${k + 1}`) : level));
  }
  return out;
}

interface Planned { label: string; cup: string; round: number; place: number | null; prio: number; home: string; away: string; final: boolean }

/** Build the plan (no database writes): which matches, where their teams come from. */
export function planKnockouts(competitionId: number, o: Pick<KoOptions, 'format' | 'size' | 'third' | 'drop' | 'cups'>): Planned[] {
  const fmt = o.format;
  const size = fmt === 'position' ? 2 : fmt === 'top4' ? 4 : o.size;
  if (!isPow2(size)) throw new Error('Teams per bracket must be 2, 4, 8 or 16.');
  if (fmt === 'top4' && poolsOf(competitionId).length) throw new Error('the top-4 play-off is for a league without pools. Use a straight knockout of 4 instead.');
  if (fmt === 'position' && poolsOf(competitionId).length !== 2) throw new Error('position finals need exactly two pools.');
  const onlyFirst = fmt === 'straight' || fmt === 'top4';
  const seeds = seedSources(competitionId, size, onlyFirst);
  if (seeds.length < 2) throw new Error('enter at least two teams first.');
  const chunks: string[][] = [];
  for (let i = 0; i < seeds.length; i += size) chunks.push(seeds.slice(i, i + size));
  if (onlyFirst) chunks.splice(1);
  const last = chunks[chunks.length - 1];
  if (last.length < size) {
    if (last.length === 1) chunks.pop();      // one team left over: it has no knockout match
    else if (!isPow2(last.length)) throw new Error(`${seeds.length} teams don't split into brackets of ${size}. Try another size, or adjust the pools.`);
  }
  const cups = o.cups.length ? o.cups : ['Cup', 'Plate', 'Bowl', 'Shield', 'Trophy', 'Spoon'];
  const out: Planned[] = [];
  const used = new Set<string>();
  const add = (p: Planned) => { if (used.has(p.label)) throw new Error(`two matches would both be called ${p.label}.`); used.add(p.label); out.push(p); };

  // Single elimination: winners go on; losers stop, or (drop) form the next cup, or play for 3rd.
  const single = (cup: string, list: string[], round: number, place: number, dropCup: string | null) => {
    if (list.length === 2) { add({ label: `${cup} Final`, cup, round, place, prio: place, home: list[0], away: list[1], final: true }); return; }
    const rn = roundName(list.length), winners: string[] = [], losers: string[] = [];
    for (let i = 0; i < list.length; i += 2) {
      const label = `${cup} ${rn}${i / 2 + 1}`;
      add({ label, cup, round, place: null, prio: place, home: list[i], away: list[i + 1], final: false });
      winners.push(`W:${label}`); losers.push(`L:${label}`);
    }
    if (list.length === 4 && o.third) add({ label: `${cup} 3rd place`, cup, round: round + 1, place: place + 2, prio: place + 2, home: losers[0], away: losers[1], final: true });
    if (dropCup) single(dropCup, losers, round + 1, place + list.length / 2, null);
    single(cup, winners, round + 1, place, null);
  };
  // Full placings: winners play for the top places, losers for the places below, all the way down.
  const placings = (cup: string, list: string[], round: number, place: number) => {
    const tag = place === 1 ? '' : `${ordinal(place)} place `;
    if (list.length === 2) { add({ label: place === 1 ? 'Final' : `${ordinal(place)} place final`, cup, round, place, prio: place, home: list[0], away: list[1], final: true }); return; }
    const rn = roundName(list.length), winners: string[] = [], losers: string[] = [];
    for (let i = 0; i < list.length; i += 2) {
      const label = `${tag}${rn}${i / 2 + 1}`;
      add({ label, cup, round, place: null, prio: place, home: list[i], away: list[i + 1], final: false });
      winners.push(`W:${label}`); losers.push(`L:${label}`);
    }
    placings(cup, winners, round + 1, place);
    placings(cup, losers, round + 1, place + list.length / 2);
  };

  let placeBase = 1, cupIndex = 0;
  chunks.forEach((chunk, k) => {
    const ordered = seedOrder(chunk.length).map(s => chunk[s - 1]);
    if (fmt === 'placings' || fmt === 'position') {
      const label = fmt === 'position' ? 'Places' : chunks.length > 1 ? `Places ${placeBase}–${placeBase + chunk.length - 1}` : 'Knockout';
      placings(label, ordered, 1, placeBase);
    } else if (fmt === 'tiered' && o.drop && chunk.length > 2) {
      single(cups[cupIndex] ?? `Cup ${cupIndex + 1}`, ordered, 1, placeBase, cups[cupIndex + 1] ?? `Cup ${cupIndex + 2}`);
      cupIndex += 2;
    } else {
      single(onlyFirst ? 'Cup' : cups[cupIndex] ?? `Cup ${cupIndex + 1}`, ordered, 1, placeBase, null);
      cupIndex += 1;
    }
    placeBase += chunk.length;
    void k;
  });
  if (onlyFirst) for (const p of out) p.label = p.label.replace(/^Cup /, ''), p.cup = 'Knockout';
  // Labels changed: rewrite the W:/L: references to match.
  if (onlyFirst) for (const p of out) for (const k of ['home', 'away'] as const) p[k] = p[k].replace(/^([WL]):Cup /, '$1:');
  return out;
}

/** Create the knockout plan with times after the pool stage. Refused if one exists already. */
export function createKnockouts(competitionId: number, o: KoOptions): number {
  if (koMatches(competitionId).length) throw new Error('a knockout plan exists already. Delete it first to make a new one.');
  if (!Number.isInteger(o.slotMinutes) || o.slotMinutes < 5 || o.slotMinutes > 240) throw new Error('Minutes per match slot must be between 5 and 240.');
  if (!Number.isInteger(o.pitches) || o.pitches < 1 || o.pitches > 20) throw new Error('Choose between 1 and 20 pitches.');
  const plan = planKnockouts(competitionId, o);
  // Round by round; within a round the less important matches first, so the main final is last.
  const order = [...plan].sort((a, b) => a.round - b.round || b.prio - a.prio || Number(a.final) - Number(b.final));
  const t0 = Date.parse(o.start);
  let slot = 0, onPitch = 0, round = order[0]?.round;
  tx(() => order.forEach((m, sort) => {
    if (m.round !== round) { slot += onPitch ? 1 : 0; onPitch = 0; round = m.round; }   // a new round starts in a new slot
    const pitch = onPitch;
    run(`INSERT INTO ko_matches (competition_id, label, cup, round, place, sort, home_src, away_src, kickoff, venue, period_minutes) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      competitionId, m.label, m.cup, m.round, m.place, sort, m.home, m.away, new Date(t0 + slot * o.slotMinutes * 60_000).toISOString(),
      o.pitchNames[pitch] || (o.pitches > 1 ? `Pitch ${pitch + 1}` : null), m.final && m.place === 1 && o.finalMinutes ? o.finalMinutes : null);
    if (++onPitch >= o.pitches) { onPitch = 0; slot++; }
  }));
  advance(competitionId);
  return plan.length;
}

export function deleteKnockouts(competitionId: number) {
  const ids = koMatches(competitionId).map(m => m.fixture_id).filter((x): x is number => x != null);
  if (ids.some(id => one('SELECT 1 AS k FROM match_events WHERE fixture_id = ? LIMIT 1', id)))
    throw new Error('knockout matches have already been played.');
  tx(() => {
    run('DELETE FROM ko_matches WHERE competition_id = ?', competitionId);
    for (const id of ids) { run('DELETE FROM team_sheets WHERE fixture_id = ?', id); run('DELETE FROM fixtures WHERE id = ?', id); }
  });
}

// ---------- Resolving placeholders ----------

const poolDone = (poolId: number) => {
  const ids = all('SELECT id FROM teams WHERE pool_id = ?', poolId).map(t => t.id);
  if (ids.length < 2) return false;
  const inPool = `home_team_id IN (${ids.map(() => '?').join(',')}) AND away_team_id IN (${ids.map(() => '?').join(',')}) AND COALESCE(stage, 'pool') = 'pool'`;
  const c = one(`SELECT COUNT(*) AS n, SUM(status = 'submitted') AS done FROM fixtures WHERE ${inPool}`, ...ids, ...ids);
  return c.n > 0 && c.n === c.done;
};
const tableDone = (competitionId: number) => {
  const c = one(`SELECT COUNT(*) AS n, SUM(status = 'submitted') AS done FROM fixtures WHERE competition_id = ? AND COALESCE(stage, 'pool') = 'pool'`, competitionId);
  return c.n > 0 && c.n === c.done;
};
const byRecord = (a: StandingRow, b: StandingRow) =>
  b.pts - a.pts || (b.pf - b.pa) - (a.pf - a.pa) || (b.tf - b.ta) - (a.tf - a.ta) || b.pf - a.pf || b.tf - a.tf;

/** The team a source points to, or null while it isn't decided yet. */
export function resolve(competitionId: number, src: string, byLabel: Map<string, KoMatch>): number | null {
  const [kind, a, b] = src.split(':');
  if (kind === 'pos') return poolDone(Number(a)) ? standings(competitionId, Number(a))[Number(b) - 1]?.teamId ?? null : null;
  if (kind === 'table') return tableDone(competitionId) ? standings(competitionId)[Number(a) - 1]?.teamId ?? null : null;
  if (kind === 'best') {
    const pools = poolsOf(competitionId);
    if (!pools.every(p => poolDone(p.id))) return null;
    const rows = pools.map(p => standings(competitionId, p.id)[Number(a) - 1]).filter(Boolean).sort(byRecord);
    return rows[Number(b) - 1]?.teamId ?? null;
  }
  if (kind === 'W' || kind === 'L') {
    const m = byLabel.get(src.slice(2));
    const f = m?.fixture_id ? getFixture(m.fixture_id) : null;
    if (!m || !f || f.status !== 'submitted') return null;
    const s = summary(f);
    const winner = s.won === 'home' ? f.home_team_id : s.won === 'away' ? f.away_team_id
      : m.winner_override === f.home_team_id || m.winner_override === f.away_team_id ? m.winner_override : null;
    if (winner == null) return null;
    return kind === 'W' ? winner : winner === f.home_team_id ? f.away_team_id : f.home_team_id;
  }
  return null;
}

/** Human wording of a source: "1st Pool A", "Best 2nd place", "Winner Cup QF1". */
export function describe(src: string, poolNames: Map<number, string>): string {
  const [kind, a, b] = src.split(':');
  if (kind === 'pos') return `${ordinal(Number(b))} ${poolNames.get(Number(a)) ?? 'pool'}`;
  if (kind === 'table') return `${ordinal(Number(a))} in table`;
  if (kind === 'best') return `${Number(b) === 1 ? 'Best' : `${ordinal(Number(b))}-best`} ${ordinal(Number(a))} place`;
  if (kind === 'W') return `Winner ${src.slice(2)}`;
  if (kind === 'L') return `Loser ${src.slice(2)}`;
  return src;
}

/**
 * Fill in every knockout match whose teams are now known, creating its fixture. A match not started yet
 * follows changes (a result corrected upstream). Safe to call any time; returns how many fixtures changed.
 */
export function advance(competitionId: number): number {
  let changed = 0;
  for (let pass = 0; pass < 8; pass++) {        // a few passes so a chain (QF → SF → Final) settles at once
    const list = koMatches(competitionId);
    const byLabel = new Map(list.map(m => [m.label, m]));
    let moved = 0;
    for (const m of list) {
      const home = m.home_override ?? resolve(competitionId, m.home_src, byLabel);
      const away = m.away_override ?? resolve(competitionId, m.away_src, byLabel);
      const started = m.fixture_id && one('SELECT 1 AS k FROM match_events WHERE fixture_id = ? LIMIT 1', m.fixture_id);
      if (home == null || away == null || home === away) continue;
      if (!m.fixture_id) {
        const id = Number(run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, fourth_official_id, ar1_id, ar2_id, coach_id, fifth_official_id, recorded_by, stage, period_minutes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'knockout', ?)`,
          competitionId, home, away, m.kickoff ?? new Date().toISOString(), m.venue, m.referee_id, (m as any).fourth_official_id ?? null, (m as any).ar1_id ?? null, (m as any).ar2_id ?? null, (m as any).coach_id ?? null, (m as any).fifth_official_id ?? null, (m as any).recorded_by ?? null, m.period_minutes).lastInsertRowid);
        run('UPDATE ko_matches SET fixture_id = ? WHERE id = ?', id, m.id); moved++;
      } else if (!started) {
        const f = one('SELECT home_team_id, away_team_id FROM fixtures WHERE id = ?', m.fixture_id);
        if (f && (f.home_team_id !== home || f.away_team_id !== away)) {
          run('DELETE FROM team_sheets WHERE fixture_id = ?', m.fixture_id);
          run('UPDATE fixtures SET home_team_id = ?, away_team_id = ? WHERE id = ?', home, away, m.fixture_id); moved++;
        }
      }
    }
    changed += moved;
    if (!moved) break;
  }
  return changed;
}

/** A knockout match as the bracket shows it: teams (or placeholders), score, time. */
export function bracketView(competitionId: number) {
  const list = koMatches(competitionId);
  const poolNames = new Map(poolsOf(competitionId).map(p => [p.id, p.name]));
  const teamName = (id: number | null) => id ? one('SELECT name FROM teams WHERE id = ?', id)?.name ?? null : null;
  return list.map(m => {
    const f = m.fixture_id ? getFixture(m.fixture_id) : null;
    const s = f && f.status !== 'scheduled' ? summary(f) : null;
    return {
      ...m, fixture: f,
      home: f?.home ?? teamName(m.home_override) ?? describe(m.home_src, poolNames),
      away: f?.away ?? teamName(m.away_override) ?? describe(m.away_src, poolNames),
      known: !!f, score: s ? [s.home, s.away] as [number, number] : null, status: f?.status ?? 'planned',
      kickoff: f?.kickoff ?? m.kickoff, venue: f?.venue ?? m.venue,
      homeWon: !!s && f?.status === 'submitted' && (s.won === 'home' || (!s.won && m.winner_override === f.home_team_id)),
      awayWon: !!s && f?.status === 'submitted' && (s.won === 'away' || (!s.won && m.winner_override === f.away_team_id)),
      pens: s?.pens ?? null,
    };
  });
}
