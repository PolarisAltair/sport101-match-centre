// School and club rankings across sports (e.g. DASSA: rugby, netball, athletics…).
// Every competition ends in final placings; each placing earns points set by the organiser (default 10, 8, 6, 5, 4,
// 3, 2, 1). A school's total is the sum over every competition of the body's season, per sport and overall.
// Rugby and netball placings come from the results (knockout finals first, then the table); the organiser can set
// them by hand instead. Other sports (athletics, swimming…) only record their placings.
import { all, one, run, nowIso } from './db.ts';
import { html, raw, page, type Raw } from './html.ts';
import { getFixture, summary, standings } from './derive.ts';
import { koMatches } from './knockout.ts';
import { poolsOf } from './pools.ts';
import { SPORT_NAMES } from './sport.ts';

const DEFAULT_POINTS = [10, 8, 6, 5, 4, 3, 2, 1];
export const pointsFor = (c: { placing_points?: string | null }) => {
  try { const a = JSON.parse(c.placing_points ?? ''); if (Array.isArray(a) && a.length) return a.map(Number); } catch { /* default */ }
  return DEFAULT_POINTS;
};
export const sportLabel = (c: { sport: string; sport_name?: string | null }) => c.sport === 'other' ? (c.sport_name || 'Other') : SPORT_NAMES[c.sport] ?? c.sport;

export interface Placing { clubId: number; club: string; team: string | null; place: number }

/** Placings from the results: knockout matches that decide a place first, then the rest in table order. */
export function autoPlacings(compId: number): { list: Placing[]; final: boolean } {
  const comp = one('SELECT * FROM competitions WHERE id = ?', compId);
  if (!comp || comp.sport === 'other') return { list: [], final: false };
  const teams = all<{ id: number; name: string; club_id: number; club: string; pool_id: number | null }>(
    'SELECT t.id, t.name, t.club_id, c.name AS club, t.pool_id FROM teams t JOIN clubs c ON c.id = t.club_id WHERE t.competition_id = ?', compId);
  const fixtures = all<{ n: number; done: number }>(`SELECT COUNT(*) AS n, SUM(status = 'submitted') AS done FROM fixtures WHERE competition_id = ?`, compId)[0];
  if (!teams.length || !fixtures.done) return { list: [], final: false };
  const placed = new Map<number, number>();
  const ko = koMatches(compId).filter(m => m.place != null && m.fixture_id);
  for (const m of ko) {
    const f = getFixture(m.fixture_id!); if (!f) continue;
    // Not played yet: both teams are sure of at least the lower place (finalists count as 2nd until the final).
    if (f.status !== 'submitted') { placed.set(f.home_team_id, m.place! + 1); placed.set(f.away_team_id, m.place! + 1); continue; }
    const s = summary(f);
    const win = s.won === 'home' ? f.home_team_id : s.won === 'away' ? f.away_team_id : m.winner_override;
    if (!win) continue;
    placed.set(win, m.place!); placed.set(win === f.home_team_id ? f.away_team_id : f.home_team_id, m.place! + 1);
  }
  // Everyone else in table order: pool finish, then points across the competition.
  const overall = standings(compId), pos = new Map(overall.map((r, i) => [r.teamId, i]));
  const poolPos = new Map<number, number>();
  for (const p of poolsOf(compId)) standings(compId, p.id).forEach((r, i) => poolPos.set(r.teamId, i));
  const rest = teams.filter(t => !placed.has(t.id))
    .sort((a, b) => (poolPos.get(a.id) ?? 0) - (poolPos.get(b.id) ?? 0) || (pos.get(a.id) ?? 99) - (pos.get(b.id) ?? 99));
  let next = placed.size ? Math.max(...placed.values()) + 1 : 1;
  for (const t of rest) placed.set(t.id, next++);
  const list = teams.map(t => ({ clubId: t.club_id, club: t.club, team: t.name, place: placed.get(t.id)! })).sort((a, b) => a.place - b.place);
  return { list, final: fixtures.done === fixtures.n && ko.every(m => getFixture(m.fixture_id!)?.status === 'submitted') };
}

/** The placings that count: set by hand when the organiser has, else from the results. */
export function placingsOf(compId: number): { list: Placing[]; manual: boolean; final: boolean } {
  const manual = all<Placing>(`SELECT p.club_id AS clubId, c.name AS club, NULL AS team, p.place FROM placings p JOIN clubs c ON c.id = p.club_id
    WHERE p.competition_id = ? ORDER BY p.place, c.name`, compId);
  if (manual.length) return { list: manual, manual: true, final: true };
  return { ...autoPlacings(compId), manual: false };
}

export function savePlacings(compId: number, body: Record<string, string>, by: string) {
  run('DELETE FROM placings WHERE competition_id = ?', compId);
  if (body.mode === 'auto') return 0;
  let n = 0;
  for (const [k, v] of Object.entries(body)) {
    const m = /^place_(\d+)$/.exec(k), place = Number(v);
    if (!m || !v || !Number.isInteger(place) || place < 1 || place > 200) continue;
    run('INSERT INTO placings (competition_id, club_id, place, by_whom, updated_at) VALUES (?,?,?,?,?)', compId, Number(m[1]), place, by, nowIso()); n++;
  }
  return n;
}

/** Admin: the competition's final placings, with a form to set them by hand (other sports always by hand). */
export function placingsSection(compId: number, canEdit: boolean): Raw {
  const comp = one('SELECT * FROM competitions WHERE id = ?', compId);
  if (!comp) return html``;
  const cur = placingsOf(compId), pts = pointsFor(comp);
  const byClub = new Map(cur.list.map(p => [p.clubId, p.place]));
  // Who can be placed: the clubs entered (rugby, netball) or every club and school of the body (other sports).
  const clubs = comp.sport === 'other'
    ? all('SELECT id, name FROM clubs ORDER BY name')
    : all('SELECT DISTINCT c.id, c.name FROM teams t JOIN clubs c ON c.id = t.club_id WHERE t.competition_id = ? ORDER BY c.name', compId);
  return html`<section class="card form" id="placings"><h2>Final placings</h2>
    <p class="note">${comp.sport === 'other' ? `Enter where each school or club finished in ${sportLabel(comp)}.`
      : cur.manual ? 'Set by hand. "Use the results" goes back to placings worked out from the matches.'
      : cur.list.length ? `Worked out from the results${cur.final ? '' : ' so far (provisional until every match is played)'}: knockout matches that decide a place, then the table. Change any place to set them by hand.`
      : 'Worked out from the results once matches are played.'}
      Points for each place: ${pts.join(', ')} (set in the competition form). They count on the <a href="/schools">school dashboard</a>.</p>
    ${cur.list.length ? html`<table class="tbl"><thead><tr><th>Place</th><th class="l">School or club</th><th class="l">Team</th><th>Points</th></tr></thead><tbody>
      ${cur.list.map(p => html`<tr><td>${p.place}</td><td class="l">${p.club}</td><td class="l">${p.team ?? ''}</td><td>${pts[p.place - 1] ?? 0}</td></tr>`)}</tbody></table>` : ''}
    ${canEdit && clubs.length ? html`<details${raw(comp.sport === 'other' && !cur.list.length ? ' open' : '')}><summary>${comp.sport === 'other' ? 'Enter placings' : 'Set placings by hand'}</summary>
      <form method="post" action="/admin/competitions/${compId}/placings" class="placingform">
        <div class="formgrid">${clubs.map(c => html`<label>${c.name}<input type="number" name="place_${c.id}" min="1" max="200" value="${byClub.get(c.id) ?? ''}" placeholder="–"></label>`)}</div>
        <p class="note">Leave blank for schools that didn't take part. Two schools can share a place.</p>
        <button>Save placings</button> ${cur.manual && comp.sport !== 'other' ? html`<button name="mode" value="auto" class="secondary">Use the results</button>` : ''}
      </form></details>` : ''}
  </section>`;
}

// ---------- The dashboard ----------

export function rankings(bodyId: number, season: string, sport?: string) {
  const comps = all(`SELECT * FROM competitions WHERE organisation_id = ? AND season = ? ${sport ? 'AND (sport = ? OR (sport = \'other\' AND sport_name = ?))' : ''} ORDER BY sport, name`,
    bodyId, season, ...(sport ? [sport, sport] : []));
  // Rugby and netball first, then the other sports by name.
  const sports = [...new Set(comps.map(sportLabel))].sort((a, b) => (['Rugby', 'Netball', 'Basketball', 'Football', 'Cricket'].indexOf(a) + 1 || 9) - (['Rugby', 'Netball', 'Basketball', 'Football', 'Cricket'].indexOf(b) + 1 || 9) || a.localeCompare(b));
  const schools = new Map<number, { id: number; name: string; total: number; bySport: Record<string, number>; medals: [number, number, number]; lines: { comp: string; compId: number; sport: string; place: number; points: number; team: string | null; final: boolean }[] }>();
  const compStatus: { id: number; name: string; sport: string; status: string; placed: number }[] = [];
  for (const c of comps) {
    const p = placingsOf(c.id), pts = pointsFor(c), sp = sportLabel(c);
    compStatus.push({ id: c.id, name: c.name, sport: sp, status: !p.list.length ? 'No result yet' : p.manual ? 'Final (set by the organiser)' : p.final ? 'Final' : 'Provisional', placed: p.list.length });
    for (const x of p.list) {
      const s = schools.get(x.clubId) ?? { id: x.clubId, name: x.club, total: 0, bySport: {}, medals: [0, 0, 0] as [number, number, number], lines: [] };
      const got = pts[x.place - 1] ?? 0;
      s.total += got; s.bySport[sp] = (s.bySport[sp] ?? 0) + got;
      if (x.place <= 3) s.medals[x.place - 1]++;
      s.lines.push({ comp: c.name, compId: c.id, sport: sp, place: x.place, points: got, team: x.team, final: p.manual || p.final });
      schools.set(x.clubId, s);
    }
  }
  const list = [...schools.values()].sort((a, b) => b.total - a.total || b.medals[0] - a.medals[0] || b.medals[1] - a.medals[1] || a.name.localeCompare(b.name));
  return { comps: compStatus, sports, list };
}

const ord = (n: number) => `${n}${[, 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`;

export function dashboardPage(q: any) {
  const bodies = all(`SELECT o.id, o.name, o.short, COUNT(DISTINCT c.sport || COALESCE(c.sport_name, '')) AS sports, COUNT(c.id) AS comps FROM organisations o
    JOIN competitions c ON c.organisation_id = o.id GROUP BY o.id ORDER BY sports DESC, comps DESC, o.name`);
  if (!bodies.length) return page('Schools', html`<h1>School rankings</h1><p class="empty">No competitions yet.</p>`, { active: '/schools' });
  const body = bodies.find(b => b.id === Number(q.b)) ?? bodies.find(b => /dassa/i.test(b.short ?? b.name)) ?? bodies[0];
  const seasons = all('SELECT DISTINCT season FROM competitions WHERE organisation_id = ? ORDER BY season DESC', body.id).map(r => r.season);
  const season = seasons.includes(q.s) ? q.s : seasons[0];
  const all3 = rankings(body.id, season);
  const sport = all3.sports.includes(q.sport) ? q.sport : '';
  const r = sport ? rankings(body.id, season, ({ Rugby: 'rugby', Netball: 'netball', Basketball: 'basketball', Football: 'football', Cricket: 'cricket' } as Record<string, string>)[sport] ?? sport) : all3;
  const top = r.list[0]?.total || 1;
  const cols = sport ? [sport] : all3.sports;
  const link = (o: Record<string, string>) => `/schools?${new URLSearchParams({ b: String(body.id), s: season, ...(sport ? { sport } : {}), ...o })}`;
  return page(`School rankings · ${body.short || body.name}`, html`
    <div class="head"><h1>School rankings <small>${body.name} ${season}</small></h1>
      <form class="picker" method="get" action="/schools">
        ${bodies.length > 1 ? html`<label>League<select name="b" onchange="this.form.submit()">${bodies.map(b => html`<option value="${b.id}"${raw(b.id === body.id ? ' selected' : '')}>${b.short || b.name}</option>`)}</select></label>` : html`<input type="hidden" name="b" value="${body.id}">`}
        <label>Season<select name="s" onchange="this.form.submit()">${seasons.map(s => html`<option${raw(s === season ? ' selected' : '')}>${s}</option>`)}</select></label>
      </form></div>
    <p class="note">Points for every final placing, in every sport and age group, added up per school. ${all3.comps.length} competitions across ${all3.sports.length} sport${all3.sports.length === 1 ? '' : 's'}; provisional placings count as things stand.</p>
    <nav class="chips"><a href="${link({ sport: '' })}"${raw(!sport ? ' aria-current="page"' : '')}>All sports</a>${all3.sports.map(s => html`<a href="${link({ sport: s })}"${raw(s === sport ? ' aria-current="page"' : '')}>${s}</a>`)}</nav>
    ${r.list.length ? html`<table class="tbl rank"><thead><tr><th>#</th><th class="l">School or club</th>${cols.map(c => html`<th>${c}</th>`)}<th title="1st, 2nd and 3rd places">🥇 🥈 🥉</th><th class="l">Total</th></tr></thead><tbody>
      ${r.list.map((s, i) => html`<tr><td>${i + 1}</td>
        <td class="l"><details><summary><b>${s.name}</b></summary><ul class="placelist">${s.lines.sort((a, b) => a.place - b.place).map(l => html`<li>${ord(l.place)} · ${l.comp}${l.team && l.team !== s.name ? html` <small>(${l.team})</small>` : ''} · <b>${l.points}</b> pts${l.final ? '' : html` <small class="muted">provisional</small>`}</li>`)}</ul></details></td>
        ${cols.map(c => html`<td>${s.bySport[c] ?? '–'}</td>`)}
        <td class="medals">${s.medals.join(' · ')}</td>
        <td class="l"><span class="bar" style="--w:${Math.round(100 * s.total / top)}%"><b>${s.total}</b></span></td></tr>`)}
    </tbody></table>` : html`<p class="empty">No placings yet this season.</p>`}
    <h2>Competitions counted</h2>
    <table class="tbl"><thead><tr><th class="l">Competition</th><th class="l">Sport</th><th class="l">Placings</th><th>Schools placed</th></tr></thead><tbody>
      ${r.comps.map(c => html`<tr><td class="l">${c.name}</td><td class="l">${c.sport}</td><td class="l">${c.status}</td><td>${c.placed || '–'}</td></tr>`)}</tbody></table>`,
    { active: '/schools', wide: true });
}
