// Tournament page: one public page for an event (all age groups and divisions): live now, next on
// each pitch, latest results, pool tables and knockouts. Plus a big-screen view for a TV at the venue
// that rotates through the same information in large type and refreshes itself when anything changes.
import { siteSport } from './sport.ts';
import { sponsorStrip, screenStrip, screenPanel, sponsorsOf } from './sponsors.ts';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { all, one } from './db.ts';
import { html, raw, esc, page, badge, fmtTime, fmtDate, SITE, TZ, type Raw } from './html.ts';
import { listFixtures, playedExtraTime, timeline, summary, matchRules, type FixtureRow } from './derive.ts';
import { poolTables } from './pools.ts';
import { bracketView, advance } from './knockout.ts';
import { tableHtml, bracketHtml } from './pages.ts';
import { getSetting, setSetting } from './viewers.ts';

export const slugOf = (event: string) => event.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const eventList = () => all<{ event: string }>('SELECT DISTINCT event FROM competitions WHERE event IS NOT NULL AND sport = ? ORDER BY event', siteSport()).map(e => e.event);
export const eventBySlug = (slug: string) => eventList().find(e => slugOf(e) === slug) ?? null;
const compsOf = (event: string) => all(`SELECT * FROM competitions WHERE event = ? ORDER BY age_group, division, name`, event);
const shortName = (c: any) => c.age_group || c.division ? [c.age_group, c.division].filter(Boolean).join(' ') : c.name;

// ---------- Big-screen link ----------
// When the public site needs sign-in, a venue TV can't sign in, so the screen has its own secret link.
const keyName = (event: string) => `screen_key:${event}`;
export const screenKey = (event: string) => getSetting(keyName(event));
export function newScreenKey(event: string) { const k = randomBytes(12).toString('base64url'); setSetting(keyName(event), k); return k; }
export function screenKeyOk(event: string | null, k: unknown) {
  const want = event ? screenKey(event) : undefined;
  if (!want || typeof k !== 'string' || k.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(k), Buffer.from(want));
}

// ---------- What's happening ----------

/** "1st half", "Half time", "Extra time 1"… from the match record. */
export function phaseOf(f: FixtureRow, tl = timeline(f)) {
  if (f.status === 'submitted' || tl.some(e => e.type === 'match_end')) return 'Full time';
  if (f.status === 'scheduled') return fmtTime(f.kickoff);
  const rules = matchRules(f);
  const last = [...tl].reverse().find(e => e.type === 'period_start' || e.type === 'period_end');
  if (!last) return 'Starting';
  const p = last.period;
  if (rules.sport === 'cricket') return last.type === 'period_start' ? (p === 1 ? '1st innings' : '2nd innings') : p === 1 ? 'Innings break' : 'Full time';
  if (rules.sport === 'football') {
    if (p === rules.periods + 3) return 'Penalties';
    if (last.type === 'period_start') return p > rules.periods ? `ET ${p === rules.periods + 1 ? '1st' : '2nd'} half` : p === 1 ? '1st half' : '2nd half';
    return p === 1 ? 'Half time' : p === rules.periods + 1 ? 'ET half time' : p > rules.periods ? 'End of extra time' : 'Full time';
  }
  if (last.type === 'period_start') return p > rules.periods ? (rules.sport === 'basketball' ? `OT${p - rules.periods > 1 ? p - rules.periods : ''}` : `Extra time ${p - rules.periods}`) : rules.sport === 'netball' || rules.sport === 'basketball' ? `Q${p}` : rules.periods === 2 ? (p === 1 ? '1st half' : '2nd half') : `Period ${p}`;
  if (p > rules.periods) return 'End of extra time';
  return p === rules.periods ? 'Full time' : rules.sport === 'basketball' ? (p === 2 ? 'Half time' : `End of Q${p}`) : rules.sport === 'netball' ? ['Quarter time', 'Half time', 'Three-quarter time'][p - 1] ?? `End of Q${p}` : rules.periods === 2 ? 'Half time' : `End of period ${p}`;
}

interface Slot { kickoff: string; venue: string | null; comp: string; label: string; home: string; away: string; tbc: boolean; id: number | null }

/** Everything the page and the screen show, gathered once. */
export function eventData(event: string) {
  const comps = compsOf(event);
  for (const c of comps) advance(c.id);
  const short = new Map(comps.map(c => [c.id, shortName(c)]));
  // Every card and table already says the age group, so "Al Waha Academy U16 Boys" shows as "Al Waha Academy".
  const ageOf = new Map(comps.map(c => [c.id, [c.age_group, c.division].filter(Boolean) as string[]]));
  const trim = (name: string, compId: number) => {
    let n = name;
    for (const w of [...(ageOf.get(compId) ?? [])].reverse()) n = n.replace(new RegExp(`\\s+${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '');
    return n.trim() || name;
  };
  const fx = listFixtures(`c.event = ?`, event);
  for (const f of fx) { f.home = trim(f.home, f.competition_id); f.away = trim(f.away, f.competition_id); }
  const tag = (f: FixtureRow) => [short.get(f.competition_id), f.ko ?? f.pool].filter(Boolean).join(' · ');
  const live = fx.filter(f => f.status === 'live').map(f => { const tl = timeline(f); return { f, s: summary(f, tl), phase: phaseOf(f, tl), tag: tag(f) }; });
  // Next on each pitch: the earliest match not started yet, including knockouts whose teams are still open.
  const upcoming: Slot[] = fx.filter(f => f.status === 'scheduled')
    .map(f => ({ kickoff: f.kickoff, venue: f.venue, comp: short.get(f.competition_id)!, label: f.ko ?? f.pool ?? '', home: f.home, away: f.away, tbc: false, id: f.id }));
  for (const c of comps) for (const m of bracketView(c.id)) if (!m.fixture_id && m.kickoff)
    upcoming.push({ kickoff: m.kickoff, venue: m.venue, comp: short.get(c.id)!, label: m.label, home: trim(m.home, c.id), away: trim(m.away, c.id), tbc: true, id: null });
  upcoming.sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  const livePitches = new Set(live.map(l => l.f.venue));
  const next: Slot[] = [];
  // Matches without a pitch yet only appear under "coming up", unless nothing has a pitch.
  const pitched = upcoming.some(u => u.venue);
  for (const u of upcoming) if (pitched ? u.venue && !next.some(n => n.venue === u.venue) : next.length < 4) next.push(u);
  next.sort((a, b) => String(a.venue ?? '').localeCompare(String(b.venue ?? ''), undefined, { numeric: true }));
  const results = fx.filter(f => f.status === 'submitted')
    .sort((a, b) => String(b.submitted_at ?? b.kickoff).localeCompare(String(a.submitted_at ?? a.kickoff)))
    .map(f => ({ f, s: summary(f), tag: tag(f), extra: playedExtraTime(timeline(f), matchRules(f)) }));
  const sections = comps.map(c => {
    const L = JSON.parse(c.ruleset).league ?? {};
    const pools = poolTables(c.id).map(p => ({ ...p, rows: p.rows.map(r => ({ ...r, team: trim(r.team, c.id) })) }));
    const ko = bracketView(c.id).map(m => ({ ...m, home: trim(m.home, c.id), away: trim(m.away, c.id) }));
    return { c, short: shortName(c), pools, ko, bonus: (L.tryBonusPoints ?? 0) > 0 || (L.losingBonusPoints ?? 0) > 0 };
  });
  const later = upcoming.slice(0, 12);
  return { comps, live, next, later, results, sections, livePitches, total: fx.length, played: results.length };
}

// ---------- Public page ----------

export function tournamentPage(event: string): string {
  const slug = slugOf(event);
  const d = eventData(event);
  const day = (iso: string) => fmtDate(iso);
  const days = [...new Set(all(`SELECT f.kickoff FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE c.event = ? ORDER BY f.kickoff`, event).map(f => day(f.kickoff)))];
  const liveCard = (l: typeof d.live[0]) => html`<a class="tcard live" href="/matches/${l.f.id}">
    <span class="tt">${l.tag}${l.f.venue ? ` · ${l.f.venue}` : ''}</span>
    <span class="tr"><span class="tn">${l.f.home}</span><b>${l.s.home}</b></span><span class="tr"><span class="tn">${l.f.away}</span><b>${l.s.away}</b></span>
    <span class="tp"><span class="badge live">Live</span> ${l.phase}</span></a>`;
  const slotCard = (n: Slot) => {
    const inner = html`<span class="tt">${n.venue ?? 'Pitch to be confirmed'}</span><span class="tk">${fmtTime(n.kickoff)}</span>
      <span class="tr ${n.tbc ? 'tbc' : ''}"><span class="tn">${n.home}</span></span><span class="tr ${n.tbc ? 'tbc' : ''}"><span class="tn">${n.away}</span></span>
      <span class="tp">${n.comp}${n.label ? ` · ${n.label}` : ''}</span>`;
    return n.id ? html`<a class="tcard" href="/matches/${n.id}">${inner}</a>` : html`<div class="tcard">${inner}</div>`;
  };
  return page(event, html`
    <div class="head"><h1>${event}</h1><a class="btn small secondary" href="/t/${slug}/screen">Big screen</a></div>
    <p class="note">${days.join(' · ')}${days.length ? ' · ' : ''}${d.played} of ${d.total} matches played</p>
    <nav class="tabs" aria-label="Age groups">${d.sections.map(s => html`<a href="#c${s.c.id}">${s.short}</a>`)}</nav>
    ${d.live.length ? html`<h2>Live now</h2><div class="tcards">${d.live.map(liveCard)}</div>` : ''}
    ${d.next.length ? html`<h2>Next on each pitch</h2><div class="tcards">${d.next.map(slotCard)}</div>` : ''}
    ${d.results.length ? html`<h2>Latest results</h2><ul class="fixtures tresults">${d.results.slice(0, 8).map(r => html`<li><a href="/matches/${r.f.id}">
      <span class="team h">${r.f.home}</span><span class="sc">${r.s.home}<i>–</i>${r.s.away}</span><span class="team a">${r.f.away}</span>
      <span class="meta">${badge('submitted')} <span class="pooltag">${r.tag}</span>${r.extra ? ' after extra time' : ''}${r.s.pens ? ` · ${r.s.pens.home}–${r.s.pens.away} on penalties` : ''}</span></a></li>`)}</ul>` : ''}
    ${d.sections.map(s => html`<section class="tsection" id="c${s.c.id}">
      <div class="head"><h2>${s.short}${s.c.name !== s.short ? html` <small>${s.c.name}</small>` : ''}</h2><span class="links"><a href="/?c=${s.c.id}">Fixtures</a> · <a href="/table?c=${s.c.id}">Tables</a>${s.ko.length ? html` · <a href="/bracket?c=${s.c.id}">Bracket</a>` : ''}</span></div>
      ${s.pools.length ? html`<div class="tpools">${s.pools.map(p => html`<div><h3>${p.pool.name}</h3>${tableHtml(p.rows, true, s.bonus)}</div>`)}</div>` : ''}
      ${s.ko.length ? bracketHtml(s.ko) : ''}
      ${!s.pools.length && !s.ko.length ? html`<p class="empty">Pools and fixtures not published yet.</p>` : ''}
    </section>`)}
    ${sponsorStrip(event)}`, { live: `/api/version?e=${encodeURIComponent(event)}`, wide: true });
}

/** Events with a tournament page, for links. */
export function eventLinks(): Raw {
  const list = eventList();
  return list.length ? html`<ul class="links">${list.map(e => html`<li><a href="/t/${slugOf(e)}">${e}</a></li>`)}</ul>` : html``;
}

// ---------- Big screen ----------

/**
 * A full-screen page for a TV: panels rotate every few seconds (live and next, each competition's pools,
 * each competition's knockouts, latest results). ?p=now pins the live-and-next panel, ?s= sets seconds per panel.
 */
export function screenPage(event: string, q: { k?: string; p?: string; s?: string }): string {
  const d = eventData(event);
  const secs = Math.min(120, Math.max(5, Number(q.s) || 15));
  const pin = q.p === 'now';
  const big = (l: typeof d.live[0]) => html`<div class="sc-card live">
    <div class="sc-tag">${l.tag}${l.f.venue ? html` · <b>${l.f.venue}</b>` : ''}</div>
    <div class="sc-row"><span>${l.f.home}</span><b>${l.s.home}</b></div><div class="sc-row"><span>${l.f.away}</span><b>${l.s.away}</b></div>
    <div class="sc-phase"><i class="dot"></i>${l.phase}</div></div>`;
  const nextCard = (n: Slot) => html`<div class="sc-card${n.tbc ? ' tbc' : ''}">
    <div class="sc-tag"><b>${n.venue ?? 'Pitch TBC'}</b> · ${n.comp}${n.label ? ` · ${n.label}` : ''}</div>
    <div class="sc-row"><span>${n.home}</span><b class="t">${fmtTime(n.kickoff)}</b></div><div class="sc-row"><span>${n.away}</span></div></div>`;
  const panels: [string, Raw][] = [];
  const shownNext = d.next.filter(n => !d.livePitches.has(n.venue));
  const comingUp = d.later.filter(u => !shownNext.includes(u)).slice(0, 6);
  panels.push(['Live and next', html`<div class="sc-grid">
    ${d.live.map(big)}${shownNext.map(nextCard)}
    ${!d.live.length && !d.next.length ? html`<p class="sc-empty">${d.played ? 'All matches have been played.' : 'No matches scheduled yet.'}</p>` : ''}</div>
    ${comingUp.length ? html`<h3 class="sc-sub">Coming up</h3><div class="sc-list">${comingUp.map(u => html`<div><b>${fmtTime(u.kickoff)}</b> ${u.venue ?? ''} <span class="${u.tbc ? 'tbc' : ''}">${u.home} v ${u.away}</span> <small>${u.comp}${u.label ? ` · ${u.label}` : ''}</small></div>`)}</div>` : ''}`]);
  if (!pin) {
    for (const s of d.sections) {
      if (s.pools.length && s.pools.some(p => p.rows.length)) panels.push([`${s.short}: pools`, html`<div class="sc-pools n${Math.min(s.pools.length, 4)}">${s.pools.map(p => html`<div><h3>${p.pool.name}</h3>${tableHtml(p.rows, true, s.bonus)}</div>`)}</div>`]);
      if (s.ko.length) panels.push([`${s.short}: knockouts`, bracketHtml(s.ko, false)]);
    }
    const sp = screenPanel(event);
    if (sp) panels.push(['Our sponsors', sp]);
    if (d.results.length) panels.push(['Latest results', html`<div class="sc-results">${d.results.slice(0, 10).map(r => html`<div class="sc-res">
      <span class="h">${r.f.home}</span><b>${r.s.home} – ${r.s.away}</b><span class="a">${r.f.away}</span><small>${r.tag}${r.extra ? ' · after extra time' : ''}${r.s.pens ? ` · ${r.s.pens.home}–${r.s.pens.away} pens` : ''}</small></div>`)}</div>`]);
  }
  const keyQ = q.k ? `&k=${encodeURIComponent(q.k)}` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(event)} · Big screen</title><link rel="stylesheet" href="/static/site.css"></head>
<body class="screen"><header class="sc-head"><span class="ball" aria-hidden="true"></span><h1>${esc(event)}</h1>
<span class="sc-title" id="ptitle">${esc(panels[0][0])}</span><span class="sc-clock" id="clock"></span></header>
<main class="sc-main">${panels.map(([t, b], i) => `<section class="sc-panel" data-title="${esc(t)}"${i ? ' hidden' : ''}>${b.v}</section>`).join('')}</main>
<footer class="sc-foot"><span>${sponsorsOf(event).length ? screenStrip(event).v : esc(SITE)}</span><span class="sc-dots">${panels.length > 1 ? panels.map((_, i) => `<i data-i="${i}"></i>`).join('') : ''}</span><span>Live scores from the referees' watches</span></footer>
<script>
(() => {
  const panels = [...document.querySelectorAll('.sc-panel')], dots = [...document.querySelectorAll('.sc-dots i')], title = document.getElementById('ptitle');
  let i = 0; try { i = Number(sessionStorage.getItem('sc-panel')) % panels.length || 0; } catch {}
  function show(n) { i = n % panels.length; panels.forEach((p, k) => p.hidden = k !== i); dots.forEach((d, k) => d.classList.toggle('on', k === i)); title.textContent = panels[i].dataset.title;
    try { sessionStorage.setItem('sc-panel', String(i)); } catch {} }
  show(i);
  if (panels.length > 1) setInterval(() => show(i + 1), ${secs * 1000});
  const clock = document.getElementById('clock');
  const tick = () => clock.textContent = new Intl.DateTimeFormat('en-GB', { timeZone: ${JSON.stringify(TZ)}, hour: '2-digit', minute: '2-digit' }).format(new Date());
  tick(); setInterval(tick, 10000);
  let v; const url = ${JSON.stringify(`/api/version?e=${encodeURIComponent(event)}${keyQ}`)};
  async function check() { try { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) return; const j = await r.json();
    if (v !== undefined && j.v !== v) location.reload(); v = j.v; } catch {} }
  check(); setInterval(check, 5000);
  setTimeout(() => location.reload(), 10 * 60000);   // a fresh page every 10 minutes, so "next" stays current
  document.body.addEventListener('dblclick', () => document.documentElement.requestFullscreen?.().catch(() => {}));
})();
</script></body></html>`;
}
