import { normaliseRules, type Ruleset } from './ruleset.ts';
import { innings, cricketResult, oversText, describeOut, WICKET_KINDS, type Innings } from './cricket.ts';
import { all, one } from './db.ts';
import { siteSport, isNetballSite, isBasketballSite, isFootballSite, isCricketSite, umpireSport, words } from './sport.ts';
import { html, raw, page, badge, fmtDate, fmtTime, fmtDateTime, Raw } from './html.ts';
import { poolTables } from './pools.ts';
import { screensBox, shareBar, screensOf } from './cameras.ts';
import { matchStatsBox } from './matchstats.ts';
import { bracketView, advance } from './knockout.ts';
import { playedExtraTime, shooting, boxScore, getFixture, listFixtures, timeline, summary, standings, cards, sheet, fmtClock, eventMinute, periodText, matchRules, type FixtureRow, type TimelineEvent, shownName, fullTimeBlown } from './derive.ts';

export const SCORE_LABEL: Record<string, string> = {
  try: 'Try', conversion: 'Conversion', penalty_goal: 'Penalty goal', drop_goal: 'Drop goal', penalty_try: 'Penalty try',
  goal: 'Goal', super_shot: 'Super Shot (2)', two: '2 points', three: '3 points', free_throw: 'Free throw',
};
export const SUB_LABEL: Record<string, string> = { tactical: 'Replacement', injury: 'Injury replacement', hia: 'HIA replacement', blood: 'Blood replacement', front_row: 'Front-row replacement (card)' };
export const CARD_LABEL: Record<string, string> = { yellow: 'Yellow card', red20: '20-min red card', red: 'Red card',
  warning: 'Warning', caution: 'Caution', suspension: 'Suspension (2 min)', ordered_off: 'Ordered off',
  technical: 'Technical foul', unsportsmanlike: 'Unsportsmanlike foul', disqualifying: 'Disqualifying foul' };

const tslug = (event: string) => event.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function competitions() {
  return all<{ id: number; name: string; season: string; event: string | null }>(
    'SELECT id, name, season, event FROM competitions WHERE sport = ? ORDER BY season DESC, event IS NULL, event, age_group, division, name', siteSport());
}
function compPicker(current: number, path: string) {
  const comps = competitions();
  if (comps.length < 2) return html``;
  return html`<form class="picker" method="get" action="${path}"><label>Competition
    <select name="c" onchange="this.form.submit()">${[...new Set(comps.map(c => c.event ?? ''))].map(ev => {
      const opts = comps.filter(c => (c.event ?? '') === ev).map(c => html`<option value="${c.id}"${raw(c.id === current ? ' selected' : '')}>${c.name}${ev ? '' : ` ${c.season}`}</option>`);
      return ev ? html`<optgroup label="${ev}">${opts}</optgroup>` : html`${opts}`;
    })}</select>
  </label></form>`;
}
export const defaultComp = (q: any) => Number(q?.c) || competitions()[0]?.id || 0;

function scoreCell(f: FixtureRow) {
  if (f.status === 'scheduled') return html`<span class="ko">${fmtTime(f.kickoff)}</span>`;
  if (f.ruleset.includes('"sport":"cricket"')) { const r = matchRules(f), inn = innings(timeline(f), r), t = (x: 'home' | 'away') => { const i = inn.find(i => i.team === x); return i ? `${i.runs}/${i.wickets}` : '–'; };
    return html`<span class="sc">${t('home')}<i>v</i>${t('away')}</span>`; }
  const s = summary(f);
  return html`<span class="sc">${s.home}<i>–</i>${s.away}${s.pens ? html` <small class="pens">(${s.pens.home}–${s.pens.away} pens)</small>` : ""}</span>`;
}

function fixtureRows(list: FixtureRow[]) {
  const groups = new Map<string, FixtureRow[]>();
  for (const f of list) { const k = fmtDate(f.kickoff); groups.set(k, [...(groups.get(k) ?? []), f]); }
  return html`${[...groups].map(([day, fs]) => html`<h3 class="day">${day}</h3>
    <ul class="fixtures">${fs.map(f => html`<li><a href="/matches/${f.id}">
      <span class="team h">${f.home}</span>${scoreCell(f)}<span class="team a">${f.away}</span>
      <span class="meta">${badge(f.status, fullTimeBlown(f))} ${f.pool ? html`<span class="pooltag">${f.pool}</span> ` : ''}${f.ko ? html`<span class="pooltag ko">${f.ko}</span> ` : ''}${f.venue ?? ''}${f.referee ? html` · ${isNetballSite() ? 'Umpire' : 'Ref'} ${f.referee}` : ''}</span>
    </a></li>`)}</ul>`)}`;
}

export function homePage(q: any) {
  const c = defaultComp(q);
  const comp = one('SELECT * FROM competitions WHERE id = ?', c);
  if (!comp) return page('Fixtures', html`<h1>No competitions yet</h1><p>The league admin can add one in <a href="/admin">Admin</a>.</p>`);
  const list = listFixtures('f.competition_id = ?', c);
  const live = list.filter(f => f.status === 'live');
  const results = list.filter(f => f.status === 'submitted').reverse();
  const upcoming = list.filter(f => f.status === 'scheduled');
  const pools = poolTables(c);
  const top = standings(c).slice(0, 5);
  const planned = bracketView(c).filter(m => !m.known);
  return page('Fixtures & results', html`
    <div class="head"><h1>${comp.name} <small>${comp.season}</small></h1>${compPicker(c, '/')}</div>
    ${comp.event ? html`<p class="tlink"><a class="btn small secondary" href="/t/${tslug(comp.event)}">${comp.event}: all age groups →</a></p>` : ''}
    <div class="grid2"><section>
      ${live.length ? html`<h2>Live now</h2>${fixtureRows(live)}` : ''}
      <h2>Results</h2>${results.length ? fixtureRows(results) : html`<p class="empty">No results yet.</p>`}
      <h2>Fixtures</h2>${upcoming.length ? fixtureRows(upcoming) : planned.length ? '' : html`<p class="empty">No upcoming fixtures.</p>`}
      ${planned.length ? html`<h2>Knockout stage</h2><p class="note">Teams are filled in as results come in. <a href="/bracket?c=${c}">See the bracket →</a></p>
        <ul class="fixtures">${planned.map(m => html`<li><a href="/bracket?c=${c}"><span class="team h tbc">${m.home}</span><span class="ko">${m.kickoff ? fmtTime(m.kickoff) : ''}</span><span class="team a tbc">${m.away}</span>
          <span class="meta"><span class="pooltag ko">${m.label}</span> ${m.venue ?? ''}</span></a></li>`)}</ul>` : ''}
    </section><aside>
      ${pools.length ? html`${pools.map(p => html`<h2>${p.pool.name}</h2>${tableHtml(p.rows, true)}`)}<p><a href="/table?c=${c}">Full pool tables →</a></p>`
        : html`<h2>Table</h2>${tableHtml(top, true)}<p><a href="/table?c=${c}">Full table →</a></p>`}
    </aside></div>`, { active: '/', live: `/api/version?c=${c}` });
}

export function tableHtml(rows: ReturnType<typeof standings>, compact = false, bonus = true) {
  if (!rows.length) return html`<p class="empty">No teams yet.</p>`;
  // Cricket: won, lost, tied and net run rate.
  if (isCricketSite()) return html`<table class="tbl"><thead><tr><th>#</th><th class="l">Team</th><th>P</th><th>W</th><th>L</th>${compact ? '' : html`<th>T</th>`}<th>NRR</th><th>Pts</th></tr></thead>
  <tbody>${rows.map((r, i) => html`<tr><td>${i + 1}</td><td class="l">${r.team}${r.tied ? html` <span class="tie" title="Level on every tie-breaker: decided by the organiser">=</span>` : ''}</td><td>${r.p}</td><td>${r.w}</td><td>${r.l}</td>${compact ? '' : html`<td>${r.d}</td>`}<td>${(r.nrr ?? 0) >= 0 ? '+' : ''}${(r.nrr ?? 0).toFixed(3)}</td><td class="pts">${r.pts}</td></tr>`)}</tbody></table>`;
  // Netball: goals for and against, goal difference; no tries or bonus points.
  const nb = isNetballSite() || isFootballSite(), tries = siteSport() === 'rugby', F = nb ? 'GF' : 'PF', A = nb ? 'GA' : 'PA', D = nb ? 'GD' : 'PD';
  return html`<table class="tbl"><thead><tr><th>#</th><th class="l">Team</th><th>P</th>${compact ? '' : html`<th>W</th><th>D</th><th>L</th><th>${F}</th><th>${A}</th>`}<th>${D}</th>${compact ? '' : html`${tries ? html`<th>TF</th>` : ''}${bonus && tries ? html`<th>BP</th>` : ''}`}<th>Pts</th></tr></thead>
  <tbody>${rows.map((r, i) => html`<tr><td>${i + 1}</td><td class="l">${r.team}${r.tied ? html` <span class="tie" title="Level on every tie-breaker: decided by the organiser">=</span>` : ''}</td><td>${r.p}</td>${compact ? '' : html`<td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td>${r.pf}</td><td>${r.pa}</td>`}<td>${r.pf - r.pa > 0 ? '+' : ''}${r.pf - r.pa}</td>${compact ? '' : html`${tries ? html`<td>${r.tf}</td>` : ''}${bonus && tries ? html`<td>${r.bp}</td>` : ''}`}<td class="pts">${r.pts}</td></tr>`)}</tbody></table>`;
}

export function tablePage(q: any) {
  const c = defaultComp(q);
  const comp = one('SELECT * FROM competitions WHERE id = ?', c);
  const L = comp ? JSON.parse(comp.ruleset).league : null;
  const pools = comp ? poolTables(c) : [];
  const bonus = !!L && (L.tryBonusPoints > 0 || L.losingBonusPoints > 0);
  return page('Table', html`<div class="head"><h1>Table${comp ? html` <small>${comp.name} ${comp.season}</small>` : ''}</h1>${compPicker(c, '/table')}</div>
    ${pools.length ? pools.map(p => html`<h2>${p.pool.name}</h2>${tableHtml(p.rows, false, bonus)}`) : tableHtml(standings(c), false, bonus)}
    ${comp && one('SELECT 1 AS k FROM ko_matches WHERE competition_id = ? LIMIT 1', c) ? html`<p><a class="btn" href="/bracket?c=${c}">Knockout bracket →</a></p>` : ''}
    ${L ? html`<p class="note">${comp.sport === 'cricket' ? '' : `Win ${L.win} · draw ${L.draw} · loss ${L.loss}. `}${comp.sport === 'cricket' ? `Win ${L.win}, tie ${L.draw}. Teams level on points are separated by net run rate (runs per over scored, minus runs per over conceded; a side bowled out counts its full ${normaliseRules(JSON.parse(comp.ruleset)).overs ?? 20} overs).` : comp.sport === 'netball' || comp.sport === 'football' ? 'Teams level on points are separated by goal difference, then goals scored.' : comp.sport === 'basketball' ? 'FIBA: 2 points for a win, 1 for a loss. Teams level on points are separated by points difference, then points scored.' : L.tryBonusPoints || L.losingBonusPoints ? `Bonus point for ${L.tryBonusAt}+ tries, and for losing by ${L.losingBonusWithin} or fewer. Ties are split on points difference, then points scored.`
      : 'Teams level on points are separated by the match between them (when two are level), then points difference, tries difference, points scored and tries scored (World Rugby sevens). "=" marks teams still level: the organiser decides.'}
      Only ${pools.length ? 'pool ' : ''}matches submitted by the ${comp.sport === 'cricket' ? 'scorer' : comp.sport === 'netball' ? 'umpire' : 'referee'} count.</p>` : ''}`, { active: '/table', live: `/api/version?c=${c}` });
}

export function disciplinePage(q: any) {
  const c = defaultComp(q);
  const list = cards(c);
  // Columns by sport: rugby yellow / 20-min red / red; netball warning / caution / suspension / ordered off.
  const nb = isNetballSite(), bb = isBasketballSite(), fb = isFootballSite();
  const KEYS = nb ? ['warning', 'caution', 'suspension', 'ordered_off'] : bb ? ['technical', 'unsportsmanlike', 'disqualifying'] : fb ? ['yellow', 'red'] : ['yellow', 'red20', 'red'];
  const HEAD = nb ? ['W', 'C', 'S', 'Off'] : bb ? ['T', 'U', 'D'] : fb ? ['Y', 'R'] : ['Y', 'R20', 'R'];
  const idx = (colour: string) => { const i = KEYS.indexOf(colour); return i >= 0 ? i : KEYS.length - 1; };
  const byPlayer = new Map<string, { team: string; player: string; n: number[] }>();
  for (const k of list) {
    const key = `${k.team}#${k.player ?? '?'}#${k.playerName ?? ''}`;
    const p = byPlayer.get(key) ?? { team: k.team, player: k.playerName ? `${k.playerName} (#${k.player})` : `#${k.player ?? '?'}`, n: KEYS.map(() => 0) };
    p.n[idx(k.colour)]++; byPlayer.set(key, p);
  }
  const weight = (n: number[]) => n.reduce((a, x, i) => a + x * (i + 1), 0);
  const players = [...byPlayer.values()].sort((a, b) => weight(b.n) - weight(a.n));
  // To review: rugby any red or 2+ yellows; netball any suspension or ordering off, or 2+ cautions.
  const flagged = players.filter(p => nb ? p.n[2] || p.n[3] || p.n[1] >= 2 : bb ? p.n[2] || p.n[0] + p.n[1] >= 2 : fb ? p.n[1] || p.n[0] >= 2 : p.n[1] || p.n[2] || p.n[0] >= 2);
  const teams = new Map<string, number[]>();
  for (const k of list) { const t = teams.get(k.team) ?? KEYS.map(() => 0); t[idx(k.colour)]++; teams.set(k.team, t); }
  return page('Discipline', html`<div class="head"><h1>Discipline</h1>${compPicker(c, '/discipline')}</div>
    <div class="grid2"><section>
      <h2>${nb ? 'Sanctions' : bb ? 'Technical, unsportsmanlike and disqualifying fouls' : 'Cards issued'}</h2>
      ${list.length ? html`<table class="tbl"><thead><tr><th class="l">Date</th><th class="l">Player</th><th class="l">Team</th><th>${nb ? 'Sanction' : 'Card'}</th><th>Min</th><th class="l">Match</th></tr></thead><tbody>
        ${list.map(k => html`<tr><td class="l">${fmtDate(k.kickoff)}</td><td class="l">${k.playerName ?? ''} ${k.player != null ? `#${k.player}` : ''}</td><td class="l">${k.team}</td>
        <td><span class="card ${k.colour}">${CARD_LABEL[k.colour]}</span></td><td>${k.minute}</td><td class="l"><a href="/matches/${k.fixtureId}">${k.match}</a></td></tr>`)}
      </tbody></table>` : html`<p class="empty">${nb ? 'No sanctions recorded.' : 'No cards recorded.'}</p>`}
    </section><aside>
      <h2>Players to review</h2>
      ${flagged.length ? html`<table class="tbl"><thead><tr><th class="l">Player</th>${HEAD.map(h => html`<th>${h}</th>`)}</tr></thead><tbody>
        ${flagged.map(p => html`<tr><td class="l">${p.player}<br><small>${p.team}</small></td>${p.n.map(x => html`<td>${x}</td>`)}</tr>`)}</tbody></table>
        <p class="note">${nb ? 'Any suspension or ordering off, or two or more cautions.' : bb ? 'Any disqualifying foul, or two technical or unsportsmanlike fouls.' : 'Any red card, or two or more yellows.'} Suspensions are decided by the disciplinary committee.</p>` : html`<p class="empty">Nobody flagged.</p>`}
      <h2>By team</h2>
      ${teams.size ? html`<table class="tbl"><thead><tr><th class="l">Team</th>${HEAD.map(h => html`<th>${h}</th>`)}</tr></thead><tbody>
        ${[...teams].map(([t, n]) => html`<tr><td class="l">${t}</td>${n.map(x => html`<td>${x}</td>`)}</tr>`)}</tbody></table>
        ${nb ? html`<p class="note">W warning · C caution · S suspension · Off ordered off.</p>` : bb ? html`<p class="note">T technical · U unsportsmanlike · D disqualifying.</p>` : ''}` : ''}
    </aside></div>`, { active: '/discipline', live: `/api/version?c=${c}` });
}

export function refereesPage() {
  const refs = all(`SELECT o.id, o.name, o.grade,
      SUM(CASE WHEN f.status = 'submitted' THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN f.status = 'scheduled' THEN 1 ELSE 0 END) AS upcoming
    FROM officials o LEFT JOIN fixtures f ON f.referee_id = o.id AND f.competition_id IN (SELECT id FROM competitions WHERE sport = ?) GROUP BY o.id
    ${siteSport() !== 'rugby' ? 'HAVING COUNT(f.id) > 0' : ''} ORDER BY o.name`, siteSport());
  const W = umpireSport() ? 'Umpire' : 'Referee';
  return page(`${W}s`, html`<h1>${W}s</h1>
    <table class="tbl"><thead><tr><th class="l">${W}</th><th class="l">Grade</th><th>Matches reported</th><th>Upcoming</th></tr></thead><tbody>
    ${refs.map(r => html`<tr><td class="l"><a href="/referees/${r.id}">${r.name}</a></td><td class="l">${r.grade ?? ''}</td><td>${r.done ?? 0}</td><td>${r.upcoming ?? 0}</td></tr>`)}</tbody></table>`, { active: '/referees' });
}

export function refereePage(id: number) {
  const o = one('SELECT id, name, grade FROM officials WHERE id = ?', id);
  if (!o) return null;
  const list = listFixtures('f.referee_id = ?', id).reverse();
  return page(o.name, html`<h1>${o.name} <small>${o.grade ?? 'Referee'}</small></h1>
    <table class="tbl"><thead><tr><th class="l">Date</th><th class="l">Match</th><th>Score</th><th>Cards</th><th class="l">Status</th><th class="l">Report</th></tr></thead><tbody>
    ${list.map(f => {
      const tl = f.status === 'scheduled' ? [] : timeline(f); const s = summary(f, tl);
      const n = tl.filter(e => e.type === 'card').length;
      return html`<tr><td class="l">${fmtDate(f.kickoff)}</td><td class="l"><a href="/matches/${f.id}">${f.home} v ${f.away}</a></td>
        <td>${f.status === 'scheduled' ? '–' : `${s.home}–${s.away}`}</td><td>${f.status === 'scheduled' ? '' : n}</td><td class="l">${badge(f.status, fullTimeBlown(f))}</td>
        <td class="l">${f.status === 'submitted' ? html`<a href="/matches/${f.id}/report.pdf">PDF</a>` : ''}</td></tr>`;
    })}</tbody></table>`, { active: '/referees' });
}

function describe(e: TimelineEvent, f: FixtureRow, rules = matchRules(f)): string {
  const nm = shownName(e.playerName, f.public_names);
  const who = nm ? `${nm} (#${e.player})` : e.player != null ? `#${e.player}` : '';
  switch (e.type) {
    case 'score': return e.data.og ? `Own goal${who ? ` – ${who}` : ''}` : `${SCORE_LABEL[e.data.kind] ?? e.data.kind}${e.data.pen ? ' (penalty)' : ''}${e.data.pos ? ` (${e.data.pos})` : ''}${who ? ` – ${who}` : ''}`;
    case 'shootout': return `Penalty ${e.data.scored ? 'scored' : 'missed'}${who ? ` – ${who}` : ''}`;
    case 'conversion_missed': return `Conversion missed${who ? ` – ${who}` : ''}`;
    case 'penalty_missed': return `Penalty kick missed${who ? ` – ${who}` : ''}`;
    case 'drop_missed': return `Drop goal missed${who ? ` – ${who}` : ''}`;
    case 'shot_missed': return `${e.data.shot ? ({ two: '2-point shot', three: '3-point shot', ft: 'Free throw' } as Record<string, string>)[e.data.shot] ?? 'Shot' : e.data.super ? 'Super Shot' : 'Shot'} missed${e.data.pos ? ` (${e.data.pos})` : ''}${who ? ` – ${who}` : ''}`;
    case 'foul': return `${({ personal: 'Foul', technical: 'Technical foul', unsportsmanlike: 'Unsportsmanlike foul', disqualifying: 'Disqualifying foul' } as Record<string, string>)[e.data.kind] ?? 'Foul'}${who ? ` – ${who}` : e.data.kind === 'technical' ? ' – coach or bench' : ''}`;
    case 'timeout': return 'Timeout';
    case 'card': return `${CARD_LABEL[e.data.colour]}${who ? ` – ${who}` : ''}${e.data.reason ? ` (${e.data.reason})` : ''}`;
    case 'sub': return e.data.kind === 'return'
      ? `#${e.data.on ?? '?'} returns, #${e.data.off ?? '?'} off`
      : e.data.on == null && e.data.notReplaced ? `${SUB_LABEL[e.data.kind] ?? 'Replacement'}: #${e.data.off ?? '?'} off, not replaced (uncontested scrums)`
      : `${rules.sport === 'football' && e.data.kind === 'tactical' ? 'Substitution' : SUB_LABEL[e.data.kind] ?? 'Replacement'}: #${e.data.on ?? '?'} on, #${e.data.off ?? '?'} off${e.data.pos ? ` (${e.data.pos})` : ''}`;
    case 'period_start': case 'period_end': return periodText(e.type, e.period, rules);
    case 'match_end': return 'Full time';
    case 'note': return e.data.kind === 'swap' ? `Positions: ${e.data.a} and ${e.data.b} swap` : String(e.data.text ?? 'Note');
    default: return e.type.replace('_', ' ');
  }
}

export function matchPage(id: number) {
  const f = getFixture(id);
  if (!f) return null;
  const rules = matchRules(f);
  const tl = timeline(f);
  if (rules.sport === 'cricket') return cricketPage(f, rules, tl);
  const s = summary(f, tl);
  // Basketball: personal fouls are many; they show in the team foul counts, not one by one.
  // Missed basketball shots count in the percentages and the box score, not one by one in the record.
  const shown = tl.filter(e => !['clock_pause', 'clock_resume', 'setup'].includes(e.type) && !(e.type === 'foul' && e.data.kind === 'personal')
    && !(e.type === 'shot_missed' && e.data.shot));
  const nb = rules.sport === 'netball', bb = rules.sport === 'basketball', fb = rules.sport === 'football', W = words(rules);
  // Football: the scorers under each team's name, e.g. "Omar K. 12', 40' (pen)".
  const scorers = (t: 'home' | 'away') => {
    const by = new Map<string, string[]>();
    for (const e of tl) if (e.type === 'score' && e.team === t) {
      const nm = shownName(e.playerName, f.public_names), k = e.data.og ? `${nm ?? (e.player != null ? `#${e.player}` : '?')} (og)` : nm ?? (e.player != null ? `#${e.player}` : 'Goal');
      by.set(k, [...(by.get(k) ?? []), `${eventMinute(e, rules)}${e.data.pen ? ' (pen)' : ''}`]);
    }
    return [...by].map(([k, v]) => `${k} ${v.join(', ')}`).join(' · ');
  };
  const pct = ([m, a]: number[]) => `${m}/${a}${a ? ` (${Math.round(100 * m / a)}%)` : ''}`;
  const subline = (t: 'home' | 'away') => fb ? scorers(t) : bb ? (x => x.fg[1] + x.ft[1] ? `FG ${pct(x.fg)} · 3P ${pct(x.three)} · FT ${pct(x.ft)}` : '')(shooting(tl, t)) : nb
    ? (s[`${t}Shots`] ? `${s[`${t}Made`]}/${s[`${t}Shots`]} shots (${Math.round(100 * s[`${t}Made`] / s[`${t}Shots`])}%)` : '')
    : `${s[`${t}Tries`]} ${s[`${t}Tries`] === 1 ? 'try' : 'tries'}`;
  let running = { home: 0, away: 0 };
  const rows = shown.map(e => {
    if (e.type === 'score' && e.team) running = { ...running, [e.team]: running[e.team] + e.points };
    const side = e.team ?? 'mid';
    return html`<li class="ev ${side} t-${e.type} c-${e.data.colour ?? ''}"><span class="min">${eventMinute(e, rules)}</span>
      <span class="what">${e.team ? html`<span class="tm ${e.team}">${e.team === 'home' ? f.home_short : f.away_short}</span> ` : ''}${describe(e, f, rules)}</span>${e.type === 'score' ? html`<span class="run">${running.home}–${running.away}</span>` : ''}</li>`;
  });
  const sheets = (teamId: number, name: string) => {
    const list = sheet(f.id, teamId);
    if (f.public_names === 'numbers') return html`<div><h3>${name}</h3><p class="empty">${list.length ? `${list.length} players named. Names are not published for this competition.` : 'No team sheet.'}</p></div>`;
    // Netball: the starting seven by position (GS, GA, WA, C, WD, GD, GK, in shirt order), then the bench.
    const POS = ['GS', 'GA', 'WA', 'C', 'WD', 'GD', 'GK'], starters = list.filter(p => p.starter);
    const label = (p: typeof list[number]) => nb && p.starter ? POS[starters.indexOf(p)] ?? p.shirt : p.shirt;
    return html`<div><h3>${name}</h3>${list.length ? html`<ol class="sheet">${list.map(p => html`<li class="${p.starter ? '' : 'bench'}"><b>${label(p)}</b> ${shownName(p.player_name, f.public_names)}</li>`)}</ol>` : html`<p class="empty">No team sheet.</p>`}</div>`;
  };
  return page(`${f.home} v ${f.away}`, html`
    <p class="crumb"><a href="/?c=${f.competition_id}">${f.competition} ${f.season}</a></p>
    <div id="m-board" data-live><section class="board">
      <div class="side"><span class="nm">${f.home}</span><span class="tries">${subline('home')}</span></div>
      <div class="mid">${f.status === 'scheduled' ? html`<span class="ko">${fmtTime(f.kickoff)}</span>` : html`<span class="big">${s.home}<i>–</i>${s.away}</span>${s.pens ? html`<span class="pens">${s.pens.home}–${s.pens.away} on penalties</span>` : ''}`}${badge(f.status, fullTimeBlown(f, tl))}</div>
      <div class="side a"><span class="nm">${f.away}</span><span class="tries">${subline('away')}</span></div>
    </section>
    <p class="meta center">${f.manual_entry ? html`<b>Result entered after the match</b> (no live timeline) · ` : ''}${playedExtraTime(tl, rules) ? html`<b>After extra time</b> · ` : ''}${f.ko ? html`${f.ko} · ` : ''}${fmtDateTime(f.kickoff)} · ${W.sport ?? rules.format} · ${rules.periodMinutes}-min ${W.periods}${nb && rules.superShot ? ' · Super Shot' : ''}${f.venue ? ` · ${f.venue}` : ''}${f.referee ? html` · ${W.official} <a href="/referees/${f.referee_id}">${f.referee}</a>` : ''}${f.ar1 || f.ar2 ? html` · ${nb ? 'Umpire' : 'AR'} ${[f.ar1, f.ar2].filter(Boolean).join(', ')}` : ''}${f.fourth_official ? html` · 4th official ${f.fourth_official}` : ''}${f.fifth_official ? html` · 5th official ${f.fifth_official}` : ''}
      ${f.status === 'submitted' ? html` · <a class="btn" href="/matches/${f.id}/report.pdf">Download match report (PDF)</a>` : ''}</p></div>
    ${screensBox(f.id, f.status)}
    ${shareBar(`/m/${f.id}`, `${f.home} v ${f.away}${f.status === 'live' ? ' · LIVE' : ''}`)}
    ${matchStatsBox(f, tl)}
    <div class="grid2" id="m-body" data-live><section><h2>Match record</h2>
      ${rows.length ? html`<ul class="timeline">${rows}</ul>` : html`<p class="empty">Nothing recorded yet.</p>`}
      ${f.referee_notes ? html`<h2>${W.official}'s notes</h2><p class="notes">${f.referee_notes}</p>` : ''}
    </section><aside>${bb && f.status !== 'scheduled' ? html`<h2>Box score</h2>${(['home', 'away'] as const).map(t => html`<h3>${t === 'home' ? f.home : f.away}</h3>
      <table class="tbl box"><thead><tr><th>#</th><th class="l">Player</th><th>PTS</th><th>FG</th><th>3P</th><th>FT</th><th>PF</th></tr></thead><tbody>
      ${boxScore(f, tl, t).map(r => html`<tr><td>${r.shirt}</td><td class="l">${f.public_names === 'numbers' ? '' : shownName(r.name, f.public_names) ?? ''}</td><td><b>${r.pts}</b></td><td>${r.fg[0]}/${r.fg[1]}</td><td>${r.three[0]}/${r.three[1]}</td><td>${r.ft[0]}/${r.ft[1]}</td><td>${r.pf}</td></tr>`)}</tbody></table>`)}`
      : html`<h2>Team sheets</h2><div class="sheets">${sheets(f.home_team_id, f.home)}${sheets(f.away_team_id, f.away)}</div>`}</aside></div>`,
    { live: `/api/version?f=${f.id}`, meta: { path: `/m/${f.id}`,
      title: f.status === 'scheduled' ? `${f.home} v ${f.away}` : `${f.home} ${s.home}–${s.away} ${f.away}${s.pens ? ` (${s.pens.home}–${s.pens.away} pens)` : ''}${f.status === 'live' ? ' · LIVE' : ' · Full time'}`,
      description: `${f.competition} · ${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''}${screensOf(f.id).length ? ' · Watch the video' : ''} · Live scores on ${'Sport101'}` } });
}

/** Cricket: the score as runs/wickets (overs), the result, and a scorecard for each innings. */
function cricketPage(f: FixtureRow, rules: Ruleset, tl: TimelineEvent[]) {
  const inn = innings(tl, rules), done = f.status === 'submitted' || fullTimeBlown(f, tl);
  const per = rules.ballsPerOver ?? 6, quota = (rules.overs ?? 20) * per;
  const res = cricketResult(inn, { home: f.home, away: f.away }, rules, done);
  const sheets = { home: sheet(f.id, f.home_team_id), away: sheet(f.id, f.away_team_id) };
  const nameOf = (team: 'home' | 'away', n: number | null) => { if (n == null) return '?'; const p = sheets[team].find(x => x.shirt === n);
    return (p && shownName(p.player_name, f.public_names)) || `#${n}`; };
  const total = (t: 'home' | 'away') => { const i = inn.find(x => x.team === t); return i ? html`${i.runs}/${i.wickets}<small class="ov">${oversText(i.balls, per)}${i.balls < quota && !i.allOut ? `/${rules.overs}` : ''} ov</small>` : html`<small class="ov">${inn.length ? 'yet to bat' : ''}</small>`; };
  const card = (i: Innings, k: number) => {
    const bat = i.team, bowl = i.team === 'home' ? 'away' : 'home', W = (n: number | null) => nameOf(bowl, n);
    const played = new Set(i.batting.map(b => b.n)), dnb = sheets[bat].filter(p => !played.has(p.shirt) && p.starter);
    const sr = (r: number, b: number) => b ? (100 * r / b).toFixed(1) : '–';
    return html`<section class="inn"><h2>${k === 0 ? '1st' : '2nd'} innings: ${bat === 'home' ? f.home : f.away} <span class="itot">${i.runs}/${i.wickets} <small>(${oversText(i.balls, per)} overs)</small></span></h2>
      <table class="tbl scard"><thead><tr><th class="l">Batter</th><th class="l"></th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr></thead><tbody>
      ${i.batting.map(b => html`<tr><td class="l"><b>${nameOf(bat, b.n)}</b></td><td class="l how">${describeOut(b.out, W)}</td><td><b>${b.runs}</b></td><td>${b.balls}</td><td>${b.fours}</td><td>${b.sixes}</td><td>${sr(b.runs, b.balls)}</td></tr>`)}
      <tr class="ex"><td class="l">Extras</td><td class="l how">${['wd', 'nb', 'b', 'lb'].filter(x => i.extras[x as 'wd']).map(x => `${i.extras[x as 'wd']} ${x}`).join(', ') || '–'}</td><td><b>${i.extras.total}</b></td><td colspan="4"></td></tr>
      <tr class="tot"><td class="l">Total</td><td class="l how">${i.wickets} wkt${i.wickets === 1 ? '' : 's'}${i.allOut ? ' (all out)' : ''}, ${oversText(i.balls, per)} overs${i.balls ? ` · ${(i.runs / (i.balls / per)).toFixed(2)} an over` : ''}</td><td><b>${i.runs}</b></td><td colspan="4"></td></tr></tbody></table>
      ${dnb.length && (i.closed || i.allOut || done) ? html`<p class="note">Did not bat: ${dnb.map(p => nameOf(bat, p.shirt)).join(', ')}</p>` : ''}
      ${i.fow.length ? html`<p class="note"><b>Fall of wickets:</b> ${i.fow.map(w => `${w.runs}-${w.wicket} (${nameOf(bat, w.out)}, ${oversText(w.balls, per)} ov)`).join(', ')}</p>` : ''}
      <table class="tbl scard"><thead><tr><th class="l">Bowler</th><th>O</th><th>M</th><th>R</th><th>W</th><th>Econ</th><th>Wd</th><th>Nb</th></tr></thead><tbody>
      ${i.bowling.map(w => html`<tr><td class="l"><b>${nameOf(bowl, w.n)}</b></td><td>${oversText(w.balls, per)}</td><td>${w.maidens}</td><td>${w.runs}</td><td><b>${w.wickets}</b></td><td>${w.balls ? (w.runs / (w.balls / per)).toFixed(2) : '–'}</td><td>${w.wd}</td><td>${w.nb}</td></tr>`)}</tbody></table></section>`;
  };
  const xi = (t: 'home' | 'away') => html`<div><h3>${t === 'home' ? f.home : f.away}</h3>${f.public_names === 'numbers' ? html`<p class="empty">Names are not published for this competition.</p>` : sheets[t].length
    ? html`<ol class="sheet">${sheets[t].map(p => html`<li class="${p.starter ? '' : 'bench'}"><b>${p.shirt}</b> ${shownName(p.player_name, f.public_names)}</li>`)}</ol>` : html`<p class="empty">No team sheet.</p>`}</div>`;
  return page(`${f.home} v ${f.away}`, html`
    <p class="crumb"><a href="/?c=${f.competition_id}">${f.competition} ${f.season}</a></p>
    <div id="m-board" data-live><section class="board cricket">
      <div class="side"><span class="nm">${f.home}</span><span class="big">${f.status === 'scheduled' ? '' : total('home')}</span></div>
      <div class="mid">${f.status === 'scheduled' ? html`<span class="ko">${fmtTime(f.kickoff)}</span>` : html`<span class="result">${res.text}</span>`}${badge(f.status, fullTimeBlown(f, tl))}</div>
      <div class="side a"><span class="nm">${f.away}</span><span class="big">${f.status === 'scheduled' ? '' : total('away')}</span></div>
    </section>
    <p class="meta center">${f.manual_entry ? html`<b>Result entered after the match</b> · ` : ''}${f.ko ? html`${f.ko} · ` : ''}${fmtDateTime(f.kickoff)} · Cricket · ${rules.overs} overs a side${f.venue ? ` · ${f.venue}` : ''}${f.referee ? html` · Umpire <a href="/referees/${f.referee_id}">${f.referee}</a>` : ''}${f.ar1 ? html` · Umpire ${f.ar1}` : ''}${f.fourth_official ? html` · Scorer ${f.fourth_official}` : ''}
      ${f.status === 'submitted' ? html` · <a class="btn" href="/matches/${f.id}/report.pdf">Download scorecard (PDF)</a>` : ''}</p></div>
    ${screensBox(f.id, f.status)}
    ${shareBar(`/m/${f.id}`, `${f.home} v ${f.away}${f.status === 'live' ? ' · LIVE' : ''}`)}
    <div class="grid2" id="m-body" data-live><section>${inn.length ? inn.map(card) : html`<h2>Scorecard</h2><p class="empty">Not started yet.</p>`}
      ${f.referee_notes ? html`<h2>Notes</h2><p class="notes">${f.referee_notes}</p>` : ''}</section>
      <aside><h2>Teams</h2><div class="sheets">${xi('home')}${xi('away')}</div></aside></div>`,
    { live: `/api/version?f=${f.id}`, meta: { path: `/m/${f.id}`,
      title: f.status === 'scheduled' ? `${f.home} v ${f.away}` : `${f.home} v ${f.away}: ${res.text || 'live'}${f.status === 'live' ? ' · LIVE' : ''}`,
      description: `${f.competition} · ${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''} · Live scorecard on Sport101` } });
}

export function notFound(): string { return page('Not found', html`<h1>Not found</h1><p><a href="/">Back to fixtures</a></p>`); }
export type { Raw };

/** Knockout bracket: one block per cup, one column per round. */
export function bracketPage(q: any) {
  const c = defaultComp(q);
  const comp = one('SELECT * FROM competitions WHERE id = ?', c);
  if (comp) advance(c);
  const list = comp ? bracketView(c) : [];
  return page('Knockouts', html`<div class="head"><h1>Knockouts${comp ? html` <small>${comp.name} ${comp.season}</small>` : ''}</h1>${compPicker(c, '/bracket')}</div>
    ${!list.length ? html`<p class="empty">No knockout stage planned for this competition.</p>` : bracketHtml(list)}
    <p class="note">Teams fill in automatically when a pool finishes or a match result is submitted.</p>`, { active: '/table', live: `/api/version?c=${c}` });
}

/** The bracket blocks for a list of knockout matches: one block per cup, one column per round. */
export function bracketHtml(list: ReturnType<typeof bracketView>, links = true) {
  const cups = [...new Set(list.map(m => m.cup))];
  const card = (m: ReturnType<typeof bracketView>[number]) => {
    const inner = html`<span class="kl">${m.label}</span>
      <span class="kt ${m.homeWon ? 'won' : ''} ${m.known ? '' : 'tbc'}">${m.home}<b>${m.score ? m.score[0] : ''}${m.pens ? html` <small>(${m.pens.home})</small>` : ''}</b></span>
      <span class="kt ${m.awayWon ? 'won' : ''} ${m.known ? '' : 'tbc'}">${m.away}<b>${m.score ? m.score[1] : ''}${m.pens ? html` <small>(${m.pens.away})</small>` : ''}</b></span>
      <span class="km">${m.status === 'live' ? html`<span class="badge live">Live</span>` : ''} ${m.kickoff ? fmtTime(m.kickoff) : ''}${m.venue ? ` · ${m.venue}` : ''}</span>`;
    return m.fixture && links ? html`<a class="kocard" href="/matches/${m.fixture.id}">${inner}</a>` : html`<div class="kocard">${inner}</div>`;
  };
  return html`${cups.map(cup => {
    const rounds = [...new Set(list.filter(m => m.cup === cup).map(m => m.round))].sort((a, b) => a - b);
    return html`<section class="cup"><h2>${cup}</h2><div class="bracket" style="--rounds:${rounds.length}">
      ${rounds.map(r => html`<div class="round">${list.filter(m => m.cup === cup && m.round === r).map(card)}</div>`)}</div></section>`;
  })}`;
}
