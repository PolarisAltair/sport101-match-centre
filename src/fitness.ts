// The referee's fitness in each match: steps, distance and heart rate, sent by their watch after full time
// (Apple Health, the Wear OS watch's sensors, or the activity the Garmin app records). Private: the referee sees
// their own (referee app → My fitness), referee managers see everyone's on the referee's admin page.
import { all, one, run, nowIso } from './db.ts';

const num = (v: unknown, lo: number, hi: number) => { if (v == null || v === '') return null; const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : undefined; };

export function saveFitness(officialId: number, fixtureId: number, b: any) {
  const f = one(`SELECT id FROM fixtures WHERE id = ? AND ? IN (COALESCE(referee_id, 0), COALESCE(ar1_id, 0), COALESCE(ar2_id, 0), COALESCE(fourth_official_id, 0), COALESCE(fifth_official_id, 0), COALESCE(coach_id, 0))`, fixtureId, officialId);
  if (!f) throw Object.assign(new Error('not_your_match'), { status: 404 });
  const start = Date.parse(String(b?.start ?? '')), end = Date.parse(String(b?.end ?? ''));
  if (!(start > 0 && end > start && end - start <= 6 * 3600_000)) throw Object.assign(new Error('bad_times'), { status: 400 });
  const v = { steps: num(b?.steps, 0, 80000), dist: num(b?.distanceM, 0, 40000), kcal: num(b?.kcal, 0, 6000),
    min: num(b?.hrMin, 30, 240), max: num(b?.hrMax, 30, 240), avg: num(b?.hrAvg, 30, 240) };
  if (Object.values(v).some(x => x === undefined)) throw Object.assign(new Error('bad_values'), { status: 400 });
  if (v.min != null && v.max != null && v.min > v.max) throw Object.assign(new Error('bad_values'), { status: 400 });
  run(`INSERT INTO match_fitness (fixture_id, official_id, started_at, ended_at, steps, distance_m, distance_estimated, kcal, hr_min, hr_max, hr_avg, source, received_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(fixture_id, official_id) DO UPDATE SET started_at = excluded.started_at, ended_at = excluded.ended_at,
      steps = excluded.steps, distance_m = excluded.distance_m, distance_estimated = excluded.distance_estimated, kcal = excluded.kcal,
      hr_min = excluded.hr_min, hr_max = excluded.hr_max, hr_avg = excluded.hr_avg, source = excluded.source, received_at = excluded.received_at`,
    fixtureId, officialId, new Date(start).toISOString(), new Date(end).toISOString(), v.steps, v.dist, b?.distanceEstimated ? 1 : 0, v.kcal, v.min, v.max, v.avg,
    String(b?.source ?? '').slice(0, 40) || null, nowIso());
}

/** An official's matches with fitness, newest first. */
export function fitnessOf(officialId: number, limit = 60) {
  return all(`SELECT m.*, f.kickoff, f.venue, ht.name AS home, at.name AS away FROM match_fitness m JOIN fixtures f ON f.id = m.fixture_id
    JOIN teams ht ON ht.id = f.home_team_id JOIN teams at ON at.id = f.away_team_id WHERE m.official_id = ? ORDER BY f.kickoff DESC LIMIT ?`, officialId, limit)
    .map(r => ({ fixtureId: r.fixture_id, kickoff: r.kickoff, match: `${r.home} v ${r.away}`, minutes: Math.round((Date.parse(r.ended_at) - Date.parse(r.started_at)) / 60000),
      steps: r.steps, distanceM: r.distance_m, distanceEstimated: !!r.distance_estimated, kcal: r.kcal, hrMin: r.hr_min, hrMax: r.hr_max, hrAvg: r.hr_avg, source: r.source }));
}
export const fitnessTotals = (rows: ReturnType<typeof fitnessOf>) => {
  const n = rows.filter(r => r.distanceM != null);
  return { matches: rows.length, avgKm: n.length ? n.reduce((a, r) => a + r.distanceM!, 0) / n.length / 1000 : null,
    maxHr: rows.reduce((a: number | null, r) => r.hrMax != null && (a == null || r.hrMax > a) ? r.hrMax : a, null) };
};
