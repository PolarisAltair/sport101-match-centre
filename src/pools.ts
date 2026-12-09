// Pools (groups) inside a competition, seeding, and the round-robin pool schedule.
// Each pool plays every team once; its table uses World Rugby 7s tie-breakers (see standings in derive.ts).
import { all, one, run, tx } from './db.ts';
import { standings, type StandingRow } from './derive.ts';

export interface Pool { id: number; competition_id: number; name: string; sort: number }

export const poolsOf = (competitionId: number) =>
  all<Pool>('SELECT * FROM pools WHERE competition_id = ? ORDER BY sort, name', competitionId);

/** One table per pool, in pool order. Empty when the competition has no pools. */
export function poolTables(competitionId: number): { pool: Pool; rows: StandingRow[] }[] {
  return poolsOf(competitionId).map(pool => ({ pool, rows: standings(competitionId, pool.id) }));
}

const letter = (i: number) => i < 26 ? String.fromCharCode(65 + i) : `${i + 1}`;

/** Snake seeding: 8 teams into 2 pools gives A: 1,4,5,8 and B: 2,3,6,7. Strongest teams are kept apart. */
export function snake<T>(seeded: T[], pools: number): T[][] {
  const out: T[][] = Array.from({ length: pools }, () => []);
  seeded.forEach((t, i) => {
    const lap = Math.floor(i / pools), pos = i % pools;
    out[lap % 2 === 0 ? pos : pools - 1 - pos].push(t);
  });
  return out;
}

/** Entries in seed order: seeded teams first (1, 2, 3…), then the rest by name. */
const seededEntries = (competitionId: number) =>
  all<{ id: number; name: string; seed: number | null; pool_id: number | null }>(
    'SELECT id, name, seed, pool_id FROM teams WHERE competition_id = ? ORDER BY seed IS NULL, seed, name', competitionId);

/** Create pools A, B, C… (keeping any that exist) and, if asked, spread the entries across them by seed. */
export function setUpPools(competitionId: number, count: number, spread: boolean) {
  if (!Number.isInteger(count) || count < 1 || count > 16) throw new Error('Choose between 1 and 16 pools.');
  tx(() => {
    const existing = poolsOf(competitionId);
    for (let i = existing.length; i < count; i++)
      run('INSERT INTO pools (competition_id, name, sort) VALUES (?,?,?)', competitionId, `Pool ${letter(i)}`, i);
    if (spread) {
      const pools = poolsOf(competitionId).slice(0, count);
      snake(seededEntries(competitionId), pools.length).forEach((group, i) =>
        group.forEach(t => run('UPDATE teams SET pool_id = ? WHERE id = ?', pools[i].id, t.id)));
    }
  });
}

export function canRespread(competitionId: number) {
  if (!poolsOf(competitionId).length) throw new Error('Set up pools first.');
  if (one(`SELECT 1 AS k FROM fixtures WHERE competition_id = ? AND COALESCE(stage, 'pool') = 'pool' AND status != 'scheduled' LIMIT 1`, competitionId))
    throw new Error('pool matches have already been played. Move teams one by one instead.');
}

export function respread(competitionId: number) {
  canRespread(competitionId);
  const pools = poolsOf(competitionId);
  tx(() => snake(seededEntries(competitionId), pools.length).forEach((group, i) =>
    group.forEach(t => run('UPDATE teams SET pool_id = ? WHERE id = ?', pools[i].id, t.id))));
}

/** Save the seed and pool chosen for each entry (form fields seed_<id> and pool_<id>). */
export function savePoolAssignments(competitionId: number, b: Record<string, string>) {
  const pools = new Set(poolsOf(competitionId).map(p => p.id));
  tx(() => {
    for (const t of seededEntries(competitionId)) {
      if (!(`seed_${t.id}` in b) && !(`pool_${t.id}` in b)) continue;   // not on the form: leave as it is
      const seed = Number(b[`seed_${t.id}`]);
      const pool = Number(b[`pool_${t.id}`]);
      run('UPDATE teams SET seed = ?, pool_id = ? WHERE id = ?',
        b[`seed_${t.id}`] && Number.isInteger(seed) && seed > 0 ? seed : null, pools.has(pool) ? pool : null, t.id);
    }
  });
}

export function renamePool(competitionId: number, poolId: number, name: string) {
  const n = String(name ?? '').trim().slice(0, 40);
  if (!n) throw new Error('A pool name is needed.');
  if (!one('SELECT 1 AS k FROM pools WHERE id = ? AND competition_id = ?', poolId, competitionId)) throw new Error('No such pool.');
  run('UPDATE pools SET name = ? WHERE id = ?', n, poolId);
}

export function deletePool(competitionId: number, poolId: number) {
  if (one('SELECT 1 AS k FROM teams WHERE pool_id = ? LIMIT 1', poolId)) throw new Error('it still has teams. Move them to another pool first.');
  run('DELETE FROM pools WHERE id = ? AND competition_id = ?', poolId, competitionId);
}

/** Every pairing in a pool, as rounds in which each team plays at most once (circle method). */
export function roundRobin(teams: number[]): [number, number][][] {
  const list: (number | null)[] = [...teams];
  if (list.length % 2) list.push(null);                       // odd number: one team rests each round
  const n = list.length, rounds: [number, number][][] = [];
  for (let r = 0; r < n - 1; r++) {
    const round: [number, number][] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i], b = list[n - 1 - i];
      if (a != null && b != null) round.push(r % 2 ? [b, a] : [a, b]);   // alternate home and away
    }
    rounds.push(round);
    list.splice(1, 0, list.pop()!);                           // rotate all but the first
  }
  return rounds;
}

export interface Slot { home: number; away: number; poolId: number; slot: number; pitch: number }

/**
 * Lay matches out in time slots across pitches. Pools are interleaved round by round, no team plays
 * twice in a slot, and a team that played in the previous slot is rested if another match can go instead.
 */
export function layout(pools: { poolId: number; rounds: [number, number][][] }[], pitches: number): Slot[] {
  const queue: { home: number; away: number; poolId: number; order: number }[] = [];
  const maxRounds = Math.max(0, ...pools.map(p => p.rounds.length));
  for (let r = 0; r < maxRounds; r++)
    for (const p of pools) for (const [home, away] of p.rounds[r] ?? []) queue.push({ home, away, poolId: p.poolId, order: queue.length });
  const out: Slot[] = [];
  let prev = new Set<number>();
  for (let slot = 0; queue.length; slot++) {
    const busy = new Set<number>(), picked: typeof queue = [];
    for (const pass of [true, false]) {                       // first try to rest teams from the previous slot
      for (const m of [...queue]) {
        if (picked.length >= pitches) break;
        if (busy.has(m.home) || busy.has(m.away)) continue;
        if (pass && (prev.has(m.home) || prev.has(m.away))) continue;
        picked.push(m); busy.add(m.home); busy.add(m.away); queue.splice(queue.indexOf(m), 1);
      }
    }
    picked.sort((a, b) => a.order - b.order).forEach((m, i) => out.push({ home: m.home, away: m.away, poolId: m.poolId, slot, pitch: i }));
    prev = busy;
  }
  return out;
}

export interface ScheduleInput { start: string; slotMinutes: number; pitches: number; pitchNames: string[] }

/** Create the pool matches that don't exist yet. Returns how many were added. */
export function generatePoolMatches(competitionId: number, o: ScheduleInput): number {
  if (!Number.isInteger(o.slotMinutes) || o.slotMinutes < 5 || o.slotMinutes > 240) throw new Error('Minutes per match slot must be between 5 and 240.');
  if (!Number.isInteger(o.pitches) || o.pitches < 1 || o.pitches > 20) throw new Error('Choose between 1 and 20 pitches.');
  const pools = poolsOf(competitionId);
  if (!pools.length) throw new Error('Set up pools first.');
  const played = new Set(all(`SELECT home_team_id AS h, away_team_id AS a FROM fixtures WHERE competition_id = ? AND COALESCE(stage, 'pool') = 'pool'`, competitionId)
    .flatMap(f => [`${f.h}-${f.a}`, `${f.a}-${f.h}`]));
  const plan = pools.map(p => ({
    poolId: p.id,
    rounds: roundRobin(all('SELECT id FROM teams WHERE pool_id = ? ORDER BY seed IS NULL, seed, name', p.id).map(t => t.id))
      .map(r => r.filter(([h, a]) => !played.has(`${h}-${a}`))).filter(r => r.length),
  }));
  const slots = layout(plan, o.pitches);
  if (!slots.length) throw new Error('every pool match already exists.');
  const t0 = Date.parse(o.start);
  tx(() => {
    for (const s of slots) run(`INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, stage) VALUES (?,?,?,?,?, 'pool')`,
      competitionId, s.home, s.away, new Date(t0 + s.slot * o.slotMinutes * 60_000).toISOString(),
      o.pitchNames[s.pitch] || (o.pitches > 1 ? `Pitch ${s.pitch + 1}` : null));
  });
  return slots.length;
}
