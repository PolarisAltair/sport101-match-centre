// Team stats: a coach or analyst charts line-outs, scrums, rucks and tackles for both teams on a tablet (the
// stats app at /stats/). One row per tap, sent in batches that can be repeated safely; a mistake is deleted
// (kept with deleted_at so totals can be rebuilt). Who may chart a match: UAERF, the competition's league body,
// stats analysts (all matches, or their club's), and the club admins and team managers of either team.
import { sportOfComp } from './staff.ts';
import { all, one, run, tx, nowIso } from './db.ts';
import { html, fmtDateTime, type Raw } from './html.ts';
import { listFixtures, getFixture, timeline, type FixtureRow } from './derive.ts';
import { canComp, type Who } from './staff.ts';
import { MATCH_KINDS, COUNT_KINDS, isMatchRow, canRecordMatch, matchStats } from './matchstats.ts';

export const KINDS = {
  lineout: { label: 'Line-outs', note: 'own throw', outcomes: { won_clean: 'Won clean', won_scrappy: 'Won scrappy', lost: 'Lost' }, good: ['won_clean', 'won_scrappy'] },
  scrum: { label: 'Scrums', note: 'own feed', outcomes: { won: 'Won', lost: 'Lost', pen_for: 'Penalty for', pen_against: 'Penalty against' }, good: ['won', 'pen_for'] },
  ruck: { label: 'Rucks', note: 'own ball', outcomes: { quick: 'Quick (under 3 s)', slow: 'Slow', lost: 'Turned over' }, good: ['quick', 'slow'] },
  tackle: { label: 'Tackles', note: 'made by the team', outcomes: { dominant: 'Dominant', made: 'Made', missed: 'Missed' }, good: ['dominant', 'made'] },
} as const;
export type Kind = keyof typeof KINDS;
const isKind = (k: unknown): k is Kind => typeof k === 'string' && k in KINDS;

const clubOf = (entryId: number) => one<{ club_id: number; club_team_id: number | null }>('SELECT club_id, club_team_id FROM teams WHERE id = ?', entryId);
/** May chart (and see the stats of) this match. */
export function canStats(w: Who, f: { id?: number; competition_id: number; home_team_id: number; away_team_id: number }) {
  if (w.authority || canComp(w, f.competition_id) || (f.id != null && w.statsMatches?.includes(f.id))) return true;
  // Stats analysts: every match, or one club's, in their sport.
  const sp = sportOfComp(f.competition_id), sa = (w.grants ?? []).filter(g => g.role === 'stats_analyst' && (g.sport == null || g.sport === sp));
  if (w.grants ? sa.some(g => g.id == null) : w.statsAll) return true;
  const saClubs = w.grants ? sa.filter(g => g.kind === 'club').map(g => g.id!) : (w.statsClubs ?? []);
  return [f.home_team_id, f.away_team_id].some(e => {
    const t = clubOf(e);
    return !!t && (w.clubs.includes(t.club_id) || saClubs.includes(t.club_id) || (t.club_team_id != null && (w.teamIds.includes(t.club_team_id) || !!w.coachTeams?.includes(t.club_team_id))));
  });
}
/** Anyone who can open the stats app at all. */
export const usesStats = (w: Who) => !!w.statsMatches?.length || w.authority || !!w.fedSports?.length || !!w.statsAll || !!w.statsClubs?.length || w.clubs.length > 0 || w.teamIds.length > 0 || !!w.coachTeams?.length || w.leagueOrgs.length > 0 || w.compAll || w.compOrgs.length > 0;

/** Matches for the app: from 3 days ago to 2 weeks ahead, live ones first. */
export function statsMatches(w: Who) {
  const from = new Date(Date.now() - 3 * 86400_000).toISOString(), to = new Date(Date.now() + 14 * 86400_000).toISOString();
  // The window, plus any match this person is appointed to as match stats official (whenever it is).
  const appointed = w.statsMatches ?? [];
  return listFixtures(`(f.kickoff >= ? AND f.kickoff <= ?)${appointed.length ? ` OR f.id IN (${appointed.map(() => '?').join(',')})` : ''}`, from, to, ...appointed).filter(f => canStats(w, f))
    .sort((a, b) => (a.status === 'live' ? 0 : 1) - (b.status === 'live' ? 0 : 1) || a.kickoff.localeCompare(b.kickoff)).slice(0, 200)
    .map(f => ({ id: f.id, kickoff: f.kickoff, venue: f.venue, status: f.status, competition: f.competition,
      home: { name: f.home, short: f.home_short, colour: f.home_colour }, away: { name: f.away, short: f.away_short, colour: f.away_colour },
      charted: one<{ n: number }>('SELECT COUNT(*) AS n FROM match_stats WHERE fixture_id = ? AND deleted_at IS NULL', f.id)!.n }));
}

/** The match's current half from the recorded events (1 when nothing is recorded yet). */
const currentPeriod = (f: FixtureRow) => Math.max(1, timeline(f).at(-1)?.period ?? 1);

export interface StatIn { id?: string; team?: string; kind?: string; outcome?: string; period?: number; player?: number | null; at?: string }
/** Store a batch; already-stored ids are acknowledged again. Returns accepted and rejected ids. */
export function saveStats(w: Who, f: FixtureRow, list: StatIn[], device: string) {
  const accepted: string[] = [], rejected: { id: string; reason: string }[] = [];
  const now = nowIso(), period = currentPeriod(f), official = canRecordMatch(w, f);
  tx(() => {
    for (const s of list.slice(0, 500)) {
      const id = String(s?.id ?? '');
      if (id.length < 8 || id.length > 64) { rejected.push({ id, reason: 'id' }); continue; }
      if (s.team !== 'home' && s.team !== 'away') { rejected.push({ id, reason: 'team' }); continue; }
      const matchRow = isMatchRow(s.kind, s.outcome);
      if (matchRow && !official) { rejected.push({ id, reason: 'not_the_stats_official' }); continue; }
      if (!matchRow && (!isKind(s.kind) || !(String(s.outcome) in KINDS[s.kind].outcomes))) { rejected.push({ id, reason: 'kind' }); continue; }
      const at = typeof s.at === 'string' && !Number.isNaN(Date.parse(s.at)) ? s.at : now;
      const p = Number.isInteger(s.period) && s.period! >= 1 && s.period! <= 6 ? s.period! : period;
      const player = Number.isInteger(s.player) && s.player! >= 1 && s.player! <= 99 ? s.player : null;
      run(`INSERT OR IGNORE INTO match_stats (id, fixture_id, team, kind, outcome, period, player, at, user_id, by_name, device, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, f.id, s.team, s.kind, s.outcome, p, player, at, w.userId ?? null, w.name, device.slice(0, 64), now);
      accepted.push(id);
    }
  });
  return { accepted, rejected };
}
export function deleteStat(f: FixtureRow, id: string) {
  run('UPDATE match_stats SET deleted_at = ? WHERE id = ? AND fixture_id = ? AND deleted_at IS NULL', nowIso(), id, f.id);
}

export const statRows = (fixtureId: number) =>
  all<{ id: string; team: 'home' | 'away'; kind: string; outcome: string; period: number; player: number | null; at: string; by_name: string | null }>(
    'SELECT id, team, kind, outcome, period, player, at, by_name FROM match_stats WHERE fixture_id = ? AND deleted_at IS NULL ORDER BY at, id', fixtureId);

/** Per team and kind: count per outcome, total, and the success rate (retained or completed). */
export function statSummary(fixtureId: number, period?: number) {
  const rows = statRows(fixtureId).filter(r => !period || r.period === period);
  const out = {} as Record<'home' | 'away', Record<Kind, { total: number; good: number; rate: number | null; by: Record<string, number> }>>;
  for (const t of ['home', 'away'] as const) {
    out[t] = {} as any;
    for (const k of Object.keys(KINDS) as Kind[]) {
      const mine = rows.filter(r => r.team === t && r.kind === k);
      const by = Object.fromEntries(Object.keys(KINDS[k].outcomes).map(o => [o, mine.filter(r => r.outcome === o).length]));
      const good = mine.filter(r => (KINDS[k].good as readonly string[]).includes(r.outcome)).length;
      out[t][k] = { total: mine.length, good, rate: mine.length ? Math.round(100 * good / mine.length) : null, by };
    }
  }
  return out;
}

export function statsPayload(f: FixtureRow, w?: Who) {
  return { fixture: { id: f.id, kickoff: f.kickoff, venue: f.venue, status: f.status, competition: f.competition, period: currentPeriod(f),
      home: { name: f.home, short: f.home_short, colour: f.home_colour }, away: { name: f.away, short: f.away_short, colour: f.away_colour } },
    kinds: KINDS, rows: statRows(f.id), summary: statSummary(f.id),
    // The official match stats: who records them, and the server's possession and territory (territory needs the
    // referee's clock, so it is worked out here).
    match: { kinds: MATCH_KINDS, counts: COUNT_KINDS, canRecord: w ? canRecordMatch(w, f) : false, appointed: !!f.stats_user_id, mine: !!w?.userId && f.stats_user_id === w.userId, stats: matchStats(f) } };
}

const label = (kind: string, outcome: string, team: string): [string, string] => kind === 'zone' ? ['Play moved to', `${team} ${outcome === 'quarter' ? '22 (quarter)' : 'half'}`]
  : kind in COUNT_KINDS ? [`${COUNT_KINDS[kind as keyof typeof COUNT_KINDS].label} (match stats)`, '1']
  : kind in MATCH_KINDS ? [`${MATCH_KINDS[kind as keyof typeof MATCH_KINDS].label} (match stats)`, (MATCH_KINDS as any)[kind][outcome] ?? outcome]
  : [KINDS[kind as Kind]?.label ?? kind, (KINDS[kind as Kind]?.outcomes as Record<string, string> | undefined)?.[outcome] ?? outcome];
export function statsCsv(f: FixtureRow) {
  const cell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return ['Time,Half,Team,Stat,Outcome,Player,Charted by', ...statRows(f.id).map(r =>
    [r.at, r.period, r.team === 'home' ? f.home : f.away, ...label(r.kind, r.outcome, r.team === 'home' ? f.home : f.away), r.player ?? '', r.by_name ?? ''].map(cell).join(','))].join('\n');
}

/** The stats box on the admin fixture page. */
export function statsBox(f: FixtureRow): Raw {
  const s = statSummary(f.id), any = (['home', 'away'] as const).some(t => (Object.keys(KINDS) as Kind[]).some(k => s[t][k].total));
  const cell = (t: 'home' | 'away', k: Kind) => { const x = s[t][k]; return x.total ? html`<b>${x.good}/${x.total}</b> <small>${x.rate}%</small>` : html`<span class="note">—</span>`; };
  return html`<section class="card form" id="stats"><h2>Team stats</h2>
    ${any ? html`<table class="tbl"><thead><tr><th class="l"></th><th>${f.home_short || f.home}</th><th>${f.away_short || f.away}</th></tr></thead><tbody>
      ${(Object.keys(KINDS) as Kind[]).map(k => html`<tr><td class="l">${KINDS[k].label} <small class="note">${k === 'tackle' ? 'completed' : 'retained'}</small></td><td>${cell('home', k)}</td><td>${cell('away', k)}</td></tr>`)}
    </tbody></table><p class="note"><a href="/stats/#${f.id}">Open in the stats app</a> · <a href="/api/stats/${f.id}.csv">Download CSV</a></p>`
      : html`<p class="note">Nothing charted yet. Coaches and analysts chart line-outs, scrums, rucks and tackles in the <a href="/stats/#${f.id}">stats app</a> on a tablet.</p>`}
  </section>`;
}
export const lastCharted = (fixtureId: number) => one<{ at: string }>('SELECT MAX(received_at) AS at FROM match_stats WHERE fixture_id = ?', fixtureId)?.at;
export { getFixture, fmtDateTime };
