// Pages of the Team page (/team): players and parents, and the team's staff.
import { html, raw, esc, fmtDateTime, fmtDate, SITE, type Raw } from './html.ts';
import { all, one } from './db.ts';
import { rulesOf, timeline, type FixtureRow } from './derive.ts';
import { venueAddress } from './expenses.ts';
import { matchStats } from './matchstats.ts';
import { KINDS } from './stats.ts';
import { type Who, homeFor, usesAdmin } from './staff.ts';
import { ratingTodo } from './officiating.ts';
import { clubStyle, coloursForm, countryOptions, currentId, idsFor, idAlerts, idAlertTable, clubNeedsIds, daysLeft, expiryText, maskId, SOON, countryName, idFields, scanForm, type IdRow } from './docs.ts';
import { playerMatches, seasonsFor, seasonName, inSeason, totals, mins, disciplineOf, medicalOf, subName, CARD_NAME, type PlayerMatch } from './playerstats.ts';
import {
  memberView, staffTeams, clubTeam, teamRole, canRun, canMedic, roster, teamFixtures, teamAnnouncements, answersOf, KIND_NAMES,
  blocks, hiaToCheck, activeStandDowns, matchPlayers, availabilityAnn, selectionOf, matchdayText, teamStatsFor, messages, canChat,
  entriesOf, playerName, ageOf, timeIn, dayIn, teamStaffRoles, type MatchCtx, type PlayerRow,
} from './community.ts';

const mapLink = (venue: string | null) => venue ? `https://maps.google.com/?q=${encodeURIComponent(venueAddress(venue) || venue)}` : null;

export function teamLayout(title: string, body: Raw, o: { back?: string; who?: string; signout?: string; home?: string; push?: boolean; club?: number | null } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)} · Team · ${esc(SITE)}</title>
<link rel="manifest" href="/team/manifest.webmanifest"><meta name="theme-color" content="#0f6b45">
<link rel="apple-touch-icon" href="/static/team-180.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Team">
<link rel="stylesheet" href="/static/team.css">${clubStyle(o.club)}</head><body>
<header class="tb">${o.back ? `<a class="back" href="${esc(o.back)}" aria-label="Back">‹</a>` : ''}<a class="t" href="/team">${esc(title)}</a>
${o.home ? `<a class="hm" href="${esc(o.home)}">Home</a>` : ''}
${o.signout ? `<form class="inline" method="post" action="${esc(o.signout)}"><button class="link" style="color:#fff">Sign out</button></form>` : ''}</header>
<main>${body.v}${o.push ? PUSH_BOX : ''}</main>
<script>if ('serviceWorker' in navigator) navigator.serviceWorker.register('/team/sw.js', { scope: '/team' }).catch(function () {});</script>
${o.push ? `<script src="/team/push.js" defer></script>` : ''}</body></html>`;
}
const PUSH_BOX = `<div id="push" class="card small" hidden><div class="spread"><span id="push-t">Get notifications on this phone</span><button id="push-b" class="p" type="button">Turn on</button></div><div id="push-h" class="tiny mute"></div></div>`;

export const flash = (msg?: string, err?: string) => html`${msg ? html`<div class="msg">${msg}</div>` : ''}${err ? html`<div class="msg err">${err}</div>` : ''}`;

// ---------- Signing in (players and parents) ----------
export function memberSignin(err = '', email = '') {
  return teamLayout('Team', html`<h1>Your team</h1>
    <p>Trainings, matches and selections for players and parents. Sign in with the email address your club has for you (or your child).</p>
    ${flash('', err)}
    <form method="post" action="/team/signin" class="card">
      <label for="e">Email</label><input id="e" name="email" type="email" autocomplete="email" required value="${email}">
      <label class="chk"><input type="checkbox" name="terms" value="1" required> I accept the <a href="/terms">terms of use</a> and <a href="/privacy">privacy notice</a></label>
      <p><button class="p">Email me a sign-in link</button></p></form>
    <p class="small mute">Team manager, coach or medic? <a href="/login?next=/team">Sign in with your staff account</a>.</p>`, { home: '/' });
}
export const memberCheck = () => teamLayout('Team', html`<h1>Check your email</h1>
  <p>If your club has this address, we've sent a sign-in link. It works for 30 minutes.</p>
  <p class="small mute">Nothing arrived? Check the spam folder, or ask your team manager which email the club has for you.</p>
  <p><a class="btn" href="/team">Back</a></p>`);
export const memberConfirm = (token: string) => teamLayout('Team', html`<h1>Sign in</h1>
  <form method="post" action="/team/link"><input type="hidden" name="t" value="${token}"><button class="p">Sign in to the Team page</button></form>`, { home: '/' });
export const memberProblem = (m: string) => teamLayout('Team', html`<h1>Sign-in link</h1><div class="msg err">${m}</div><p><a class="btn" href="/team">Ask for a new link</a></p>`);

// ---------- Home for players and parents ----------
export function memberHome(email: string, msg = '', err = '', staff = false) {
  const view = memberView(email);
  const body = html`${flash(msg, err)}
    ${staff ? html`<p class="small"><a href="/team?staff=1">Your teams as staff →</a></p>` : ''}
    ${view.length ? '' : html`<div class="card">No players are linked to ${email} any more. Ask the team manager.</div>`}
    ${idBanners(view.map(v => v.p))}
    ${view.map(v => playerBlock(v))}
    <p class="tiny mute">Signed in as ${email}.</p>`;
  return teamLayout(view.length === 1 ? `${view[0].p.first_name}: ${view[0].team?.name ?? 'Team'}` : 'Your teams', body, { signout: '/team/signout', push: true, club: view[0] ? clubOfPlayer(view[0].p.id) : null });
}

const clubOfPlayer = (pid: number) => one<{ club_id: number }>('SELECT club_id FROM players WHERE id = ?', pid)?.club_id ?? null;
/** The same reminder banner as elsewhere: an ID expiring within a month, expired, or missing when the league asks for one. */
function idBanners(ps: { id: number; first_name: string }[]) {
  const ids = idsFor(ps.map(p => p.id));
  return ps.map(p => { const d = ids.get(p.id), n = d ? daysLeft(d.expires_on) : null, club = clubOfPlayer(p.id);
    if (d && n! <= SOON) return html`<a class="card warnbox" href="/team/id/${p.id}"><b>${p.first_name}'s ${d.doc_type === 'passport' ? 'passport' : 'ID'} ${expiryText(d.expires_on)}</b><br>The league needs a valid one on file. Once it's renewed, tap to add the new one.</a>`;
    if (!d && club && clubNeedsIds(club)) return html`<a class="card warnbox" href="/team/id/${p.id}"><b>Add ${p.first_name}'s national ID</b><br>The league asks for every player's ID (or passport). Tap to photograph it; only the details are kept.</a>`;
    return ''; });
}
function playerBlock(v: ReturnType<typeof memberView>[number]) {
  const { p } = v; const can = p.canAnswer; const doc = currentId(p.id);
  return html`<h2>${playerName(p)} <span class="small mute">${v.team ? `${v.team.short} ${v.team.name}` : p.club}</span></h2>
    <p class="small">${doc ? html`${doc.doc_type === 'passport' ? 'Passport' : 'ID'} ${maskId(doc.number)}, ${expiryText(doc.expires_on)} · <a href="/team/id/${p.id}">Update</a>` : html`<a href="/team/id/${p.id}">Add ${p.first_name}'s national ID</a>`}</p>
    ${!can ? html`<p class="small mute">At ${p.first_name}'s club, players answer for themselves from age ${p.parent_age ?? 18}; until then a parent answers.</p>` : ''}
    ${v.block ? html`<div class="card"><span class="tag red">Not available for selection</span> ${v.block.text}${v.block.until ? `, until ${fmtDate(v.block.until)}` : ''}.</div>` : ''}
    ${v.picked.map(({ s, f, day }) => html`<div class="card hl" id="f${f.id}">
      <div class="spread"><h3>Selected: ${f.home} v ${f.away}</h3><span class="tag">#${s.shirt} ${s.starter ? 'starting' : 'replacement'}</span></div>
      <div class="small">${fmtDateTime(f.kickoff)}${f.venue ? html` · ${mapLink(f.venue) ? html`<a href="${mapLink(f.venue)}" target="_blank" rel="noopener">${f.venue}</a>` : f.venue}` : ''}</div>
      ${day?.matchday_sent_at ? html`<div class="msg" style="margin-top:10px">${raw(esc(matchdayText(f, day)).replace(/\n/g, '<br>'))}</div>` : ''}
      ${can ? html`<form method="post" action="/team/confirm" class="row" style="margin-top:10px"><input type="hidden" name="f" value="${f.id}"><input type="hidden" name="p" value="${p.id}">
        <button name="a" value="accepted" class="yes ${s.answer === 'accepted' ? 'on' : ''}">${s.answer === 'accepted' ? '✓ Accepted' : 'Accept'}</button>
        <button name="a" value="declined" class="no ${s.answer === 'declined' ? 'on' : ''}">${s.answer === 'declined' ? '✗ Declined' : "Can't play"}</button></form>
        <div class="tiny mute">${s.answer ? 'You can change this until kick-off.' : 'Please answer: the coach is waiting.'}</div>` : html`<div class="small mute">${s.answer ? `Answer: ${s.answer}` : 'Waiting for a parent to answer.'}</div>`}
    </div>`)}
    ${v.anns.length ? v.anns.map(({ a, mine }) => html`<div class="card" id="a${a.id}">
      <div class="spread"><h3>${a.title}</h3><span class="tag ${a.kind === 'match' ? '' : 'grey'}">${KIND_NAMES[a.kind] ?? a.kind}</span></div>
      <div class="small">${a.starts_at ? fmtDateTime(a.starts_at) : ''}${a.place ? html` · ${mapLink(a.place) ? html`<a href="${mapLink(a.place)}" target="_blank" rel="noopener">${a.place}</a>` : a.place}` : ''}</div>
      ${a.details ? html`<p class="small">${raw(esc(a.details).replace(/\n/g, '<br>'))}</p>` : ''}
      ${a.ask ? (can ? html`<form method="post" action="/team/answer" class="row" style="margin-top:8px"><input type="hidden" name="a" value="${a.id}"><input type="hidden" name="p" value="${p.id}">
          <span class="small" style="flex-basis:100%">${a.kind === 'match' ? `Is ${p.first_name} available?` : `Will ${p.first_name} attend?`}</span>
          <button name="ans" value="yes" class="yes ${mine?.answer === 'yes' ? 'on' : ''}">${mine?.answer === 'yes' ? '✓ Yes' : 'Yes'}</button>
          <button name="ans" value="no" class="no ${mine?.answer === 'no' ? 'on' : ''}">${mine?.answer === 'no' ? '✗ No' : 'No'}</button></form>
          ${mine ? html`<div class="tiny mute">You can change this until it starts.</div>` : ''}`
        : html`<div class="small mute">${mine ? `Answer: ${mine.answer === 'yes' ? 'Yes' : 'No'}` : 'Waiting for a parent to answer.'}</div>`) : ''}
    </div>`) : html`<p class="small mute">Nothing coming up for ${p.first_name} yet.</p>`}`;
}

// ---------- Staff: their teams ----------
/** Header links for coaches, medics and managers: their own home page and sign out. */
const staffNav = (w: Who) => ({ home: homeFor(w), signout: '/admin/logout' });
export function staffHome(w: Who, alsoMember = false) {
  const teams = staffTeams(w);
  return teamLayout('Your teams', html`<h1>Your teams</h1>
    ${ratingTodo(w)}
    ${teams.length ? teams.map(t => html`<a class="card" style="display:block;text-decoration:none;color:inherit" href="/team/t/${t.id}">
      <div class="spread"><h3>${t.short} ${t.name}</h3><span class="tag ${t.role === 'manager' ? '' : 'grey'}">${t.role === 'manager' ? 'Manager' : t.role === 'coach' ? 'Coach' : 'Medic'}</span></div>
      <div class="small mute">${t.club}</div></a>`) : html`<div class="card">You don't run a team yet. A club administrator or team manager can add you as a coach or medic in Admin → People.</div>`}
    ${alsoMember ? html`<p class="small"><a href="/team">Your own or your children's teams →</a></p>` : ''}
    <p class="small">${usesAdmin(w) ? html`<a href="/admin">Admin</a> · ` : ''}<a href="/stats/">Stats app</a></p>`, { push: true, ...staffNav(w), home: usesAdmin(w) ? '/admin' : undefined });
}

// ---------- Staff: one team ----------
export function teamPage(w: Who, teamId: number, tab: string, msg = '', err = '', season?: number) {
  const t = clubTeam(teamId)!; const role = teamRole(w, teamId);
  const tabs = [['plan', 'Schedule'], ['players', 'Players'], ['stats', 'Player stats'], ['new', 'New announcement']].filter(([k]) => k !== 'new' || canRun(role));
  const cur = tabs.some(([k]) => k === tab) ? tab : 'plan';
  const body = html`<div class="small mute">${t.club}${t.age_group ? ` · ${t.age_group}` : ''} · you are ${role === 'manager' ? 'team manager' : role}</div>
    <nav class="tabs">${tabs.map(([k, l]) => html`<a class="${k === cur ? 'on' : ''}" href="/team/t/${teamId}?tab=${k}">${l}</a>`)}</nav>
    ${flash(msg, err)}
    ${ratingTodo(w, teamId)}
    ${cur === 'plan' ? planTab(w, teamId) : cur === 'players' ? playersTab(w, teamId) : cur === 'stats' ? playerStatsTab(teamId, season) : newTab(teamId)}`;
  return teamLayout(`${t.short} ${t.name}`, body, { back: '/team?staff=1', push: true, ...staffNav(w), club: t.club_id });
}

// ---------- Player stats (all the team's staff) ----------
const pct = (a: number, b: number) => b ? `${Math.round(100 * a / b)}%` : '';
const seasonPicker = (url: string, years: number[], cur: number) => years.length > 1 ? html`<form method="get" action="${url}" class="row" style="margin:6px 0">
  <input type="hidden" name="tab" value="stats"><select name="season" onchange="this.form.submit()" style="width:auto">${years.map(y => html`<option value="${y}" ${y === cur ? 'selected' : ''}>Season ${seasonName(y)}</option>`)}</select><noscript><button>Show</button></noscript></form>` : html`<p class="small mute">Season ${seasonName(cur)}</p>`;

function playerStatsTab(teamId: number, season?: number) {
  const players = roster(teamId); const cache = new Map();
  const per = players.map(p => ({ p, ms: playerMatches(p.id, cache) }));
  const years = seasonsFor(per.flatMap(x => x.ms)); const y = season && years.includes(season) ? season : years[0];
  const rows = per.map(x => ({ p: x.p, t: totals(x.ms.filter(inSeason(y))) })).sort((a, b) => b.t.ms - a.t.ms || b.t.apps - a.t.apps);
  return html`<h2>Player stats</h2>${seasonPicker(`/team/t/${teamId}`, years, y)}
    ${players.length ? html`<table class="t"><thead><tr><th>Player</th><th title="Appearances (starts + off the bench)">Apps</th><th>Minutes</th><th class="hide-s" title="Share of the minutes of the matches they were picked for">% time</th><th class="hide-s">Tries</th><th class="hide-s">Pts</th><th title="Yellow / red cards">Cards</th><th title="HIA, blood and injury replacements">Medical</th></tr></thead><tbody>
      ${rows.map(({ p, t }) => html`<tr><td><a href="/team/t/${teamId}/p/${p.id}?season=${y}">${playerName(p)}</a>${t.unused ? html`<div class="tiny mute">${t.unused} on the bench, not used</div>` : ''}</td>
        <td>${t.apps ? html`${t.apps} <span class="tiny mute">(${t.starts}+${t.bench})</span>` : '0'}</td><td>${t.timed ? mins(t.ms) : t.apps ? '–' : '0'}${t.timed && t.timed < t.apps ? html`<div class="tiny mute">${t.timed} timed</div>` : ''}</td>
        <td class="hide-s">${pct(t.ms, t.possibleMs)}</td><td class="hide-s">${t.tries || ''}</td><td class="hide-s">${t.points || ''}</td>
        <td>${t.yellow ? html`<span class="tag amb">${t.yellow} Y</span> ` : ''}${t.red ? html`<span class="tag red">${t.red} R</span>` : ''}</td>
        <td>${t.hia ? html`<span class="tag red">${t.hia} HIA</span> ` : ''}${t.blood ? html`<span class="tag grey">${t.blood} blood</span> ` : ''}${t.injury ? html`<span class="tag amb">${t.injury} inj</span>` : ''}</td></tr>`)}
    </tbody></table>
    <p class="tiny mute">From the referees' match records and the team sheets, for every club team the player was picked for. Minutes are match time on the pitch (time in the sin bin and off for an HIA or blood check not counted). Results entered after the match have no times ("–"). Open a player for each match, cards and medical history.</p>`
    : html`<p class="small mute">No players in this team yet.</p>`}`;
}

/** One player: season totals, match by match, discipline and medical record. For the team's staff only. */
export function playerPage(w: Who, teamId: number, p: PlayerRow, season?: number) {
  const t0 = clubTeam(teamId)!;
  const r = playerRecord(p, season, `/team/t/${teamId}/p/${p.id}`, { medical: true, club: t0.club });
  return teamLayout(playerName(p), html`${r.body}<p class="tiny mute">Medical and discipline records are for the team's managers, coaches and medics only.</p>`, { back: `/team/t/${teamId}?tab=stats&season=${r.season}`, ...staffNav(w), club: t0.club_id });
}

/**
 * A player's record: playing time and discipline for the chosen season (every past season stays available),
 * a season-by-season summary, and (club and team staff only) the medical record.
 * Used on the Team page (coaches, team managers) and in Admin (club administrators, league administrators).
 */
export function playerRecord(p: PlayerRow, season: number | undefined, url: string, o: { medical: boolean; club: string }) {
  const all_ = playerMatches(p.id);
  const years = seasonsFor(all_); const y = season && years.includes(season) ? season : years[0];
  const ms = all_.filter(inSeason(y)); const t = totals(ms);
  const disc = disciplineOf(all_); const med = o.medical ? medicalOf(p.id, all_) : { events: [], downs: [] };
  const b = o.medical ? blocks([p.id]).get(p.id) : undefined;
  const opp = (m: PlayerMatch) => html`${m.side === 'home' ? 'v' : '@'} ${m.opp}<div class="tiny mute">${fmtDate(m.f.kickoff)} · ${m.f.competition}</div>`;
  const tile = (n: unknown, l: string) => html`<div class="card" style="margin:0;text-align:center"><div style="font-size:24px;font-weight:700">${String(n)}</div><div class="tiny mute">${l}</div></div>`;
  const discIn = disc.filter(d => inSeason(y)(d.m)), discOther = disc.filter(d => !inSeason(y)(d.m));
  const discCard = (d: typeof disc[number]) => html`<div class="card"><div class="spread"><h3><span class="tag ${d.c.colour === 'yellow' ? 'amb' : 'red'}">${CARD_NAME[d.c.colour] ?? d.c.colour}</span> ${d.c.reason ?? ''}</h3><span class="small mute">${fmtDate(d.m.f.kickoff)}</span></div>
      <div class="small">${d.m.side === 'home' ? 'v' : '@'} ${d.m.opp}${d.c.minute ? `, ${d.c.minute}'` : ''} · referee's report ${d.report === 'submitted' ? 'submitted' : d.report ? 'in progress' : 'not started'}</div>
      ${d.hearing ? html`<div class="small">${d.hearing.status === 'held' ? html`Hearing ${fmtDate(d.hearing.starts_at)}: <b>${d.hearing.findingText ?? 'held'}</b>${d.hearing.weeks ? `, ${d.hearing.weeks} week${d.hearing.weeks === 1 ? '' : 's'}` : ''}${d.hearing.sanction ? `. ${d.hearing.sanction}` : ''}`
        : d.hearing.status === 'cancelled' ? 'Hearing cancelled' : html`Hearing on ${fmtDateTime(d.hearing.starts_at)}`}</div>` : d.c.colour !== 'yellow' ? html`<div class="small mute">No hearing arranged yet.</div>` : ''}</div>`;
  const bySeason = years.map(yr => ({ yr, t: totals(all_.filter(inSeason(yr))) })).filter(x => x.yr === y || x.t.apps || x.t.unused);
  const body = html`<h1>${playerName(p)}</h1><div class="small mute">${o.club}${p.date_of_birth ? ` · ${ageOf(p.date_of_birth)} yrs` : ''}</div>
    ${b ? html`<div class="msg err">${b.text}${b.until ? `, until ${fmtDate(b.until)}` : ''}</div>` : ''}
    ${seasonPicker(url, years, y)}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:8px;margin:8px 0">
      ${tile(`${t.apps}`, `apps (${t.starts} start${t.starts === 1 ? '' : 's'})`)}${tile(t.timed ? mins(t.ms) : '–', 'minutes')}${tile(t.timed ? Math.round(mins(t.ms) / t.timed) : '–', 'avg a match')}${tile(pct(t.ms, t.possibleMs) || '–', 'of match time')}${tile(t.yellow + t.red ? `${t.yellow}Y ${t.red}R` : '0', 'cards')}${tile(t.points, 'points')}</div>
    <h2>Matches <span class="small mute">· season ${seasonName(y)}</span></h2>
    ${ms.length ? html`<table class="t"><thead><tr><th>Match</th><th>No.</th><th>Min</th><th class="hide-s">Pts</th><th>Notes</th></tr></thead><tbody>
      ${ms.map(m => html`<tr><td>${opp(m)}</td><td>${m.shirt}<div class="tiny mute">${!m.played ? 'not used' : m.started ? 'start' : 'bench'}</div></td>
        <td>${!m.played ? '' : m.ms == null ? '–' : mins(m.ms)}${m.played && m.ms != null && m.matchMs ? html`<div class="tiny mute">of ${mins(m.matchMs)}</div>` : ''}</td>
        <td class="hide-s">${m.points ? html`${m.points}${m.tries ? html`<div class="tiny mute">${m.tries} tr${m.tries === 1 ? 'y' : 'ies'}</div>` : ''}` : ''}</td>
        <td class="small">${[...m.cards.map(c => html`<span class="tag ${c.colour === 'yellow' ? 'amb' : 'red'}">${CARD_NAME[c.colour] ?? c.colour}${c.minute ? ` ${c.minute}'` : ''}</span> `),
          ...(o.medical ? m.subs : m.subs.filter(s => s.kind === 'tactical')).map(s => html`<span class="tag ${s.kind === 'hia' ? 'red' : 'grey'}">${s.kind === 'tactical' ? 'Replaced' : subName(s.kind)}${s.minute ? ` ${s.minute}'` : ''}${s.cameBack ? ', back on' : ''}</span> `)]}</td></tr>`)}
    </tbody></table>` : html`<p class="small mute">No recorded matches this season.</p>`}
    <h2>Discipline <span class="small mute">· season ${seasonName(y)}</span></h2>
    ${discIn.length ? discIn.map(discCard) : html`<p class="small mute">No cards this season.</p>`}
    ${discOther.length ? html`<details><summary class="small">Other seasons: ${discOther.length} card${discOther.length === 1 ? '' : 's'}</summary>${discOther.map(discCard)}</details>` : ''}
    <h2>Season by season</h2>
    <table class="t"><thead><tr><th>Season</th><th>Apps</th><th>Minutes</th><th class="hide-s">% time</th><th class="hide-s">Pts</th><th>Cards</th></tr></thead><tbody>
      ${bySeason.map(({ yr, t: s }) => html`<tr><td><a href="${url}?season=${yr}">${seasonName(yr)}</a></td><td>${s.apps} <span class="tiny mute">(${s.starts}+${s.bench})</span></td><td>${s.timed ? mins(s.ms) : s.apps ? '–' : '0'}</td>
        <td class="hide-s">${pct(s.ms, s.possibleMs)}</td><td class="hide-s">${s.points || ''}</td><td>${s.yellow ? html`<span class="tag amb">${s.yellow} Y</span> ` : ''}${s.red ? html`<span class="tag red">${s.red} R</span>` : ''}</td></tr>`)}
    </tbody></table>
    <p class="tiny mute">From the referees' match records and the team sheets. Minutes are match time on the pitch (sin bin and HIA or blood checks not counted). Results entered after the match have no times ("–"). Every season is kept.</p>
    ${o.medical ? html`<h2>Medical <span class="small mute">· all seasons</span></h2>
    ${med.events.length || med.downs.length ? html`
      ${med.events.map(x => html`<div class="card"><div class="spread"><h3><span class="tag ${x.s.kind === 'hia' ? 'red' : x.s.kind === 'injury' ? 'amb' : 'grey'}">${subName(x.s.kind)}</span> replacement${x.s.minute ? ` at ${x.s.minute}'` : ''}</h3><span class="small mute">${fmtDate(x.m.f.kickoff)}</span></div>
        <div class="small">${x.m.side === 'home' ? 'v' : '@'} ${x.m.opp} · ${x.s.cameBack ? 'came back on' : 'did not come back on'}${x.s.kind === 'hia' && !x.s.cameBack ? html` · ${x.check ? html`<b>${x.check.outcome === 'failed' ? 'Failed HIA' : 'Passed'}</b>${x.check.by_name ? ` (${x.check.by_name})` : ''}` : 'not checked yet'}` : ''}</div></div>`)}
      ${med.downs.map(d => html`<div class="card"><div class="spread"><h3><span class="tag red">Stood down</span> ${d.reason === 'hia' ? 'Concussion / HIA' : 'Injury or other'}</h3><span class="small mute">${fmtDate(d.starts_on)} – ${fmtDate(d.until)}</span></div>
        <div class="small">${d.note ?? ''}${d.cleared_at ? html`${d.note ? ' · ' : ''}Cleared ${fmtDate(d.cleared_at)}${d.cleared_by ? ` by ${d.cleared_by}` : ''}` : d.until > new Date().toISOString() ? html`${d.note ? ' · ' : ''}<b>Still stood down</b>` : ''}</div></div>`)}`
      : html`<p class="small mute">No HIA, blood or injury replacements and no stand-downs.</p>`}` : ''}`;
  return { body, season: y };
}

function planTab(w: Who, teamId: number) {
  const role = teamRole(w, teamId);
  const players = roster(teamId);
  const anns = teamAnnouncements(teamId).filter(a => a.kind !== 'match' || !a.fixture_id);
  const fixtures = teamFixtures(teamId, true).filter(f => f.kickoff >= new Date(Date.now() - 6 * 3600_000).toISOString()).slice(0, 8);
  const entries = entriesOf(teamId);
  return html`<h2>Matches</h2>
    ${fixtures.length ? fixtures.map(f => {
      const entry = entries.includes(f.home_team_id) ? f.home_team_id : f.away_team_id;
      const ann = availabilityAnn(f.id, entry); const ans = ann ? [...answersOf(ann.id).values()] : [];
      const picked = one('SELECT COUNT(*) AS n FROM team_sheets WHERE fixture_id = ? AND team_id = ?', f.id, entry)?.n ?? 0;
      const sel = selectionOf(f.id, entry);
      return html`<a class="card" style="display:block;text-decoration:none;color:inherit" href="/team/m/${f.id}/${entry}">
        <div class="spread"><h3>v ${entry === f.home_team_id ? f.away : f.home}</h3><span class="small">${fmtDateTime(f.kickoff)}</span></div>
        <div class="small mute">${f.competition}${f.venue ? ` · ${f.venue}` : ''}</div>
        <div class="counts">${ann ? html`<span class="tag">${ans.filter(a => a.answer === 'yes').length} available</span><span class="tag red">${ans.filter(a => a.answer === 'no').length} not</span><span class="tag grey">${Math.max(0, players.length - ans.length)} no answer</span>` : html`<span class="tag amb">Availability not asked yet</span>`}
          ${picked ? html`<span class="tag">${picked} picked</span>` : ''}${sel?.published_at ? html`<span class="tag">Team sent</span>` : ''}${sel?.matchday_sent_at ? html`<span class="tag">Match-day sent</span>` : ''}</div></a>`;
    }) : html`<p class="small mute">No matches scheduled for this team yet${entries.length ? '' : ' (the team is not entered in a competition, or the entry is not linked to this club team)'}.</p>`}
    ${(() => { const done = teamFixtures(teamId).filter(f => f.status !== 'scheduled' && !fixtures.some(x => x.id === f.id)).slice(-5).reverse();
      return done.length ? html`<h2>Recent results</h2>${done.map(f => { const entry = entries.includes(f.home_team_id) ? f.home_team_id : f.away_team_id;
        return html`<a class="card spread" style="text-decoration:none;color:inherit" href="/team/m/${f.id}/${entry}?tab=stats"><span><b>v ${entry === f.home_team_id ? f.away : f.home}</b><br><span class="small mute">${fmtDateTime(f.kickoff)}</span></span><span class="small">Stats ›</span></a>`; })}` : ''; })()}
    <h2>Trainings and notices</h2>
    ${canRun(role) ? html`<p><a class="btn p" href="/team/t/${teamId}?tab=new">New announcement</a></p>` : ''}
    ${anns.length ? anns.map(a => annCard(a, players, teamId, canRun(role))) : html`<p class="small mute">Nothing coming up.</p>`}`;
}

function annCard(a: any, players: PlayerRow[], teamId: number, can: boolean) {
  const ans = answersOf(a.id);
  const yes = players.filter(p => ans.get(p.id)?.answer === 'yes'), no = players.filter(p => ans.get(p.id)?.answer === 'no'), none = players.filter(p => !ans.has(p.id));
  return html`<div class="card" id="a${a.id}">
    <div class="spread"><h3>${a.title}</h3><span class="tag grey">${KIND_NAMES[a.kind]}</span></div>
    <div class="small">${a.starts_at ? fmtDateTime(a.starts_at) : ''}${a.place ? ` · ${a.place}` : ''}</div>
    ${a.details ? html`<p class="small">${a.details}</p>` : ''}
    ${a.ask ? html`<div class="counts"><span class="tag">${yes.length} yes</span><span class="tag red">${no.length} no</span><span class="tag grey">${none.length} no answer</span></div>
      <details><summary>Who</summary><p class="small"><b>Yes:</b> ${yes.map(playerName).join(', ') || '—'}<br><b>No:</b> ${no.map(p => playerName(p) + (ans.get(p.id)?.note ? ` (${ans.get(p.id).note})` : '')).join(', ') || '—'}<br><b>No answer:</b> ${none.map(playerName).join(', ') || '—'}</p></details>` : ''}
    ${can ? html`<div class="row">${a.ask && none.length ? html`<form class="inline" method="post" action="/team/t/${teamId}/remind/${a.id}"><button>Remind the ${none.length} who haven't answered</button></form>` : ''}
      <form class="inline" method="post" action="/team/t/${teamId}/cancel/${a.id}"><button class="link">Cancel it</button></form></div>` : ''}</div>`;
}

function newTab(teamId: number) {
  const today = dayIn(new Date().toISOString());
  return html`<form method="post" action="/team/t/${teamId}/announce" class="card">
    <label for="k">What</label><select id="k" name="kind"><option value="training">Training</option><option value="match">Match (not in a competition, e.g. a friendly)</option><option value="notice">Notice</option></select>
    <label for="ti">Title</label><input id="ti" name="title" placeholder="Training" maxlength="120">
    <div class="grid2"><div><label for="d">Date</label><input id="d" type="date" name="day" value="${today}"></div><div><label for="tm">Time</label><input id="tm" type="time" name="time" value="17:00"></div></div>
    <label for="pl">Where</label><input id="pl" name="place" placeholder="e.g. Pitch 2, Dubai Sports City" maxlength="160">
    <label for="de">Details (optional)</label><textarea id="de" name="details" maxlength="2000" placeholder="Bring boots and a water bottle"></textarea>
    <label class="chk"><input type="checkbox" name="ask" value="1" checked> Ask "Will you attend?" (Yes / No)</label>
    <p class="small mute">Goes to every player in the team and their parents: a notification on phones that turned them on, email to the rest. Matches in a competition are under Schedule → the match → Ask availability.</p>
    <p><button class="p">Send</button></p></form>`;
}

function playersTab(w: Who, teamId: number) {
  const t = clubTeam(teamId)!; const role = teamRole(w, teamId);
  const players = roster(teamId); const b = blocks(players.map(p => p.id));
  const hia = canMedic(role) ? hiaToCheck(teamId) : [];
  const downs = activeStandDowns(teamId);
  const ids = role === 'manager' ? idsFor(players.map(p => p.id)) : new Map<number, IdRow>(), needIds = role === 'manager' && clubNeedsIds(t.club_id);
  const idCell = (pid: number) => { if (role !== 'manager') return ''; const d = ids.get(pid);
    return html` · <a href="/team/id/${pid}?t=${teamId}">${d ? html`${d.doc_type === 'passport' ? 'Passport' : 'ID'} ${expiryText(d.expires_on)}` : needIds ? 'ID missing' : 'Add ID'}</a>`; };
  const club = all<PlayerRow>(`SELECT * FROM players WHERE club_id = ? AND active = 1 ${t.age_group_id != null ? 'AND (age_group_id = ? OR club_team_id = ?)' : 'AND (1 = 1 OR ? OR ?)'} ORDER BY last_name, first_name`, t.club_id, t.age_group_id ?? 0, teamId);
  return html`
    ${hia.length ? html`<h2>HIA to check</h2>${hia.map(h => html`<div class="card"><div class="spread"><h3>${h.name}</h3><span class="tag amb">Did not come back on</span></div>
      <div class="small">HIA replacement in ${h.fixture.home} v ${h.fixture.away}, ${fmtDateTime(h.fixture.kickoff)}</div>
      <form method="post" action="/team/t/${teamId}/hia/${h.eventId}" class="row" style="margin-top:8px">
        <button name="outcome" value="failed" class="no">Failed HIA: stand down ${t.hia_days} days</button><button name="outcome" value="passed" class="yes">Passed</button></form></div>`)}` : ''}
    <h2>Players <span class="small mute">${players.length}</span></h2>
    ${players.length ? html`<table class="t"><thead><tr><th>Player</th><th class="hide-s">Age</th><th>Status</th></tr></thead><tbody>
      ${players.map(p => { const x = b.get(p.id); const a = ageOf(p.date_of_birth);
        return html`<tr><td>${playerName(p)}<div class="tiny mute">${[p.email, p.parent_email, p.parent2_email].filter(Boolean).length ? 'Contact on file' : 'No email yet'}${a != null && a < t.parent_age ? ' · parent answers' : ''}${idCell(p.id)}</div></td>
          <td class="hide-s">${a ?? ''}</td><td>${x ? html`<span class="tag red">${x.kind === 'standdown' ? 'Stood down' : x.kind === 'hearing' ? 'Hearing' : 'Suspended'}</span><div class="tiny mute">${x.text}${x.until ? `, until ${fmtDate(x.until)}` : ''}</div>` : html`<span class="tag">OK</span>`}</td></tr>`; })}
    </tbody></table>` : html`<p class="small mute">No players in this team yet.</p>`}
    ${role === 'manager' && (needIds || ids.size) ? html`<h2>National IDs: missing or expiring in the next month</h2>${idAlertTable(idAlerts(players), pid => `/team/id/${pid}?t=${teamId}`)}
      <p class="tiny mute">${needIds ? `The league asks for every player's national ID (${countryName(t.country)}) or passport. ` : ''}Players and parents add it from their Team page, or you can from each player's ID link. Reminders go to them a month, a week and a day before it expires, and on the day.</p>` : ''}
    ${downs.length && canMedic(role) ? html`<h2>Stand-downs</h2>${downs.map(s => html`<div class="card spread"><span>${s.first_name} ${s.last_name}: ${s.reason === 'hia' ? 'failed HIA' : s.note ?? 'stood down'}, until ${fmtDate(s.until)}</span>
      <form class="inline" method="post" action="/team/t/${teamId}/standdown/${s.id}/clear"><button class="link">Clear (medic)</button></form></div>`)}` : ''}
    ${canMedic(role) && players.length ? html`<details class="card"><summary>Stand a player down</summary><form method="post" action="/team/t/${teamId}/standdown">
      <label>Player</label><select name="player">${players.map(p => html`<option value="${p.id}">${playerName(p)}</option>`)}</select>
      <div class="grid2"><div><label>Reason</label><select name="reason"><option value="hia">Concussion / HIA</option><option value="other">Injury or other</option></select></div>
        <div><label>Days</label><input name="days" type="number" min="1" max="365" value="${t.hia_days}"></div></div>
      <label>Note (optional)</label><input name="note" maxlength="120"><p><button class="p">Stand down</button></p></form></details>` : ''}
    ${role === 'manager' ? html`<h2>Team list and contacts</h2>
      <form method="post" action="/team/t/${teamId}/roster" class="card">
        <p class="small mute">Tick the players in this team and add the emails they (or their parents) sign in with. Players answer for themselves from age ${t.parent_age}; younger players' parents answer for them.</p>
        <table class="t"><thead><tr><th>In</th><th>Player</th><th>Emails</th></tr></thead><tbody>
        ${club.map(p => html`<tr><td><input type="checkbox" name="in${p.id}" value="1" ${p.club_team_id === teamId || (players.some(x => x.id === p.id)) ? 'checked' : ''} style="width:22px;min-height:22px"></td>
          <td>${playerName(p)}${p.date_of_birth ? html`<div class="tiny mute">${ageOf(p.date_of_birth)} yrs</div>` : ''}</td>
          <td><input name="e${p.id}" type="email" placeholder="Player's email" value="${p.email ?? ''}" style="margin-bottom:4px">
            <input name="pe${p.id}" type="email" placeholder="Parent's email" value="${p.parent_email ?? ''}" style="margin-bottom:4px">
            <input name="pf${p.id}" type="email" placeholder="Second parent (optional)" value="${p.parent2_email ?? ''}"></td></tr>`)}
        </tbody></table><p><button class="p">Save the team list</button></p></form>
      ${w.authority || w.clubs.includes(t.club_id) ? html`<form method="post" action="/team/t/${teamId}/club" class="card"><h3>${t.club}: settings for every team</h3>
        <div class="grid2"><div><label>Players answer for themselves from age</label><input name="parent_age" type="number" min="0" max="25" value="${t.parent_age}"></div>
        <div><label>Stand-down after a failed HIA (days)</label><input name="hia_days" type="number" min="1" max="90" value="${t.hia_days}"></div></div>
        <label>Country (players' national IDs)</label><select name="country">${countryOptions(t.country)}</select>
        <p class="tiny mute">Younger players' parents answer for them; e.g. 12 lets players aged 12 and over answer, 0 lets every player answer. World Rugby's minimum stand-down after a confirmed concussion is 12 days; many clubs use more for youth players.</p><p><button>Save</button></p></form>
      <div class="card"><h3>${t.club}: colours</h3>${coloursForm(t.club_id, `/team/t/${teamId}/colours`)}</div>` : ''}
      <h2>Coaches and medics</h2>
      ${teamStaffRoles(teamId).map(r => html`<div class="card spread"><span><b>${r.name}</b> <span class="tag grey">${r.role === 'coach' ? 'Coach' : 'Medic'}</span><br><span class="tiny mute">${r.email}${r.last_login_at ? '' : ' · not signed in yet'}</span></span>
        <form class="inline" method="post" action="/team/t/${teamId}/staff/${r.id}/remove"><button class="link">Remove</button></form></div>`)}
      <form method="post" action="/team/t/${teamId}/staff" class="card"><h3>Add a coach or medic</h3>
        <div class="grid2"><div><label>Name</label><input name="name" required maxlength="80"></div><div><label>Email</label><input name="email" type="email" required></div></div>
        <label>Role</label><select name="role"><option value="coach">Coach: availability, picks the team, match day, stats</option><option value="medic">Medic / first aid: player status, HIA, stand-downs</option></select>
        <p class="tiny mute">New people get an email to choose a password; they sign in at /login and land on this team.</p><p><button class="p">Add</button></p></form>` : ''}`;
}

// ---------- Staff: one match ----------
export function matchPage(w: Who, c: MatchCtx, msg = '', err = '', tab = '') {
  const { f } = c; const role = c.role;
  const tabs: [string, string][] = [['team', 'Team'], ['day', 'Match day'], ['stats', 'Stats'], ...(canChat(c) ? [['chat', 'Messages'] as [string, string]] : [])];
  const cur = tabs.some(([k]) => k === tab) ? tab : 'team';
  const base = `/team/m/${f.id}/${c.entryId}`;
  const body = html`<div class="small">${fmtDateTime(f.kickoff)}${f.venue ? html` · ${mapLink(f.venue) ? html`<a href="${mapLink(f.venue)}" target="_blank" rel="noopener">${f.venue}</a>` : f.venue}` : ''}</div>
    <div class="small mute">${f.competition} · ${f.home} v ${f.away}</div>
    <nav class="tabs">${tabs.map(([k, l]) => html`<a class="${k === cur ? 'on' : ''}" href="${base}?tab=${k}">${l}</a>`)}</nav>
    ${flash(msg, err)}
    ${cur === 'team' ? teamTab(c, base) : cur === 'day' ? dayTab(c, base) : cur === 'stats' ? statsTab(c, base) : chatTab(w, c, base)}`;
  return teamLayout(`v ${c.opp}`, body, { back: `/team/t/${c.teamId}`, push: true, ...staffNav(w), club: clubTeam(c.teamId)?.club_id });
  void role;
}

function teamTab(c: MatchCtx, base: string) {
  const can = canRun(c.role);
  const ann = availabilityAnn(c.f.id, c.entryId);
  const list = matchPlayers(c);
  const r = rulesOf(c.f); const max = r.squad.starters + r.squad.bench;
  const avail = list.filter(x => x.answer === 'yes' && !x.block).sort((a, b) => (a.shirt ?? 99) - (b.shirt ?? 99) || playerName(a.p).localeCompare(playerName(b.p)));
  const blocked = list.filter(x => x.block), no = list.filter(x => x.answer === 'no' && !x.block), none = list.filter(x => !x.answer && !x.block);
  const sel = selectionOf(c.f.id, c.entryId);
  const picked = list.filter(x => x.shirt != null).sort((a, b) => a.shirt! - b.shirt!);
  const locked = c.f.status !== 'scheduled';
  return html`
    <h2>Availability</h2>
    ${ann ? html`<div class="counts"><span class="tag">${avail.length} available</span><span class="tag red">${no.length} not</span><span class="tag grey">${none.length} no answer</span>${blocked.length ? html`<span class="tag amb">${blocked.length} suspended / stood down</span>` : ''}</div>`
      : html`<p class="small">Players haven't been asked yet.</p>`}
    ${can && !locked ? html`<form method="post" action="${base}/ask" class="inline"><button class="${ann ? '' : 'p'}">${ann ? `Remind the ${none.length} who haven't answered` : 'Ask the players: available?'}</button></form>` : ''}
    ${none.length && ann ? html`<details><summary>No answer yet (${none.length})</summary><p class="small">${none.map(x => playerName(x.p)).join(', ')}</p></details>` : ''}
    ${blocked.length ? html`<details><summary>Can't be picked (${blocked.length})</summary><p class="small">${blocked.map(x => html`${playerName(x.p)}: ${x.block!.text}${x.block!.until ? `, until ${fmtDate(x.block!.until)}` : ''}<br>`)}</p></details>` : ''}
    <h2>Pick the team</h2>
    ${locked ? html`<p class="small mute">The match has started: the team is fixed.</p>` : !can ? html`<p class="small mute">The coach or team manager picks the team.</p>` : html`
      <p class="small mute">Only players who said they're available, and aren't suspended or stood down. Shirt numbers 1–${r.squad.starters} start, ${r.squad.starters + 1}–${max} are replacements.</p>
      <form method="post" action="${base}/last" class="inline"><button>Start from the last team</button></form>
      ${avail.length ? html`<form method="post" action="${base}/select"><table class="t"><thead><tr><th>#</th><th>Player</th><th></th></tr></thead><tbody>
        ${avail.map(x => html`<tr><td><input class="shirt" name="p${x.p.id}" inputmode="numeric" value="${x.shirt ?? ''}" maxlength="2"></td><td>${playerName(x.p)}${x.note ? html`<div class="tiny mute">${x.note}</div>` : ''}</td>
          <td>${x.confirm?.answer === 'accepted' ? html`<span class="tag">Accepted</span>` : x.confirm?.answer === 'declined' ? html`<span class="tag red">Declined</span>` : x.confirm?.told_at ? html`<span class="tag grey">Told</span>` : ''}</td></tr>`)}
      </tbody></table><p><button class="p">Save the team</button></p></form>` : html`<p class="small">No one is available yet.</p>`}`}
    ${picked.length ? html`<h2>The team <span class="small mute">${picked.length}</span></h2>
      <table class="t"><tbody>${picked.map(x => html`<tr><td style="width:44px"><b>${x.shirt}</b></td><td>${playerName(x.p)}</td>
        <td>${x.block ? html`<span class="tag red">${x.block.kind === 'standdown' ? 'Stood down' : x.block.kind === 'hearing' ? 'Red card' : 'Suspended'}</span>`
          : x.answer === 'no' ? html`<span class="tag red">Said not available</span>` : !x.answer ? html`<span class="tag amb">No answer</span>` : ''}
          ${x.confirm?.answer === 'accepted' ? html`<span class="tag">Accepted</span>` : x.confirm?.answer === 'declined' ? html`<span class="tag red">Declined</span>` : x.confirm?.told_at ? html`<span class="tag grey">Waiting</span>` : html`<span class="tag amb">Not told yet</span>`}</td></tr>`)}</tbody></table>
      ${can && !locked ? html`<form method="post" action="${base}/publish"><p><button class="p">${sel?.published_at ? 'Tell any newly picked players' : 'Send the team: players accept or decline'}</button></p>
        <p class="tiny mute">${sel?.published_at ? `Team sent ${fmtDateTime(sel.published_at)}. ` : ''}Each picked player (or their parent) gets a notification to accept or decline, and can change the answer until kick-off.</p></form>` : ''}` : ''}`;
}

function dayTab(c: MatchCtx, base: string) {
  const s = selectionOf(c.f.id, c.entryId);
  const can = canRun(c.role);
  const kickoff = timeIn(c.f.kickoff);
  const suggest = (() => { const [h, m] = kickoff.split(':').map(Number); const t = h * 60 + m - 60; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; })();
  return html`${s?.matchday_sent_at ? html`<div class="card"><h3>Sent ${fmtDateTime(s.matchday_sent_at)}</h3><p class="small">${raw(esc(matchdayText(c.f, s)).replace(/\n/g, '<br>'))}</p></div>` : ''}
    ${c.f.status === 'submitted' ? html`<p class="small mute">This match is over. Match-day details start again with the next match.</p>`
      : can ? html`<form method="post" action="${base}/matchday" class="card">
      <p class="small">Goes only to the picked players (and their parents) who haven't declined, the coaches, the medics and the team managers.</p>
      <div class="grid2"><div><label>Meet at</label><input type="time" name="meet" value="${s?.meet_at ? timeIn(s.meet_at) : suggest}"></div><div><label>Kick-off</label><input value="${kickoff}" disabled></div></div>
      <label>Meeting point</label><input name="place" maxlength="160" value="${s?.meet_place ?? ''}" placeholder="e.g. Clubhouse car park">
      <label>Notes</label><textarea name="notes" maxlength="1500" placeholder="Kit: home shirts, white shorts. Bring water.">${s?.matchday_notes ?? ''}</textarea>
      <p class="small mute">Venue: ${c.f.venue ?? 'not set'}${venueAddress(c.f.venue) ? ` (${venueAddress(c.f.venue)})` : ''}. A map link is added for players.</p>
      <p><button class="p">${s?.matchday_sent_at ? 'Send again' : 'Send match-day details'}</button></p></form>` : html`<p class="small mute">The coach or team manager sends match-day details.</p>`}`;
}

function statsTab(c: MatchCtx, base: string) {
  const ms = matchStats(c.f, timeline(c.f));
  const ts = teamStatsFor(c);
  const can = canRun(c.role);
  const oppSide = c.side === 'home' ? 'away' : 'home';
  const tbl = (t: any) => html`<div class="stat">${Object.entries(KINDS).map(([k, K]) => { const x = t[k]; return html`<span>${K.label} <span class="tiny mute">${K.note}</span></span><b>${x.total ? `${x.good}/${x.total}` : '—'}</b><span class="tiny mute">${x.total ? `${Math.round(100 * x.good / x.total)}%` : ''}</span>`; })}</div>`;
  return html`${ms && ms.full ? html`<h2>Match stats <span class="small mute">match stats official</span></h2><div class="card small">
      Possession ${ms.full.possession ? `${ms.full.possession[c.side]}% v ${ms.full.possession[oppSide]}%` : '—'} ·
      Territory ${ms.full.territory ? `${ms.full.territory[c.side]}% v ${ms.full.territory[oppSide]}%` : '—'}</div>` : ''}
    <h2>Our team stats <span class="small mute">${ts.mine.n} recorded by our club</span></h2>
    ${ts.mine.n ? html`<div class="grid2"><div class="card"><h3>Us</h3>${tbl(ts.mine.us)}</div><div class="card"><h3>${c.opp}</h3>${tbl(ts.mine.them)}</div></div>`
      : html`<p class="small mute">Nothing recorded by our club for this match. Coaches record with the <a href="/stats/">stats app</a>.</p>`}
    ${ts.shared ? html`<h2>Shared by ${c.opp} <span class="small mute">what they recorded about us</span></h2><div class="card">${tbl(ts.shared.us)}</div>`
      : html`<p class="small mute">${c.opp} hasn't shared what they recorded about us.</p>`}
    ${can ? html`<form method="post" action="${base}/share" class="card"><label class="chk"><input type="checkbox" name="on" value="1" ${ts.iShare ? 'checked' : ''}> Share with ${c.opp} what we recorded about them (only their stats, not ours)</label><p><button>Save</button></p></form>` : ''}`;
}

function chatTab(w: Who, c: MatchCtx, base: string) {
  const list = messages(c.f.id);
  return html`<div id="chat" class="chat">${list.length ? list.map(m => html`<div class="bubble ${m.entry_id === c.entryId ? 'me' : ''}"><div class="tiny mute">${m.name} · ${m.entry_id === c.f.home_team_id ? c.f.home : c.f.away} · ${fmtDateTime(m.at)}</div>${raw(esc(m.body).replace(/\n/g, '<br>'))}</div>`)
      : html`<p class="small mute">Messages between the two team managers about this match (kit colours, timings, directions…).</p>`}</div>
    <form method="post" action="${base}/chat" class="card"><label for="mb">Message to ${c.opp}'s team manager</label><textarea id="mb" name="body" maxlength="1000" required></textarea><p><button class="p">Send</button></p></form>`;
  void w;
}

export const SW_JS = `// Team page: notifications.
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'Team', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Team', { body: d.body || '', icon: '/static/team-192.png', badge: '/static/team-192.png', data: { url: d.url || '/team' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/team';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(ws => { for (const w of ws) if (w.url.includes('/team')) { w.navigate(url); return w.focus(); } return self.clients.openWindow(url); }));
});`;

export const PUSH_JS = `(function () {
  var box = document.getElementById('push'); if (!box) return;
  var t = document.getElementById('push-t'), b = document.getElementById('push-b'), h = document.getElementById('push-h');
  var ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  function key(s) { var p = '='.repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')), a = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i); return a; }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (ios && !standalone) { box.hidden = false; b.hidden = true; t.textContent = 'Notifications on iPhone'; h.textContent = 'Tap Share, then "Add to Home Screen", open Team from the home screen and turn notifications on there. Until then, messages come by email.'; }
    return;
  }
  box.hidden = false;
  navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (s) {
    if (s && Notification.permission === 'granted') { t.textContent = 'Notifications are on for this phone'; b.textContent = 'Turn off'; b.className = ''; b.dataset.on = '1'; }
  });
  b.addEventListener('click', function () {
    b.disabled = true;
    navigator.serviceWorker.ready.then(function (reg) {
      if (b.dataset.on) return reg.pushManager.getSubscription().then(function (s) { if (!s) return; return fetch('/team/push/off', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: s.endpoint }) }).then(function () { return s.unsubscribe(); }); })
        .then(function () { location.reload(); });
      return Notification.requestPermission().then(function (p) {
        if (p !== 'granted') { h.textContent = 'Notifications are blocked for this site in the phone settings. Messages keep coming by email.'; b.disabled = false; return; }
        return fetch('/team/push-key').then(function (r) { return r.text(); }).then(function (k) { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(k) }); })
          .then(function (s) { return fetch('/team/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) }); })
          .then(function (r) { if (!r.ok) throw new Error(); location.reload(); });
      });
    }).catch(function () { h.textContent = 'Could not turn notifications on. Messages keep coming by email.'; b.disabled = false; });
  });
})();`;

export const MANIFEST = JSON.stringify({ name: 'Sport101 Team', short_name: 'Team', start_url: '/team', scope: '/team', display: 'standalone',
  background_color: '#f5f7f5', theme_color: '#0f6b45', icons: [{ src: '/static/team-192.png', sizes: '192x192', type: 'image/png' }, { src: '/static/team-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }] });
export type { FixtureRow };

// ---------- A player's national ID (players, parents, team managers, club admins) ----------
export function idPage(p: { id: number; first_name: string; last_name: string; club_id: number }, o: { back: string; nav: { home?: string; signout?: string }; msg?: string; err?: string; staff: boolean; q?: string }) {
  const cur = currentId(p.id), country = one<{ country: string }>('SELECT country FROM clubs WHERE id = ?', p.club_id)?.country ?? 'ARE';
  const body = html`${flash(o.msg ?? '', o.err ?? '')}
    <h1>${p.first_name} ${p.last_name}: national ID</h1>
    ${cur ? html`<div class="card"><div class="spread"><h3>${cur.doc_type === 'passport' ? 'Passport' : `${countryName(cur.country)} ID`} ${o.staff ? cur.number : maskId(cur.number)}</h3>
        <span class="tag ${daysLeft(cur.expires_on)! < 0 ? 'red' : daysLeft(cur.expires_on)! <= SOON ? 'amb' : ''}">${expiryText(cur.expires_on)}</span></div>
      <div class="small">${[cur.given, cur.surname].filter(Boolean).join(' ')}${cur.birth_date ? ` · born ${fmtDate(cur.birth_date)}` : ''} · expires ${fmtDate(cur.expires_on!)}</div>
      <div class="tiny mute">${cur.read_ok ? 'Read from the card' : 'Entered or corrected by hand'}${cur.name_ok ? '' : ` · the name differs from ${p.first_name} ${p.last_name}`} · added by ${cur.by_name ?? ''}, ${fmtDate(cur.created_at)}</div></div>
      <h2>Renewed? Add the new one</h2>` : html`<p class="small">The league asks for ${p.first_name}'s national ID of ${countryName(country)}, or a passport if ${p.first_name} doesn't have one.</p>`}
    ${scanForm({ kind: 'id', action: `/team/id/${p.id}${o.q ? `?${o.q}` : ''}`, name: `${p.first_name} ${p.last_name}`, subject: `player:${p.id}`,
      fields: idFields(p, country), button: 'Save the ID', accept: 'image/*', hint: 'Photo of the side with the lines of <<< (back of the ID card, or the passport photo page)' })}
    <p class="small"><a href="#" onclick="document.querySelectorAll('[data-after]').forEach(e => e.hidden = false); return false">Type the details instead</a></p>`;
  return teamLayout('National ID', body, { back: o.back, ...o.nav, club: p.club_id });
}
