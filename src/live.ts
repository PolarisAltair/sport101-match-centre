// Live match data for streaming providers (YouTube, Facebook… via OBS, vMix, Singular and the like).
// YouTube takes no score data itself: the provider's production software adds graphics to the video.
// So we offer an overlay page to add as a browser source, and a JSON feed (plus a push stream) for providers
// with their own graphics. Access is by an API key per event, made and withdrawn in the admin.
import { periodText } from './derive.ts';
import { createHash, randomBytes } from 'node:crypto';
import { all, one, run, nowIso } from './db.ts';
import { getFixture, listFixtures, timeline, summary, matchRules, eventMinute, shownName, fullTimeBlown, type FixtureRow, type TimelineEvent } from './derive.ts';
import { matchStats, MATCH_KINDS, COUNT_KINDS, type Block, type MatchKind, type CountKind } from './matchstats.ts';
/** A stats block as the overlay card shows it. */
const overlayBlock = (b: Block) => ({ possession: b.possession, territory: b.territory,
  rows: (Object.keys(MATCH_KINDS) as MatchKind[]).map(k => ({ label: `${MATCH_KINDS[k].label} ${MATCH_KINDS[k].won.toLowerCase()}`,
    home: `${b.counts.home[k].won}/${b.counts.home[k].won + b.counts.home[k].lost}`, away: `${b.counts.away[k].won}/${b.counts.away[k].won + b.counts.away[k].lost}` }))
    .concat((Object.keys(COUNT_KINDS) as CountKind[]).map(k => ({ label: COUNT_KINDS[k].label, home: String(b.tallies.home[k]), away: String(b.tallies.away[k]) }))) });
import { phaseOf } from './tournament.ts';
import { esc } from './html.ts';

// ---------- Keys ----------
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export function createStreamKey(event: string, label: string) {
  const name = String(label ?? '').trim().slice(0, 60);
  if (!name) throw new Error('Name the provider, e.g. "Gulf Sports Media".');
  const key = `s101_${randomBytes(18).toString('base64url')}`;
  run('INSERT INTO stream_keys (event, label, key_hash, key_hint, created_at) VALUES (?,?,?,?,?)', event, name, sha(key), key.slice(-4), nowIso());
  return key;
}
export const streamKeys = (event: string) =>
  all<{ id: number; label: string; key_hint: string; created_at: string; last_used: string | null; revoked_at: string | null }>(
    'SELECT id, label, key_hint, created_at, last_used, revoked_at FROM stream_keys WHERE event = ? ORDER BY revoked_at IS NOT NULL, created_at DESC', event);
export const revokeStreamKey = (event: string, id: number) => run('UPDATE stream_keys SET revoked_at = ? WHERE id = ? AND event = ? AND revoked_at IS NULL', nowIso(), id, event);

// A generous limit per key: an overlay polls every 2 seconds; a push stream is one request.
const hits = new Map<string, { n: number; t: number }>();
export function keyEvent(key: unknown): { event: string } | { error: string; status: number } {
  if (typeof key !== 'string' || key.length < 10 || key.length > 80) return { error: 'missing_key', status: 401 };
  const k = one<{ id: number; event: string; revoked_at: string | null; last_used: string | null }>('SELECT id, event, revoked_at, last_used FROM stream_keys WHERE key_hash = ?', sha(key));
  if (!k || k.revoked_at) return { error: 'invalid_key', status: 401 };
  const now = Date.now(), h = hits.get(key);
  if (!h || now - h.t > 60_000) hits.set(key, { n: 1, t: now }); else if (++h.n > 600) return { error: 'rate_limited', status: 429 };
  if (!k.last_used || now - Date.parse(k.last_used) > 60_000) run('UPDATE stream_keys SET last_used = ? WHERE id = ?', nowIso(), k.id);
  return { event: k.event };
}

// ---------- State of a match ----------
const STOP = new Set(['clock_pause', 'period_end', 'match_end']), START = new Set(['period_start', 'clock_resume']);
const KIND: Record<string, string> = { try: 'Try', conversion: 'Conversion', penalty_goal: 'Penalty goal', drop_goal: 'Drop goal', penalty_try: 'Penalty try', goal: 'Goal', super_shot: 'Super Shot', two: '2 points', three: '3 points', free_throw: 'Free throw' };
const CARD: Record<string, string> = { yellow: 'Yellow card', red20: '20-minute red card', red: 'Red card', warning: 'Warning', caution: 'Caution', suspension: 'Suspension (2 min)', ordered_off: 'Ordered off' };
const SUB: Record<string, string> = { tactical: 'Replacement', injury: 'Injury replacement', hia: 'HIA replacement', blood: 'Blood replacement', return: 'Back on', front_row: 'Front-row replacement' };
/** "#18 on for #6", "#6 back on". */
const subLine = (d: any) => d?.kind === 'return' ? `#${d.on} back on, #${d.off} off` : d?.notReplaced ? `#${d?.off} off, not replaced` : `#${d?.on} on for #${d?.off}`;

/** Everything a graphic needs, with the clock as a reading (ms at a moment) so it can tick on its own. */
export function liveState(f: FixtureRow) {
  const tl = timeline(f), rules = matchRules(f), s = summary(f, tl);
  const setup = [...tl].reverse().find(e => e.type === 'setup')?.data ?? {};
  const name = (e: TimelineEvent) => shownName(e.playerName, f.public_names);
  // The clock: the latest reading, running if the last start/stop was a start.
  const last = tl.at(-1);
  const marker = [...tl].reverse().find(e => START.has(e.type) || STOP.has(e.type));
  const running = f.status === 'live' && !!marker && START.has(marker.type);
  const period = last?.period ?? 0;
  const cards = tl.filter(e => e.type === 'card');
  // Match time runs on across halves: each half's clock starts at 0, so add the lengths of the halves before.
  const lens: number[] = [];
  for (const e of tl) if (e.type === 'period_end') lens[e.period - 1] = e.clockMs;
  const before = (p: number) => lens.slice(0, Math.max(0, p - 1)).reduce((a, b) => a + (b || 0), 0);
  const nowMs = before(period) + (last?.clockMs ?? 0);
  // Temporary replacements still out: HIA counts in real time, blood in match time (as in the referee app).
  const returned = new Set(tl.filter(e => e.type === 'sub' && e.data.kind === 'return').map(e => e.data.ref));
  const tempOff = tl.filter(e => e.type === 'sub' && (e.data.kind === 'hia' || e.data.kind === 'blood') && !returned.has(e.id)).map(e => e.data.kind === 'hia'
    ? { team: e.team, kind: 'hia', off: e.data.off, on: e.data.on, dueAt: new Date(Date.parse(e.at) + rules.hiaMinutes * 60_000).toISOString(), returnsAtMs: null as number | null }
    : { team: e.team, kind: 'blood', off: e.data.off, on: e.data.on, dueAt: null as string | null, returnsAtMs: before(e.period) + e.clockMs + rules.bloodMinutes * 60_000 - before(period) });
  // Cards the referee took back (undone or corrected): shown once as "Card withdrawn".
  const withdrawn = all<{ id: string; data: string; received_at: string }>(`SELECT id, data, received_at FROM match_events WHERE fixture_id = ? AND type = 'void' ORDER BY received_at`, f.id)
    .map(v => { const t = one('SELECT id, team, player, period, clock_ms, data FROM match_events WHERE id = ? AND fixture_id = ? AND type = ?', JSON.parse(v.data || '{}').target, f.id, 'card'); return t && { v, t }; })
    .filter(Boolean).map(x => ({ id: `void-${x!.v.id}`, type: 'card_withdrawn', team: x!.t.team, player: x!.t.player, name: null as string | null,
      minute: eventMinute({ type: 'card', period: x!.t.period, clockMs: x!.t.clock_ms } as TimelineEvent, rules), text: `${CARD[JSON.parse(x!.t.data || '{}').colour] ?? 'Card'} withdrawn`, detail: null as string | null }));
  const binMs = (colour: string) => ((rules.cards as Record<string, { minutes?: number }>)[colour]?.minutes ?? 0) * 60_000;
  return {
    id: f.id, status: f.status, competition: f.competition, event: (one('SELECT event FROM competitions WHERE id = ?', f.competition_id)?.event as string | null) ?? null,
    stage: f.ko ?? f.pool ?? null, pitch: f.venue, kickoff: f.kickoff, format: rules.format,
    phase: phaseOf(f, tl), period, periods: rules.periods, periodMinutes: rules.periodMinutes,
    clock: { running, ms: last?.clockMs ?? 0, at: last?.at ?? null, display: last ? eventMinute(last, rules) : null },
    home: { name: f.home, short: f.home_short, colour: setup.homeColour ?? f.home_colour ?? null, score: s.home, tries: s.homeTries },
    away: { name: f.away, short: f.away_short, colour: setup.awayColour ?? f.away_colour ?? null, score: s.away, tries: s.awayTries },
    cards: cards.map(e => ({ team: e.team, player: e.player, name: name(e), colour: e.data.colour, minute: eventMinute(e, rules) })),
    // Sin bins still running (yellow, 20-minute red), carried across half time. returnsAtMs is on the current
    // half's clock, so a graphic counts down with returnsAtMs minus the clock it shows.
    sinBins: cards.filter(e => binMs(e.data.colour) && before(e.period) + e.clockMs + binMs(e.data.colour) > nowMs)
      .map(e => ({ team: e.team, player: e.player, name: name(e), colour: e.data.colour,
        returnsAtMs: before(e.period) + e.clockMs + binMs(e.data.colour) - before(period) })),
    tempOff,
    events: [...tl.filter(e => ['score', 'card', 'sub', 'period_start', 'period_end', 'match_end'].includes(e.type)).slice(-30).map(e => ({
      id: e.id, type: e.type, team: e.team, player: e.player, name: e.player != null ? name(e) : null, minute: eventMinute(e, rules),
      text: e.type === 'score' ? (e.data.og ? 'Own goal' : `${KIND[e.data.kind] ?? e.data.kind}${e.data.pen ? ' (penalty)' : ''}`) : e.type === 'card' ? CARD[e.data.colour] ?? 'Card' : e.type === 'sub' ? SUB[e.data.kind] ?? 'Replacement'
        : e.type === 'match_end' ? 'Full time' : rules.sport !== 'rugby_union' ? periodText(e.type as 'period_start' | 'period_end', e.period, rules)
        : e.type === 'period_end' ? (e.period < rules.periods ? 'Half time' : 'End of normal time') : e.period === 1 ? 'Kick-off' : 'Restart',
      detail: e.type === 'sub' ? subLine(e.data) : null,
    })), ...withdrawn.slice(-10)],
    // Match stats (possession and territory): the overlay shows them at half time and full time.
    stats: (() => { const m = matchStats(f, tl); return m ? { show: m.show, full: overlayBlock(m.full), half: m.halves[1] ? overlayBlock(m.halves[1]) : null, version: m.version } : null; })(),
    version: one<{ v: string }>(`SELECT COALESCE(MAX(received_at), '') || ':' || COUNT(*) AS v FROM match_events WHERE fixture_id = ?`, f.id)!.v + ':' + f.status
      + ':' + (one<{ v: string }>(`SELECT COUNT(*) || ':' || COALESCE(MAX(received_at), '') AS v FROM match_stats WHERE fixture_id = ? AND deleted_at IS NULL`, f.id)?.v ?? ''),
    updatedAt: new Date().toISOString(),
  };
}
export type LiveState = ReturnType<typeof liveState>;

/** The match a pitch is showing now: live on it; else the next to start there; else the last to finish. */
export function pitchFixture(event: string, pitch: string): FixtureRow | null {
  const fx = listFixtures(`c.event = ? AND LOWER(TRIM(f.venue)) = LOWER(TRIM(?))`, event, pitch);
  // A match being played; then a match that has just finished (its full-time stats stay on screen until the next
  // match on the pitch kicks off, for up to 3 hours); then the next match; then the last one played.
  const playing = fx.filter(f => f.status === 'live' && !fullTimeBlown(f)).sort((a, b) => b.kickoff.localeCompare(a.kickoff))[0];
  if (playing) return playing;
  const recent = new Date(Date.now() - 3 * 3600_000).toISOString();
  const justDone = fx.filter(f => (f.status === 'live' || (f.status === 'submitted' && String(f.submitted_at ?? '') >= recent)) && f.kickoff >= new Date(Date.now() - 6 * 3600_000).toISOString())
    .sort((a, b) => b.kickoff.localeCompare(a.kickoff))[0];
  if (justDone) return justDone;
  return fx.find(f => f.status === 'live')
    ?? fx.filter(f => f.status === 'scheduled').sort((a, b) => a.kickoff.localeCompare(b.kickoff))[0]
    ?? fx.filter(f => f.status === 'submitted').sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))[0] ?? null;
}
export const eventPitches = (event: string) =>
  all<{ p: string }>(`SELECT DISTINCT TRIM(f.venue) AS p FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE c.event = ? AND f.venue IS NOT NULL AND TRIM(f.venue) != '' ORDER BY p`, event).map(r => r.p);

/** A match the key's event may see, or null. */
export function fixtureForEvent(event: string, id: number) {
  const f = getFixture(id);
  return f && one('SELECT 1 AS k FROM competitions WHERE id = ? AND event = ?', f.competition_id, event) ? f : null;
}

/** The whole event in one call: every pitch with its current match, compactly. */
export function eventState(event: string) {
  return { event, pitches: eventPitches(event).map(p => { const f = pitchFixture(event, p); return { pitch: p, match: f ? liveState(f) : null }; }) };
}

// ---------- The overlay page ----------
/**
 * Transparent page for a browser source (1920x1080). ?match=<id> or ?pitch=<name>; ?delay=<seconds> holds every
 * change back so the graphic matches a delayed video; ?position=top-left|top-right|bottom-left|bottom-right.
 */
export function overlayPage(q: Record<string, string>) {
  const delay = Math.max(0, Math.min(120, Number(q.delay) || 0));
  const pos = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(q.position) ? q.position : 'top-left';
  const src = q.match ? `/api/live/match/${Number(q.match)}` : `/api/live/pitch?pitch=${encodeURIComponent(q.pitch ?? '')}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Sport101 overlay</title>
<style>
html,body{margin:0;background:transparent;font-family:'Inter','Segoe UI',system-ui,sans-serif;color:#fff;overflow:hidden}
#stage{position:absolute;left:0;top:0;width:1920px;height:1080px;transform-origin:0 0}
.bug{position:absolute;${pos.includes('top') ? 'top' : 'bottom'}:40px;${pos.includes('left') ? 'left' : 'right'}:48px;display:flex;flex-direction:column;gap:6px;opacity:0;transition:opacity .4s}
.bug.on{opacity:1}
.row{display:flex;align-items:stretch;height:52px;border-radius:10px;overflow:hidden;box-shadow:0 6px 24px rgba(0,0,0,.35);background:#0b1210}
.team{display:flex;align-items:center;gap:10px;padding:0 14px;font-weight:800;font-size:24px;letter-spacing:.02em;min-width:96px}
.team i{width:8px;align-self:stretch;margin-left:-14px}
.score{display:flex;align-items:center;justify-content:center;min-width:52px;background:#fff;color:#0b1210;font-weight:800;font-size:30px;font-variant-numeric:tabular-nums}
.sep{width:2px;background:#0b1210}
.clock{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 16px;background:#1f8f5f;font-variant-numeric:tabular-nums;min-width:92px}
.clock b{font-size:24px;line-height:1}.clock small{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.9}
.clock.stopped{background:#3a4a43}
.bins{display:flex;gap:6px}
.bin{display:flex;align-items:center;gap:8px;background:#0b1210;border-radius:8px;padding:5px 10px;font-weight:700;font-size:16px;box-shadow:0 4px 16px rgba(0,0,0,.3)}
.bin i{width:12px;height:16px;border-radius:2px;background:#f5c518}.bin.red i{background:#d7263d}.bin.temp b{font-size:12px;letter-spacing:.06em;background:#fff;color:#0b1210;border-radius:4px;padding:2px 6px}
.banner{position:absolute;${pos.includes('top') ? 'top' : 'bottom'}:${pos.includes('top') ? 160 : 160}px;${pos.includes('left') ? 'left' : 'right'}:48px;background:#0b1210;border-radius:10px;padding:12px 18px;
  font-size:26px;font-weight:800;box-shadow:0 6px 24px rgba(0,0,0,.35);transform:translateY(${pos.includes('top') ? '-10px' : '10px'});opacity:0;transition:all .35s;border-left:8px solid #1f8f5f}
.banner.on{opacity:1;transform:none}.banner small{display:block;font-size:16px;font-weight:600;opacity:.85}
.spons{position:absolute;top:40px;${pos === 'top-right' ? 'left' : 'right'}:48px;background:#fff;border-radius:10px;padding:8px 16px;height:72px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;box-shadow:0 6px 24px rgba(0,0,0,.35);opacity:0;transition:opacity .6s}
.stats{position:absolute;left:50%;bottom:70px;width:1080px;margin-left:-540px;background:rgba(11,18,16,.94);border-radius:16px;padding:22px 32px 26px;box-shadow:0 10px 40px rgba(0,0,0,.45);opacity:0;transform:translateY(20px);transition:all .6s}
.stats.on{opacity:1;transform:none}
.stats h3{margin:0 0 12px;text-align:center;font-size:20px;letter-spacing:.14em;color:#3fbf86}
.stats .mh{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:20px;font-size:30px;font-weight:800;margin-bottom:14px}
.stats .mh span:first-child{text-align:right}.stats .mh b{font-size:36px;font-variant-numeric:tabular-nums}
.stats .sb{margin:10px 0}.stats .sb .l{display:grid;grid-template-columns:90px 1fr 90px;align-items:baseline;font-size:20px}
.stats .sb .l b{font-size:30px;font-variant-numeric:tabular-nums}.stats .sb .l b:last-child{text-align:right}.stats .sb .l span{text-align:center;font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.9}
.stats .tr{display:flex;height:14px;border-radius:7px;overflow:hidden;background:#24322c;margin-top:4px}
.stats .rw{display:grid;grid-template-columns:90px 1fr 90px;font-size:22px;padding:7px 0;border-top:1px solid rgba(255,255,255,.12)}
.stats .rw b{font-variant-numeric:tabular-nums}.stats .rw b:last-child{text-align:right}.stats .rw span{text-align:center;opacity:.85}
.spons.on{opacity:1}.spons img{max-height:46px;max-width:240px;object-fit:contain}.spons small{color:#0b1210;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.7}
</style></head><body><div id="stage">
<div class="bug" id="bug"><div class="row"><span class="team"><i id="hc"></i><span id="hn"></span></span><span class="score" id="hs">0</span><span class="sep"></span><span class="score" id="as">0</span>
<span class="team"><i id="ac"></i><span id="an"></span></span><span class="clock" id="ck"><b id="ct">0:00</b><small id="cp"></small></span></div><div class="bins" id="bins"></div></div>
<div class="banner" id="bn"></div><div class="stats" id="ms"></div><div class="spons" id="sp"><small>Sponsored by</small><img id="spi" alt=""></div></div>
<script>
(() => {
  // Laid out for a 1920x1080 frame; scaled to whatever size the streaming app shows the page at (OBS, PRISM on an iPad…).
  const fit = () => { const k = Math.min(innerWidth / 1920, innerHeight / 1080) || 1; document.getElementById('stage').style.transform = 'scale(' + k + ')'; };
  fit(); addEventListener('resize', fit);
  const key = new URLSearchParams(location.search).get('k') || '', delay = ${delay * 1000};
  const src = ${JSON.stringify(src)} + (${JSON.stringify(src)}.includes('?') ? '&' : '?') + 'k=' + encodeURIComponent(key);
  const $ = id => document.getElementById(id), queue = []; let shown = null, seen = new Set(), first = true;
  const mmss = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  function team(el, bar, t) { el.textContent = t.short || t.name; bar.style.background = t.colour || '#888'; }
  function show(st) {
    shown = st; if (!st) { $('bug').classList.remove('on'); return; }
    $('bug').classList.add('on');
    team($('hn'), $('hc'), st.home); team($('an'), $('ac'), st.away);
    $('hs').textContent = st.home.score; $('as').textContent = st.away.score;
    $('cp').textContent = st.status === 'scheduled' ? 'Kick-off' : st.phase;
    stats(st);
    for (const e of st.events) if (!seen.has(e.id)) { seen.add(e.id); if (!first && ['score', 'card', 'sub', 'card_withdrawn'].includes(e.type)) banner(e, st); }
    first = false;
  }
  // Match stats card: at half time (first-half figures) and at full time (the match), until the next match takes over.
  const statsOn = ${q.stats === '0' ? 'false' : 'true'};
  function stats(st) {
    const el = $('ms'), m = st.stats, b = m && m.show ? (m.show === 'half' ? m.half || m.full : m.full) : null;
    if (!statsOn || !b || (!b.possession && !b.territory)) { el.classList.remove('on'); return; }
    const t = x => (st[x].short || st[x].name), c = x => st[x].colour || (x === 'home' ? '#5aa9ff' : '#ffb35a'), e = s => String(s).replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);
    const bar = (label, v) => v ? '<div class="sb"><div class="l"><b>' + v.home + '%</b><span>' + label + '</span><b>' + v.away + '%</b></div><div class="tr"><i style="width:' + v.home + '%;background:' + c('home') + '"></i><i style="width:' + v.away + '%;background:' + c('away') + '"></i></div></div>' : '';
    el.innerHTML = '<h3>' + (m.show === 'half' ? 'HALF-TIME STATS' : 'FULL-TIME STATS') + '</h3>'
      + '<div class="mh"><span>' + e(t('home')) + '</span><b>' + st.home.score + ' – ' + st.away.score + '</b><span>' + e(t('away')) + '</span></div>'
      + bar('Possession', b.possession) + bar('Territory', b.territory)
      + b.rows.map(r => '<div class="rw"><b>' + r.home + '</b><span>' + e(r.label) + '</span><b>' + r.away + '</b></div>').join('');
    el.classList.add('on');
  }
  function banner(e, st) {
    const t = e.team ? st[e.team] : null, b = $('bn');
    b.innerHTML = '<span></span><small></small>'; b.firstChild.textContent = e.text.toUpperCase() + (t ? ' · ' + (t.short || t.name) : '');
    b.lastChild.textContent = [e.detail || (e.player != null ? '#' + e.player + (e.name ? ' ' + e.name : '') : ''), e.minute].filter(Boolean).join(' · ');
    b.style.borderLeftColor = e.type === 'card' ? (e.text.startsWith('Yellow') ? '#f5c518' : '#e5484d') : e.type === 'card_withdrawn' ? '#9aa5a0' : (t?.colour || '#1f8f5f');
    b.classList.add('on'); clearTimeout(banner.t); banner.t = setTimeout(() => b.classList.remove('on'), 7000);
  }
  function tick() {
    const now = Date.now() - delay;
    while (queue.length && queue[0].t <= now) show(queue.shift().st);
    const st = shown; if (!st) return;
    const c = st.clock, ms = c.ms + (c.running && c.at ? Math.max(0, now - Date.parse(c.at)) : 0);
    $('ct').textContent = st.status === 'scheduled' ? new Date(st.kickoff).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' }) : mmss(ms);
    $('ck').classList.toggle('stopped', !c.running);
    const bins = $('bins'); bins.innerHTML = '';
    for (const s of st.sinBins) { const left = s.returnsAtMs - ms; if (left <= 0) continue;
      const d = document.createElement('div'); d.className = s.colour === 'red20' ? 'bin red' : 'bin'; d.innerHTML = '<i></i><span></span>';
      d.lastChild.textContent = (st[s.team].short || st[s.team].name) + ' #' + (s.player ?? '?') + ' · ' + mmss(left); bins.append(d); }
    // HIA (real time) and blood (match time) replacements until the player comes back or the time is up.
    for (const s of st.tempOff || []) { const left = s.kind === 'hia' ? Date.parse(s.dueAt) - Date.now() : s.returnsAtMs - ms; if (left <= 0) continue;
      const d = document.createElement('div'); d.className = 'bin temp'; d.innerHTML = '<b></b><span></span>';
      d.firstChild.textContent = s.kind === 'hia' ? 'HIA' : 'BLOOD';
      d.lastChild.textContent = (st[s.team].short || st[s.team].name) + ' #' + s.off + ' off · ' + mmss(left); bins.append(d); }
  }
  let last = '';
  async function poll() {
    try { const r = await fetch(src, { cache: 'no-store' }); if (r.ok) { const st = await r.json(); const v = st && st.version + ':' + st.id;
      if (v !== last) { last = v; queue.push({ t: Date.now(), st }); } } } catch {}
  }
  poll(); setInterval(poll, 2000); setInterval(tick, 250);
  // Sponsors: one logo at a time in the top corner (opposite the scorebug). The event's settings say what share of
  // the time a logo is on screen and each sponsor's share of that air time (weighted round robin keeps it fair).
  // &sponsors=0 on the link hides them. Settings are re-read every minute.
  if (${q.sponsors === '0' ? 'false' : 'true'}) {
    let feed = null, cw = new Map(), timer = null;
    const load = () => fetch('/api/live/sponsors?k=' + encodeURIComponent(key), { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => { const was = JSON.stringify(feed); feed = j; if (!timer || was !== JSON.stringify(j)) restart(); }).catch(() => {});
    const pick = () => {
      const list = feed.sponsors.filter(s => s.share > 0), total = list.reduce((a, s) => a + s.share, 0); let best = null;
      for (const s of list) { const w = (cw.get(s.logo) || 0) + s.share; cw.set(s.logo, w); if (!best || w > cw.get(best.logo)) best = s; }
      if (best) cw.set(best.logo, cw.get(best.logo) - total); return best;
    };
    function restart() { clearTimeout(timer); timer = null; $('sp').classList.remove('on'); if (feed && feed.on && feed.showPct > 0 && feed.sponsors.length) cycle(); }
    function cycle() {
      const s = pick(); if (!s) return;
      const on = feed.seconds * 1000, off = feed.showPct >= 100 ? 700 : on * (100 - feed.showPct) / feed.showPct;
      const img = $('spi'); img.onload = () => $('sp').classList.add('on'); img.src = s.logo; img.alt = s.name;
      timer = setTimeout(() => { $('sp').classList.remove('on'); timer = setTimeout(cycle, off); }, on);
    }
    load(); setInterval(load, 60000);
  }
})();
</script></body></html>`;
}

/** The provider instructions shown in the admin: ready-made links for this key. */
export function providerLinks(base: string, event: string, key: string) {
  const k = encodeURIComponent(key);
  return { overlayPerPitch: eventPitches(event).map(p => ({ pitch: p, url: `${base}/overlay?pitch=${encodeURIComponent(p)}&k=${k}` })),
    eventJson: `${base}/api/live/event?k=${k}`, pitchJson: `${base}/api/live/pitch?pitch=${encodeURIComponent(eventPitches(event)[0] ?? 'Pitch 1')}&k=${k}` };
}
export { esc };
