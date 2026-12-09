// Match stats: the official possession and territory record of a match, kept by the match stats official the
// league appoints on the fixture (in the stats app, "Match stats"). For each team, its own ball:
//   line-outs won / lost, scrums won / lost, rucks won / lost, mauls successful / turned over,
//   and counts of kicks in play, line breaks and handling errors (knock-ons, forward passes)
// Possession = the tally: a team's wins plus the other team's losses (the ball it gained), as a share of all.
// Territory = where play is: one of four zones is always on (each team's quarter and half, named after the team
// whose try line it is); time counts while the referee's clock runs. A team's territory is the time play spent in
// the other team's half (quarter included). Shown on the match page, and on the stream overlay at half time and full
// time (until the next match on that pitch kicks off).
import { all, one } from './db.ts';
import { html, raw, type Raw } from './html.ts';
import { timeline, type FixtureRow, type TimelineEvent } from './derive.ts';
import { canComp, canAppoint, type Who } from './staff.ts';

export const MATCH_KINDS = {
  m_lineout: { label: 'Line-outs', won: 'Won', lost: 'Lost' },
  m_scrum: { label: 'Scrums', won: 'Won', lost: 'Lost' },
  m_ruck: { label: 'Rucks', won: 'Won', lost: 'Lost' },
  m_maul: { label: 'Mauls', won: 'Successful', lost: 'Turned over' },
} as const;
export type MatchKind = keyof typeof MATCH_KINDS;
/** Counted, not won or lost (outcome 'count'). Not part of the possession tally. */
export const COUNT_KINDS = {
  m_kick: { label: 'Kicks in play', one: 'Kick in play', note: 'from hand, in open play' },
  m_break: { label: 'Line breaks', one: 'Line break', note: 'ball carrier through the defensive line' },
  m_error: { label: 'Handling errors', one: 'Handling error', note: 'knock-on, forward pass, dropped ball' },
} as const;
export type CountKind = keyof typeof COUNT_KINDS;
export const isCountKind = (k: unknown): k is CountKind => typeof k === 'string' && k in COUNT_KINDS;
export const ZONES = { quarter: 'quarter', half: 'half' } as const;
export const isMatchKind = (k: unknown): k is MatchKind => typeof k === 'string' && k in MATCH_KINDS;
/** A row the match stats official records (a set piece outcome or a zone change). */
export const isMatchRow = (kind: unknown, outcome: unknown) =>
  (isMatchKind(kind) && (outcome === 'won' || outcome === 'lost')) || (isCountKind(kind) && outcome === 'count') || (kind === 'zone' && (outcome === 'quarter' || outcome === 'half'));
/** May record the official match stats: the appointed official, or the competition's organisers as a backup. */
export const canRecordMatch = (w: Who, f: { id: number; competition_id: number; stats_user_id?: number | null }) =>
  w.authority || canComp(w, f.competition_id) || (w.userId != null && f.stats_user_id === w.userId);

type Side = 'home' | 'away';
interface Row { team: Side; kind: string; outcome: string; period: number; at: string }
const rowsOf = (fixtureId: number) => all<Row>(`SELECT team, kind, outcome, period, at FROM match_stats WHERE fixture_id = ? AND deleted_at IS NULL
  AND (kind IN ('m_lineout','m_scrum','m_ruck','m_maul','m_kick','m_break','m_error','zone')) ORDER BY at, id`, fixtureId);

const START = new Set(['period_start', 'clock_resume']), STOP = new Set(['clock_pause', 'period_end', 'match_end']);
/** When the referee's clock ran, as real-time intervals, per period. */
function runningIntervals(tl: TimelineEvent[], live: boolean) {
  const out: { p: number; from: number; to: number }[] = [];
  let open: { p: number; from: number } | null = null;
  for (const e of [...tl].sort((a, b) => a.at.localeCompare(b.at))) {
    const t = Date.parse(e.at); if (Number.isNaN(t)) continue;
    if (START.has(e.type) && !open) open = { p: e.period, from: t };
    else if (STOP.has(e.type) && open) { out.push({ ...open, to: t }); open = null; }
  }
  if (open && live) out.push({ ...open, to: Date.now() });
  return out;
}

export interface Block {
  counts: Record<Side, Record<MatchKind, { won: number; lost: number }>>;
  tallies: Record<Side, Record<CountKind, number>>;   // kicks in play, handling errors
  possession: Record<Side, number> | null;     // per cent
  territory: Record<Side, number> | null;      // per cent
  opp22: Record<Side, number> | null;          // per cent of the time in the other team's quarter
  zoneMs: number;
}
function block(rows: Row[], zoneTime: Map<string, number>): Block {
  const counts = { home: {}, away: {} } as Block['counts'];
  for (const t of ['home', 'away'] as Side[]) for (const k of Object.keys(MATCH_KINDS) as MatchKind[])
    counts[t][k] = { won: rows.filter(r => r.team === t && r.kind === k && r.outcome === 'won').length, lost: rows.filter(r => r.team === t && r.kind === k && r.outcome === 'lost').length };
  const tallies = { home: {}, away: {} } as Block['tallies'];
  for (const t of ['home', 'away'] as Side[]) for (const k of Object.keys(COUNT_KINDS) as CountKind[]) tallies[t][k] = rows.filter(r => r.team === t && r.kind === k).length;
  const sum = (t: Side, o: 'won' | 'lost') => (Object.keys(MATCH_KINDS) as MatchKind[]).reduce((a, k) => a + counts[t][k][o], 0);
  const ph = sum('home', 'won') + sum('away', 'lost'), pa = sum('away', 'won') + sum('home', 'lost');
  const z = (k: string) => zoneTime.get(k) ?? 0;
  // A team's territory: play in the other team's end (its half and quarter).
  const inAwayEnd = z('away|half') + z('away|quarter'), inHomeEnd = z('home|half') + z('home|quarter'), total = inAwayEnd + inHomeEnd;
  const pct = (a: number, b: number) => { const h = Math.round(100 * a / (a + b)); return { home: h, away: 100 - h }; };
  return { counts, tallies, possession: ph + pa ? pct(ph, pa) : null, territory: total ? pct(inAwayEnd, inHomeEnd) : null,
    opp22: total ? { home: Math.round(100 * z('away|quarter') / total), away: Math.round(100 * z('home|quarter') / total) } : null, zoneMs: total };
}

/** Time in each zone, per period: the zone changes laid over the times the referee's clock ran. Without a referee
 *  record (nothing to lay them over), the time between changes counts, up to 10 minutes each. */
function zoneTimes(f: FixtureRow, rows: Row[], tl: TimelineEvent[]) {
  const zones = rows.filter(r => r.kind === 'zone').map(r => ({ key: `${r.team}|${r.outcome}`, t: Date.parse(r.at), p: r.period })).filter(z => !Number.isNaN(z.t));
  const per = new Map<number, Map<string, number>>();
  const add = (p: number, k: string, ms: number) => { if (ms <= 0) return; const m = per.get(p) ?? new Map(); m.set(k, (m.get(k) ?? 0) + ms); per.set(p, m); };
  if (!zones.length) return per;
  const live = f.status === 'live' && !tl.some(e => e.type === 'match_end');
  const runs = runningIntervals(tl, live);
  if (runs.length) {
    for (let i = 0; i < zones.length; i++) {
      const from = zones[i].t, to = zones[i + 1]?.t ?? (live ? Date.now() : Infinity);
      for (const r of runs) add(r.p, zones[i].key, Math.min(to, r.to) - Math.max(from, r.from));
    }
  } else {
    for (let i = 0; i < zones.length; i++) {
      const to = zones[i + 1]?.t ?? (live ? Date.now() : zones[i].t);
      add(zones[i].p, zones[i].key, Math.min(to - zones[i].t, 10 * 60_000));
    }
  }
  return per;
}

/** Everything about a match's stats: per half and for the match, the zone play is in now, and what the overlay shows. */
export function matchStats(f: FixtureRow, tl: TimelineEvent[] = timeline(f)) {
  const rows = rowsOf(f.id);
  if (!rows.length) return null;
  const per = zoneTimes(f, rows, tl);
  const periods = [...new Set([...rows.map(r => r.period), ...per.keys()])].sort();
  const full = new Map<string, number>(); for (const m of per.values()) for (const [k, v] of m) full.set(k, (full.get(k) ?? 0) + v);
  const halves: Record<number, Block> = {};
  for (const p of periods) halves[p] = block(rows.filter(r => r.period === p), per.get(p) ?? new Map());
  const lastZone = [...rows].reverse().find(r => r.kind === 'zone');
  // Half time: the first half has ended and the second hasn't started. Full time: the referee has blown it.
  const ended = f.status === 'submitted' || tl.some(e => e.type === 'match_end');
  const lastPeriodEvent = [...tl].reverse().find(e => e.type === 'period_start' || e.type === 'period_end');
  const halfTime = !ended && lastPeriodEvent?.type === 'period_end' && lastPeriodEvent.period === 1;
  return { full: block(rows, full), halves, zone: lastZone ? { team: lastZone.team, zone: lastZone.outcome } : null,
    show: ended ? 'full' as const : halfTime ? 'half' as const : null, version: `${rows.length}:${rows.at(-1)!.at}` };
}
export type MatchStats = NonNullable<ReturnType<typeof matchStats>>;

// ---------- On the match page ----------
export function matchStatsBox(f: FixtureRow, tl?: TimelineEvent[]): Raw {
  const s = matchStats(f, tl);
  if (!s) return html``;
  const name = (t: Side) => (t === 'home' ? f.home_short || f.home : f.away_short || f.away);
  const col = (t: Side) => (t === 'home' ? f.home_colour : f.away_colour) || (t === 'home' ? '#5aa9ff' : '#ffb35a');
  const bar = (label: string, v: Record<Side, number> | null, note?: string) => v ? html`<div class="msbar"><div class="lab"><b>${v.home}%</b><span>${label}${note ? html` <small>${note}</small>` : ''}</span><b>${v.away}%</b></div>
      <div class="track"><i style="width:${v.home}%;background:${col('home')}"></i><i style="width:${v.away}%;background:${col('away')}"></i></div></div>` : '';
  const panel = (b: Block, id: string, on: boolean) => html`<div class="mspanel" data-ms="${id}"${raw(on ? '' : ' hidden')}>
      ${bar('Possession', b.possession, 'set pieces, rucks and mauls')}${bar('Territory', b.territory, 'play in the other half')}
      <table class="tbl mstbl"><thead><tr><th>${name('home')}</th><th class="c"></th><th>${name('away')}</th></tr></thead><tbody>
      ${(Object.keys(MATCH_KINDS) as MatchKind[]).map(k => { const h = b.counts.home[k], a = b.counts.away[k];
        return html`<tr><td>${h.won}/${h.won + h.lost}</td><td class="c">${MATCH_KINDS[k].label} <small>${MATCH_KINDS[k].won.toLowerCase()}</small></td><td>${a.won}/${a.won + a.lost}</td></tr>`; })}
      ${(Object.keys(COUNT_KINDS) as CountKind[]).map(k => html`<tr><td>${b.tallies.home[k]}</td><td class="c">${COUNT_KINDS[k].label}</td><td>${b.tallies.away[k]}</td></tr>`)}
      ${b.opp22 ? html`<tr><td>${b.opp22.home}%</td><td class="c">Time in the other team's 22 <small>quarter</small></td><td>${b.opp22.away}%</td></tr>` : ''}
      </tbody></table></div>`;
  const hs = Object.keys(s.halves).map(Number).sort();
  const label = (p: number) => p === 1 ? '1st half' : p === 2 ? '2nd half' : `Extra time ${p - 2}`;
  return html`<section class="card mstats" id="m-stats" data-live><div class="head"><h2>Match stats</h2>
      ${hs.length > 1 || hs[0] !== 1 ? html`<div class="mstabs"><button type="button" data-tab="full" aria-pressed="true">Match</button>${hs.map(p => html`<button type="button" data-tab="p${p}" aria-pressed="false">${label(p)}</button>`)}</div>` : ''}</div>
    ${panel(s.full, 'full', true)}${hs.map(p => panel(s.halves[p], `p${p}`, false))}
    ${raw(`<script>(() => { const box = document.currentScript.parentElement; box.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
      box.querySelectorAll('[data-tab]').forEach(x => x.setAttribute('aria-pressed', x === b)); box.querySelectorAll('[data-ms]').forEach(p => p.hidden = p.dataset.ms !== b.dataset.tab); }); })();</script>`)}
  </section>`;
}

// ---------- Appointing the match stats official (admin fixture page) ----------
export const statsOfficial = (f: { stats_user_id?: number | null }) =>
  f.stats_user_id ? one<{ id: number; name: string; email: string; password_hash: string | null }>('SELECT id, name, email, password_hash FROM users WHERE id = ?', f.stats_user_id) ?? null : null;
export const canAppointStats = (w: Who, f: { competition_id: number }) => w.authority || (w.refManager && canAppoint(w, f.competition_id)) || canComp(w, f.competition_id);
export function statsOfficialBox(f: FixtureRow, w: Who, link?: string): Raw {
  if (!canAppointStats(w, f)) return html``;
  const o = statsOfficial(f);
  return html`<section class="card form" id="stats-official"><h2>Match stats official</h2>
    <p class="note">Records possession (line-outs, scrums, rucks and mauls won or lost), kicks in play, line breaks, handling errors and territory (where play is) in the <a href="/stats/#${f.id}">stats app</a>. Shown on the match page and on the stream overlay at half time and full time.</p>
    ${o ? html`<p><b>${o.name}</b> <small>${o.email}</small>${o.password_hash ? '' : html` <span class="badge muted">Invited</span>`}</p>
      <form method="post" action="/admin/fixtures/${f.id}/stats-official" class="inline"><input type="hidden" name="remove" value="1"><button class="small secondary">Remove</button></form>` : ''}
    ${link ? html`<p class="note">Invite link (works once, for 7 days): <input readonly value="${link}" onclick="this.select()" aria-label="Invite link"></p>` : ''}
    <form method="post" action="/admin/fixtures/${f.id}/stats-official" class="formgrid">
      <label>Name<input name="name" placeholder="Full name"${raw(o ? '' : ' required')}></label>
      <label>Email<input type="email" name="email" required></label>
      <button class="small">${o ? 'Appoint someone else' : 'Appoint'}</button></form>
    <p class="note">New people get an email to choose a password; they sign in at the stats app with it.</p>
  </section>`;
}
