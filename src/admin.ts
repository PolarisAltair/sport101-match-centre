// Admin for everyone who runs the game. Each person sees and changes only what
// their role covers (see staff.ts): the authority (UAERF) everything; league
// administrators their body's competitions; the referee manager referees and
// appointments; club administrators their club; team managers their team sheets.
// Deleting is only allowed when nothing depends on the item.
import * as docs from './docs.ts';
import { MONTHS, monthSelect, siteSeasonStart, currentSeason, orgSeasonStart } from './season.ts';
import { adminFixtureDev, adminRefereeDev } from './refdev.ts';
import { staffTeams } from './community.ts';
import { fitnessOf } from './fitness.ts';
import { listQuick, quickTable } from './quick.ts';
import { unavailableDays, setUnavailable, awayText, openWithdrawals } from './availability.ts';
import { EMIRATES } from './expenses.ts';
import { all, one, run, tx, nowIso } from './db.ts';
import { refereeExtras, rankingBox, fixtureOfficiating } from './officiating.ts';
import { html, raw, page, badge, fmtDateTime, fmtDate, fmtTime, TZ, type Raw } from './html.ts';
import { listFixtures, getFixture, sheet, rulesOf, NAME_MODES, matchRules, timeline, standings, fmtClock, recorderRole, recorderId, RECORDER_NAMES, fullTimeBlown, type FixtureRow } from './derive.ts';
import { hashPin } from './auth.ts';
import { FORMATS, koMatches, bracketView, createKnockouts, deleteKnockouts, advance, type FormatKey } from './knockout.ts';
import { poolsOf, setUpPools, savePoolAssignments, canRespread, respread, renamePool, deletePool, generatePoolMatches } from './pools.ts';
import { placingsSection } from './dashboard.ts';
import { PRESETS, JERSEY_COLOURS, POINTS_SYSTEMS, normaliseRules, sportOfRules, type Format } from './ruleset.ts';
import { canSeeReports } from './reports.ts';
import { canStats, statsBox } from './stats.ts';
import { statsOfficialBox } from './matchstats.ts';
import { voiceBox } from './voice.ts';
import { type Who, canComp, canAppoint, canOrg, runsComps, manageableComps, canClub, canSeePlayers, canSheet, visibleEntries, grantable, ROLE_NAMES, roleLabel, usesCast, canCast, homeFor, canGrant, grantSports, top, federationSports, sportOfComp, sportsOfOfficial, officialSportSql, officialSports, refSports, canOfficial, knownSports, inSports, compSportSql, sportsOf } from './staff.ts';
import { sportLabel, sportKey } from './sport.ts';

export class Forbidden extends Error { constructor() { super("You don't have access to that."); } }
const must = (ok: boolean) => { if (!ok) throw new Forbidden(); };
const inList = (ids: number[]) => ids.length ? ids.map(() => '?').join(',') : 'NULL';

// ---------- Shared pieces ----------

// The admin menu: a few groups, each with its pages. Only what this person's roles allow is shown;
// a group with one page is a single link, a group with several gets a second row when it is open.
interface Group { label: string; pages: [string, string][] }
function groups(w: Who): Group[] {
  const league = top(w) || w.leagueOrgs.length > 0, refs = w.authority || w.refManager, comps = runsComps(w);
  const pick = (list: [string, string, unknown][]): [string, string][] => list.filter(x => x[2]).map(([h, l]) => [h, l]);
  return [
    { label: 'Matches', pages: pick([['/admin/fixtures', 'Fixtures', true], ['/admin/schedule', 'Event schedules', comps], ['/admin/media', 'Media', comps]]) },
    { label: 'Competitions', pages: pick([['/admin/competitions', 'Competitions', comps], ['/admin/teams', 'Entries', comps]]) },
    { label: 'Officials', pages: pick([['/admin/referees', 'Referees', refs], ['/admin/appointments', 'Appointments', refs || league || !!w.tourEvents?.length],
      ['/admin/rankings', 'Ranking', refs], ['/admin/tournaments', 'Tournaments', refs || !!w.tourEvents?.length],
      ['/admin/reports', 'Reports', canSeeReports(w)], ['/admin/expenses', 'Expenses', refs], ['/admin/unscheduled', 'Unscheduled matches', refs && inSports(refSports(w), 'rugby')]]) },
    { label: 'Discipline', pages: pick([['/admin/discipline', 'Discipline', league || w.refManager || w.clubs.length > 0 || w.teamIds.length > 0]]) },
    { label: w.clubs.length + w.managerClubs.length && !league ? 'My club' : 'Clubs', pages: pick([
      ['/admin/clubs', w.clubs.length + w.managerClubs.length && !league ? 'My club' : 'Clubs & schools', league || w.clubs.length > 0 || w.managerClubs.length > 0],
      ['/admin/players', 'Player records', league || w.clubs.length > 0 || w.managerClubs.length > 0 || !!w.coachTeams?.length],
      ['/admin/people', 'People', league || w.clubs.length > 0]]) },
    { label: 'System', pages: pick([['/admin/bodies', 'Governing bodies', top(w)], ['/admin/contacts', 'Contacts', w.authority], ['/admin/settings', 'Settings', w.authority]]) },
  ].filter(g => g.pages.length);
}

/** Admin page frame: grouped menu, message, content. Full width on laptops and desktops. */
export function adminPage(title: string, active: string, body: Raw, msg: string | undefined, w: Who) {
  const gs = groups(w);
  const open = gs.find(g => g.pages.some(([h]) => h === active));
  return page(title, html`
    <nav class="subnav" aria-label="Admin">${gs.map(g => html`<a href="${g.pages[0][0]}"${raw(g === open ? ' aria-current="page"' : '')}>${g.label}</a>`)}</nav>
    ${open && open.pages.length > 1 ? html`<nav class="subnav2" aria-label="${open.label}">${open.pages.map(([h, l]) => html`<a href="${h}"${raw(active === h ? ' aria-current="page"' : '')}>${l}</a>`)}</nav>` : ''}
    ${msg ? html`<p class="${/^Not [a-z]+:/.test(msg) ? 'errbox' : 'ok'}">${msg}</p>` : ''}
    ${body}`, { active: '/admin', wide: true, admin: { name: w.name, links: [[homeFor(w) === '/admin' ? '/admin/fixtures' : homeFor(w), 'Home'], ['/', 'Public site'], ['/ref/', 'Referee app'], ['/fourth/', '4th official app'], ['/stats/', 'Stats app'], ...(staffTeams(w).length ? [['/team?staff=1', 'Team page'] as [string, string]] : []), ...(usesCast(w) ? [['/broadcast', 'Broadcast'] as [string, string]] : [])] } });
}
export const forbiddenPage = (w: Who) => adminPage('No access', '', html`<h1>No access</h1><p>Your role doesn't cover this page.</p><p><a class="btn" href="${homeFor(w) === '/admin' ? '/admin/fixtures' : homeFor(w)}">Go to your home page</a></p>`, undefined, w);

/** A table cell that shows its column name on phones, where rows turn into cards. */
const td = (label: string, content: unknown, cls = 'l') => html`<td class="${cls}" data-label="${label}"><span>${content}</span></td>`;

const sel = (name: string, options: [string | number, string][], value: unknown, extra = '') =>
  html`<select name="${name}"${raw(extra)}>${options.map(([v, l]) => html`<option value="${v}"${raw(String(v) === String(value ?? '') ? ' selected' : '')}>${l}</option>`)}</select>`;

/** "Add" form that folds away once there is something in the list. */
const adder = (title: string, open: boolean, form: Raw) =>
  html`<details class="adder"${raw(open ? ' open' : '')}><summary>+ ${title}</summary>${form}</details>`;

const deleteBox = (action: string, what: string, blockers: string[]) => blockers.length
  ? html`<section class="card form danger"><h2>Delete</h2><p class="note">This ${what} can't be deleted while it has ${blockers.join(' and ')}. Remove those first.</p></section>`
  : html`<form class="card form danger" method="post" action="${action}" onsubmit="return confirm('Delete this ${what}? This cannot be undone.')">
      <h2>Delete</h2><p class="note">Nothing depends on this ${what}, so it can be deleted.</p><button class="warn">Delete ${what}</button></form>`;

function colourSelect(name: string, value: string | null) {
  const known = JERSEY_COLOURS.some(([, hex]) => hex === value);
  return html`<span class="colourpick"><span class="swatch" style="background:${value ?? 'transparent'}"></span>
    <select name="${name}" onchange="this.previousElementSibling.style.background=this.value||'transparent'">
      <option value="">Not set (referee picks on the day)</option>
      ${!known && value ? html`<option value="${value}" selected>Current (${value})</option>` : ''}
      ${JERSEY_COLOURS.map(([n, hex]) => html`<option value="${hex}"${raw(hex === value ? ' selected' : '')}>${n}</option>`)}
    </select></span>`;
}
const nameModeSelect = (value: string | null) => sel('public_names', Object.entries(NAME_MODES), value ?? 'full');
const POINTS_OPTS: [string, string][] = [['league', 'Rugby league: 4 win, 2 draw, 0 loss + bonus points'], ['sevens', 'Rugby sevens tournament: 3 win, 2 draw, 1 loss, no bonus'],
  ['netball', 'Netball or cricket: 2 win, 1 draw or tie, 0 loss'], ['fiba', 'Basketball (FIBA): 2 win, 1 loss'], ['win3', 'Football, or any sport: 3 win, 1 draw, 0 loss']];
const pointsOf = (rulesetJson: string) => { const L = normaliseRules(JSON.parse(rulesetJson)).league;
  return L.win === 2 && L.loss === 1 ? 'fiba' : L.loss === 1 ? 'sevens' : L.win === 2 ? 'netball' : L.win === 3 ? 'win3' : 'league'; };
const POINTS_TEXT: Record<string, string> = { sevens: 'Sevens 3/2/1', league: 'League 4/2/0 + bonus', netball: '2/1/0', fiba: 'FIBA 2/1', win3: '3/1/0' };
// What the competition is: rugby (15s or 7s) and netball are scored match by match; another sport records only final placings.
const SPORT_OPTS: [string, string][] = [['15s', 'Rugby 15s (40-min halves, 23-player squad)'], ['7s', 'Rugby 7s (7-min halves, 12-player squad)'],
  ['netball', 'Netball (4 quarters, 12-player squad)'], ['basketball', 'Basketball (FIBA: 4 quarters, overtime, 12-player squad)'], ['football', 'Football (2 halves, extra time and penalties in knockouts, 18-player squad)'], ['cricket', 'Cricket (limited overs, ball-by-ball scorecard)'], ['other', 'Another sport: final placings only (athletics, swimming…)']];
const DEFAULT_PLACING_POINTS = [10, 8, 6, 5, 4, 3, 2, 1];
export const placingPoints = (c: { placing_points?: string | null }) => { try { const a = JSON.parse(c.placing_points ?? ''); if (Array.isArray(a) && a.length) return a.map(Number); } catch {} return DEFAULT_PLACING_POINTS; };
const parsePlacingPoints = (v: unknown) => { const a = String(v ?? '').split(/[\s,;]+/).filter(Boolean).map(Number).filter(n => Number.isFinite(n) && n >= 0 && n <= 1000).slice(0, 40);
  return a.length ? JSON.stringify(a) : null; };
const compKind = (c: any, r: any) => c?.sport === 'other' ? 'other' : r?.format ?? '15s';
const formatText = (c: any, r: any) => c.sport === 'other' ? `${c.sport_name || 'Other sport'} · placings` : r.sport === 'netball' ? `Netball · ${r.periodMinutes}-min quarters${r.superShot ? ' · Super Shot' : ''}` : r.sport === 'basketball' ? `Basketball · ${r.periodMinutes}-min quarters` : r.sport === 'football' ? `Football · ${r.periodMinutes}-min halves` : r.sport === 'cricket' ? `Cricket · ${r.overs ?? 20} overs a side` : `${r.format} · ${r.periodMinutes}-min halves`;

// Kickoff entered in the league's local time (Asia/Dubai, UTC+4, no DST).
const OFFSET = process.env.LOCAL_OFFSET ?? '+04:00';
const toLocalInput = (iso: string) => new Date(Date.parse(iso) + 4 * 3600_000).toISOString().slice(0, 16);
export const fromLocalInput = (v: string) => {
  const d = new Date(`${v}:00${OFFSET}`);
  if (Number.isNaN(d.getTime())) throw new Error('Kick-off date and time are needed.');
  return d.toISOString();
};

const compOptions = (w: Who): [number, string][] => {
  const ids = manageableComps(w);
  return all(`SELECT id, name, season FROM competitions WHERE id IN (${inList(ids)}) ORDER BY id DESC`, ...ids).map(c => [c.id, `${c.name} ${c.season}`]);
};
/** Keeps the Home and Away lists of a fixture form to the teams entered in the chosen competition. */
const teamFilter = (w: Who) => {
  const ids = manageableComps(w);
  const map = Object.fromEntries(all(`SELECT id, competition_id FROM teams WHERE competition_id IN (${inList(ids)})`, ...ids).map(t => [t.id, t.competition_id]));
  return raw(`<script>(() => { const f = document.currentScript.previousElementSibling, map = ${JSON.stringify(map)};
  const comp = f.querySelector('select[name=competition_id]'); if (!comp) return;
  const home = f.querySelector('select[name=home_team_id]'), away = f.querySelector('select[name=away_team_id]');
  const sync = () => { for (const s of [home, away]) { if (!s) continue;
    const ok = [...s.options].filter(o => { const y = String(map[o.value]) === comp.value; o.hidden = o.disabled = !y; return y; });
    if (s.selectedOptions[0]?.disabled || (s === away && home && s.value === home.value)) {
      const pick = ok.find(o => s !== away || !home || o.value !== home.value) ?? ok[0]; if (pick) s.value = pick.value; } } };
  comp.addEventListener('change', sync); sync(); })();</script>`);
};
const entryOptions = (w: Who): [number, string][] => {
  const ids = manageableComps(w);
  return all(`SELECT t.id, t.name, c.name AS comp, c.season FROM teams t JOIN competitions c ON c.id = t.competition_id
    WHERE t.competition_id IN (${inList(ids)}) ORDER BY c.id DESC, t.name`, ...ids).map(t => [t.id, `${t.name} — ${t.comp} ${t.season}`]);
};
/** The 4th and 5th officials, and who records the match: the referee (watch or phone), or the 4th or 5th official on the 4th official app. */
const fourthField = (f: { fourth_official_id: number | null; fifth_official_id: number | null; recorded_by: string | null } | null, sports: string[] | null = null) => {
  const people = (): [number | string, string][] => [['', 'None'], ...refOptions(sports).slice(1)];
  return html`<label>4th official${sel('fourth_official_id', people(), f?.fourth_official_id ?? '')}</label>
  <label>5th official${sel('fifth_official_id', people(), f?.fifth_official_id ?? '')}</label>
  <label>Match recorded by${sel('recorded_by', [['referee', 'Referee (watch or phone)'], ['fourth', '4th official (4th official app)'], ['fifth', '5th official (4th official app)']], f ? recorderRole(f as any) : 'referee')}</label>`;
};
// Officials of the match's sport only (sports null = every sport); whoever is already appointed stays listed.
const coachOptions = (cur: unknown, sports: string[] | null = null): [number | string, string][] => [['', 'None'], ...all(`SELECT id, name, coach_grade FROM officials o WHERE (is_coach = 1 AND ${officialSportSql(sports)}) OR id = ? ORDER BY name`, cur || 0)
  .map(r => [r.id, `${r.name}${r.coach_grade ? ` (${r.coach_grade})` : ''}`] as [number, string])];
const coachField = (v: unknown, sports: string[] | null = null) => html`<label>Referee coach${sel('coach_id', coachOptions(v, sports), v ?? '')}</label>`;
const arFields = (ar1: unknown, ar2: unknown, sports: string[] | null = null) => html`<label>Assistant referee 1 (AR1)${sel('ar1_id', [['', 'None'], ...refOptions(sports, [ar1, ar2]).slice(1)], ar1 ?? '')}</label>
  <label>Assistant referee 2 (AR2)${sel('ar2_id', [['', 'None'], ...refOptions(sports, [ar1, ar2]).slice(1)], ar2 ?? '')}</label>`;
const refOptions = (sports: string[] | null = null, keep: unknown[] = []): [number | string, string][] => [['', 'Not appointed yet'], ...all(`SELECT id, name FROM officials o WHERE ${officialSportSql(sports)} OR id IN (${keep.map(Number).filter(Boolean).join(',') || 0}) ORDER BY name`).map(r => [r.id, r.name] as [number, string])];
const orgOptions = (w: Who): [number | string, string][] => {
  const orgs = all(`SELECT id, name FROM organisations WHERE kind = 'league' ORDER BY name`);
  return [...(canOrg(w, null) ? [['', 'The federation (no league body)'] as [string, string]] : []), ...orgs.filter(o => canOrg(w, o.id)).map(o => [o.id, o.name] as [number, string])];
};

export function keyLoginPage(error = '') {
  return page('Admin key', html`<div class="signin"><h1>Sign in with the admin key</h1>
    <form class="card form" method="post" action="/admin/login">
      ${error ? html`<p class="errbox">${error}</p>` : ''}
      <label>Admin key<input type="password" name="key" autocomplete="current-password" required autofocus></label>
      <button>Sign in</button>
    </form><p class="note"><a href="/login">Sign in with email and password</a></p></div>`, { active: '/admin' });
}

// ---------- Fixtures ----------

export function adminFixtures(w: Who, q: { c?: string; s?: string; msg?: string } = {}) {
  const c = q.c ? Number(q.c) : 0;
  const s = ['upcoming', 'done', 'all'].includes(q.s ?? '') ? q.s! : 'all';
  const where: string[] = []; const p: any[] = [];
  const entries = visibleEntries(w);
  if (entries) { where.push(`(f.home_team_id IN (${inList(entries)}) OR f.away_team_id IN (${inList(entries)}))`); p.push(...entries, ...entries); }
  if (c) { where.push('f.competition_id = ?'); p.push(c); }
  if (s === 'upcoming') where.push(`f.status != 'submitted'`);
  if (s === 'done') where.push(`f.status = 'submitted'`);
  const list = listFixtures(where.join(' AND ') || '1=1', ...p);
  const counts = new Map(all(`SELECT fixture_id, team_id, COUNT(*) AS n FROM team_sheets GROUP BY fixture_id, team_id`).map(r => [`${r.fixture_id}:${r.team_id}`, r.n]));
  const comps = compOptions(w);
  const filterComps: [number, string][] = entries
    ? [...new Map(list.map(f => [f.competition_id, `${f.competition} ${f.season}`] as [number, string])).entries()]
    : all('SELECT id, name, season FROM competitions ORDER BY id DESC').map(x => [x.id, `${x.name} ${x.season}`]);
  let lastDay = '';
  const rows = list.map(f => {
    const day = fmtDate(f.kickoff);
    const dayRow = day !== lastDay ? html`<tr class="dayrow"><td colspan="8">${day}</td></tr>` : '';
    lastDay = day;
    const sh = (t: number) => counts.get(`${f.id}:${t}`) ?? 0;
    const sheets = sh(f.home_team_id) && sh(f.away_team_id) ? html`<span class="tick">✓</span> ${sh(f.home_team_id)} / ${sh(f.away_team_id)}` : html`<span class="miss">${sh(f.home_team_id) || sh(f.away_team_id) ? 'One missing' : 'Missing'}</span>`;
    return html`${dayRow}<tr>
      ${td('Kick-off', fmtTime(f.kickoff))}
      ${td('Match', html`<a href="/admin/fixtures/${f.id}"><b>${f.home}</b> v <b>${f.away}</b></a>`)}
      ${td('Competition', html`${f.competition} <small>${f.season}</small>`)}
      ${td('Venue', f.venue ?? '')}
      ${td('Referee', html`${f.referee ?? html`<span class="miss">Not appointed</span>`}${f.ar1 || f.ar2 ? html`<br><small>AR: ${[f.ar1, f.ar2].filter(Boolean).join(', ')}</small>` : ''}${f.fourth_official ? html`<br><small>4th: ${f.fourth_official}</small>` : ''}${f.fifth_official ? html`<br><small>5th: ${f.fifth_official}</small>` : ''}${recorderRole(f) !== 'referee' ? html`<br><small>Recorded by the ${RECORDER_NAMES[recorderRole(f)]}</small>` : ''}${f.coach ? html`<br><small>Coach: ${f.coach}</small>` : ''}`)}
      ${td('Team sheets', sheets)}
      ${td('Status', badge(f.status, fullTimeBlown(f)))}
      ${td('', html`<a class="btn small" href="/admin/fixtures/${f.id}">Open</a>`, 'r')}</tr>`;
  });
  const entryOpts = entryOptions(w);
  const addForm = comps.length && entryOpts.length ? html`<form class="card form" method="post" action="/admin/fixtures"><div class="formgrid">
      <label>Competition${sel('competition_id', comps, c || comps[0]?.[0])}</label>
      <label>Home${sel('home_team_id', entryOpts, '')}</label>
      <label>Away${sel('away_team_id', entryOpts, '')}</label>
      <label>Kick-off (${TZ})<input type="datetime-local" name="kickoff" required></label>
      <label>Venue<input name="venue" placeholder="e.g. Pitch 1, DESS"></label>
      ${w.refManager || w.authority || w.leagueOrgs.length ? html`<label>Referee${sel('referee_id', refOptions(officialSports(w)), '')}</label>
      ${arFields('', '', officialSports(w))}
      ${fourthField(null, officialSports(w))}
      ${coachField('', officialSports(w))}` : ''}
      <label>Home jersey colour${colourSelect('home_colour', null)}</label>
      <label>Away jersey colour${colourSelect('away_colour', null)}</label>
    </div><button>Add fixture</button></form>${teamFilter(w)}`
    : comps.length ? html`<p class="note">Enter teams into a competition (Entries) before adding fixtures.</p>` : '';
  return adminPage('Fixtures', '/admin/fixtures', html`
    <div class="head"><h1>Fixtures</h1>
      <form class="filters" method="get" action="/admin/fixtures">
        ${sel('c', [[0, 'All competitions'], ...filterComps], c, ' onchange="this.form.submit()" aria-label="Competition"')}
        ${sel('s', [['all', 'All matches'], ['upcoming', 'Not finished'], ['done', 'Full time']], s, ' onchange="this.form.submit()" aria-label="Status"')}
        <noscript><button>Show</button></noscript>
      </form></div>
    ${comps.length ? adder("Add fixture", !list.length, addForm || html``) : ''}
    ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Kick-off</th><th class="l">Match</th><th class="l">Competition</th><th class="l">Venue</th><th class="l">Referee</th><th class="l">Team sheets</th><th class="l">Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table>` : html`<p class="empty">No fixtures${c || s !== 'all' ? ' match this filter' : ' yet'}.</p>`}`, q.msg, w);
}

/** Can this person open this fixture at all? */
export function canSeeFixture(w: Who, f: { home_team_id: number; away_team_id: number }) {
  const e = visibleEntries(w);
  return !e || e.includes(f.home_team_id) || e.includes(f.away_team_id);
}

/** Players who already have cards this season, to flag on team sheets. */
function cardCounts(clubId: number) {
  const out = new Map<number, { y: number; r: number }>();
  for (const r of all(`SELECT ts.player_id, me.data FROM match_events me JOIN fixtures f ON f.id = me.fixture_id
      JOIN team_sheets ts ON ts.fixture_id = me.fixture_id AND ts.shirt = me.player
        AND ts.team_id = CASE me.team WHEN 'home' THEN f.home_team_id ELSE f.away_team_id END
      JOIN players p ON p.id = ts.player_id
      WHERE me.type = 'card' AND p.club_id = ? AND me.id NOT IN (SELECT json_extract(data, '$.target') FROM match_events WHERE type = 'void' AND fixture_id = me.fixture_id)`, clubId)) {
    const c = out.get(r.player_id) ?? { y: 0, r: 0 };
    if (JSON.parse(r.data).colour === 'yellow') c.y++; else c.r++;
    out.set(r.player_id, c);
  }
  return out;
}

/** The team sheet editor for one side: pick from the club's players, or type names. */
function sheetEditor(f: any, side: 'home' | 'away', locked: boolean) {
  const entryId = side === 'home' ? f.home_team_id : f.away_team_id;
  const name = side === 'home' ? f.home : f.away;
  const entry = one('SELECT * FROM teams WHERE id = ?', entryId);
  const rules = rulesOf(f); const max = rules.squad.starters + rules.squad.bench;
  const current = sheet(f.id, entryId) as any[];
  const withIds = all('SELECT shirt, player_id FROM team_sheets WHERE fixture_id = ? AND team_id = ?', f.id, entryId);
  const numberOf = new Map(withIds.filter(r => r.player_id).map(r => [r.player_id, r.shirt]));
  const group = entry?.club_team_id ? one('SELECT age_group_id FROM club_teams WHERE id = ?', entry.club_team_id)?.age_group_id : null;
  const players = all(`SELECT * FROM players WHERE club_id = ? AND active = 1 ORDER BY ${group ? `(age_group_id = ${Number(group)}) DESC,` : ''} last_name, first_name`, entry?.club_id ?? 0);
  const cards = players.length ? cardCounts(entry.club_id) : new Map();
  const typed = withIds.filter(r => !r.player_id).map(r => `${r.shirt} ${current.find(c => c.shirt === r.shirt)?.player_name ?? ''}`).join('\n');
  const prev = one(`SELECT 1 AS k FROM team_sheets ts JOIN fixtures fx ON fx.id = ts.fixture_id WHERE ts.team_id = ? AND ts.fixture_id != ? LIMIT 1`, entryId, f.id);
  return html`<form class="card form sheet-editor" method="post" action="/admin/fixtures/${f.id}/sheet/${side}">
    <h2>${name}</h2>
    ${locked ? html`<p class="note">The match has been recorded; the team sheet can't change now.</p>` : ''}
    <p class="note">Give each player in the squad a shirt number: 1–${rules.squad.starters} start, ${rules.squad.starters + 1}–${max} on the bench. Leave the number empty for players not selected.</p>
    ${players.length ? html`<table class="tbl picker"><thead><tr><th>No.</th><th class="l">Player</th><th class="l">Notes</th></tr></thead><tbody>
      ${players.map(p => { const c = cards.get(p.id); return html`<tr>
        <td><input class="num" name="p${p.id}" inputmode="numeric" maxlength="2" value="${numberOf.get(p.id) ?? ''}"${raw(locked ? ' disabled' : '')} aria-label="Shirt number for ${p.first_name} ${p.last_name}"></td>
        <td class="l">${p.first_name} ${p.last_name}${p.age_group_id && p.age_group_id !== group && group ? html` <small>other age group</small>` : ''}</td>
        <td class="l">${c ? html`<span class="${c.r ? 'miss' : ''}">${c.r ? `${c.r} red` : ''}${c.r && c.y ? ', ' : ''}${c.y ? `${c.y} yellow` : ''} this season</span>` : ''}</td></tr>`; })}
    </tbody></table>` : html`<p class="note">This club has no player list yet${canAddPlayersHint(entry?.club_id)}. Type the squad below, one per line: number then name.</p>`}
    <label>${players.length ? 'Players not on the list (one per line: number then name)' : 'Squad (one per line: number then name)'}
      <textarea name="typed" rows="${players.length ? 3 : max + 1}"${raw(locked ? ' disabled' : '')}>${typed}</textarea></label>
    ${players.length && !locked ? html`<p class="sheet-count" aria-live="polite"></p>` : ''}
    ${locked ? '' : html`<div class="actions"><button>Save ${name} team sheet</button>
      ${!current.length && prev ? html`<button name="copy" value="1" class="secondary" formnovalidate>Copy from their last match</button>` : ''}</div>`}
  </form>`;
}
const canAddPlayersHint = (clubId?: number) => clubId ? html` (<a href="/admin/clubs/${clubId}/players">add players</a>)` : '';

export function adminFixture(w: Who, id: number, msg = '', hubLink?: string, statsLink?: string) {
  const f = getFixture(id);
  if (!f) return null;
  if (!canSeeFixture(w, f)) return forbiddenPage(w);
  const rules = rulesOf(f);
  const events = one<{ n: number }>('SELECT COUNT(*) AS n FROM match_events WHERE fixture_id = ?', id)!.n;
  const locked = events > 0;
  const full = canComp(w, f.competition_id);
  const sides = (['home', 'away'] as const).filter(s => canSheet(w, s === 'home' ? f.home_team_id : f.away_team_id));
  const otherSheet = (['home', 'away'] as const).filter(s => !sides.includes(s)).map(s => {
    const list = sheet(id, s === 'home' ? f.home_team_id : f.away_team_id);
    return html`<section class="card form"><h2>${s === 'home' ? f.home : f.away}</h2><p class="note">${list.length ? `${list.length} players named.` : 'No team sheet yet.'}</p></section>`;
  });
  return adminPage(`${f.home} v ${f.away}`, '/admin/fixtures', html`
    <p class="crumb"><a href="/admin/fixtures">← Fixtures</a></p>
    <div class="head"><h1>${f.home} <small>v</small> ${f.away}</h1>
      <p class="meta">${badge(f.status, fullTimeBlown(f))} ${fmtDateTime(f.kickoff)} · ${f.competition} · ${events} events recorded · <a href="/matches/${f.id}">Public page</a>${events && canSeeReports(w) ? html` · <a href="/admin/fixtures/${f.id}/report.pdf">Match report with full names (PDF)</a>` : ''}</p></div>
    <div class="grid2"><section>
      ${sides.map(s => sheetEditor(f, s, locked))}${otherSheet}
    </section><aside>
      ${full ? html`<form class="card form" method="post" action="/admin/fixtures/${f.id}"><h2>Details</h2>
        ${locked ? html`<p class="note">Competition and teams are fixed once the referee has recorded events.</p>
          <input type="hidden" name="competition_id" value="${f.competition_id}"><input type="hidden" name="home_team_id" value="${f.home_team_id}"><input type="hidden" name="away_team_id" value="${f.away_team_id}">`
        : html`<label>Competition${sel('competition_id', compOptions(w), f.competition_id)}</label>
          <label>Home${sel('home_team_id', entryOptions(w), f.home_team_id)}</label>
          <label>Away${sel('away_team_id', entryOptions(w), f.away_team_id)}</label>`}
        <label>Kick-off (${TZ})<input type="datetime-local" name="kickoff" value="${toLocalInput(f.kickoff)}" required></label>
        <label>Venue<input name="venue" value="${f.venue ?? ''}"></label>
        ${canAppoint(w, f.competition_id) ? html`<label>Referee${sel('referee_id', refOptions([sportOfComp(f.competition_id)], [f.referee_id]), f.referee_id)}</label>
        ${arFields(f.ar1_id, f.ar2_id, [sportOfComp(f.competition_id)])}
        ${fourthField(f, [sportOfComp(f.competition_id)])}
        ${coachField(f.coach_id, [sportOfComp(f.competition_id)])}` : html`<p class="note">Match officials: ${f.referee ?? 'referee not appointed yet'}${f.ar1 || f.ar2 ? ` · AR ${[f.ar1, f.ar2].filter(Boolean).join(', ')}` : ''}. The referee managers appoint them.</p>`}
        <label>${f.home} jersey colour${colourSelect('home_colour', f.home_colour)}</label>
        <label>${f.away} jersey colour${colourSelect('away_colour', f.away_colour)}</label>
        <p class="note">${rules.format} · ${rules.periodMinutes}-min halves. The referee can change jersey colours, 7s/15s and half length on the day.</p>
        <button>Save details</button></form>${teamFilter(w)}`
      : w.refManager ? html`<form class="card form" method="post" action="/admin/fixtures/${f.id}/referee"><h2>Match officials</h2>
        <label>Appointed referee${sel('referee_id', refOptions([sportOfComp(f.competition_id)], [f.referee_id]), f.referee_id)}</label>
        ${arFields(f.ar1_id, f.ar2_id, [sportOfComp(f.competition_id)])}
        ${fourthField(f, [sportOfComp(f.competition_id)])}
        ${coachField(f.coach_id, [sportOfComp(f.competition_id)])}
        <p class="note">${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''}</p><button>Save appointment</button></form>`
      : html`<section class="card form"><h2>Details</h2><p>${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''}</p><p>Referee: ${f.referee ?? 'not appointed yet'}</p>${f.ar1 || f.ar2 ? html`<p>AR1: ${f.ar1 ?? '—'} · AR2: ${f.ar2 ?? '—'}</p>` : ''}${f.coach ? html`<p>Referee coach: ${f.coach}</p>` : ''}${f.fourth_official || f.fifth_official ? html`<p>4th: ${f.fourth_official ?? '—'} · 5th: ${f.fifth_official ?? '—'}</p>` : ''}<p>Recorded by: ${RECORDER_NAMES[recorderRole(f)]}</p></section>`}
      ${w.refManager || canAppoint(w, f.competition_id) ? fixtureOfficiating(f) : ''}
      ${statsOfficialBox(f, w, statsLink)}
      ${canStats(w, f) ? statsBox(f) : ''}
      ${voiceBox(f, w, hubLink)}
      ${w.refManager || w.authority ? adminFixtureDev(f) : ''}
      ${canCast(w, f) ? html`<section class="card form"><h2>Broadcast</h2><p class="note">Streaming this match: the overlay link, setup steps and the video link for the public match page.</p><a class="btn small secondary" href="/broadcast/match/${f.id}">Open the stream kit</a></section>` : ''}
      ${full && f.recorder_device ? html`<form class="card form" method="post" action="/admin/fixtures/${f.id}/release"><h2>Recording device</h2>
        <p class="note">Being recorded on device <code>${f.recorder_device}</code>; other devices are refused so nothing counts twice.
        If the referee had to switch phone or watch, release it. Events already recorded are kept.</p>
        <button class="warn">Release recorder</button></form>` : ''}
      ${full && f.status === 'submitted' ? html`<form class="card form" method="post" action="/admin/fixtures/${f.id}/reopen"><h2>Reopen</h2>
        <p class="note">Takes the result out of the table so the referee can correct the record and submit again. Nothing is deleted.</p>
        <button class="warn">Reopen match record</button></form>` : ''}
      ${full ? deleteBox(`/admin/fixtures/${f.id}/delete`, 'fixture', locked ? ['recorded match events'] : []) : ''}
    </aside></div>
    <script>
    // Shows how many players are picked, and highlights them, as numbers are typed.
    document.querySelectorAll('form.sheet-editor').forEach(form => {
      const out = form.querySelector('.sheet-count'); if (!out) return;
      const update = () => {
        let start = 0, bench = 0;
        form.querySelectorAll('input.num').forEach(i => { const n = parseInt(i.value, 10); i.closest('tr').classList.toggle('on', n > 0);
          if (n > 0 && n <= ${rules.squad.starters}) start++; else if (n > ${rules.squad.starters}) bench++; });
        out.textContent = start + bench ? start + ' starting, ' + bench + ' on the bench' : '';
      };
      form.addEventListener('input', update); update();
    });
    </script>`, msg, w);
}

// ---------- Competitions ----------

export function adminCompetitions(w: Who, msg = '') {
  const ids = manageableComps(w);
  const list = all(`SELECT c.*, o.name AS body, (SELECT COUNT(*) FROM teams t WHERE t.competition_id = c.id) AS teams,
    (SELECT COUNT(*) FROM fixtures f WHERE f.competition_id = c.id) AS fixtures,
    (SELECT COUNT(*) FROM fixtures f WHERE f.competition_id = c.id AND f.status = 'submitted') AS played
    FROM competitions c LEFT JOIN organisations o ON o.id = c.organisation_id WHERE c.id IN (${inList(ids)}) ORDER BY c.id DESC`, ...ids);
  return adminPage('Competitions', '/admin/competitions', html`
    <div class="head"><h1>Competitions</h1></div>
    ${adder('Add competition', !list.length, competitionForm(w, '/admin/competitions', null, 'Add competition'))}
    ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Competition</th><th class="l">Run by</th><th class="l">Format</th><th class="l">Table points</th><th class="l">Names in public</th><th>Entries</th><th>Fixtures</th><th>Played</th><th></th></tr></thead><tbody>
      ${list.map(c => { const r = normaliseRules(JSON.parse(c.ruleset)); return html`<tr>
        ${td('Competition', html`<a href="/admin/competitions/${c.id}"><b>${c.name}</b></a> <small>${c.season}</small>`)}
        ${td('Run by', c.body ?? 'The federation')}
        ${td('Format', formatText(c, r))}
        ${td('Table points', c.sport === 'other' ? '–' : POINTS_TEXT[pointsOf(c.ruleset)])}
        ${td('Names in public', (NAME_MODES[c.public_names ?? 'full'] ?? '').split(' — ')[0])}
        ${td('Entries', html`<a href="/admin/teams?c=${c.id}">${c.teams}</a>`, '')}${td('Fixtures', html`<a href="/admin/fixtures?c=${c.id}">${c.fixtures}</a>`, '')}${td('Played', c.played, '')}
        ${td('', html`<a class="btn small" href="/admin/competitions/${c.id}">Edit</a>`, 'r')}</tr>`; })}
    </tbody></table>` : html`<p class="empty">No competitions yet.</p>`}`, msg, w);
}

function competitionForm(w: Who, action: string, c: any | null, button: string) {
  const r = c ? normaliseRules(JSON.parse(c.ruleset)) : null;
  const orgs = orgOptions(w);
  return html`<form class="card form" method="post" action="${action}"><div class="formgrid">
    <label>Name<input name="name" required value="${c?.name ?? ''}" placeholder="e.g. DASSA U18 7s, or U16 Cup A"></label>
    <label>Season<input name="season" required value="${c?.season ?? currentSeason(orgSeasonStart(Number(orgs[0]?.[0]) || null))}" placeholder="${currentSeason()}"></label>
    <label>Event or tournament (optional)<input name="event" value="${c?.event ?? ''}" placeholder="e.g. Dubai 7s Youth 2027" list="events"></label>
    <datalist id="events">${all('SELECT DISTINCT event FROM competitions WHERE event IS NOT NULL ORDER BY event').map(e => html`<option value="${e.event}">`)}</datalist>
    <label>Age group (optional)<input name="age_group" value="${c?.age_group ?? ''}" placeholder="e.g. U16, U19, Men"></label>
    <label>Division (optional)<input name="division" value="${c?.division ?? ''}" placeholder="e.g. A or B, when an age group has more than one"></label>
    <label>Run by${sel('organisation_id', orgs, c ? (c.organisation_id ?? '') : orgs[0]?.[0])}</label>
    <label>Sport and format${sel('format', SPORT_OPTS, compKind(c, r))}</label>
    <label>Other sport: its name<input name="sport_name" value="${c?.sport_name ?? ''}" placeholder="e.g. Athletics, Swimming (only for placings-only)"></label>
    <label>Half or quarter length in minutes<input type="number" name="periodMinutes" min="1" max="60" value="${r?.periodMinutes ?? ''}" placeholder="Blank = standard (rugby 40 or 7, netball 15, basketball 10, football 45)"></label>
    <label>Cricket: overs per innings<input type="number" name="overs" min="1" max="50" value="${r?.sport === 'cricket' ? r.overs ?? 20 : ''}" placeholder="Blank = 20 (T20). e.g. 10 for younger age groups, 50 for one-day"></label>
    <label>Table points${sel('points', c ? POINTS_OPTS : [['', 'Standard for the sport (15s league, 7s tournament, netball 2/1/0, basketball 2/1, football 3/1/0)'], ...POINTS_OPTS], c ? pointsOf(c.ruleset) : '')}</label>
    <label class="check"><input type="checkbox" name="superShot" value="1"${raw(r?.superShot ? ' checked' : '')}> Netball: Super Shot (2 points from the outer circle in the last 5 minutes of each quarter)</label>
    <label>Points for final placings (school dashboard)<input name="placing_points" value="${placingPoints(c ?? {}).join(', ')}" placeholder="10, 8, 6, 5, 4, 3, 2, 1"></label>
    <label>Player names on the public site and PDF${nameModeSelect(c?.public_names ?? 'full')}</label>
    <label>League or tournament${sel('kind', [['', 'Automatic: a tournament when it has pools or knockouts'], ['league', 'League: officials accept or decline each match'], ['tournament', 'Tournament: officials accept the whole tournament once']], c?.kind ?? '')}</label>
    <label>Referee game plan${sel('game_plan', [['optional', 'Optional'], ['required', 'Required before every match (e.g. WAP)']], c?.game_plan ?? 'optional')}</label>
    </div><p class="note">Admins, referees and team managers always see full names. For under-18s use "first name and initial" or "shirt numbers only".</p>
    <button>${button}</button></form>`;
}

export function adminCompetition(w: Who, id: number, msg = '') {
  const c = one('SELECT * FROM competitions WHERE id = ?', id);
  if (!c) return null;
  if (!canComp(w, id)) return forbiddenPage(w);
  const teams = one('SELECT COUNT(*) AS n FROM teams WHERE competition_id = ?', id).n;
  const fixtures = one('SELECT COUNT(*) AS n FROM fixtures WHERE competition_id = ?', id).n;
  return adminPage(c.name, '/admin/competitions', html`
    <p class="crumb"><a href="/admin/competitions">← Competitions</a></p>
    <h1>${c.name} <small>${c.season}</small></h1>
    <div class="grid2"><section>${competitionForm(w, `/admin/competitions/${id}`, c, 'Save competition')}
      <p class="note">Changing the format resets the laws to that format's standard (sin bin, squad size, kick clocks). Matches already played keep the rules the referee used.</p></section>
    <aside><section class="card form"><h2>In this competition</h2>
      <p><a href="/admin/teams?c=${id}">${teams} entries</a> · <a href="/admin/fixtures?c=${id}">${fixtures} fixtures</a> · <a href="/table?c=${id}">Table</a></p></section>
      <form class="card form" method="post" action="/admin/competitions/${id}/division"><h2>Add another division</h2>
        <p class="note">For a second competition in the same age group, such as a B division when many teams enter. It copies the event, laws and body; teams are entered separately.</p>
        <div class="formgrid"><label>Name<input name="name" required value="${c.age_group ? `${c.age_group} ${nextDivision(c.division)}` : `${c.name} ${nextDivision(c.division)}`}"></label>
        <label>Division<input name="division" value="${nextDivision(c.division)}"></label></div><button>Add division</button></form>
      ${deleteBox(`/admin/competitions/${id}/delete`, 'competition', [teams ? `${teams} entries` : '', fixtures ? `${fixtures} fixtures` : ''].filter(Boolean))}
    </aside></div>
    ${c.sport === 'other' ? '' : poolsSection(id, normaliseRules(JSON.parse(c.ruleset)))}
    ${c.sport === 'other' ? '' : knockoutSection(id, normaliseRules(JSON.parse(c.ruleset)), canAppoint(w, id))}
    ${placingsSection(id, true)}`, msg, w);
}

/** Knockout stage: choose a format to create the plan; then the list of planned matches with times and overrides. */
function knockoutSection(id: number, rules: ReturnType<typeof normaliseRules>, appointOk = true) {
  advance(id);
  const plan = bracketView(id);
  const slotDefault = rules.periods * rules.periodMinutes + (rules.format === '7s' ? 8 : 25);
  const teams = one('SELECT COUNT(*) AS n FROM teams WHERE competition_id = ?', id).n;
  const pools = poolsOf(id).length;
  const lastPool = one(`SELECT MAX(kickoff) AS k FROM fixtures WHERE competition_id = ? AND COALESCE(stage, 'pool') = 'pool'`, id).k;
  const startDefault = lastPool ? toLocalInput(new Date(Date.parse(lastPool) + slotDefault * 60_000).toISOString()) : '';
  const sizeDefault = teams >= 16 ? 8 : teams >= 8 ? 8 : 4;
  if (!plan.length) return html`<section class="card form" id="knockouts"><h2>Knockout stage</h2>
    <p class="note">Choose how the tournament finishes. The matches are planned now with placeholders such as "1st Pool A" or "Winner Cup QF1", and each becomes a real fixture, with team sheets and a referee, as soon as both teams are known.</p>
    <form method="post" action="/admin/competitions/${id}/knockouts">
      <div class="formats">${(Object.keys(FORMATS) as FormatKey[]).map((k, i) => html`<label class="format"><input type="radio" name="format" value="${k}"${raw((pools ? k === 'tiered' : k === 'top4') ? ' checked' : '')}>
        <span><b>${FORMATS[k].name}</b><small>${FORMATS[k].help}</small></span></label>`)}</div>
      <div class="formgrid">
        <label>Teams per bracket${sel('size', [[2, '2 (finals only)'], [4, '4 (semi-finals)'], [8, '8 (quarter-finals)'], [16, '16 (round of 16)']], sizeDefault)}</label>
        <label>Cup names, best first<input name="cups" value="Cup, Plate, Bowl, Shield"></label>
        <label class="check"><input type="checkbox" name="drop" value="1" checked> Tiered cups: first-round losers drop into the next cup</label>
        <label class="check"><input type="checkbox" name="third" value="1"> Play a 3rd-place match</label>
        <label>First knockout kick-off<input type="datetime-local" name="start" required value="${startDefault}"></label>
        <label>Minutes per match slot<input type="number" name="slot" min="5" max="240" value="${slotDefault}"></label>
        <label>Number of pitches<input type="number" name="pitches" min="1" max="20" value="1"></label>
        <label>Pitch names (optional, comma separated)<input name="pitch_names" placeholder="e.g. Pitch 3, Pitch 4"></label>
        <label>Half length for the final, in minutes (optional)<input type="number" name="final_minutes" min="1" max="60" placeholder="${rules.format === '7s' ? 'e.g. 10' : ''}"></label>
      </div>
      <p class="note">${teams} teams${pools ? ` in ${pools} pools` : ''}. Bracket sizes must fit the number of teams (e.g. 12 teams: brackets of 4, or 8 + 4).</p>
      <button>Create knockout matches</button></form></section>`;
  const entries: [number | string, string][] = [['', 'From the results'], ...all('SELECT id, name FROM teams WHERE competition_id = ? ORDER BY name', id).map(t => [t.id, t.name] as [number, string])];
  const refs = refOptions([sportOfComp(id)]), appoint = appointOk;
  const played = plan.some(m => m.status !== 'planned' && m.status !== 'scheduled');
  return html`<section class="card form" id="knockouts"><h2>Knockout stage</h2>
    <p class="note">Teams fill in automatically when a pool finishes or a match is submitted. Use Edit to change a time or pitch, to put a team in by hand, or to name the winner of a drawn match.
      <a href="/bracket?c=${id}">Public bracket →</a></p>
    <table class="tbl stack ko"><thead><tr><th class="l">Match</th><th class="l">Home</th><th class="l">Away</th><th class="l">Kick-off</th><th class="l">Pitch</th><th>Score</th><th></th></tr></thead><tbody>
    ${plan.map(m => html`<tr class="${m.known ? '' : 'planned'}">
      ${td('Match', html`<b>${m.label}</b>`)}${td('Home', m.home)}${td('Away', m.away)}
      ${td('Kick-off', m.kickoff ? fmtDateTime(m.kickoff) : '')}${td('Pitch', m.venue ?? '')}
      ${td('Score', m.score ? `${m.score[0]}–${m.score[1]}` : m.known ? 'Ready' : 'Waiting', '')}
      ${td('', html`<details class="koedit"><summary class="btn small secondary">Edit</summary>
        <form method="post" action="/admin/knockouts/${m.id}"><div class="formgrid">
          ${m.fixture ? html`<p class="note">This match is a fixture now: change its time, pitch and referee on <a href="/admin/fixtures/${m.fixture.id}">its fixture page</a>.</p>` : html`
          <label>Kick-off<input type="datetime-local" name="kickoff" value="${m.kickoff ? toLocalInput(m.kickoff) : ''}"></label>
          <label>Pitch<input name="venue" value="${m.venue ?? ''}"></label>
          ${appoint ? html`<label>Referee${sel('referee_id', refs, m.referee_id ?? '')}</label>` : ''}`}
          <label>Home team${sel('home_override', entries, m.home_override ?? '')}</label>
          <label>Away team${sel('away_override', entries, m.away_override ?? '')}</label>
          ${m.fixture && m.score && m.score[0] === m.score[1] ? html`${drawFacts(m.fixture)}<label>Winner of the drawn match${sel('winner_override', [['', 'Not decided'], [m.fixture.home_team_id, m.fixture.home], [m.fixture.away_team_id, m.fixture.away]], m.winner_override ?? '')}</label>` : ''}
        </div><button class="small">Save</button></form></details>`, 'r')}</tr>`)}
    </tbody></table>
    ${played ? html`<p class="note">Knockout matches have been played, so the plan can't be deleted.</p>`
      : html`<form method="post" action="/admin/competitions/${id}/knockouts/delete" onsubmit="return confirm('Delete the whole knockout plan, including its fixtures not yet played?')"><button class="small warn">Delete knockout plan</button></form>`}
  </section>`;
}

/** The facts the desk weighs when a knockout match is still level: tries, extra time, and the pool record. */
function drawFacts(f: FixtureRow) {
  const rules = matchRules(f), tl = timeline(f);
  const side = (team: 'home' | 'away', teamId: number) => {
    const scores = tl.filter(e => e.type === 'score' && e.team === team);
    const t = one('SELECT pool_id FROM teams WHERE id = ?', teamId);
    const row = t?.pool_id ? standings(f.competition_id, t.pool_id).find(r => r.teamId === teamId) : null;
    return { tries: scores.filter(e => e.data.kind === 'try' || e.data.kind === 'penalty_try').length,
      et: scores.filter(e => e.period > rules.periods).reduce((n, e) => n + e.points, 0),
      first: scores[0] ? fmtClock(scores[0].period, scores[0].clockMs, rules) : '–', row };
  };
  const h = side('home', f.home_team_id), a = side('away', f.away_team_id);
  const extra = tl.some(e => e.period > rules.periods);
  return html`<div class="drawfacts"><p class="note"><b>Level after ${extra ? 'extra time' : 'normal time'}.</b> The tournament rules decide; these are the facts on record.</p>
    <table class="tbl"><thead><tr><th class="l"></th><th>${f.home_short}</th><th>${f.away_short}</th></tr></thead><tbody>
      <tr><td class="l">Tries in this match</td><td>${h.tries}</td><td>${a.tries}</td></tr>
      <tr><td class="l">Points in extra time</td><td>${extra ? h.et : '–'}</td><td>${extra ? a.et : '–'}</td></tr>
      <tr><td class="l">First score</td><td>${h.first}</td><td>${a.first}</td></tr>
      ${h.row || a.row ? html`<tr><td class="l">Pool points difference</td><td>${h.row ? h.row.pf - h.row.pa : '–'}</td><td>${a.row ? a.row.pf - a.row.pa : '–'}</td></tr>
      <tr><td class="l">Pool tries</td><td>${h.row?.tf ?? '–'}</td><td>${a.row?.tf ?? '–'}</td></tr>` : ''}
    </tbody></table></div>`;
}

const nextDivision = (d: string | null) => /^[A-Y]$/i.test(d ?? '') ? String.fromCharCode(d!.toUpperCase().charCodeAt(0) + 1) : d ? `${d} 2` : 'B';

/** Pools: how many, which team is in which, seeding, and creating the pool matches. */
function poolsSection(id: number, rules: ReturnType<typeof normaliseRules>) {
  const pools = poolsOf(id);
  const entries = all(`SELECT t.id, t.name, t.seed, t.pool_id, cl.short FROM teams t JOIN clubs cl ON cl.id = t.club_id WHERE t.competition_id = ? ORDER BY t.seed IS NULL, t.seed, t.name`, id);
  const poolMatches = one(`SELECT COUNT(*) AS n FROM fixtures WHERE competition_id = ? AND COALESCE(stage, 'pool') = 'pool'`, id).n;
  if (!pools.length) return html`<section class="card form" id="pools"><h2>Pools</h2>
    <p class="note">Split the teams into pools that each play a round-robin, with a table per pool. Leave this out for a league where everyone plays everyone.</p>
    <form method="post" action="/admin/competitions/${id}/pools" class="row-form">
      <label>Number of pools<input type="number" name="count" min="1" max="16" value="${Math.max(1, Math.round(entries.length / 4))}"></label>
      <label class="check"><input type="checkbox" name="spread" value="1" checked> Spread the ${entries.length} entered teams across them by seed</label>
      <button>Set up pools</button></form></section>`;
  const options: [number | string, string][] = [['', 'No pool'], ...pools.map(p => [p.id, p.name] as [number, string])];
  const counts = new Map(pools.map(p => [p.id, entries.filter(e => e.pool_id === p.id).length]));
  const slotDefault = rules.periods * rules.periodMinutes + (rules.format === '7s' ? 8 : 25);
  return html`<section class="card form" id="pools"><h2>Pools</h2>
    <p class="note">Seed 1 is the strongest team. "Spread by seed" deals the teams out like cards (1, 2, 3, then back 3, 2, 1) so the strongest teams start in different pools.
      Pool tables use World Rugby's 7s tie-breakers when the competition uses sevens points.</p>
    <form method="post" action="/admin/competitions/${id}/pools/assign">
      <table class="tbl"><thead><tr><th class="l">Team</th><th>Seed</th><th class="l">Pool</th></tr></thead><tbody>
      ${entries.map(e => html`<tr><td class="l">${e.name} <small>${e.short}</small></td>
        <td><input class="num" type="number" min="1" name="seed_${e.id}" value="${e.seed ?? ''}"></td>
        <td class="l">${sel(`pool_${e.id}`, options, e.pool_id ?? '')}</td></tr>`)}
      </tbody></table>
      <div class="actions"><button>Save seeds and pools</button>
        <button class="secondary" formaction="/admin/competitions/${id}/pools/spread" onclick="return confirm('Put every team in a pool by seed? This replaces the current pools.')">Spread by seed</button></div>
    </form>
    <h3>Pools</h3>
    <table class="tbl"><thead><tr><th class="l">Name</th><th>Teams</th><th></th></tr></thead><tbody>
      ${pools.map(p => html`<tr><td class="l"><form class="row-form" method="post" action="/admin/competitions/${id}/pools/${p.id}">
          <input name="name" value="${p.name}" aria-label="Pool name"><button class="small secondary">Rename</button></form></td>
        <td>${counts.get(p.id)}</td>
        <td class="r">${counts.get(p.id) ? '' : html`<form method="post" action="/admin/competitions/${id}/pools/${p.id}/delete"><button class="small warn">Delete</button></form>`}</td></tr>`)}
    </tbody></table>
    <form method="post" action="/admin/competitions/${id}/pools"><input type="hidden" name="count" value="${pools.length + 1}"><button class="small secondary">+ Add a pool</button></form>
    <h3>Create the pool matches</h3>
    <p class="note">Every team plays every other team in its pool once. Pools take turns, no team plays twice at the same time, and teams get a rest between matches where possible.
      ${poolMatches ? html`<b>${poolMatches} pool matches exist already; only missing ones are added.</b>` : ''} Times and pitches can be changed afterwards in Fixtures.</p>
    <form method="post" action="/admin/competitions/${id}/pools/schedule"><div class="formgrid">
      <label>First kick-off<input type="datetime-local" name="start" required></label>
      <label>Minutes per match slot<input type="number" name="slot" min="5" max="240" value="${slotDefault}"></label>
      <label>Number of pitches<input type="number" name="pitches" min="1" max="20" value="1"></label>
      <label>Pitch names (optional, comma separated)<input name="pitch_names" placeholder="e.g. Pitch 3, Pitch 4"></label>
    </div><button>Create pool matches</button></form>
  </section>`;
}

// ---------- Clubs & schools ----------

const myClubIds = (w: Who) => [...new Set([...w.clubs, ...w.managerClubs])];

export function adminClubs(w: Who, msg = '') {
  const league = top(w) || w.leagueOrgs.length > 0;
  const mine = myClubIds(w);
  if (!league && mine.length === 1) return null;   // the server sends a single-club user straight to their club
  const list = all(`SELECT c.*, (SELECT COUNT(*) FROM club_teams t WHERE t.club_id = c.id) AS teams,
    (SELECT COUNT(*) FROM players p WHERE p.club_id = c.id AND p.active = 1) AS players,
    (SELECT COUNT(*) FROM teams e WHERE e.club_id = c.id) AS entries FROM clubs c ${league ? '' : `WHERE c.id IN (${inList(mine)})`} ORDER BY c.status DESC, c.name`, ...(league ? [] : mine));
  const pending = list.filter(c => c.status === 'pending');
  return adminPage('Clubs & schools', '/admin/clubs', html`
    <div class="head"><h1>Clubs & schools</h1></div>
    ${league ? adder(top(w) ? 'Add club or school' : 'Propose a new club or school', !list.length, clubForm('/admin/clubs', null, top(w) ? 'Add' : 'Send to UAERF for approval')) : ''}
    ${pending.length ? html`<p class="note"><b>${pending.length} waiting for approval (Sport101 or a federation).</b>${top(w) ? ' Open one to approve it.' : ''}</p>` : ''}
    ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Name</th><th class="l">Short</th><th class="l">City</th><th class="l">Status</th><th>Teams</th><th>Players</th><th>Entries</th><th></th></tr></thead><tbody>
      ${list.map(c => html`<tr>${td('Name', html`<a href="/admin/clubs/${c.id}"><b>${c.name}</b></a>`)}${td('Short', c.short)}${td('City', c.city ?? '')}
        ${td('Status', c.status === 'pending' ? html`<span class="badge overdue">Awaiting approval</span>` : html`<span class="badge done">Approved</span>`)}
        ${td('Teams', c.teams, '')}${td('Players', c.players, '')}${td('Entries', c.entries, '')}${td('', html`<a class="btn small" href="/admin/clubs/${c.id}">Open</a>`, 'r')}</tr>`)}
    </tbody></table>` : html`<p class="empty">No clubs or schools yet.</p>`}`, msg, w);
}

const clubForm = (action: string, c: any | null, button: string) => html`<form class="card form" method="post" action="${action}"><div class="formgrid">
    <label>Club or school name<input name="name" required value="${c?.name ?? ''}" placeholder="e.g. Dubai English Speaking School"></label>
    <label>Short name (up to 6 letters, shown on watches)<input name="short" maxlength="6" required value="${c?.short ?? ''}" placeholder="e.g. DESS"></label>
    <label>City<input name="city" value="${c?.city ?? ''}" placeholder="e.g. Dubai"></label>
    ${c ? html`<label>Players answer for themselves from age<input name="parent_age" type="number" min="0" max="25" value="${c.parent_age ?? 18}"><small>Team page: younger players' parents answer for them (availability, trainings, selection). E.g. 12 lets players aged 12 and over answer; 0 lets every player answer.</small></label>
    <label>Stand-down after a failed HIA (days)<input name="hia_days" type="number" min="1" max="90" value="${c.hia_days ?? 14}"><small>World Rugby's minimum after a confirmed concussion is 12 days.</small></label>` : ''}
  </div><button>${button}</button></form>`;

export function adminClub(w: Who, id: number, msg = '') {
  const c = one('SELECT * FROM clubs WHERE id = ?', id);
  if (!c) return null;
  const league = top(w) || w.leagueOrgs.length > 0;
  if (!league && !myClubIds(w).includes(id)) return forbiddenPage(w);
  const edit = canClub(w, id);
  const groups = all('SELECT g.*, (SELECT COUNT(*) FROM club_teams t WHERE t.age_group_id = g.id) AS teams, (SELECT COUNT(*) FROM players p WHERE p.age_group_id = g.id AND p.active = 1) AS players FROM age_groups g WHERE g.club_id = ? ORDER BY g.name', id);
  const teams = all(`SELECT t.*, g.name AS grp, (SELECT COUNT(*) FROM teams e WHERE e.club_team_id = t.id) AS entries FROM club_teams t LEFT JOIN age_groups g ON g.id = t.age_group_id WHERE t.club_id = ? ORDER BY g.name, t.name`, id);
  const entries = all(`SELECT e.id, e.name, co.name AS comp, co.season FROM teams e JOIN competitions co ON co.id = e.competition_id WHERE e.club_id = ? ORDER BY co.id DESC`, id);
  const managers = all(`SELECT r.*, u.name, u.email FROM user_roles r JOIN users u ON u.id = r.user_id
    WHERE (r.role = 'club_admin' AND r.scope_id = ?) OR (r.role = 'team_manager' AND ((r.scope_kind = 'team' AND r.scope_id IN (SELECT id FROM club_teams WHERE club_id = ?)) OR (r.scope_kind = 'group' AND r.scope_id IN (SELECT id FROM age_groups WHERE club_id = ?)))) ORDER BY r.role, u.name`, id, id, id);
  const groupOpts: [number | string, string][] = [['', 'No age group'], ...groups.map(g => [g.id, g.name] as [number, string])];
  return adminPage(c.name, '/admin/clubs', html`
    ${league || myClubIds(w).length > 1 ? html`<p class="crumb"><a href="/admin/clubs">← Clubs & schools</a></p>` : ''}
    <div class="head"><h1>${c.name} <small>${c.short}</small></h1>
      ${canSeePlayers(w, id) ? html`<a class="btn" href="/admin/clubs/${id}/players">Players (${one('SELECT COUNT(*) AS n FROM players WHERE club_id = ? AND active = 1', id).n})</a>` : ''}</div>
    ${c.status === 'pending' ? html`<div class="errbox">Waiting for approval (Sport101 or a federation). Its teams can't be entered into competitions until it is approved.
      ${top(w) ? html`<form method="post" action="/admin/clubs/${id}/approve" class="inline"><button>Approve</button></form>` : ''}</div>` : ''}
    <div class="grid2"><section>
      <section class="card form"><h2>Age groups</h2>
        <p class="note">For example U14 Boys, U18 Girls or Men. Teams and players can belong to an age group, and a team manager can look after a whole age group.</p>
        ${groups.length ? html`<table class="tbl"><tbody>${groups.map(g => html`<tr><td class="l"><b>${g.name}</b> <small>${g.teams} teams · ${g.players} players</small></td>
          <td class="r">${edit && !g.teams && !g.players ? html`<form method="post" action="/admin/clubs/${id}/groups/${g.id}/delete" class="inline"><button class="link">Remove</button></form>` : ''}</td></tr>`)}</tbody></table>` : html`<p class="empty">None yet.</p>`}
        ${edit ? html`<form method="post" action="/admin/clubs/${id}/groups" class="row-form"><input name="name" required placeholder="e.g. U14 Boys" aria-label="New age group"><button class="secondary">Add age group</button></form>` : ''}
      </section>
      <section class="card form"><h2>Teams</h2>
        <p class="note">Your club's teams, for example U14 Boys A to D, or Men's 1st to 4th XV, each in its sport. League administrators enter these into competitions of that sport; its coaches, team managers and medics see that sport only.</p>
        ${teams.length ? html`<table class="tbl"><tbody>${teams.map(t => html`<tr><td class="l"><b>${t.name}</b> <span class="badge muted">${sportLabel(t.sport)}</span> <small>${t.entries ? `in ${t.entries} competition${t.entries === 1 ? '' : 's'}` : ''}</small></td>
          <td class="l">${edit && groups.length ? html`<form method="post" action="/admin/clubs/${id}/teams/${t.id}" class="inline">${sel('age_group_id', groupOpts, t.age_group_id ?? '', ' onchange="this.form.submit()" aria-label="Age group for ' + t.name.replace(/"/g, '') + '"')}<noscript><button class="link">Save</button></noscript></form>` : html`<small>${t.grp ?? ''}</small>`}</td>
          <td class="r">${edit && !t.entries ? html`<form method="post" action="/admin/clubs/${id}/teams/${t.id}/delete" class="inline"><button class="link">Remove</button></form>` : ''}</td></tr>`)}</tbody></table>` : html`<p class="empty">None yet.</p>`}
        ${edit ? html`<form method="post" action="/admin/clubs/${id}/teams" class="row-form"><input name="name" required placeholder="e.g. U14 Boys A" aria-label="New team">${sel('sport', knownSports().map(x => [x, sportLabel(x)] as [string, string]), 'rugby', ' aria-label="Sport"')}${sel('age_group_id', groupOpts, '', ' aria-label="Age group"')}<button class="secondary">Add team</button></form>` : ''}
      </section>
      ${(() => { const ps = all('SELECT id, first_name, last_name, club_id FROM players WHERE club_id = ? AND active = 1', id), need = docs.clubNeedsIds(id), rows = docs.idAlerts(ps);
        return need || rows.length || edit ? html`<section class="card form" id="ids"><h2>Players' national IDs <small>missing or expiring in the next month</small></h2>
          ${need ? html`<p class="note">A league this club plays in asks for every player's national ID (or passport).</p>` : ''}
          ${docs.idAlertTable(rows, pid => `/team/id/${pid}?c=${id}`)}
          ${edit ? html`<form method="post" action="/admin/clubs/${id}/country" class="row-form"><label>Players' ID country <select name="country">${docs.countryOptions(c.country)}</select></label><button class="secondary small">Save</button></form>` : ''}</section>` : ''; })()}
      ${entries.length ? html`<section class="card form"><h2>In competitions</h2><ul class="plain">${entries.map(e => html`<li>${e.name} <small>${e.comp} ${e.season}</small></li>`)}</ul></section>` : ''}
    </section><aside>
      ${edit ? clubForm(`/admin/clubs/${id}`, c, 'Save') : ''}
      ${edit ? html`<section class="card form" id="colours"><h2>Club colours</h2>${docs.coloursForm(id, `/admin/clubs/${id}/colours`)}</section>` : ''}
      <section class="card form"><h2>Managers</h2>
        ${managers.length ? html`<ul class="plain">${managers.map(m => html`<li><b>${m.name}</b> <small>${roleLabel(m)}</small></li>`)}</ul>` : html`<p class="empty">No managers yet.</p>`}
        ${edit || w.leagueOrgs.length ? html`<a class="btn small" href="/admin/people?club=${id}">+ Add a manager</a>` : ''}
      </section>
      ${top(w) ? deleteBox(`/admin/clubs/${id}/delete`, 'club', [teams.length ? `${teams.length} teams` : '', entries.length ? `${entries.length} competition entries` : ''].filter(Boolean)) : ''}
    </aside></div>`, msg, w);
}

// ---------- Players ----------

export function adminPlayers(w: Who, clubId: number, q: { msg?: string; g?: string } = {}) {
  const c = one('SELECT * FROM clubs WHERE id = ?', clubId);
  if (!c) return null;
  if (!canSeePlayers(w, clubId)) return forbiddenPage(w);
  const groups = all('SELECT * FROM age_groups WHERE club_id = ? ORDER BY name', clubId);
  const g = q.g ? Number(q.g) : 0;
  const players = all(`SELECT p.*, ag.name AS grp FROM players p LEFT JOIN age_groups ag ON ag.id = p.age_group_id WHERE p.club_id = ? AND p.active = 1 ${g ? 'AND p.age_group_id = ?' : ''} ORDER BY p.last_name, p.first_name`, clubId, ...(g ? [g] : []));
  const cards = cardCounts(clubId);
  const groupOpts: [number | string, string][] = [['', 'No age group'], ...groups.map(x => [x.id, x.name] as [number, string])];
  return adminPage(`${c.name} players`, '/admin/clubs', html`
    <p class="crumb"><a href="/admin/clubs/${clubId}">← ${c.name}</a></p>
    <div class="head"><h1>Players <small>${c.name}</small></h1>
      ${groups.length ? html`<form class="filters" method="get">${sel('g', [[0, 'All age groups'], ...groups.map(x => [x.id, x.name] as [number, string])], g, ' onchange="this.form.submit()" aria-label="Age group"')}</form>` : ''}</div>
    ${adder('Add player', !players.length, html`<form class="card form" method="post" action="/admin/clubs/${clubId}/players"><div class="formgrid">
      <label>First name<input name="first_name" required></label><label>Last name<input name="last_name" required></label>
      <label>Age group${sel('age_group_id', groupOpts, g || '')}</label>
      <label>Date of birth (optional)<input type="date" name="date_of_birth"></label>
      <label class="wide2">Address (optional)<input name="address"></label>
    </div><p class="note">Name is all that's needed. Emirates ID and UAERF registration numbers come in a later version. Player details are seen only by this club's administrators and team managers.</p>
    <button>Add player</button></form>`)}
    <details class="adder"><summary>+ Add several at once</summary><form class="card form" method="post" action="/admin/clubs/${clubId}/players/bulk">
      <label>One player per line: first name and last name<textarea name="names" rows="8" class="prose" placeholder="Ahmed Kassem\nLiam Walker"></textarea></label>
      <label>Age group${sel('age_group_id', groupOpts, g || '')}</label><button>Add players</button></form></details>
    ${players.length ? html`<table class="tbl stack"><thead><tr><th class="l">Name</th><th class="l">Age group</th><th class="l">Date of birth</th><th class="l">Cards this season</th><th></th></tr></thead><tbody>
      ${players.map(p => { const k = cards.get(p.id); return html`<tr>${td('Name', html`<a href="/admin/players/${p.id}"><b>${p.first_name} ${p.last_name}</b></a>`)}${td('Age group', p.grp ?? '')}
        ${td('Date of birth', p.date_of_birth ? fmtDate(p.date_of_birth + 'T12:00:00Z') : '')}${td('Cards this season', k ? `${k.y} yellow, ${k.r} red` : '')}
        ${td('', html`<a class="btn small secondary" href="/admin/players/${p.id}/record">Record</a> <a class="btn small" href="/admin/players/${p.id}">Edit</a>`, 'r')}</tr>`; })}
    </tbody></table>` : html`<p class="empty">No players${g ? ' in this age group' : ''} yet.</p>`}`, q.msg, w);
}

export function adminPlayer(w: Who, id: number, msg = '') {
  const p = one('SELECT * FROM players WHERE id = ?', id);
  if (!p) return null;
  if (!canSeePlayers(w, p.club_id)) return forbiddenPage(w);
  const groups = all('SELECT * FROM age_groups WHERE club_id = ? ORDER BY name', p.club_id);
  const apps = all(`SELECT f.id, f.kickoff, ts.shirt FROM team_sheets ts JOIN fixtures f ON f.id = ts.fixture_id WHERE ts.player_id = ? ORDER BY f.kickoff DESC`, id);
  return adminPage(`${p.first_name} ${p.last_name}`, '/admin/clubs', html`
    <p class="crumb"><a href="/admin/clubs/${p.club_id}/players">← Players</a></p>
    <h1>${p.first_name} ${p.last_name}</h1>
    <div class="grid2"><section><form class="card form" method="post" action="/admin/players/${id}"><div class="formgrid">
      <label>First name<input name="first_name" required value="${p.first_name}"></label><label>Last name<input name="last_name" required value="${p.last_name}"></label>
      <label>Age group${sel('age_group_id', [['', 'No age group'], ...groups.map(x => [x.id, x.name] as [number, string])], p.age_group_id ?? '')}</label>
      <label>Date of birth (optional)<input type="date" name="date_of_birth" value="${p.date_of_birth ?? ''}"></label>
      <label class="wide2">Address (optional)<input name="address" value="${p.address ?? ''}"></label>
    </div><button>Save player</button></form></section>
    <aside><section class="card form"><h2>Matches</h2>
      <p><a class="btn small secondary" href="/admin/players/${id}/record">Playing time and discipline, season by season</a></p>
      ${apps.length ? html`<ul class="plain">${apps.map(a => { const f = getFixture(a.id)!; return html`<li><a href="/admin/fixtures/${a.id}">${f.home} v ${f.away}</a> <small>${fmtDate(a.kickoff)} · #${a.shirt}</small></li>`; })}</ul>` : html`<p class="empty">Not picked yet.</p>`}</section>
      <form class="card form danger" method="post" action="/admin/players/${id}/remove" onsubmit="return confirm('Remove this player from the list? Past team sheets keep their name.')">
        <h2>Remove</h2><p class="note">Takes the player off the club list. Past team sheets and discipline records keep their name.</p><button class="warn">Remove player</button></form>
    </aside></div>`, msg, w);
}

// ---------- Competition entries ----------

export function adminTeams(w: Who, q: { c?: string; msg?: string } = {}) {
  const ids = manageableComps(w);
  const c = q.c ? Number(q.c) : 0;
  const list = all(`SELECT t.*, cl.name AS club, cl.short, co.name AS comp, co.season,
    (SELECT COUNT(*) FROM fixtures f WHERE f.home_team_id = t.id OR f.away_team_id = t.id) AS fixtures
    FROM teams t JOIN clubs cl ON cl.id = t.club_id JOIN competitions co ON co.id = t.competition_id
    WHERE t.competition_id IN (${inList(ids)}) ${c ? 'AND t.competition_id = ?' : ''} ORDER BY co.id DESC, t.name`, ...ids, ...(c ? [c] : []));
  const comps = compOptions(w);
  return adminPage('Entries', '/admin/teams', html`
    <div class="head"><h1>Competition entries</h1>
      <form class="filters" method="get" action="/admin/teams">${sel('c', [[0, 'All competitions'], ...comps], c, ' onchange="this.form.submit()" aria-label="Competition"')}<noscript><button>Show</button></noscript></form></div>
    <p class="note">The teams taking part in each competition. Only approved clubs and schools can be entered.</p>
    ${comps.length ? adder('Enter a team', !list.length, entryForm(w, '/admin/teams', { competition_id: c || comps[0][0] }, 'Enter team')) : html`<p class="note">Add a <a href="/admin/competitions">competition</a> first.</p>`}
    ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Team</th><th class="l">Club or school</th><th class="l">Competition</th><th>Fixtures</th><th></th></tr></thead><tbody>
      ${list.map(t => html`<tr>${td('Team', html`<a href="/admin/teams/${t.id}"><b>${t.name}</b></a>`)}${td('Club or school', html`${t.club} <small>${t.short}</small>`)}
        ${td('Competition', `${t.comp} ${t.season}`)}${td('Fixtures', t.fixtures, '')}${td('', html`<a class="btn small" href="/admin/teams/${t.id}">Edit</a>`, 'r')}</tr>`)}
    </tbody></table>` : html`<p class="empty">No entries${c ? ' in this competition' : ''} yet.</p>`}`, q.msg, w);
}

function entryForm(w: Who, action: string, t: any, button: string, lockCompetition = false) {
  const clubs = all(`SELECT id, name FROM clubs WHERE status = 'approved' ORDER BY name`);
  const club = t.club_id ? clubs.find(x => x.id === t.club_id) : null;
  const clubTeams = all(`SELECT t.name, c.name AS club FROM club_teams t JOIN clubs c ON c.id = t.club_id WHERE c.status = 'approved' ORDER BY c.name, t.name`);
  return html`<form class="card form" method="post" action="${action}"><div class="formgrid">
    <label>Club or school${sel('club_id', [['', 'Choose…'], ...clubs.map(x => [x.id, x.name] as [number, string])], club?.id ?? '')}</label>
    <label>Team<input name="name" list="clubteams" required value="${t.name ?? ''}" placeholder="e.g. U18 Boys A, or 1st XV"></label>
    <datalist id="clubteams">${clubTeams.map(x => html`<option value="${x.name}">${x.club}</option>`)}</datalist>
    <label>Competition${lockCompetition ? html`<input type="hidden" name="competition_id" value="${t.competition_id}"><span class="fixed">${compOptions(w).find(([id]) => id === t.competition_id)?.[1] ?? ''} (has fixtures)</span>`
      : sel('competition_id', compOptions(w), t.competition_id)}</label>
  </div><p class="note">If the club doesn't have a team with this name yet, it is added to the club's teams so its administrators can appoint a manager.</p>
  <button>${button}</button></form>`;
}

export function adminTeam(w: Who, id: number, msg = '') {
  const t = one('SELECT * FROM teams WHERE id = ?', id);
  if (!t) return null;
  if (!canComp(w, t.competition_id)) return forbiddenPage(w);
  const fixtures = listFixtures('(f.home_team_id = ? OR f.away_team_id = ?)', id, id);
  return adminPage(t.name, '/admin/teams', html`
    <p class="crumb"><a href="/admin/teams">← Entries</a></p>
    <h1>${t.name}</h1>
    <div class="grid2"><section>${entryForm(w, `/admin/teams/${id}`, t, 'Save entry', fixtures.length > 0)}</section>
    <aside><section class="card form"><h2>Fixtures</h2>
      ${fixtures.length ? html`<ul class="plain">${fixtures.map(f => html`<li><a href="/admin/fixtures/${f.id}">${f.home} v ${f.away}</a> <small>${fmtDateTime(f.kickoff)}</small></li>`)}</ul>` : html`<p class="empty">None yet.</p>`}</section>
      ${deleteBox(`/admin/teams/${id}/delete`, 'entry', fixtures.length ? [`${fixtures.length} fixtures`] : [])}</aside></div>`, msg, w);
}

// ---------- Referees ----------

/** "Rugby: Level 2 · Netball: B", for the sports given (null = all). */
const gradesText = (id: number, sports: string[] | null) => {
  const rows = all<{ sport: string; grade: string | null }>('SELECT sport, grade FROM official_sports WHERE official_id = ? ORDER BY sport', id).filter(r => inSports(sports, r.sport));
  if (!rows.length) return one('SELECT grade FROM officials WHERE id = ?', id)?.grade ?? '';
  return rows.length === 1 && sports?.length === 1 ? rows[0].grade ?? '' : rows.map(r => `${sportLabel(r.sport)}${r.grade ? `: ${r.grade}` : ''}`).join(' · ');
};
export function adminReferees(w: Who, msg = '') {
  // Referee managers see the officials of their sport(s) only, and their matches in those sports.
  const sports = refSports(w);
  const list = all(`SELECT o.*, (SELECT COUNT(*) FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.referee_id = o.id AND f.status != 'submitted' AND ${compSportSql(sports)}) AS upcoming,
    (SELECT COUNT(*) FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.referee_id = o.id AND f.status = 'submitted' AND ${compSportSql(sports)}) AS done FROM officials o WHERE ${officialSportSql(sports)} ORDER BY o.name`);
  const unappointed = one(`SELECT COUNT(*) AS n FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.referee_id IS NULL AND f.status = 'scheduled' AND ${compSportSql(sports)}`).n;
  return adminPage('Referees', '/admin/referees', html`
    <div class="head"><h1>${sports?.length === 1 ? `${sportLabel(sports[0])} referees` : 'Referees'}</h1>${unappointed ? html`<a class="btn small" href="/admin/appointments">${unappointed} fixtures need a referee</a>` : ''}</div>
    ${withdrawalsBox(w)}
    ${rankingBox(w)}
    <p class="btns"><a class="btn small secondary" href="/admin/rankings">Weekly ranking</a> <a class="btn small secondary" href="/admin/tournaments">Tournaments: invitations and tournament referee managers</a></p>
    ${adder('Add referee', !list.length, refereeForm('/admin/referees', null, 'Add referee', w))}
    ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Name</th><th class="l">Email (sign-in)</th><th class="l">${sports?.length === 1 ? 'Level' : 'Sports and levels'}</th><th class="l">Coach</th><th>Upcoming</th><th>Reported</th><th></th></tr></thead><tbody>
      ${list.map(o => html`<tr>${td('Name', html`<a href="/admin/referees/${o.id}"><b>${o.name}</b></a>`)}${td('Email', o.email)}${td('Level', gradesText(o.id, sports))}${td('Coach', o.is_coach ? html`<span class="badge done">Coach</span>${o.coach_grade ? html` <small>${o.coach_grade}</small>` : ''}` : '')}
        ${td('Upcoming', o.upcoming, '')}${td('Reported', o.done, '')}${td('', html`<a class="btn small" href="/admin/referees/${o.id}">Edit</a>`, 'r')}</tr>`)}
    </tbody></table>` : html`<p class="empty">No referees yet.</p>`}`, msg, w);
}

/** The sports a referee manager adds officials to (UAERF: every sport). */
const mySports = (w: Who) => refSports(w) ?? knownSports();   // Sport101: every sport
/** Sport rows: which of the manager's sports the official officiates, with their level in each. */
const sportRows = (o: any | null, w: Who) => {
  const sports = mySports(w), had = new Map(o ? all<{ sport: string; grade: string | null }>('SELECT sport, grade FROM official_sports WHERE official_id = ?', o.id).map(r => [r.sport, r.grade]) : []);
  if (o && !had.size) had.set('rugby', o.grade);
  if (sports.length === 1) return html`<input type="hidden" name="sport_${sports[0]}" value="1"><label>${sportLabel(sports[0])} level<input name="grade_${sports[0]}" value="${had.get(sports[0]) ?? ''}" placeholder="e.g. Level 2"></label>`;
  return html`<fieldset class="sportrows"><legend>Sports and level in each</legend>${sports.map(sp => html`<div class="sportrow"><label class="check"><input type="checkbox" name="sport_${sp}" value="1"${raw(had.has(sp) ? ' checked' : '')}> ${sportLabel(sp)}</label>
    <input name="grade_${sp}" value="${had.get(sp) ?? ''}" placeholder="Level" aria-label="${sportLabel(sp)} level"></div>`)}</fieldset>`;
};
const refereeForm = (action: string, o: any | null, button: string, w: Who) => html`<form class="card form" method="post" action="${action}"><div class="formgrid">
    <label>Name<input name="name" required value="${o?.name ?? ''}"></label>
    <label>Email (they sign in to the referee app with this)<input type="email" name="email" required value="${o?.email ?? ''}"></label>
    ${sportRows(o, w)}
    <label>Home emirate (for expenses)<select name="home_emirate"><option value="">Not set</option>${EMIRATES.map(e => html`<option${raw(o?.home_emirate === e ? ' selected' : '')}>${e}</option>`)}</select></label>
    <label>Home address<input name="home_address" value="${o?.home_address ?? ''}" placeholder="The official fills this in under My profile"></label>
    <label>Phone<input type="tel" name="phone" value="${o?.phone ?? ''}"></label>
    <label class="check"><input type="checkbox" name="association_member" value="1"${raw(!o || o.association_member ? ' checked' : '')}> UAE Referee Association member (season membership fee)</label>
    <label class="check"><input type="checkbox" name="is_coach" value="1"${raw(o?.is_coach ? ' checked' : '')}> Also a referee coach (can be appointed to coach referees)</label>
    <label>Coach level (optional)<input name="coach_grade" value="${o?.coach_grade ?? ''}" placeholder="e.g. Level 2 coach"></label>
    <label>${o ? 'New 6-digit PIN (blank = keep current)' : '6-digit PIN'}<input name="pin" inputmode="numeric" pattern="[0-9]{6}" autocomplete="off"${raw(o ? '' : ' required')}></label>
  </div>${o ? html`<p class="note">Setting a new PIN signs the referee out of the phone app and unpairs their watch; they sign in again with the new PIN. One login (email and PIN) covers every sport the official officiates.</p>`
    : html`<p class="note">Already an official in another sport? Use the same email: they keep their login (email and PIN) and get your sport added.</p>`}
  <button>${button}</button></form>`;

export function adminReferee(w: Who, id: number, msg = '') {
  const o = one('SELECT * FROM officials WHERE id = ?', id);
  if (!o) return null;
  if (!canOfficial(w, id)) return forbiddenPage(w);   // another sport's official
  const sports = refSports(w);
  const fixtures = listFixtures(`(f.referee_id = ? OR f.ar1_id = ? OR f.ar2_id = ? OR f.fourth_official_id = ? OR f.fifth_official_id = ? OR f.coach_id = ?) AND f.competition_id IN (SELECT c.id FROM competitions c WHERE ${compSportSql(sports)})`, id, id, id, id, id, id);
  return adminPage(o.name, '/admin/referees', html`
    <p class="crumb"><a href="/admin/referees">← Referees</a></p>
    <h1>${o.name} <small>${gradesText(id, sports)}${o.is_coach ? ` · Referee coach${o.coach_grade ? ` (${o.coach_grade})` : ''}` : ''}</small></h1>
    <div class="grid2"><section>${refereeForm(`/admin/referees/${id}`, o, 'Save referee', w)}
      <section class="card" id="certificates"><h2>World Rugby certificates <small>uploaded by the referee</small></h2>
        ${docs.certTable(docs.certsOf(id), { fileBase: `/admin/referees/${id}/certificates`, checkBase: `/admin/referees/${id}/certificates` })}
        <p class="note">"Read from certificate": the name matches the profile and the qualification and expiry are as read. "To check": something was typed or changed by hand: open it, then Mark checked.</p></section></section>
    <aside><section class="card form"><h2>Appointments</h2>
      ${fixtures.length ? html`<ul class="plain">${fixtures.map(f => html`<li><a href="/admin/fixtures/${f.id}">${f.home} v ${f.away}</a> <small>${fmtDateTime(f.kickoff)}</small> ${badge(f.status)}</li>`)}</ul>` : html`<p class="empty">None.</p>`}</section>
      ${availabilityBox(id)}
      <section class="card form"><h2>Unscheduled matches</h2>${quickTable(listQuick(id), false)}</section>
      ${(() => { const fit = fitnessOf(id, 30); return fit.length ? html`<section class="card"><h2>Fitness in matches <small>from their watch</small></h2>
        <table class="tbl"><thead><tr><th class="l">Match</th><th>Distance</th><th>Steps</th><th>Heart rate</th></tr></thead><tbody>
        ${fit.map(r => html`<tr><td class="l"><a href="/admin/fixtures/${r.fixtureId}">${r.match}</a><br><small>${fmtDateTime(r.kickoff)} · ${r.minutes} min</small></td>
          <td>${r.distanceM != null ? `${(r.distanceM / 1000).toFixed(1)} km${r.distanceEstimated ? ' (est.)' : ''}` : '–'}</td><td>${r.steps != null ? r.steps.toLocaleString('en-GB') : '–'}</td>
          <td>${r.hrMax != null ? `${r.hrMin}–${r.hrMax}, avg ${r.hrAvg}` : '–'}</td></tr>`)}</tbody></table></section>` : ''; })()}
      ${adminRefereeDev(id)}
      ${refereeExtras(id, w)}
      ${deleteBox(`/admin/referees/${id}/delete`, 'referee', fixtures.filter(f => f.referee_id === id).length ? [`${fixtures.filter(f => f.referee_id === id).length} appointed fixtures`] : [])}</aside></div>`, msg, w);
}

/** Officials who made themselves unavailable for matches they were appointed to, where nobody has been appointed since. */
export function withdrawalsBox(w: Who) {
  const list = openWithdrawals().filter(x => x.competition_id != null && canAppoint(w, x.competition_id));   // their sports and competitions only
  if (!list.length) return html``;
  return html`<section class="card warnbox-admin"><h2>New appointments needed (${list.length})</h2>
    <p class="note">These officials marked themselves unavailable or declined the appointment, and were taken off the match. Appoint someone else; each line disappears once the place is filled.</p>
    <ul class="plain">${list.map(w => html`<li><b>${fmtDate(w.kickoff)} ${fmtTime(w.kickoff)}</b> · ${w.label} · <b>${w.role}</b> — ${w.official} ${w.by_whom === 'declined' ? 'declined' : 'withdrew'}${w.note ? html` <small>(${w.note})</small>` : ''}${w.by_whom === 'manager' ? html` <small>(marked by the referee manager)</small>` : ''}
      ${w.fixture_id ? html` <a class="btn small" href="/admin/fixtures/${w.fixture_id}">Appoint</a>` : html` <a class="btn small" href="/admin/appointments">Appoint</a>`}</li>`)}</ul></section>`;
}

/** Days the referee can't be appointed, from today on, with a form to mark or clear days. */
function availabilityBox(id: number) {
  const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
  const days = unavailableDays(id, today);
  // Consecutive days shown as one range.
  const ranges: { from: string; to: string; note: string | null; when: string }[] = [];
  for (const d of days) {
    const last = ranges[ranges.length - 1], when = awayText(d);
    if (last && Date.parse(`${d.day}T00:00:00Z`) - Date.parse(`${last.to}T00:00:00Z`) === 86400_000 && last.note === d.note && last.when === when) last.to = d.day;
    else ranges.push({ from: d.day, to: d.day, note: d.note, when });
  }
  const fmt = (d: string) => fmtDate(`${d}T08:00:00Z`);
  return html`<section class="card form"><h2>Availability</h2>
    <p class="note">Available every day except those below. Referees mark days in the referee app (Menu → My availability).</p>
    ${ranges.length ? html`<ul class="plain">${ranges.map(r => html`<li><b>${r.from === r.to ? fmt(r.from) : `${fmt(r.from)} – ${fmt(r.to)}`}</b> ${r.when === 'All day' ? '' : html`<span class="badge muted">${r.when}</span>`}${r.note ? html` <small>${r.note}</small>` : ''}
      <form method="post" action="/admin/referees/${id}/availability" class="inline"><input type="hidden" name="from" value="${r.from}"><input type="hidden" name="to" value="${r.to}"><input type="hidden" name="available" value="1"><button class="link">Clear</button></form></li>`)}</ul>`
      : html`<p class="empty">No unavailable days ahead.</p>`}
    <form method="post" action="/admin/referees/${id}/availability"><div class="formgrid">
      <label>Unavailable from<input type="date" name="from" min="${today}" required></label><label>To (optional)<input type="date" name="to" min="${today}"></label>
      <label>From time (optional)<input type="time" name="from_time"></label><label>To time (optional)<input type="time" name="to_time"></label>
      <label>Note (optional)<input name="note" maxlength="200" placeholder="e.g. Travelling"></label></div>
      <p class="note">Leave the times empty for the whole day. If it clashes with matches this referee is appointed to, they are taken off those matches and listed under Referees as needing a new appointment.</p>
      <button class="small secondary">Mark unavailable</button></form>
  </section>`;
}

// ---------- Bodies (authority only) ----------

export function adminBodies(w: Who, msg = '') {
  const list = all(`SELECT o.*, (SELECT COUNT(*) FROM competitions c WHERE c.organisation_id = o.id) AS comps,
    (SELECT COUNT(*) FROM user_roles r WHERE r.role = 'league_admin' AND r.scope_id = o.id) AS admins FROM organisations o WHERE o.kind != 'federation' ORDER BY o.name`);
  const feds = all(`SELECT o.*, (SELECT COUNT(*) FROM user_roles r WHERE r.role = 'federation_admin' AND r.scope_id = o.id) AS admins FROM organisations o WHERE o.kind = 'federation' ORDER BY o.name`);
  const sportBoxes = (on: string[]) => html`<div class="checks">${knownSports().map(sp => html`<label class="check"><input type="checkbox" name="fs_${sp}" value="1"${raw(on.includes(sp) ? ' checked' : '')}> ${sportLabel(sp)}</label>`)}</div>`;
  return adminPage('Bodies', '/admin/bodies', html`<div class="head"><h1>Governing bodies</h1></div>
    <section class="card form"><h2>Federations</h2>
      <p class="note">Each federation covers its own sports, such as UAERF (the UAE Rugby Federation) for rugby. Its administrators see and run only those sports: competitions, officials, appointments, discipline, fees. ${w.authority ? 'Only the Sport101 administrator sets a federation\'s sports.' : 'The Sport101 administrator sets each federation\'s sports.'}</p>
      ${feds.length ? html`<table class="tbl stack"><thead><tr><th class="l">Federation</th><th class="l">Sports</th><th>Administrators</th><th></th></tr></thead><tbody>
        ${feds.map(o => html`<tr>${td('Federation', html`<b>${o.name}</b> <small>${o.short}</small>`)}
          ${td('Sports', w.authority ? html`<form method="post" action="/admin/bodies/${o.id}/sports">${sportBoxes(federationSports(o.id))}<button class="small secondary">Save sports</button></form>` : federationSports(o.id).map(sportLabel).join(', '))}
          ${td('Administrators', o.admins, '')}${td('', w.authority || w.fedOrgs?.includes(o.id) ? html`<a class="btn small" href="/admin/people?fed=${o.id}">+ Administrator</a>` : '', 'r')}</tr>`)}
      </tbody></table>` : html`<p class="empty">No federations yet.</p>`}
      ${w.authority ? adder('Add a federation', false, html`<form class="card form" method="post" action="/admin/bodies"><input type="hidden" name="kind" value="federation"><div class="formgrid">
        <label>Name<input name="name" required placeholder="e.g. UAE Netball Federation"></label><label>Short name<input name="short" maxlength="10" required placeholder="e.g. UAENF"></label></div>
        <fieldset><legend>Its sports</legend>${sportBoxes([])}</fieldset><button>Add federation</button></form>`) : ''}</section>
    <h2>League bodies</h2>
    <p class="note">Each body's season decides how its new competitions' seasons are named (e.g. 2026/27, or 2026 for a January–December season). Leave it as the site's (Settings) unless the body differs.</p>
    <p class="note">Organisations that run competitions, such as the Rugby Consortium Management (RCM) and the Dubai Schools Sport Association (DASSA, several sports). Their league administrators manage only their own competitions, in all the body's sports or one sport.</p>
    ${adder('Add a league body', !list.length, html`<form class="card form" method="post" action="/admin/bodies"><div class="formgrid">
      <label>Name<input name="name" required placeholder="e.g. Dubai Schools Sport Association"></label><label>Short name<input name="short" maxlength="10" required placeholder="e.g. DASSA"></label>
    </div><button>Add body</button></form>`)}
    ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Name</th><th class="l">Short</th><th class="l">Season starts</th><th class="l">Players' IDs</th><th>Competitions</th><th>Administrators</th><th></th></tr></thead><tbody>
      ${list.map(o => html`<tr>${td('Name', html`<b>${o.name}</b>`)}${td('Short', o.short)}${td('Season starts', html`<form method="post" action="/admin/bodies/${o.id}/season" class="inlineform">${monthSelect('month', o.season_start ?? null, `As the site (${MONTHS[siteSeasonStart() - 1]})`)}<button class="small secondary">Save</button></form>`, 'l')}${td("Players' IDs", html`<form method="post" action="/admin/bodies/${o.id}/ids" class="inlineform"><label class="chk"><input type="checkbox" name="id_required" ${o.id_required ? 'checked' : ''} onchange="this.form.submit()"> Required</label></form>`, 'l')}${td('Competitions', o.comps, '')}${td('Administrators', o.admins, '')}
        ${td('', html`<a class="btn small" href="/admin/people?org=${o.id}">+ Administrator</a>`, 'r')}</tr>`)}
    </tbody></table>` : html`<p class="empty">No league bodies yet.</p>`}`, msg, w);
}

// ---------- People ----------

/** People this person can see: those holding roles they could give. */
function visiblePeople(w: Who) {
  const users = all('SELECT * FROM users ORDER BY name');
  if (w.authority) return users;
  const roles = all('SELECT * FROM user_roles');
  const g = grantable(w);
  const ok = (r: any) => g.some(x => x.role === r.role && x.kind === r.scope_kind && (x.kind === null || x.scopes.some(([id]) => id === r.scope_id)));
  return users.filter(u => u.id === w.userId || roles.some(r => r.user_id === u.id && ok(r)));
}

export function adminPeople(w: Who, q: { msg?: string; club?: string; org?: string; fed?: string; link?: string } = {}) {
  const people = visiblePeople(w);
  const roles = all('SELECT * FROM user_roles');
  const g = grantable(w);
  const options: [string, string][] = [];
  for (const x of g) {
    if (x.kind === null) options.push([`${x.role}||`, x.role === 'competition_manager' ? 'Competition manager: all competitions' : x.role === 'stats_analyst' ? 'Stats analyst: all matches' : x.role === 'broadcaster' ? 'Broadcast crew: all matches' : ROLE_NAMES[x.role]]);
    for (const [id, name] of x.scopes) options.push([`${x.role}|${x.kind}|${id}`, `${ROLE_NAMES[x.role]}: ${name}`]);
  }
  const preset = q.fed ? `federation_admin|org|${q.fed}` : q.org ? `league_admin|org|${q.org}` : q.club ? `club_admin|club|${q.club}` : '';
  return adminPage('People', '/admin/people', html`
    <div class="head"><h1>People</h1></div>
    <p class="note">Everyone who manages part of the Match Centre. New people get an email to choose a password${''}. If the email doesn't arrive, copy the invite link and send it another way.</p>
    ${q.link ? html`<div class="card form invite"><h2>Invite link</h2><p class="note">Send this to them (for example on WhatsApp). It works once, for 7 days.</p>
      <input readonly value="${q.link}" onclick="this.select()" aria-label="Invite link"></div>` : ''}
    ${options.length ? adder('Add a person or role', !!preset || !people.length, html`<form class="card form" method="post" action="/admin/people"><div class="formgrid">
      <label>Name<input name="name" placeholder="Their full name"></label>
      <label>Email<input type="email" name="email" required></label>
      <label class="wide2">Role${sel('role', [['', 'Choose…'], ...options], preset)}</label>
      ${(() => { const gs = grantSports(w), list = gs ?? knownSports(); return html`<label>Sport${sel('sport', [...(gs === null || w.leagueOrgs.length ? [['', gs === null ? "All sports (or, for a federation, all the federation's sports)" : "All the body's sports (league administrator)"] as [string, string]] : []), ...list.map(x => [x, sportLabel(x)] as [string, string])], list.length === 1 ? list[0] : '')}</label>`; })()}
    </div><p class="note">Referee managers, league and competition staff, stats analysts, broadcast crews and age-group team managers work in one sport: they see only that sport. Club administrators see all their club's sports; coaches, team managers and medics follow their team's sport. Federation administrators cover their federation's sports. If they already have an account, the role is added to it.</p><button>Add and send invite</button></form>`) : ''}
    ${people.length ? html`<table class="tbl stack"><thead><tr><th class="l">Name</th><th class="l">Email</th><th class="l">Roles</th><th class="l">Last signed in</th><th></th></tr></thead><tbody>
      ${people.map(u => html`<tr${raw(u.active ? '' : ' class="blocked"')}>${td('Name', html`<a href="/admin/people/${u.id}"><b>${u.name}</b></a>${u.password_hash ? '' : html` <span class="badge muted">Invited</span>`}`)}
        ${td('Email', u.email)}${td('Roles', roles.filter(r => r.user_id === u.id).map(roleLabel).join('; '))}
        ${td('Last signed in', u.last_login_at ? fmtDateTime(u.last_login_at) : '')}${td('', html`<a class="btn small" href="/admin/people/${u.id}">Open</a>`, 'r')}</tr>`)}
    </tbody></table>` : html`<p class="empty">Nobody yet.</p>`}`, q.msg, w);
}

export function adminPerson(w: Who, id: number, q: { msg?: string; link?: string } = {}) {
  const u = one('SELECT * FROM users WHERE id = ?', id);
  if (!u || !visiblePeople(w).some(p => p.id === id)) return null;
  const g = grantable(w);
  const roles = all('SELECT * FROM user_roles WHERE user_id = ?', id);
  const mayRemove = (r: any) => canGrant(w, r.role, r.scope_kind, r.scope_id, r.sport ?? null);
  return adminPage(u.name, '/admin/people', html`
    <p class="crumb"><a href="/admin/people">← People</a></p>
    <h1>${u.name} <small>${u.email}</small></h1>
    ${q.link ? html`<div class="card form invite"><h2>Link</h2><p class="note">Send this to them (for example on WhatsApp).</p><input readonly value="${q.link}" onclick="this.select()" aria-label="Link"></div>` : ''}
    <div class="grid2"><section><section class="card form"><h2>Roles</h2>
      ${roles.length ? html`<table class="tbl"><tbody>${roles.map(r => html`<tr><td class="l">${roleLabel(r)}</td>
        <td class="r">${mayRemove(r) ? html`<form method="post" action="/admin/people/${id}/roles/${r.id}/delete" class="inline" onsubmit="return confirm('Remove this role?')"><button class="link">Remove</button></form>` : ''}</td></tr>`)}</tbody></table>` : html`<p class="empty">No roles.</p>`}
      <p class="note">To add a role, use <a href="/admin/people">Add a person or role</a> with the same email.</p></section></section>
    <aside><form class="card form" method="post" action="/admin/people/${id}/link">
      <h2>${u.password_hash ? 'Password reset' : 'Invite'}</h2>
      <p class="note">${u.password_hash ? 'Emails them a link to choose a new password (1 hour).' : 'Emails them a new invite link (7 days).'} The link is also shown here.</p>
      <button class="secondary">${u.password_hash ? 'Send password reset' : 'Send invite again'}</button></form>
      ${w.authority ? html`<form class="card form danger" method="post" action="/admin/people/${id}/${u.active ? 'deactivate' : 'activate'}">
        <h2>${u.active ? 'Turn off access' : 'Turn access back on'}</h2><p class="note">${u.active ? 'Signs them out and stops them signing in. Their roles are kept.' : 'They can sign in again.'}</p>
        <button class="warn">${u.active ? 'Turn off access' : 'Turn on access'}</button></form>` : ''}
    </aside></div>`, q.msg, w);
}

// ---------- Saving ----------

function parseSheet(text: string, max: number, starters: number) {
  const out: { shirt: number; name: string; starter: number }[] = [];
  const seen = new Set<number>();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d{1,2})[\s.,:\-]+(.+)$/);
    if (!m) continue;
    const shirt = Number(m[1]);
    if (shirt < 1 || shirt > max || seen.has(shirt)) continue;
    seen.add(shirt);
    out.push({ shirt, name: m[2].trim().slice(0, 80), starter: shirt <= starters ? 1 : 0 });
  }
  return out;
}

const colourOrNull = (v: unknown) => /^#[0-9a-fA-F]{6}$/.test(String(v ?? '')) ? String(v) : null;
const text = (v: unknown, max = 120) => String(v ?? '').trim().slice(0, max);
const need = (v: unknown, what: string) => { const t = text(v); if (!t) throw new Error(`${what} is needed.`); return t; };
const hasEvents = (fixtureId: number) => !!one('SELECT 1 AS k FROM match_events WHERE fixture_id = ? LIMIT 1', fixtureId);
/** Friendlier messages for the database's own checks. */
function friendly<T>(fn: () => T): T {
  try { return fn(); } catch (e: any) {
    const m = String(e?.message ?? e);
    if (m.includes('UNIQUE') && m.includes('clubs.name')) throw new Error('A club or school with that name already exists.');
    if (m.includes('UNIQUE') && m.includes('officials.email')) throw new Error('Another referee already uses that email.');
    if (m.includes('UNIQUE') && m.includes('organisations.name')) throw new Error('A body with that name already exists.');
    if (m.includes('UNIQUE') && (m.includes('age_groups') || m.includes('club_teams'))) throw new Error('The club already has one with that name.');
    throw e;
  }
}
function checkTeams(w: Who, b: any) {
  const comp = Number(b.competition_id), h = Number(b.home_team_id), a = Number(b.away_team_id);
  if (!one('SELECT 1 AS k FROM competitions WHERE id = ?', comp)) throw new Error('Pick a competition.');
  must(canComp(w, comp));
  if (!h || !a) throw new Error('Pick both teams.');
  if (h === a) throw new Error('A team cannot play itself.');
  for (const t of [h, a]) if (one('SELECT competition_id FROM teams WHERE id = ?', t)?.competition_id !== comp)
    throw new Error('Both teams must be entered in the fixture\'s competition (see Entries).');
  return { comp, h, a };
}
/**
 * The match officials from a form: referee, AR1, AR2 and 4th official, each a different person.
 * The 4th official can't change once the match has been recorded, so the recording device never changes mid-match.
 */
function crewFrom(b: any, f?: FixtureRow, compId?: number) {
  const pick = (k: string, cur: number | null | undefined) => k in b ? (b[k] ? Number(b[k]) : null) : cur ?? null;
  const c = { referee: pick('referee_id', f?.referee_id), ar1: pick('ar1_id', f?.ar1_id), ar2: pick('ar2_id', f?.ar2_id), fourth: pick('fourth_official_id', f?.fourth_official_id),
    fifth: pick('fifth_official_id', f?.fifth_official_id), coach: pick('coach_id', f?.coach_id) };
  // Who records: from the form; older forms without the choice meant "the 4th official records" when one was given.
  const recorded = (['referee', 'fourth', 'fifth'].includes(b.recorded_by) ? b.recorded_by : 'recorded_by' in b || !('fourth_official_id' in b) ? (f ? recorderRole(f) : 'referee') : c.fourth ? 'fourth' : 'referee') as 'referee' | 'fourth' | 'fifth';
  if (recorded === 'fourth' && c.fourth == null) throw new Error('choose the 4th official, who records the match.');
  if (recorded === 'fifth' && c.fifth == null) throw new Error('choose the 5th official, who records the match.');
  if (c.coach != null && c.coach !== f?.coach_id && !one('SELECT 1 AS k FROM officials WHERE id = ? AND is_coach = 1', c.coach)) throw new Error('that official is not marked as a referee coach (Referees → edit → Also a referee coach).');
  const ids = Object.values(c).filter((v): v is number => v != null);
  for (const v of ids) if (!one('SELECT 1 AS k FROM officials WHERE id = ?', v)) throw new Error('No such official.');
  // Only officials of the match's sport (whoever was already appointed may stay).
  const sp = sportOfComp(compId ?? f?.competition_id ?? 0), before = new Set(f ? [f.referee_id, f.ar1_id, f.ar2_id, f.fourth_official_id, f.fifth_official_id, f.coach_id] : []);
  for (const v of ids) if (!before.has(v) && !sportsOfOfficial(v).includes(sp)) throw new Error(`${one('SELECT name FROM officials WHERE id = ?', v).name} doesn't officiate ${sportLabel(sp).toLowerCase()}.`);
  if (new Set(ids).size !== ids.length) throw new Error(c.fourth != null && c.fourth === c.referee ? 'the referee and the 4th official must be different people.' : 'the referee, assistant referees, 4th and 5th officials and referee coach must all be different people.');
  const recorder = recorded === 'fourth' ? c.fourth : recorded === 'fifth' ? c.fifth : c.referee;
  if (f && hasEvents(f.id) && (recorded !== recorderRole(f) || recorder !== recorderId(f))) throw new Error("the match has already been recorded, so who records it can't change. Release the recorder first if needed.");
  return { ...c, recorded };
}
/** The form without its match-official fields: for people who set up matches but don't appoint officials. */
const CREW_KEYS = ['referee_id', 'ar1_id', 'ar2_id', 'fourth_official_id', 'fifth_official_id', 'recorded_by', 'coach_id'];
const noCrew = (b: any) => Object.fromEntries(Object.entries(b ?? {}).filter(([k]) => !CREW_KEYS.includes(k)));
const fixtureOf = (id: number) => { const f = getFixture(id); if (!f) throw new Error('No such fixture.'); return f; };

export const actions = {
  createFixture(w: Who, b: any) {
    const { comp, h, a } = checkTeams(w, b);
    const crew = crewFrom(canAppoint(w, comp) ? b : noCrew(b), undefined, comp);
    return Number(run('INSERT INTO fixtures (competition_id, home_team_id, away_team_id, kickoff, venue, referee_id, ar1_id, ar2_id, fourth_official_id, fifth_official_id, recorded_by, coach_id, home_colour, away_colour) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      comp, h, a, fromLocalInput(b.kickoff), text(b.venue) || null, crew.referee, crew.ar1, crew.ar2, crew.fourth, crew.fifth, crew.recorded, crew.coach,
      colourOrNull(b.home_colour), colourOrNull(b.away_colour)).lastInsertRowid);
  },
  updateFixture(w: Who, id: number, b: any) {
    const f = fixtureOf(id); must(canComp(w, f.competition_id));
    if (b.home_team_id && b.away_team_id && b.competition_id && !hasEvents(id)) {
      const { comp, h, a } = checkTeams(w, b);
      if (h !== f.home_team_id || a !== f.away_team_id) run('DELETE FROM team_sheets WHERE fixture_id = ? AND team_id NOT IN (?, ?)', id, h, a);
      run('UPDATE fixtures SET competition_id = ?, home_team_id = ?, away_team_id = ? WHERE id = ?', comp, h, a, id);
    }
    const crew = crewFrom(canAppoint(w, f.competition_id) ? b : noCrew(b), f);
    run('UPDATE fixtures SET kickoff = ?, venue = ?, referee_id = ?, ar1_id = ?, ar2_id = ?, fourth_official_id = ?, fifth_official_id = ?, recorded_by = ?, coach_id = ?, home_colour = ?, away_colour = ? WHERE id = ?', fromLocalInput(b.kickoff), text(b.venue) || null,
      crew.referee, crew.ar1, crew.ar2, crew.fourth, crew.fifth, crew.recorded, crew.coach, colourOrNull(b.home_colour), colourOrNull(b.away_colour), id);
  },
  setAvailability(w: Who, id: number, b: any) {
    must(w.refManager && canOfficial(w, id));
    if (!one('SELECT 1 AS k FROM officials WHERE id = ?', id)) throw new Error('No such referee.');
    // The referee manager is the one deciding, so clashing appointments are released straight away (and listed as needing someone).
    return setUnavailable(id, String(b.from ?? ''), String(b.to || b.from || ''), { unavailable: !b.available, note: b.note,
      fromTime: b.from_time || undefined, toTime: b.to_time || undefined, confirm: true, by: 'manager' });
  },
  appointReferee(w: Who, id: number, b: any) {
    const f = fixtureOf(id); must(canAppoint(w, f.competition_id));
    const crew = crewFrom({ ...b, referee_id: b.referee_id ?? '' }, f);
    run('UPDATE fixtures SET referee_id = ?, ar1_id = ?, ar2_id = ?, fourth_official_id = ?, fifth_official_id = ?, recorded_by = ?, coach_id = ? WHERE id = ?', crew.referee, crew.ar1, crew.ar2, crew.fourth, crew.fifth, crew.recorded, crew.coach, id);
  },
  deleteFixture(w: Who, id: number) {
    const f = fixtureOf(id); must(canComp(w, f.competition_id));
    if (hasEvents(id)) throw new Error('the referee has recorded events for this match.');
    if (one('SELECT 1 AS k FROM ko_matches WHERE fixture_id = ?', id)) throw new Error("it's a knockout match. Change it in the competition's knockout stage, or delete the knockout plan.");
    tx(() => { for (const t of ['team_sheets', 'game_plans', 'review_events', 'coach_reviews']) run(`DELETE FROM ${t} WHERE fixture_id = ?`, id); run('DELETE FROM fixtures WHERE id = ?', id); });
  },
  /** One side's team sheet: players picked from the club list (by number) plus any typed lines. */
  saveSheet(w: Who, id: number, side: string, b: any) {
    const f = fixtureOf(id);
    const entryId = side === 'home' ? f.home_team_id : side === 'away' ? f.away_team_id : 0;
    must(!!entryId && canSheet(w, entryId));
    if (hasEvents(id)) throw new Error('the match has been recorded, so the team sheet is fixed.');
    const r = rulesOf(f); const max = r.squad.starters + r.squad.bench;
    const entry = one('SELECT club_id FROM teams WHERE id = ?', entryId);
    if (b.copy) return actions.copySheet(w, id, side);
    const rows: { shirt: number; name: string; playerId: number | null }[] = [];
    const used = new Map<number, string>();
    const add = (shirt: number, name: string, playerId: number | null) => {
      if (!Number.isInteger(shirt) || shirt < 1 || shirt > max) throw new Error(`shirt numbers must be 1 to ${max} (${name} has "${shirt}").`);
      if (used.has(shirt)) throw new Error(`#${shirt} is given to both ${used.get(shirt)} and ${name}.`);
      used.set(shirt, name); rows.push({ shirt, name, playerId });
    };
    for (const [k, v] of Object.entries(b ?? {})) {
      const m = k.match(/^p(\d+)$/); if (!m || String(v).trim() === '') continue;
      const p = one('SELECT * FROM players WHERE id = ? AND club_id = ?', Number(m[1]), entry.club_id);
      if (p) add(Number(String(v).trim()), `${p.first_name} ${p.last_name}`, p.id);
    }
    for (const line of String(b?.typed ?? '').split(/\r?\n/)) {
      const m = line.trim().match(/^(\d{1,2})[\s.,:\-]+(.+)$/);
      if (m) add(Number(m[1]), m[2].trim().slice(0, 80), null);
      else if (line.trim()) throw new Error(`"${line.trim()}" needs a shirt number first, like "9 ${line.trim()}".`);
    }
    tx(() => {
      run('DELETE FROM team_sheets WHERE fixture_id = ? AND team_id = ?', id, entryId);
      for (const x of rows) run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id) VALUES (?,?,?,?,?,?)',
        id, entryId, x.shirt, x.name, x.shirt <= r.squad.starters ? 1 : 0, x.playerId);
    });
  },
  /** Fills one side's sheet with that team's sheet from its previous match. */
  copySheet(w: Who, id: number, side: string) {
    const f = fixtureOf(id);
    const entryId = side === 'home' ? f.home_team_id : f.away_team_id;
    must(canSheet(w, entryId));
    const prev = one(`SELECT ts.fixture_id FROM team_sheets ts JOIN fixtures fx ON fx.id = ts.fixture_id
      WHERE ts.team_id = ? AND ts.fixture_id != ? GROUP BY ts.fixture_id ORDER BY fx.kickoff DESC LIMIT 1`, entryId, id);
    if (!prev) throw new Error('there is no previous team sheet to copy.');
    tx(() => {
      run('DELETE FROM team_sheets WHERE fixture_id = ? AND team_id = ?', id, entryId);
      run(`INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter, player_id)
        SELECT ?, team_id, shirt, player_name, starter, player_id FROM team_sheets WHERE fixture_id = ? AND team_id = ?`, id, prev.fixture_id, entryId);
    });
  },
  /** Old form: both sheets as text (kept for the authority and scripts). */
  saveSheets(w: Who, id: number, b: any) {
    const f = fixtureOf(id); must(canComp(w, f.competition_id));
    const r = rulesOf(f);
    const max = r.squad.starters + r.squad.bench;
    tx(() => {
      run('DELETE FROM team_sheets WHERE fixture_id = ?', id);
      for (const [teamId, t] of [[f.home_team_id, b.home], [f.away_team_id, b.away]] as const)
        for (const p of parseSheet(t, max, r.squad.starters))
          run('INSERT INTO team_sheets (fixture_id, team_id, shirt, player_name, starter) VALUES (?,?,?,?,?)', id, teamId, p.shirt, p.name, p.starter);
    });
  },
  /** Fills empty team sheets with each team's sheet from its previous match. */
  copySheets(w: Who, id: number) {
    const f = fixtureOf(id);
    let copied = 0;
    for (const side of ['home', 'away']) {
      const entryId = side === 'home' ? f.home_team_id : f.away_team_id;
      if (!canSheet(w, entryId) || sheet(id, entryId).length) continue;
      try { actions.copySheet(w, id, side); copied++; } catch { /* nothing to copy */ }
    }
    if (!copied) throw new Error('there was no previous team sheet to copy.');
  },
  releaseRecorder(w: Who, id: number) { must(canComp(w, fixtureOf(id).competition_id)); run('UPDATE fixtures SET recorder_device = NULL WHERE id = ?', id); },
  reopen(w: Who, id: number) {
    const f = fixtureOf(id); must(canComp(w, f.competition_id));
    run(`UPDATE fixtures SET status = 'live', submitted_at = NULL WHERE id = ? AND status = 'submitted'`, id);
    advance(f.competition_id);
  },

  createOfficial(w: Who, b: any) {
    must(w.refManager);
    // A form without sport boxes (older pages, the API): the manager's one sport, or rugby; its level from "grade".
    const noBoxes = !Object.keys(b ?? {}).some(k => k.startsWith('sport_'));
    if (noBoxes) { const sp = mySports(w).length === 1 ? mySports(w)[0] : 'rugby'; b = { ...b, [`sport_${sp}`]: '1', [`grade_${sp}`]: b.grade }; }
    const chosen = mySports(w).filter(sp => b[`sport_${sp}`]);
    if (!chosen.length) throw new Error('Choose the sport(s) they officiate.');
    const email = need(b.email, 'Email').toLowerCase();
    // Already an official in another sport: one login, so add the sport(s) to them.
    const ex = one('SELECT id, name FROM officials WHERE email = ?', email);
    if (ex) {
      const had = sportsOfOfficial(ex.id), added = chosen.filter(sp => !had.includes(sp) || !one('SELECT 1 AS k FROM official_sports WHERE official_id = ? AND sport = ?', ex.id, sp));
      if (!added.length) throw new Error(`${ex.name} is already an official in ${chosen.map(x => sportLabel(x).toLowerCase()).join(' and ')}.`);
      tx(() => { if (!one('SELECT 1 AS k FROM official_sports WHERE official_id = ?', ex.id)) run(`INSERT INTO official_sports (official_id, sport, grade, created_at) VALUES (?, 'rugby', (SELECT grade FROM officials WHERE id = ?), ?)`, ex.id, ex.id, nowIso());
        for (const sp of added) run('INSERT OR REPLACE INTO official_sports (official_id, sport, grade, created_at) VALUES (?,?,?,?)', ex.id, sp, text(b[`grade_${sp}`]) || null, nowIso()); });
      return `${ex.name} already has a login (another sport): ${added.map(x => sportLabel(x).toLowerCase()).join(' and ')} added. They use their existing email and PIN.`;
    }
    if (!/^\d{6}$/.test(b.pin ?? '')) throw new Error('PIN must be 6 digits.');
    tx(() => {
      const id = Number(friendly(() => run('INSERT INTO officials (name, email, pin_hash, grade, is_coach, coach_grade, home_emirate, home_address, phone, association_member) VALUES (?,?,?,?,?,?,?,?,?,?)', need(b.name, 'Name'), email, hashPin(b.pin), text(b.grade_rugby) || null,
        b.is_coach || text(b.coach_grade) ? 1 : 0, text(b.coach_grade) || null, EMIRATES.includes(b.home_emirate) ? b.home_emirate : null, text(b.home_address, 300) || null, text(b.phone, 30) || null, b.association_member ? 1 : 0)).lastInsertRowid);
      for (const sp of chosen) run('INSERT INTO official_sports (official_id, sport, grade, created_at) VALUES (?,?,?,?)', id, sp, text(b[`grade_${sp}`]) || null, nowIso());
    });
    return 'Referee added.';
  },
  updateOfficial(w: Who, id: number, b: any) {
    must(w.refManager);
    if (!one('SELECT 1 AS k FROM officials WHERE id = ?', id)) throw new Error('No such referee.');
    must(canOfficial(w, id));
    // Their sports: only the manager's own sports change; others stay as they are.
    const noBoxes = !Object.keys(b ?? {}).some(k => k.startsWith('sport_'));
    if (noBoxes) {
      const held = sportsOfOfficial(id).filter(x => mySports(w).includes(x)), first = held[0] ?? 'rugby';
      const grade = (x: string) => one('SELECT grade FROM official_sports WHERE official_id = ? AND sport = ?', id, x)?.grade ?? (x === 'rugby' ? one('SELECT grade FROM officials WHERE id = ?', id)?.grade : null);
      b = { ...b, ...Object.fromEntries(held.flatMap(x => [[`sport_${x}`, '1'], [`grade_${x}`, grade(x)]])), [`grade_${first}`]: 'grade' in b ? b.grade : grade(first) };
    }
    const mine = mySports(w);
    if (!one('SELECT 1 AS k FROM official_sports WHERE official_id = ?', id)) run(`INSERT INTO official_sports (official_id, sport, grade, created_at) VALUES (?, 'rugby', (SELECT grade FROM officials WHERE id = ?), ?)`, id, id, nowIso());
    const keep = all<{ sport: string }>('SELECT sport FROM official_sports WHERE official_id = ?', id).map(r => r.sport).filter(sp => !mine.includes(sp));
    const chosen = mine.filter(sp => b[`sport_${sp}`]);
    if (!keep.length && !chosen.length) throw new Error('Keep at least one sport, or delete the referee.');
    tx(() => {
      for (const sp of mine) if (chosen.includes(sp)) run(`INSERT INTO official_sports (official_id, sport, grade, created_at) VALUES (?,?,?,?) ON CONFLICT(official_id, sport) DO UPDATE SET grade = excluded.grade`, id, sp, text(b[`grade_${sp}`]) || null, nowIso());
        else run('DELETE FROM official_sports WHERE official_id = ? AND sport = ?', id, sp);
    });
    const rugbyGrade = one('SELECT grade FROM official_sports WHERE official_id = ? AND sport = ?', id, 'rugby')?.grade ?? null;
    friendly(() => run('UPDATE officials SET name = ?, email = ?, grade = ?, is_coach = ?, coach_grade = ?, home_emirate = ? WHERE id = ?', need(b.name, 'Name'), need(b.email, 'Email').toLowerCase(), rugbyGrade,
      b.is_coach || text(b.coach_grade) ? 1 : 0, b.is_coach || text(b.coach_grade) ? text(b.coach_grade) || null : null, EMIRATES.includes(b.home_emirate) ? b.home_emirate : null, id));
    run('UPDATE officials SET home_address = ?, phone = ?, association_member = ? WHERE id = ?', text(b.home_address, 300) || null, text(b.phone, 30) || null, b.association_member ? 1 : 0, id);
    if (b.pin) {
      if (!/^\d{6}$/.test(b.pin)) throw new Error('PIN must be 6 digits.');
      tx(() => { run('UPDATE officials SET pin_hash = ? WHERE id = ?', hashPin(b.pin), id); run('DELETE FROM sessions WHERE official_id = ?', id); });
    }
  },
  deleteOfficial(w: Who, id: number) {
    must(w.refManager);
    must(canOfficial(w, id));
    // An official of other sports too: only taken out of this manager's sports; the login stays.
    const others = sportsOfOfficial(id).filter(sp => !inSports(refSports(w), sp));
    if (others.length) {
      const mine = sportsOfOfficial(id).filter(sp => inSports(refSports(w), sp));
      if (one(`SELECT 1 AS k FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.referee_id = ? AND ${compSportSql(mine)} LIMIT 1`, id)) throw new Error('the referee is appointed to fixtures in your sport.');
      if (!one('SELECT 1 AS k FROM official_sports WHERE official_id = ?', id)) for (const sp of sportsOfOfficial(id)) run('INSERT OR IGNORE INTO official_sports (official_id, sport, created_at) VALUES (?,?,?)', id, sp, nowIso());
      for (const sp of mine) run('DELETE FROM official_sports WHERE official_id = ? AND sport = ?', id, sp);
      return `Removed from ${mine.map(x => sportLabel(x).toLowerCase()).join(' and ')}. They stay an official in ${others.map(x => sportLabel(x).toLowerCase()).join(' and ')}.`;
    }
    if (one('SELECT 1 AS k FROM fixtures WHERE referee_id = ? LIMIT 1', id)) throw new Error('the referee is appointed to fixtures.');
    tx(() => { run('DELETE FROM sessions WHERE official_id = ?', id); run('DELETE FROM pair_codes WHERE official_id = ?', id); run("DELETE FROM expiry_notices WHERE kind = 'cert' AND item_id IN (SELECT id FROM ref_certificates WHERE official_id = ?)", id); run('DELETE FROM ref_certificates WHERE official_id = ?', id); run('DELETE FROM official_sports WHERE official_id = ?', id); run('DELETE FROM officials WHERE id = ?', id); });
    return 'Referee deleted.';
  },

  /** Sport101 and the federations add clubs directly; a league administrator's new club waits for their approval. */
  createClub(w: Who, b: any) {
    must(top(w) || w.leagueOrgs.length > 0);
    friendly(() => run('INSERT INTO clubs (name, short, city, status) VALUES (?,?,?,?)', need(b.name, 'Name'), need(b.short, 'Short name').slice(0, 6).toUpperCase(),
      text(b.city) || null, top(w) ? 'approved' : 'pending'));
  },
  approveClub(w: Who, id: number) { must(top(w)); run(`UPDATE clubs SET status = 'approved' WHERE id = ?`, id); },
  updateClub(w: Who, id: number, b: any) {
    must(canClub(w, id));
    friendly(() => run('UPDATE clubs SET name = ?, short = ?, city = ? WHERE id = ?', need(b.name, 'Name'), need(b.short, 'Short name').slice(0, 6).toUpperCase(), text(b.city) || null, id));
    if (b.parent_age != null && b.parent_age !== '') {
      const age = Math.round(Number(b.parent_age)), days = Math.round(Number(b.hia_days ?? 14));
      if (!(age >= 0 && age <= 25)) throw new Error('the age players answer for themselves must be 0 to 25.');
      if (!(days >= 1 && days <= 90)) throw new Error('the HIA stand-down must be 1 to 90 days.');
      run('UPDATE clubs SET parent_age = ?, hia_days = ? WHERE id = ?', age, days, id);
    }
  },
  deleteClub(w: Who, id: number) {
    must(w.authority);
    if (one('SELECT 1 AS k FROM teams WHERE club_id = ? LIMIT 1', id) || one('SELECT 1 AS k FROM club_teams WHERE club_id = ? LIMIT 1', id)) throw new Error('it still has teams.');
    tx(() => { run("DELETE FROM expiry_notices WHERE kind = 'id' AND item_id IN (SELECT id FROM player_ids WHERE player_id IN (SELECT id FROM players WHERE club_id = ?))", id); run('DELETE FROM player_ids WHERE player_id IN (SELECT id FROM players WHERE club_id = ?)', id); run('DELETE FROM players WHERE club_id = ?', id); run('DELETE FROM age_groups WHERE club_id = ?', id); run('DELETE FROM placings WHERE club_id = ?', id); run('DELETE FROM clubs WHERE id = ?', id); });
  },
  addAgeGroup(w: Who, clubId: number, b: any) { must(canClub(w, clubId)); friendly(() => run('INSERT INTO age_groups (club_id, name) VALUES (?,?)', clubId, need(b.name, 'Name'))); },
  deleteAgeGroup(w: Who, clubId: number, id: number) {
    must(canClub(w, clubId));
    if (one('SELECT 1 AS k FROM club_teams WHERE age_group_id = ? UNION SELECT 1 FROM players WHERE age_group_id = ? AND active = 1', id, id)) throw new Error('it still has teams or players.');
    tx(() => { run(`DELETE FROM user_roles WHERE scope_kind = 'group' AND scope_id = ?`, id); run('UPDATE players SET age_group_id = NULL WHERE age_group_id = ?', id); run('DELETE FROM age_groups WHERE id = ? AND club_id = ?', id, clubId); });
  },
  addClubTeam(w: Who, clubId: number, b: any) {
    must(canClub(w, clubId));
    const g = b.age_group_id ? one('SELECT id FROM age_groups WHERE id = ? AND club_id = ?', Number(b.age_group_id), clubId)?.id ?? null : null;
    const sport = knownSports().includes(b.sport) ? b.sport : 'rugby';
    friendly(() => run('INSERT INTO club_teams (club_id, age_group_id, name, sport) VALUES (?,?,?,?)', clubId, g, need(b.name, 'Team name'), sport));
  },
  setClubTeamGroup(w: Who, clubId: number, id: number, b: any) {
    must(canClub(w, clubId));
    const g = b.age_group_id ? one('SELECT id FROM age_groups WHERE id = ? AND club_id = ?', Number(b.age_group_id), clubId)?.id ?? null : null;
    run('UPDATE club_teams SET age_group_id = ? WHERE id = ? AND club_id = ?', g, id, clubId);
  },
    deleteClubTeam(w: Who, clubId: number, id: number) {
    must(canClub(w, clubId));
    if (one('SELECT 1 AS k FROM teams WHERE club_team_id = ?', id)) throw new Error('it is entered in a competition.');
    tx(() => { run(`DELETE FROM user_roles WHERE scope_kind = 'team' AND scope_id = ?`, id); run('DELETE FROM club_teams WHERE id = ? AND club_id = ?', id, clubId); });
  },

  addPlayer(w: Who, clubId: number, b: any) {
    must(canSeePlayers(w, clubId));
    const g = b.age_group_id ? one('SELECT id FROM age_groups WHERE id = ? AND club_id = ?', Number(b.age_group_id), clubId)?.id ?? null : null;
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(b.date_of_birth ?? '') ? b.date_of_birth : null;
    run('INSERT INTO players (club_id, age_group_id, first_name, last_name, date_of_birth, address, created_at) VALUES (?,?,?,?,?,?,?)',
      clubId, g, need(b.first_name, 'First name'), need(b.last_name, 'Last name'), dob, text(b.address, 300) || null, nowIso());
  },
  addPlayers(w: Who, clubId: number, b: any) {
    must(canSeePlayers(w, clubId));
    const lines = String(b.names ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) throw new Error('add at least one name.');
    tx(() => { for (const l of lines) { const parts = l.split(/\s+/); const last = parts.length > 1 ? parts.pop()! : ''; actions.addPlayer(w, clubId, { first_name: parts.join(' '), last_name: last || '-', age_group_id: b.age_group_id }); } });
    return lines.length;
  },
  updatePlayer(w: Who, id: number, b: any) {
    const p = one('SELECT * FROM players WHERE id = ?', id); if (!p) throw new Error('No such player.');
    must(canSeePlayers(w, p.club_id));
    const g = b.age_group_id ? one('SELECT id FROM age_groups WHERE id = ? AND club_id = ?', Number(b.age_group_id), p.club_id)?.id ?? null : null;
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(b.date_of_birth ?? '') ? b.date_of_birth : null;
    run('UPDATE players SET first_name = ?, last_name = ?, age_group_id = ?, date_of_birth = ?, address = ? WHERE id = ?',
      need(b.first_name, 'First name'), need(b.last_name, 'Last name'), g, dob, text(b.address, 300) || null, id);
  },
  removePlayer(w: Who, id: number) {
    const p = one('SELECT * FROM players WHERE id = ?', id); if (!p) throw new Error('No such player.');
    must(canSeePlayers(w, p.club_id));
    run('UPDATE players SET active = 0 WHERE id = ?', id);
    return p.club_id as number;
  },

  /** A competition entry: an approved club's team. Adds the team to the club's own list if it's new. */
  createTeam(w: Who, b: any) {
    const comp = Number(b.competition_id);
    if (!one('SELECT 1 AS k FROM competitions WHERE id = ?', comp)) throw new Error('Pick a competition.');
    must(canComp(w, comp));
    const club = one('SELECT * FROM clubs WHERE id = ?', Number(b.club_id));
    if (!club) throw new Error('Pick a club or school.');
    if (club.status !== 'approved') throw new Error(`${club.name} is waiting for approval.`);
    const name = need(b.name, 'Team name');
    if (one('SELECT 1 AS k FROM teams WHERE competition_id = ? AND club_id = ? AND lower(name) = lower(?)', comp, club.id, name))
      throw new Error(`${name} is already entered in this competition.`);
    tx(() => {
      // The club's team of this name in the competition's sport (a school's U14 rugby and U14 netball are different teams).
      const sp = sportOfComp(comp);
      const ct = one('SELECT id FROM club_teams WHERE club_id = ? AND name = ? AND sport = ?', club.id, name, sp)?.id
        ?? Number(run('INSERT INTO club_teams (club_id, name, sport) VALUES (?,?,?)', club.id, name, sp).lastInsertRowid);
      run('INSERT INTO teams (club_id, competition_id, name, club_team_id) VALUES (?,?,?,?)', club.id, comp, name, ct);
    });
  },
  updateTeam(w: Who, id: number, b: any) {
    const t = one('SELECT * FROM teams WHERE id = ?', id); if (!t) throw new Error('No such entry.');
    must(canComp(w, t.competition_id));
    const inUse = !!one('SELECT 1 AS k FROM fixtures WHERE home_team_id = ? OR away_team_id = ? LIMIT 1', id, id);
    const comp = inUse ? t.competition_id : Number(b.competition_id);
    must(canComp(w, comp));
    const club = one('SELECT * FROM clubs WHERE id = ?', Number(b.club_id || t.club_id));
    if (!club || club.status !== 'approved') throw new Error('Pick an approved club or school.');
    const name = need(b.name, 'Team name');
    if (one('SELECT 1 AS k FROM teams WHERE competition_id = ? AND club_id = ? AND lower(name) = lower(?)', comp, club.id, name))
      throw new Error(`${name} is already entered in this competition.`);
    tx(() => {
      // The club's team of this name in the competition's sport (a school's U14 rugby and U14 netball are different teams).
      const sp = sportOfComp(comp);
      const ct = one('SELECT id FROM club_teams WHERE club_id = ? AND name = ? AND sport = ?', club.id, name, sp)?.id
        ?? Number(run('INSERT INTO club_teams (club_id, name, sport) VALUES (?,?,?)', club.id, name, sp).lastInsertRowid);
      run('UPDATE teams SET club_id = ?, competition_id = ?, name = ?, club_team_id = ? WHERE id = ?', club.id, comp, name, ct, id);
    });
  },
  deleteTeam(w: Who, id: number) {
    const t = one('SELECT * FROM teams WHERE id = ?', id); if (!t) return;
    must(canComp(w, t.competition_id));
    if (one('SELECT 1 AS k FROM fixtures WHERE home_team_id = ? OR away_team_id = ? LIMIT 1', id, id)) throw new Error('it has fixtures.');
    run('DELETE FROM teams WHERE id = ?', id);
  },

  createCompetition(w: Who, b: any) {
    const org = b.organisation_id ? Number(b.organisation_id) : null;
    must(canOrg(w, org));
    const other = b.format === 'other';
    const base = PRESETS[(b.format as Format)] ?? PRESETS['15s'];
    const pm = Number(b.periodMinutes);
    const ov = Number(b.overs), overs = Number.isInteger(ov) && ov >= 1 && ov <= 50 ? ov : 20;
    const rules = { ...base, periodMinutes: b.periodMinutes && Number.isInteger(pm) && pm >= 1 && pm <= 60 ? pm : base.periodMinutes,
      league: POINTS_SYSTEMS[b.points as keyof typeof POINTS_SYSTEMS] ?? base.league, ...(base.sport === 'netball' ? { superShot: b.superShot === '1' } : {}),
      // Cricket: the innings' scheduled time follows the overs (about 4 minutes an over).
      ...(base.sport === 'cricket' ? { overs, periodMinutes: overs * 4 } : {}) };
    const sport = other ? 'other' : sportOfRules(base);
    // Per-sport staff set up competitions of their own sport only.
    const key = sportKey({ sport, sport_name: other ? text(b.sport_name, 40) || 'Other sport' : null });
    if (!canOrg(w, org, key)) throw new Error(`you look after ${(sportsOf(w) ?? []).map(x => sportLabel(x).toLowerCase()).join(' and ') || 'other sports'}, not ${sportLabel(key).toLowerCase()}.`);
    const cid = Number(run('INSERT INTO competitions (name, season, ruleset, public_names, organisation_id, event, age_group, division, sport, sport_name, placing_points) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      need(b.name, 'Name'), need(b.season, 'Season'), JSON.stringify(rules),
      b.public_names in NAME_MODES ? b.public_names : 'full', org, text(b.event) || null, text(b.age_group, 20) || null, text(b.division, 20) || null,
      sport, other ? text(b.sport_name, 40) || 'Other sport' : null, parsePlacingPoints(b.placing_points)).lastInsertRowid);
    if (b.game_plan === 'required') run("UPDATE competitions SET game_plan = 'required' WHERE id = ?", cid);
    if (b.kind === 'league' || b.kind === 'tournament') run('UPDATE competitions SET kind = ? WHERE id = ?', b.kind, cid);
    return cid;
  },
  /** Any field left out of the form is kept as it is. */
  updateCompetition(w: Who, id: number, b: any) {
    const c = one('SELECT * FROM competitions WHERE id = ?', id);
    if (!c) throw new Error('No such competition.');
    must(canComp(w, id));
    let rules = normaliseRules(JSON.parse(c.ruleset));
    // Changing sport keeps the table points only within the same sport (netball points make no sense for rugby).
    if (b.format && b.format !== rules.format && PRESETS[b.format as Format]) rules = { ...PRESETS[b.format as Format], league: PRESETS[b.format as Format].sport === rules.sport ? rules.league : PRESETS[b.format as Format].league };
    if (b.format !== undefined) {
      const sport = b.format === 'other' ? 'other' : sportOfRules(rules);
      run('UPDATE competitions SET sport = ?, sport_name = ? WHERE id = ?', sport, sport === 'other' ? text(b.sport_name, 40) || c.sport_name || 'Other sport' : null, id);
      if (rules.sport === 'netball') rules = { ...rules, superShot: b.superShot === '1' };
    }
    if (b.placing_points !== undefined) run('UPDATE competitions SET placing_points = ? WHERE id = ?', parsePlacingPoints(b.placing_points), id);
    if (rules.sport === 'cricket' && b.overs !== undefined) { const ov = Number(b.overs); if (Number.isInteger(ov) && ov >= 1 && ov <= 50) rules = { ...rules, overs: ov, periodMinutes: ov * 4 }; }
    const pm = Number(b.periodMinutes);
    if (b.periodMinutes !== undefined) rules = { ...rules, periodMinutes: b.periodMinutes && Number.isInteger(pm) && pm >= 1 && pm <= 60 ? pm : PRESETS[rules.format].periodMinutes };
    if (b.points in POINTS_SYSTEMS) rules = { ...rules, league: POINTS_SYSTEMS[b.points as keyof typeof POINTS_SYSTEMS] };
    let org = c.organisation_id;
    if (b.organisation_id !== undefined) { org = b.organisation_id ? Number(b.organisation_id) : null; must(canOrg(w, org, sportOfComp(id))); }
    run('UPDATE competitions SET name = ?, season = ?, ruleset = ?, public_names = ?, organisation_id = ? WHERE id = ?',
      text(b.name) || c.name, text(b.season) || c.season, JSON.stringify(rules),
      b.public_names in NAME_MODES ? b.public_names : (c.public_names ?? 'full'), org, id);
    if (b.game_plan === 'required' || b.game_plan === 'optional') run('UPDATE competitions SET game_plan = ? WHERE id = ?', b.game_plan, id);
    if (b.kind !== undefined) run('UPDATE competitions SET kind = ? WHERE id = ?', b.kind === 'league' || b.kind === 'tournament' ? b.kind : null, id);
    if (b.event !== undefined) run('UPDATE competitions SET event = ?, age_group = ?, division = ? WHERE id = ?',
      text(b.event) || null, text(b.age_group, 20) || null, text(b.division, 20) || null, id);
  },
  createKnockouts(w: Who, id: number, b: any) {
    must(canComp(w, id));
    const fm = Number(b.final_minutes);
    return createKnockouts(id, {
      format: (b.format in FORMATS ? b.format : 'tiered') as FormatKey, size: Number(b.size), third: b.third === '1', drop: b.drop === '1',
      cups: String(b.cups ?? '').split(',').map(x => x.trim().slice(0, 30)).filter(Boolean),
      start: fromLocalInput(b.start), slotMinutes: Number(b.slot), pitches: Number(b.pitches),
      pitchNames: String(b.pitch_names ?? '').split(',').map(x => x.trim().slice(0, 40)).filter(Boolean),
      finalMinutes: b.final_minutes && Number.isInteger(fm) && fm >= 1 && fm <= 60 ? fm : null,
    });
  },
  deleteKnockouts(w: Who, id: number) { must(canComp(w, id)); deleteKnockouts(id); },
  /** Edit one planned knockout match: time and pitch before it is a fixture, teams by hand, winner of a draw. */
  updateKnockout(w: Who, koId: number, b: any) {
    const m = one('SELECT * FROM ko_matches WHERE id = ?', koId);
    if (!m) throw new Error('No such match.');
    must(canComp(w, m.competition_id));
    const team = (v: unknown) => { const n = Number(v); return v && one('SELECT 1 AS k FROM teams WHERE id = ? AND competition_id = ?', n, m.competition_id) ? n : null; };
    if (!m.fixture_id && b.kickoff !== undefined)
      run('UPDATE ko_matches SET kickoff = ?, venue = ?, referee_id = ? WHERE id = ?', b.kickoff ? fromLocalInput(b.kickoff) : m.kickoff, text(b.venue) || null,
        canAppoint(w, m.competition_id) ? (b.referee_id ? Number(b.referee_id) : null) : m.referee_id, koId);
    run('UPDATE ko_matches SET home_override = ?, away_override = ?, winner_override = ? WHERE id = ?',
      team(b.home_override), team(b.away_override), b.winner_override !== undefined ? team(b.winner_override) : m.winner_override, koId);
    advance(m.competition_id);
  },
  setUpPools(w: Who, id: number, b: any) { must(canComp(w, id)); setUpPools(id, Number(b.count), b.spread === '1'); },
  assignPools(w: Who, id: number, b: any) { must(canComp(w, id)); savePoolAssignments(id, b); },
  spreadPools(w: Who, id: number, b: any) { must(canComp(w, id)); canRespread(id); savePoolAssignments(id, b); respread(id); },
  renamePool(w: Who, id: number, poolId: number, b: any) { must(canComp(w, id)); renamePool(id, poolId, b.name); },
  deletePool(w: Who, id: number, poolId: number) { must(canComp(w, id)); deletePool(id, poolId); },
  schedulePools(w: Who, id: number, b: any) {
    must(canComp(w, id));
    const n = generatePoolMatches(id, { start: fromLocalInput(b.start), slotMinutes: Number(b.slot), pitches: Number(b.pitches),
      pitchNames: String(b.pitch_names ?? '').split(',').map(x => x.trim().slice(0, 40)).filter(Boolean) });
    return n;
  },
  /** A second (or third) competition for the same age group, e.g. a B division: same event, laws and body, no entries. */
  addDivision(w: Who, id: number, b: any) {
    const c = one('SELECT * FROM competitions WHERE id = ?', id);
    if (!c) throw new Error('No such competition.');
    must(canComp(w, id));
    return Number(run('INSERT INTO competitions (name, season, ruleset, public_names, organisation_id, event, age_group, division, sport, sport_name, placing_points) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      need(b.name, 'Name'), c.season, c.ruleset, c.public_names, c.organisation_id, c.event, c.age_group, text(b.division, 20) || null, c.sport, c.sport_name, c.placing_points).lastInsertRowid);
  },
  deleteCompetition(w: Who, id: number) {
    must(canComp(w, id));
    if (one('SELECT 1 AS k FROM teams WHERE competition_id = ? LIMIT 1', id) || one('SELECT 1 AS k FROM fixtures WHERE competition_id = ? LIMIT 1', id))
      throw new Error('it still has entries or fixtures.');
    run('DELETE FROM placings WHERE competition_id = ?', id);
    run('DELETE FROM competitions WHERE id = ?', id);
  },
  createBody(w: Who, b: any) {
    must(top(w));
    // Federations (and their sports) are set up by the Sport101 administrator; federations add league bodies.
    const kind = w.authority && b.kind === 'federation' ? 'federation' : 'league';
    const id = Number(friendly(() => run(`INSERT INTO organisations (name, short, kind, created_at) VALUES (?,?,?,?)`, need(b.name, 'Name'), need(b.short, 'Short name').slice(0, 10).toUpperCase(), kind, nowIso())).lastInsertRowid);
    if (kind === 'federation') this.setFederationSports(w, id, b);
    return kind;
  },
  /** The sports a federation covers: the Sport101 administrator only. */
  setFederationSports(w: Who, id: number, b: any) {
    must(w.authority);
    if (one('SELECT kind FROM organisations WHERE id = ?', id)?.kind !== 'federation') throw new Error('Not a federation.');
    const chosen = knownSports().filter(sp => b[`fs_${sp}`]);
    if (!chosen.length) throw new Error('Choose at least one sport.');
    tx(() => { run('DELETE FROM organisation_sports WHERE organisation_id = ?', id); for (const sp of chosen) run('INSERT INTO organisation_sports (organisation_id, sport) VALUES (?,?)', id, sp); });
  },
};
export { nowIso };
