// One list for the referee manager: every match report and card report, pending, overdue or done.
// A match report is the submission at full time (by the referee, or by the 4th official when one records the match),
// due within 2 hours of the end of the match. Card reports (World Rugby Regulation 17) are the referee's, also within 2 hours.
import { html, raw, fmtDateTime, fmtTime, fmtDate, type Raw } from './html.ts';
import { listFixtures, recorderRole, RECORDER_NAMES, type FixtureRow } from './derive.ts';
import { allCards, statusOf, cardChip, who, REPORT_HOURS, type CardInfo } from './discipline.ts';
import { all } from './db.ts';
import { visibleEntries, ROLE_NAMES, officialSportSql, officialSports, type Who } from './staff.ts';
import { getSetting, setSetting } from './viewers.ts';

// ---------- Who may see match reports (a platform setting) ----------
// The authority always can. The others are chosen in Admin → Settings; each still sees only the matches
// their role covers (a team manager: their own team's matches).
export const REPORT_ROLES = ['referee_manager', 'league_admin', 'competition_manager', 'club_admin', 'team_manager'] as const;
const DEFAULT_REPORT_ROLES = [...REPORT_ROLES];
export function reportRoles(): string[] {
  try { const r = JSON.parse(getSetting('report_roles') ?? 'null'); return Array.isArray(r) ? r.filter(x => (REPORT_ROLES as readonly string[]).includes(x)) : DEFAULT_REPORT_ROLES; }
  catch { return DEFAULT_REPORT_ROLES; }
}
export const saveReportRoles = (b: any) => setSetting('report_roles', JSON.stringify(REPORT_ROLES.filter(r => b?.[r])));
/** The roles this person holds, by name. */
export const rolesOf = (w: Who) => [w.refManager && 'referee_manager', w.leagueOrgs.length && 'league_admin', (w.compAll || w.compOrgs.length) && 'competition_manager',
  w.clubs.length && 'club_admin', w.teamIds.length && 'team_manager'].filter(Boolean) as string[];
/** May open match reports: the Reports page and the full-names match report PDF. */
export const canSeeReports = (w: Who) => w.authority || !!w.fedSports?.length || rolesOf(w).some(r => reportRoles().includes(r));
export function reportRolesForm(): Raw {
  const on = reportRoles();
  return html`<form class="card form" method="post" action="/admin/settings/reports"><h2>Who can see match reports</h2>
    <p class="note">Match reports and card reports on the Reports page, and the match report with full names (PDF). UAERF always can. Each role only sees the matches it covers.</p>
    ${REPORT_ROLES.map(r => html`<label class="check"><input type="checkbox" name="${r}" value="1"${raw(on.includes(r) ? ' checked' : '')}> ${ROLE_NAMES[r]}</label>`)}
    <button>Save</button></form>`;
}

const MATCH_HOURS = 1;   // allowance for the match itself before the 2 hours start

export interface ReportFilter { ref: number | null; status: string; days: number }
export const readFilter = (q: any): ReportFilter => ({
  ref: Number(q.ref) || null,
  status: ['todo', 'overdue', 'done', 'all'].includes(q.status) ? q.status : 'todo',
  days: [7, 30, 90, 365].includes(Number(q.days)) ? Number(q.days) : 30,
});

function matchState(f: FixtureRow) {
  const due = Date.parse(f.kickoff) + (MATCH_HOURS + REPORT_HOURS) * 3600_000;
  if (f.status === 'submitted') return { key: 'done', label: html`<span class="badge done">Submitted</span><small> ${f.submitted_at ? fmtDateTime(f.submitted_at) : ''}</small>`, overdue: false };
  const overdue = Date.now() > due;
  const what = f.status === 'live' ? 'Recorded, not submitted' : 'Nothing recorded';
  return { key: overdue ? 'overdue' : 'todo', overdue,
    label: overdue ? html`<span class="badge overdue">Overdue</span><small> ${what}</small>` : html`<span class="badge muted">${f.status === 'live' ? 'In progress' : 'Not started'}</span><small> due ${fmtTime(new Date(due).toISOString())}</small>` };
}
const cardKey = (c: CardInfo) => c.report?.status === 'submitted' ? 'done' : c.overdue ? 'overdue' : 'todo';
const keep = (status: string, key: string) => status === 'all' || key === status || (status === 'todo' && key === 'overdue');

export function reportsBody(w: Who, f: ReportFilter): Raw {
  const since = new Date(Date.now() - f.days * 86400_000).toISOString(), now = new Date().toISOString();
  const entries = visibleEntries(w);
  const mine = (x: FixtureRow) => !entries || entries.includes(x.home_team_id) || entries.includes(x.away_team_id);
  const byRef = (x: FixtureRow) => !f.ref || x.referee_id === f.ref || x.fourth_official_id === f.ref || x.fifth_official_id === f.ref;
  const matches = listFixtures('f.kickoff >= ? AND f.kickoff <= ?', since, now).filter(x => mine(x) && byRef(x)).map(x => ({ f: x, st: matchState(x) })).reverse();
  const cards = allCards().filter(c => c.fixture.kickoff >= since && mine(c.fixture) && (!f.ref || c.fixture.referee_id === f.ref));
  const mCount = (k: string) => matches.filter(m => m.st.key === k).length, cCount = (k: string) => cards.filter(c => cardKey(c) === k).length;
  const shownM = matches.filter(m => keep(f.status, m.st.key)), shownC = cards.filter(c => keep(f.status, cardKey(c)));
  const refs = all<{ id: number; name: string }>(`SELECT id, name FROM officials o WHERE ${officialSportSql(w.authority ? null : officialSports(w) ?? null)} ORDER BY name`);
  const opt = (v: string | number, l: string, cur: unknown) => html`<option value="${v}"${raw(String(v) === String(cur ?? '') ? ' selected' : '')}>${l}</option>`;
  const chip = (n: number, label: string, cls: string) => html`<span class="stat ${n ? cls : ''}"><b>${n}</b> ${label}</span>`;
  return html`<div class="head"><h1>Reports</h1>
      <form class="filters" method="get" action="/admin/reports">
        <select name="status" onchange="this.form.submit()" aria-label="Status">${opt('todo', 'Still to do', f.status)}${opt('overdue', 'Overdue only', f.status)}${opt('done', 'Submitted', f.status)}${opt('all', 'All', f.status)}</select>
        <select name="ref" onchange="this.form.submit()" aria-label="Official">${opt('', 'All referees', f.ref)}${refs.map(r => opt(r.id, r.name, f.ref))}</select>
        <select name="days" onchange="this.form.submit()" aria-label="Period">${opt(7, 'Last 7 days', f.days)}${opt(30, 'Last 30 days', f.days)}${opt(90, 'Last 90 days', f.days)}${opt(365, 'Last year', f.days)}</select>
        <noscript><button class="small">Show</button></noscript></form></div>
    <p class="note">Match reports are due ${REPORT_HOURS} hours after the match (counted from kick-off plus ${MATCH_HOURS} hour); card reports ${REPORT_HOURS} hours after full time.</p>
    <h2>Match reports</h2>
    <p class="stats">${chip(mCount('overdue'), 'overdue', 'bad')}${chip(mCount('todo'), 'pending', 'warn')}${chip(mCount('done'), 'submitted', 'good')}</p>
    ${shownM.length ? html`<table class="tbl stack"><thead><tr><th class="l">Kick-off</th><th class="l">Match</th><th class="l">Recorded by</th><th class="l">Status</th><th></th></tr></thead><tbody>
      ${shownM.map(({ f: x, st }) => html`<tr class="${st.overdue ? 'clash' : ''}"><td class="l" data-label="Kick-off"><span>${fmtDate(x.kickoff)} ${fmtTime(x.kickoff)}</span></td>
        <td class="l" data-label="Match"><span><a href="/admin/fixtures/${x.id}"><b>${x.home}</b> v <b>${x.away}</b></a> <small>${x.competition}${x.venue ? ` · ${x.venue}` : ''}</small></span></td>
        <td class="l" data-label="Recorded by"><span>${recorderRole(x) !== 'referee' ? html`${recorderRole(x) === 'fourth' ? x.fourth_official : x.fifth_official} <small>(${RECORDER_NAMES[recorderRole(x)]}; referee ${x.referee ?? '—'})</small>` : x.referee ?? html`<span class="miss">No referee</span>`}</span></td>
        <td class="l" data-label="Status"><span>${st.label}</span></td>
        <td class="r" data-label=""><span>${x.status === 'submitted' ? html`<a class="btn small" href="/admin/fixtures/${x.id}/report.pdf">PDF</a>` : html`<a class="btn small secondary" href="/admin/fixtures/${x.id}">Open</a>`}</span></td></tr>`)}
    </tbody></table>` : html`<p class="empty">No match reports ${f.status === 'done' ? 'submitted' : 'waiting'} in this period.</p>`}
    <h2>Card reports</h2>
    <p class="stats">${chip(cCount('overdue'), 'overdue', 'bad')}${chip(cCount('todo'), 'to do', 'warn')}${chip(cards.filter(c => c.report?.status === 'returned').length, 'returned for changes', 'warn')}${chip(cCount('done'), 'submitted', 'good')}
      <span class="note">· ${cards.filter(c => c.colour === 'yellow').length} yellow, ${cards.filter(c => c.colour !== 'yellow').length} red</span></p>
    ${shownC.length ? html`<table class="tbl stack"><thead><tr><th class="l">Card</th><th class="l">Player</th><th class="l">Match</th><th class="l">Referee</th><th class="l">Status</th><th></th></tr></thead><tbody>
      ${shownC.map(c => html`<tr class="${c.overdue ? 'clash' : ''}"><td class="l" data-label="Card"><span>${cardChip(c.colour)} <small>${c.minute}</small></span></td>
        <td class="l" data-label="Player"><span>${who(c)} <small>${c.team}</small></span></td>
        <td class="l" data-label="Match"><span>${c.fixture.home} v ${c.fixture.away} <small>${fmtDate(c.fixture.kickoff)}</small></span></td>
        <td class="l" data-label="Referee"><span>${c.fixture.referee ?? '—'}</span></td>
        <td class="l" data-label="Status"><span>${statusOf(c)}</span></td>
        <td class="r" data-label=""><span><a class="btn small${c.report?.status === 'submitted' ? '' : ' secondary'}" href="/admin/discipline/${c.eventId}">Open</a></span></td></tr>`)}
    </tbody></table>` : html`<p class="empty">No card reports ${f.status === 'done' ? 'submitted' : 'waiting'} in this period.</p>`}`;
}
