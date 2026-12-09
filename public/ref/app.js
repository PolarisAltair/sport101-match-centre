// Referee match app. Runs entirely on the phone: every action is written to
// local storage first, then uploaded in the background whenever there is a
// connection. Uploads are idempotent, so resending is always safe.
'use strict';

// Inside the installed Sport101 Officials app (iPhone/Android), the page sets window.SPORT101_APP = { api, mode }:
// the server's address and which app this is. On the website both come from the address.
const APP = window.SPORT101_APP || null;
const API = APP ? APP.api : '';
const SITE = APP ? APP.api : '';   // links to the website (match pages, reports) need the full address inside the app
// The same app serves the referee (/ref/) and the 4th official (/fourth/), who records the match for the referee.
// Each keeps its own sign-in and match data on the device.
const FOURTH = APP ? APP.mode === 'fourth' : location.pathname.startsWith('/fourth');
const P = FOURTH ? 'rmc4:' : 'rmc:';
const ROLE = FOURTH ? '4th official' : 'Referee';
const LS = {
  get: (k, d = null) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('storage full?', e); } },
  del: k => { try { localStorage.removeItem(k); } catch {} },
};
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = crypto.getRandomValues(new Uint8Array(1))[0] & 15; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const deviceId = LS.get(P + 'device') || (() => { const d = 'phone-' + uuid().slice(0, 8); LS.set(P + 'device', d); return d; })();

const SCORE_LABEL = { try: 'Try', conversion: 'Conversion', penalty_goal: 'Penalty goal', drop_goal: 'Drop goal', penalty_try: 'Penalty try' };
const KICK_LABEL = { conversion: 'Conversion', penalty_goal: 'Penalty kick', drop_goal: 'Drop goal' };
const CARD_LABEL = { yellow: 'Yellow', red20: 'Red 20', red: 'Red', warning: 'Warning', caution: 'Caution', suspension: 'Suspension', ordered_off: 'Ordered off' };
const REASONS = ['Foul play', 'Repeated infringements', 'Dangerous tackle', 'Professional foul', 'Dissent'];

const S = {
  token: LS.get(P + 'token'), official: LS.get(P + 'official'),
  fixtures: LS.get(P + 'fixtures', []), quick: LS.get(P + 'quick', []), view: 'list', fid: LS.get(P + 'current'),
  online: navigator.onLine, authLost: false, syncing: false, lastSync: null, msg: '',
};
if (!S.token) S.view = 'login'; else if (S.fid && LS.get(`${P}match:${S.fid}`)) S.view = LS.get(`${P}match:${S.fid}`).ended ? 'fulltime' : 'match';

// ---------- Match state ----------
const blank = fid => ({ fid, events: [], seq: 0, period: 0, running: false, accMs: 0, since: null, periodLens: [], ended: false, sent: [], rejected: [], alerted: {}, dismissed: {}, submit: null });
const M = () => S.fid ? (LS.get(`${P}match:${S.fid}`) || blank(S.fid)) : null;
const save = m => LS.set(`${P}match:${m.fid}`, m);
const rawFixture = (fid = S.fid) => S.fixtures.find(f => f.id === fid);
const DEFAULT_COLOURS = { home: '#5aa9ff', away: '#ffb35a' };
const defaultSetup = f => ({ format: f.rules.format || '15s', periodMinutes: f.rules.periodMinutes, ...(isNB(f) ? { firstCentre: 'home' } : {}), ...(isCK(f) ? { overs: f.rules.overs || 20, battingFirst: 'home' } : {}),
  homeColour: f.home.colour || DEFAULT_COLOURS.home, awayColour: f.away.colour || DEFAULT_COLOURS.away });
const rulesForFormat = (f, format) => (format !== f.rules.format && f.presets?.[format]) || f.rules;
// The fixture as this match uses it: the referee's setup (7s/15s, half length, jersey colours) applied.
function fixture(fid = S.fid) {
  const f = rawFixture(fid); if (!f) return f;
  const m = LS.get(`${P}match:${f.id}`);
  const su = { ...defaultSetup(f), ...(m?.setup || {}) };
  const base = rulesForFormat(f, su.format), cards = { ...base.cards };
  if (su.yellowMinutes && cards.yellow) cards.yellow = { ...cards.yellow, minutes: su.yellowMinutes };
  if (su.red20Minutes && cards.red20) cards.red20 = { ...cards.red20, minutes: su.red20Minutes };
  return { ...f, setup: su, rules: { ...base, periodMinutes: su.periodMinutes, cards, extraTimeMinutes: f.rules.extraTimeMinutes || (su.format === '7s' ? 5 : 10) },
    home: { ...f.home, colour: su.homeColour }, away: { ...f.away, colour: su.awayColour } };
}
const inkOn = hex => { const n = parseInt(String(hex).slice(1), 16); const r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#111' : '#fff'; };
const clockMs = m => m.accMs + (m.running ? Date.now() - m.since : 0);
const cumBefore = (m, period) => m.periodLens.slice(0, Math.max(0, period - 1)).reduce((a, b) => a + (b || 0), 0);
const cumNow = m => cumBefore(m, m.period) + clockMs(m);
// m.remote: scores, cards and replacements entered by the recorder, when this device only enters replacements.
// Deleted events (void) drop out; an event whose time was changed (retime) takes its latest time and its place in the order.
const live = m => { const v = new Set(m.events.filter(e => e.type === 'void').map(e => e.data.target));
  const t = new Map(m.events.filter(e => e.type === 'retime').map(e => [e.data.target, e.data.clockMs]));
  let own = m.events.filter(e => e.type !== 'void' && e.type !== 'retime' && !v.has(e.id));
  if (t.size) own = own.map(e => t.has(e.id) ? { ...e, clockMs: t.get(e.id), retimed: true } : e).sort((a, b) => a.period - b.period || a.clockMs - b.clockMs || a.seq - b.seq);
  return m.remote?.length ? [...own, ...m.remote].sort((a, b) => a.period - b.period || a.clockMs - b.clockMs) : own; };
// The 4th official while the 5th official records: replacements only, on the recorder's clock.
const repsMode = f => FOURTH && f && f.role === 'fourth' && f.recordedBy === 'fifth';
const pending = m => m.events.filter(e => !m.sent.includes(e.id) && !m.rejected.includes(e.id));

function record(m, type, extra = {}) {
  const e = { id: uuid(), fixtureId: m.fid, seq: m.seq++, type, team: null, player: null, data: {},
    period: Math.max(1, m.period), clockMs: Math.round(clockMs(m)), at: new Date().toISOString(), deviceId, ...extra };
  m.events.push(e); save(m); queueSync();
  return e;
}

function score(m, f) {
  const s = { home: 0, away: 0, ht: 0, at: 0 };
  for (const e of live(m)) if (e.type === 'ball') s[e.team] += (e.data.runs || 0) + (e.data.extraRuns || 0);   // cricket: runs
  else if (e.type === 'score') {
    s[e.team] += f.rules.scoring[e.data.kind] || 0;
    if (e.data.kind === 'try' || e.data.kind === 'penalty_try') e.team === 'home' ? s.ht++ : s.at++;
  }
  return s;
}
function sinBins(m, f) {
  const now = cumNow(m);
  return live(m).filter(e => e.type === 'card' && f.rules.cards[e.data.colour]?.minutes && !m.dismissed[e.id]).map(e => {
    const end = cumBefore(m, e.period) + e.clockMs + f.rules.cards[e.data.colour].minutes * 60000;
    return { e, remaining: end - now };
  });
}
const SUB_LABEL = { tactical: 'Tactical', injury: 'Injury', hia: 'HIA', blood: 'Blood', return: 'Return', front_row: 'Front-row' };
function tempSubs(m, f) {
  const returned = new Set(live(m).filter(e => e.type === 'sub' && e.data.kind === 'return').map(e => e.data.ref));
  const hia = (f.rules.hiaMinutes ?? 12) * 60000, blood = (f.rules.bloodMinutes ?? 15) * 60000;
  return live(m).filter(e => e.type === 'sub' && (e.data.kind === 'hia' || e.data.kind === 'blood') && !m.dismissed[e.id] && !returned.has(e.id))
    .map(e => ({ e, remaining: e.data.kind === 'hia'
      ? Date.parse(e.at) + hia - Date.now()                       // continuous (real) time
      : cumBefore(m, e.period) + e.clockMs + blood - cumNow(m) })); // match time
}
// Shirt numbers on the pitch right now: starters, adjusted by replacements and returns,
// minus anyone sent off or in the sin bin. null when there is no team sheet.
function pitch(m, f, team) {
  const sheet = f[team].sheet;
  if (!sheet.length) return null;
  const on = new Set(sheet.filter(p => p.starter).map(p => p.shirt)), out = new Set();
  for (const e of live(m)) {
    if (e.team !== team) continue;
    if (e.type === 'sub') { on.delete(e.data.off); if (e.data.on != null) on.add(e.data.on); }
    if (e.type === 'card' && (e.data.colour === 'red' || e.data.colour === 'red20') && e.player != null) { on.delete(e.player); out.add(e.player); }
  }
  for (const { e, remaining } of sinBins(m, f)) if (e.team === team && e.data.colour === 'yellow' && remaining > 0) { on.delete(e.player); out.add(e.player); }
  return { on, out, all: sheet.map(p => p.shirt) };
}
const onField = (m, f, team) => pitch(m, f, team)?.on ?? null;
// Who can come on: not on the pitch, not sent off, not in the sin bin.
const offField = (m, f, team) => { const p = pitch(m, f, team); return p && new Set(p.all.filter(n => !p.on.has(n) && !p.out.has(n))); };
// ---------- Front row (Laws 3.15–3.20) ----------
// Front-row players: 1–3, anyone who replaced one of them, and front-row cover brought on after a card.
function frontRow(m, team) {
  const s = new Set([1, 2, 3]);
  const unc = new Set(live(m).filter(e => e.type === 'note' && e.data.kind === 'uncontested').map(e => e.data.ref));   // came on for uncontested scrums: not front-row trained
  for (const e of live(m)) if (e.team === team && e.type === 'sub' && e.data.kind !== 'return' && e.data.on != null && !unc.has(e.id) && (e.data.kind === 'front_row' || s.has(e.data.off))) s.add(e.data.on);
  return s;
}
const frBench = f => f.rules.squad.starters === 15 ? [16, 17, 18] : [];   // 15s: the bench's front-row cover
// Cards to front-row players still to be sorted out: no answer yet, and (yellow) still in the sin bin.
function frPending(m, f) {
  const done = new Set(live(m).filter(e => (e.type === 'sub' && e.data.kind === 'front_row') || (e.type === 'note' && e.data.kind === 'uncontested')).map(e => e.data.ref));
  const bins = new Map(sinBins(m, f).map(b => [b.e.id, b.remaining]));
  return live(m).filter(e => e.type === 'card' && e.player != null && frontRow(m, e.team).has(e.player) && !done.has(e.id) && !(m.fr || {})[e.id]
    && (e.data.colour !== 'yellow' || (bins.get(e.id) ?? 0) > 0));
}
// Front-row cover on for a yellow card: when the sin bin ends, the cover goes off and the nominated player comes back (Law 3.19).
function frCovers(m, f) {
  const returned = new Set(live(m).filter(e => e.type === 'sub' && e.data.kind === 'return').map(e => e.data.ref));
  const bins = new Map(sinBins(m, f).map(b => [b.e.id, b.remaining]));
  return live(m).filter(e => e.type === 'sub' && e.data.kind === 'front_row' && e.data.card === 'yellow' && !returned.has(e.id) && !m.dismissed[e.id])
    .map(e => ({ e, remaining: bins.get(e.data.ref) ?? 0 }));
}
// Uncontested scrums ordered after a front-row card: shown until that card's sin bin ends (red: until dismissed).
// After an HIA or blood replacement: until the front-row player comes back. After an injury or red card: until dismissed.
function frUncontested(m, f) {
  const bins = new Map(sinBins(m, f).map(b => [b.e.id, b]));
  const returned = new Set(live(m).filter(e => e.type === 'sub' && e.data.kind === 'return').map(e => e.data.ref));
  return live(m).filter(e => e.type === 'note' && e.data.kind === 'uncontested' && !m.dismissed[e.id]).filter(e => {
    const c = live(m).find(x => x.id === e.data.ref); if (!c) return true;
    if (c.type === 'card') return c.data.colour !== 'yellow' || (bins.get(c.id)?.remaining ?? 0) > 0;
    return !((c.data.kind === 'hia' || c.data.kind === 'blood') && returned.has(c.id)); });
}
// Front-row players who could come on: the 15s front-row bench and anyone who has played front row, not on the pitch,
// not carded and not replaced for an injury (an injured player may not return, Law 3.21).
function frAvailable(m, f, team) {
  const off = offField(m, f, team) || new Set();
  const injured = new Set(live(m).filter(e => e.team === team && e.type === 'sub' && e.data.kind === 'injury').map(e => e.data.off));
  return [...new Set([...frontRow(m, team), ...frBench(f)])].filter(x => off.has(x) && !injured.has(x)).sort((a, b) => a - b);
}
// 4th official: a front-row player goes off injured, for an HIA or for blood (Laws 3.13–3.18, 3.33).
function frInjSheet(m, f, team, kind, n) {
  const avail = frAvailable(m, f, team), temp = kind !== 'injury', d = `data-team="${team}" data-kind="${kind}" data-off="${n}"`;
  openSheet(`${SUB_LABEL[kind]} · front-row #${n} off`, `<p><b>#${n}</b> is a front-row player: the replacement must be a suitably trained front-row player.</p>
    ${avail.length ? `<p>Front-row players available: <b>${avail.map(x => '#' + x).join(', ')}</b> (marked). A player replaced earlier may come back to play front row (Law 3.33).</p>`
      : `<p class="errbox">No front-row player left on the bench. Check with the team: has a player on the pitch or replaced earlier played front row?</p>`}
    ${numberGrid(f, team, 'sub-ok', `data-kind="${kind}" data-off="${n}"`, { unknown: false, enabled: offField(m, f, team), mark: new Set(avail), note: 'Player coming ON.' })}
    <h3 style="margin-top:14px">No front-row player available</h3>
    <div class="stack"><button class="wide" data-act="fr-inj-unc" ${d}>Uncontested scrums: another player comes on</button>
      ${temp ? '' : `<button class="wide ghost" data-act="fr-inj-none" ${d}>Uncontested scrums: #${n} not replaced (Law 3.17)</button>`}</div>
    <p class="muted small">${temp ? `For an ${kind === 'hia' ? 'HIA' : 'blood'} replacement the team keeps its players: scrums are uncontested until #${n} comes back.`
      : 'Scrums are uncontested, 8 players a side (Law 3.15). Where the competition applies Law 3.17, the player whose injury caused uncontested scrums can\'t be replaced and the team plays a player short.'}</p>`);
}
function frSheet(m, f, card) {
  const t = esc(f[card.team].short || f[card.team].name), yellow = card.data.colour === 'yellow';
  openSheet(`Front row · ${t} #${card.player}`, `<p><b>#${card.player}${playerName(f, card.team, card.player) ? ' ' + esc(playerName(f, card.team, card.player)) : ''}</b> is a front-row player. At the next scrum, ask the ${t} captain: can they still contest scrums with the players on the pitch? (Law 3.16)</p>
    <div class="stack"><button class="primary wide" data-act="fr-ok" data-id="${card.id}">Yes: scrums stay contested</button>
      <button class="wide" data-act="fr-cover" data-id="${card.id}">No: a front-row replacement comes on</button>
      <button class="wide ghost" data-act="fr-unc" data-id="${card.id}">No front-row player left: uncontested scrums</button>
      <button class="wide ghost" data-act="fr-later">Ask at the next scrum</button></div>
    <p class="muted small">The team nominates another player to leave so the front-row replacement can come on. ${yellow ? 'When the sin bin ends, the replacement goes off and the nominated player comes back (Law 3.19).' : 'The nominated player may come back later only as a replacement (Law 3.20).'}</p>`);
}

// One recorder per match: true when another phone or watch is already recording it.
const recordedElsewhere = (m, f) => !!(m?.lockedOut || (f.recorder && f.recorder !== deviceId));
const isTimeOff = m => m.period > 0 && !m.running && m.periodLens[m.period - 1] == null;
// Count up (elapsed) or down (remaining, then +added time). A device preference; display only.
let countDown = LS.get(P + 'countDown', false);
// Extra time (periods after the last regular one) is shorter: 5 minutes each way in 7s, 10 in 15s.
const isExtra = (f, period) => period > f.rules.periods;
// Extra time (and golden try) only in a knockout match that is level at full time; pool and league matches can be drawn.
// A match list from before the server said which matches are knockouts (no knockout field) keeps offering it.
const extraAllowed = (f, m, s) => f.knockout === false ? false : f.knockout === undefined || m.period > f.rules.periods || s.home === s.away;
const periodLen = (f, period) => isExtra(f, period) ? f.rules.extraTimeMinutes : f.rules.periodMinutes;
const periodName = (f, p) => isBB(f) ? bbPeriodName(f, p) : isFB(f) ? fbPeriodName(f, p) : isExtra(f, p) ? `Extra time ${p - f.rules.periods}` : isNB(f) ? `Quarter ${p}` : `Period ${p}`;
const clockText = (ms, f, period) => {
  if (isFB(f)) return fbClockText(ms, f, period);
  if (!countDown) return mmss(ms);
  const left = periodLen(f, period) * 60000 - ms;
  return left >= 0 ? mmss(left + 999) : '+' + mmss(-left);
};
const mmss = ms => { const t = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const minuteOf = (e, f) => {
  const R = f.rules, len = periodLen(f, e.period), n = Math.floor(e.clockMs / 60000);
  const b = isExtra(f, e.period) ? R.periods * R.periodMinutes + (e.period - R.periods - 1) * R.extraTimeMinutes : (e.period - 1) * R.periodMinutes;
  return n >= len ? `${b + len}+${n - len + 1}'` : `${b + n + 1}'`;
};
// For the referee and the scoring official: match time in minutes and seconds (the public pages show the minute).
const periodBase = (f, p) => { const R = f.rules; return isExtra(f, p) ? R.periods * R.periodMinutes + (p - R.periods - 1) * R.extraTimeMinutes : (p - 1) * R.periodMinutes; };
const quarterly = f => isNB(f) || isBB(f);
const stampOf = (e, f) => {
  if (quarterly(f)) return `${e.period > f.rules.periods ? `OT${e.period - f.rules.periods}` : `Q${e.period}`} ${mmss(e.clockMs)}`;
  const len = periodLen(f, e.period) * 60000, b = periodBase(f, e.period) * 60000;
  return e.clockMs > len ? `${mmss(b + len)}+${mmss(e.clockMs - len)}` : mmss(b + e.clockMs);
};
// Events the recorder can delete or re-time until the report is submitted (not the clock's own events).
const EDITABLE = ['score', 'card', 'sub', 'conversion_missed', 'penalty_missed', 'drop_missed', 'shot_missed', 'foul', 'timeout', 'shootout', 'note'];
const canEdit = (m, f, e) => !m.submit && !e.remote && EDITABLE.includes(e.type) && (!repsMode(f) || e.type === 'sub');
/** A line of the match log: time in minutes and seconds; tapping it (before submitting) opens delete / change time. */
const logLi = (e, f, m) => { const t = e.type === 'shootout' ? 'Pens' : stampOf(e, f);
  return canEdit(m, f, e) ? `<button class="li ev ${e.team || ''}" data-act="ev" data-id="${e.id}"><span>${t}${e.retimed ? '<b class="ret" title="Time changed">*</b>' : ''}</span><span>${esc(describe(e, f))}</span><span class="edit" aria-hidden="true">✎</span></button>`
    : `<div class="li ${e.team || ''}"><span>${t}</span><span>${esc(describe(e, f))}</span></div>`; };
// First score in extra time: offer to end the match (golden try). The referee decides; nothing ends by itself.
const goldenSheet = (f, team) => { buzz([300, 100, 300]); openSheet('Golden try', `<p><b>${esc(f[team].name)}</b> scored in extra time. The first score wins: the match ends now.</p>
  <button class="danger big wide" data-act="end-match-ok">Full time: ${esc(f[team].short || f[team].name)} win</button>
  <button class="ghost wide" data-act="close">Play on</button>`); };
const playerName = (f, team, n) => f[team].sheet.find(p => p.shirt === n)?.name;

// ---------- Alerts ----------
let audio;
function buzz(pattern = [300, 120, 300, 120, 300]) {
  try { navigator.vibrate?.(pattern); } catch {}
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    pattern.filter((_, i) => i % 2 === 0).forEach((d, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 1100; o.connect(g); g.connect(audio.destination);
      const t = audio.currentTime + i * 0.42; g.gain.setValueAtTime(0.25, t); o.start(t); o.stop(t + d / 1000);
    });
  } catch {}
}
let wake;
async function keepAwake(on) {
  try { if (on && !wake && 'wakeLock' in navigator) wake = await navigator.wakeLock.request('screen'); if (!on && wake) { await wake.release(); wake = null; } } catch {}
}
document.addEventListener('visibilitychange', () => { wake = null; const m = M(); if (document.visibilityState === 'visible' && m?.running) keepAwake(true); });

// ---------- API ----------
async function api(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: `Bearer ${S.token}` } : {}) } });
  if (r.status === 401 && S.token) { S.authLost = true; render(); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || r.statusText), { status: r.status, body });
  return body;
}
async function loadFixtures() {
  try {
    S.fixtures = await api('/api/fixtures' + (FOURTH ? '?as=fourth' : '')); LS.set(P + 'fixtures', S.fixtures); S.online = true;
    api('/api/profile').then(p => { S.profile = p; LS.set(P + 'profile', p); render(true); }).catch(() => {});
    // Disciplinary reports to write (referees), and appointments to accept or decline (every official).
    api('/api/reports/due').then(r => { if (!FOURTH) S.reportsDue = r.due; S.answersDue = r.answers || 0; render(true); }).catch(() => {});
    if (!FOURTH) {
      // Matches recorded on the watch without a fixture: only this referee (and referee managers) see them.
      api('/api/quick-matches').then(r => { S.quick = r; LS.set(P + 'quick', r); render(true); }).catch(() => {});
    }
    // Forget finished-and-uploaded or removed matches that are no longer assigned.
    for (const k of Object.keys(localStorage).filter(k => k.startsWith(P + 'match:'))) {
      const m = LS.get(k);
      if (m && !S.fixtures.some(f => f.id === m.fid) && !pending(m).length) LS.del(k);
    }
  } catch (e) { if (!e.status) S.online = false; }
  render();
}

let syncTimer;
const queueSync = () => { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 300); };
async function sync() {
  if (S.syncing || !S.token || S.authLost) return;
  if (!navigator.onLine) { S.online = false; return; } // no point trying; the 'online' event restarts us
  S.syncing = true;
  try {
    const keys = Object.keys(localStorage).filter(k => k.startsWith(P + 'match:'));
    for (const k of keys) {
      const m = LS.get(k); if (!m) continue;
      try { await syncMatch(k, m); }
      catch (e) {
        // The match was removed or reassigned on the server (e.g. a demo reset): forget the local copy.
        if (e.status === 404 || e.status === 403) { LS.del(k); if (S.fid === m.fid) { S.fid = null; LS.del(P + 'current'); S.view = 'list'; } continue; }
        throw e;
      }
    }
    S.online = true; S.lastSync = Date.now();
  } catch (e) { if (!e.status) S.online = false; }
  finally { S.syncing = false; render(true); }
}

async function syncMatch(k, m) {
      const batch = pending(m).slice(0, 200).map(({ ...e }) => e);
      if (batch.length) {
        const r = await api(`/api/fixtures/${m.fid}/events`, { method: 'POST', body: JSON.stringify({ events: batch }) });
        const fresh = LS.get(k); // re-read: the referee may have tapped while we were uploading
        fresh.sent = [...new Set([...fresh.sent, ...r.accepted])];
        fresh.rejected = [...new Set([...fresh.rejected, ...r.rejected.map(x => x.id)])];
        if (r.rejected.some(x => x.reason === 'other_device')) fresh.lockedOut = true;
        if (r.rejected.length) console.warn('rejected', r.rejected);
        LS.set(k, fresh);
      }
      const now = LS.get(k);
      if (now.submit?.state === 'pending' && !pending(now).length) {
        const r = await api(`/api/fixtures/${now.fid}/submit`, { method: 'POST', body: JSON.stringify({ notes: now.submit.notes, expectedEvents: now.sent.length, manual: !!now.manual }) });
        now.submit = { ...now.submit, state: 'done', reportUrl: r.reportUrl, at: new Date().toISOString() }; LS.set(k, now);
      }
}
setInterval(sync, 5000);
addEventListener('online', () => { S.online = true; sync(); render(true); });
addEventListener('offline', () => { S.online = false; render(true); });

// ---------- Views ----------
const $app = document.getElementById('app'), $sheet = document.getElementById('sheet');
// Typing in a form marks the screen as being edited, so background refreshes leave it alone until it's saved or left.
$app.addEventListener('input', () => { if (S.view !== 'match' && S.view !== 'list') S.dirty = S.view; });
$app.addEventListener('change', () => { if (S.view !== 'match' && S.view !== 'list') S.dirty = S.view; });
function syncBadge(m) {
  const n = m ? pending(m).length : Object.keys(localStorage).filter(k => k.startsWith(P + 'match:')).reduce((a, k) => a + pending(LS.get(k)).length, 0);
  const cls = n ? (S.online ? 'busy' : 'off') : 'ok';
  const txt = n ? `${n} to upload${S.online ? '' : ' · offline'}` : (S.online ? 'All uploaded' : 'Offline · saved on phone');
  return `<span class="sync ${cls}">${txt}</span>`;
}

function viewLogin() {
  return `<div class="pad center-col">
    <div class="logo"><img src="icon.svg" alt=""><h1>${ROLE === 'Referee' ? 'Referee or umpire' : '4th Official'}</h1><p>UAE Match Centre · rugby, netball, basketball, football and cricket</p>
      ${FOURTH ? '<p class="muted small">Record the match for the referee: time, scores, cards and replacements. Sign in with your official email and PIN.</p>' : ''}</div>
    <form id="login" class="stack">
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="current-password" required></label>
      ${S.msg ? `<p class="err">${esc(S.msg)}</p>` : ''}
      <button class="primary big">Sign in</button>
    </form>
    ${APP ? `<button class="wide ghost" data-act="switch-app">← Not a ${FOURTH ? '4th or 5th official' : 'referee'}? Choose again</button>`
      : `<p class="small"><a href="/">← Match Centre home</a></p>`}</div>`;
}

function viewList() {
  const fmt = iso => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // Officials of more than one sport: a sport filter above the list (kept on the phone).
  const sportOf = f => (f.rules && f.rules.sport) || 'rugby';
  const SPORT = { rugby: 'Rugby', netball: 'Netball', basketball: 'Basketball', football: 'Football', cricket: 'Cricket' };
  const sports = [...new Set(S.fixtures.map(sportOf))];
  const pick = sports.length > 1 && sports.includes(LS.get(`${P}sport`)) ? LS.get(`${P}sport`) : 'all';
  const chips = sports.length > 1 ? `<div class="chips" role="group" aria-label="Sport">${['all', ...sports].map(sp => `<button class="chip${sp === pick ? ' on' : ''}" data-act="sport" data-v="${sp}" aria-pressed="${sp === pick}">${sp === 'all' ? 'All' : SPORT[sp] || sp}</button>`).join('')}</div>` : '';
  const rows = S.fixtures.filter(f => pick === 'all' || sportOf(f) === pick).map(f => {
    const m = LS.get(`${P}match:${f.id}`);
    const state = f.role === 'coach' ? `You are the referee coach${f.referee ? ` · Referee ${f.referee}` : ''}`
      : f.role === 'ar1' || f.role === 'ar2' ? `You are ${f.role.toUpperCase()}${f.referee ? ` · Referee ${f.referee}` : ''}`
      : repsMode(f) ? `You enter replacements · the 5th official${f.recorderName ? ', ' + f.recorderName + ',' : ''} records`
      : f.recordedBy !== (FOURTH ? f.role : 'referee') ? `Recorded by the ${recName(f)}${f.recorderName ? ', ' + f.recorderName : ''}`
      : recordedElsewhere(m, f) && !m?.period ? 'Being recorded on another device' : m?.submit?.state === 'done' || f.status === 'submitted' ? 'Report submitted' : m?.ended ? 'Full time · not submitted' : m?.period ? 'In progress' : (f.home.sheet.length && f.away.sheet.length ? 'Team sheets ready' : 'Team sheets missing');
    const ask = f.answer === 'pending' ? '<b class="asktag">Accept or decline</b> · ' : '';
    return `<button class="fx" data-act="open" data-id="${f.id}">
      <span class="when">${esc(fmt(f.kickoff))}</span>
      <span class="teams">${esc(f.home.name)} <i>v</i> ${esc(f.away.name)}</span>
      <span class="sub">${ask}${isNB(f) ? '<b class="sporttag">Netball</b> · ' : isBB(f) ? '<b class="sporttag bb">Basketball</b> · ' : isFB(f) ? '<b class="sporttag fb">Football</b> · ' : isCK(f) ? '<b class="sporttag ck">Cricket</b> · ' : ''}${esc(f.venue || '')} · ${esc(state)}${FOURTH ? ` · You are ${f.role === 'fifth' ? '5th' : '4th'} official${f.referee ? ` · Referee ${esc(f.referee)}` : ''}` : ''}</span></button>${devLink(f)}`;
  }).join('');
  const planDue = FOURTH ? [] : S.fixtures.filter(f => f.gamePlan?.required && !f.gamePlan.done && f.status === 'scheduled');
  return `<header class="bar"><div><b>${esc(S.official?.name || '')}</b>${FOURTH ? ' <span class="role">4th official</span>' : ''}${syncBadge()}</div>
      <button class="ghost" data-act="menu">⋯</button></header>
    <div class="pad">${S.answersDue ? `<button class="warnbox wide left" data-act="reports" data-next="/reports/appointments"><b>${S.answersDue} appointment${S.answersDue === 1 ? '' : 's'} to accept or decline</b><br>League matches are answered one by one, tournaments once for the whole tournament. Tap to answer.</button>` : ''}${S.profile && !S.profile.complete ? `<button class="warnbox wide left" data-act="profile"><b>Add your home address</b><br>The referee manager needs it, and your home emirate, for your match fees. Tap to open My profile.</button>` : ''}${S.reportsDue ? `<button class="warnbox wide left" data-act="reports"><b>${S.reportsDue} disciplinary report${S.reportsDue === 1 ? '' : 's'} to complete</b><br>World Rugby asks for a report on every card, within 2 hours of the match. Tap to open.</button>` : ''}
${(S.profile?.certs || []).map(c => `<button class="warnbox wide left" data-act="reports" data-next="/reports/certificates"><b>${esc(c.qualification)} ${c.daysLeft < 0 ? `expired ${-c.daysLeft} day${c.daysLeft === -1 ? '' : 's'} ago` : c.daysLeft === 0 ? 'expires today' : c.daysLeft === 1 ? 'expires tomorrow' : `expires in ${c.daysLeft} days`}</b><br>Renew your World Rugby certificate and add the new one. Tap to open My certificates.</button>`).join('')}
${planDue.map(f => `<button class="warnbox wide left" data-act="reports" data-next="/reports/game-plan/${f.id}"><b>Game plan required: ${esc(f.home.name)} v ${esc(f.away.name)}</b><br>This competition asks for your game plan before the match. Tap to write it.</button>`).join('')}
      <h2>${FOURTH ? 'Your matches as 4th or 5th official' : 'Your matches'}</h2>
      ${chips}
      ${rows || `<p class="muted">${FOURTH ? 'No matches where you are the 4th or 5th official.' : 'No matches assigned to you.'} Pull to refresh or ask the referee manager.</p>`}
      <button class="ghost wide" data-act="refresh">Refresh list</button>
      ${S.quick.length ? `<h2>Unscheduled matches</h2><p class="muted small">Started on your watch with no fixture. Only you and the referee managers see these.</p>
        ${S.quick.map(q => `<button class="fx" data-act="quick" data-id="${q.id}">
          <span class="when">${esc(fmt(q.started_at))} · ${esc(q.format)}</span>
          <span class="teams">${dot(q.home_colour)}${esc(q.home)} <b>${q.home_score}–${q.away_score}</b> ${dot(q.away_colour)}${esc(q.away)}</span>
          <span class="sub">${q.cards ? `${q.cards} card${q.cards === 1 ? '' : 's'}` : 'No cards'}${q.notes ? ' · ' + esc(q.notes) : ''}</span></button>`).join('')}` : ''}</div>`;
}

// Game plan (the referee) and performance review (the referee coach): on the referee web pages, opened signed in.
const devLink = f => FOURTH ? '' : f.role === 'referee' ? `<button class="ghost small wide devlink" data-act="reports" data-next="/reports/game-plan/${f.id}">${f.gamePlan?.done ? 'Game plan ✓' : f.gamePlan?.required ? 'Write the game plan (required)' : 'Game plan'}${f.reviewShared ? ' · Coach review ready' : ''}</button>`
  : f.role === 'coach' ? `<button class="ghost small wide devlink" data-act="reports" data-next="/reports/review/${f.id}">Performance review (live or from video)</button>` : '';
const recName = f => ({ referee: 'referee', fourth: '4th official', fifth: '5th official' })[f.recordedBy] || 'referee';
const dot = c => /^#[0-9a-f]{6}$/i.test(c || '') ? `<span class="dot" style="background:${c}"></span>` : '';

function viewMatch() {
  const m = M(), f = fixture();
  if (!f) return `<div class="pad"><p>This match is no longer on your list.</p><button data-act="back">Back</button></div>`;
  if (f.role === 'ar1' || f.role === 'ar2' || f.role === 'coach') return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge()}</header>${voiceBar(f)}<div class="pad">
    <div class="okbox"><b>${f.role === 'coach' ? `You are the referee coach for this match${f.referee ? `, coaching ${esc(f.referee)}` : ''}.` : `You are assistant referee ${f.role === 'ar1' ? '1' : '2'} for this match.`}</b>
      The ${recName(f)}${f.recorderName ? `, ${esc(f.recorderName)},` : ''} records it.</div>
    <p><b>${esc(f.home.name)}</b> v <b>${esc(f.away.name)}</b></p>
    <p class="muted">${esc(f.venue || '')}${venueLink(f)}<br>Referee ${esc(f.referee || '—')} · AR1 ${esc(f.ar1 || '—')} · AR2 ${esc(f.ar2 || '—')}${f.fourthOfficial ? ` · 4th ${esc(f.fourthOfficial)}` : ''}${f.fifthOfficial ? ` · 5th ${esc(f.fifthOfficial)}` : ''}${f.coach ? ` · Coach ${esc(f.coach)}` : ''}</p>
    <a class="wide" href="${SITE}/matches/${f.id}" target="_blank" rel="noopener">Open live match page</a></div>`;
  if (repsMode(f)) return viewReps(m, f);
  if (f.recordedBy !== (FOURTH ? f.role : 'referee')) return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge()}</header>${voiceBar(f)}<div class="pad">
    <div class="okbox"><b>The ${recName(f)}${f.recorderName ? `, ${esc(f.recorderName)},` : ''} records this match</b> on their phone or tablet: time, scores, cards and replacements.
      ${FOURTH ? `You are the ${f.role === 'fifth' ? '5th' : '4th'} official for this match.` : 'You referee; your card reports are still yours to write after the match.'}</div>
    <p class="muted">${esc(f.home.name)} v ${esc(f.away.name)} · ${esc(f.venue || '')}${venueLink(f)}</p>
    <a class="wide" href="${SITE}/matches/${f.id}" target="_blank" rel="noopener">Open live match page</a></div>`;
  if (recordedElsewhere(m, f)) {
    const lockBox = `<div class="warnbox"><b>This match is being recorded on another device</b> (for example the referee's watch).
      Anything tapped here will not count, so nothing is recorded twice. If the referee has switched devices, ask the league admin to release the match.</div>`;
    if (!m.period) return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header><div class="pad">${lockBox}
      <p class="muted">Follow the live score on the website.</p><a class="wide" href="${SITE}/matches/${f.id}" target="_blank" rel="noopener">Open live match page</a></div>`;
    S.lockBanner = lockBox;
  } else S.lockBanner = '';
  if (isNB(f)) return nbView(m, f);   // netball: its own scoring screen (netball.js)
  if (isBB(f)) return bbView(m, f);   // basketball (basketball.js)
  if (isFB(f)) return fbView(m, f);   // football (football.js)
  if (isCK(f)) return ckView(m, f);   // cricket (cricket.js)
  const s = score(m, f), bins = sinBins(m, f);
  const pmax = periodLen(f, Math.max(1, m.period)) * 60000, c = clockMs(m);
  const recent = live(m).filter(e => !['clock_pause', 'clock_resume', 'setup'].includes(e.type)).slice(-4).reverse();
  const before = m.period === 0, between = !m.running && m.periodLens[m.period - 1] != null;
  const noScore = before || between ? 'disabled' : '';
  const side = t => `<div class="col ${t}">
      <div class="nm">${esc(f[t].short || f[t].name)}</div>
      <div class="pts">${s[t]}</div><div class="tr">${(n => `${n} ${n === 1 ? 'try' : 'tries'}`)(t === 'home' ? s.ht : s.at)}</div>
      <button class="act try" data-act="try" data-team="${t}" ${noScore}>Try</button>
      <div class="row2"><button class="act" data-act="pen" data-team="${t}" ${noScore}>Pen</button>
        <button class="act" data-act="score" data-kind="drop_goal" data-team="${t}" ${noScore}>Drop</button></div>
      <div class="row2"><button class="act card-btn" data-act="card" data-team="${t}" ${before ? 'disabled' : ''}>Card</button>
        <button class="act" data-act="sub" data-team="${t}" ${before ? 'disabled' : ''}>Sub</button></div>
      <button class="act small" data-act="score" data-kind="penalty_try" data-team="${t}" ${noScore}>Penalty try</button>
    </div>`;
  const teamVars = `<style>:root{--home:${f.home.colour};--away:${f.away.colour};--home-ink:${inkOn(f.home.colour)};--away-ink:${inkOn(f.away.colour)}}</style>`;
  return `${teamVars}<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header>${voiceBar(f)}${S.lockBanner ? `<div class="pad">${S.lockBanner}</div>` : ''}
    ${before ? setupBar(f) : ''}
    ${before && !m.events.length ? `<button class="setupbar manualbar" data-act="manual-open"><span><b>No signal or no watch?</b><small>Enter the result after the match: scores and cards</small></span><span class="sws">›</span></button>` : ''}
    <section class="clock ${m.running ? 'run' : ''} ${c >= pmax ? 'over' : ''}">
      <div class="per">${before ? `Not started · ${f.rules.format} · ${f.rules.periodMinutes}-min halves` : between ? `End of ${periodName(f, m.period).toLowerCase()}` : !m.running ? `<span class="off">Time off</span> · ${periodName(f, m.period)}` : isExtra(f, m.period) ? `${periodName(f, m.period)} · ${f.rules.extraTimeMinutes} min` : `Period ${m.period} of ${f.rules.periods}`}</div>
      <div id="clock" class="time" data-act="clockdir-flip" title="Tap to count ${countDown ? 'up' : 'down'}">${clockText(c, f, m.period)}</div>
      <div class="dir">${countDown ? 'Counting down' : 'Counting up'} · tap clock to switch</div>
      ${before ? `<button class="primary big" data-act="start-period">Kick-off</button>`
        : between ? (isExtra(f, m.period + 1) && !extraAllowed(f, m, s)
            ? `<div class="row2"><button class="danger big" data-act="end-match">Full time</button></div>${m.period === f.rules.periods && s.home === s.away ? `<p class="muted small">Level at full time. ${f.knockout === false ? 'This is a pool or league match: the draw stands, no extra time.' : ''}</p>` : ''}`
            : `<div class="row2"><button class="primary" data-act="start-period">${isExtra(f, m.period + 1) ? `Start extra time${m.period + 1 > f.rules.periods + 1 ? ` ${m.period + 1 - f.rules.periods}` : ''} (${f.rules.extraTimeMinutes} min)` : `Start period ${m.period + 1}`}</button><button class="danger" data-act="end-match">Full time</button></div>`
          + (m.period === f.rules.periods && s.home === s.away ? `<p class="muted small">Level at full time in a knockout match: start extra time, ${f.rules.extraTimeMinutes} minutes each way. The first score wins (golden try).</p>` : ''))
        : `<div class="row2"><button class="${m.running ? 'timeoff' : 'primary'} big" data-act="toggle">${m.running ? 'Time off' : 'Time on'}</button>
             <button class="ghost" data-act="end-period">End period</button></div>`}
    </section>
    <div id="bins">${binsHtml(bins, f, tempSubs(m, f))}</div>
    ${FOURTH && f.role === 'fifth' && f.fourthOfficial ? `<p class="muted small pad0">${esc(f.fourthOfficial)} (4th official) enters replacements on their phone; they show here. Use Sub only if they can't.</p>` : ''}
    <section class="cols">${side('home')}${side('away')}</section>
    <section class="log"><div class="loghead"><h3>Recent</h3>${recent.some(e => ['score', 'card', 'sub', 'conversion_missed', 'penalty_missed', 'drop_missed'].includes(e.type)) ? `<button class="ghost small" data-act="undo">Undo last</button>` : ''}</div>
      ${recent.map(e => logLi(e, f, m)).join('') || '<p class="muted">Nothing yet.</p>'}
      ${recent.some(e => canEdit(m, f, e)) ? '<p class="muted small">Tap an event to delete it or change its time.</p>' : ''}
    </section>`;
}

// Match setup lives on its own screen; the match screen shows a one-line summary that opens it.
// ---------- Result entered after the match: totals per team and the cards, no live clock ----------
const MANUAL_KINDS = [['try', 'Tries'], ['conversion', 'Conversions'], ['penalty_goal', 'Penalty goals'], ['penalty_try', 'Penalty tries'], ['drop_goal', 'Drop goals']];
const manualKinds = f => isFB(f) ? [['goal', 'Goals']] : isBB(f) ? [['two', '2-point baskets'], ['three', '3-point baskets'], ['free_throw', 'Free throws']] : isNB(f) ? [['goal', 'Goals'], ...(f.rules.superShot ? [['super_shot', 'Super Shots']] : [])] : MANUAL_KINDS;
const manualDraft = m => m.manualDraft || { home: {}, away: {}, cards: [] };
function manualScore(f, d) {
  const pts = side => manualKinds(f).reduce((a, [k]) => a + (d[side][k] || 0) * (f.rules.scoring[k] || 0), 0);
  return { home: pts('home'), away: pts('away') };
}
function viewManual() {
  const m = M(), f = fixture();
  if (!f || m.period > 0) { S.view = f ? 'match' : 'list'; return f ? viewMatch() : viewList(); }
  const d = manualDraft(m), sc = manualScore(f, d);
  const side = t => `<section class="mteam"><h3><span class="sw" style="background:${f[t].colour}"></span>${esc(f[t].name)} <b class="mpts">${sc[t]}</b></h3>
    ${manualKinds(f).map(([k, label]) => `<div class="setrow"><span>${label} <small class="muted">${f.rules.scoring[k]} pts</small></span><div class="seg">
      <button data-act="manual-inc" data-team="${t}" data-kind="${k}" data-d="-1" aria-label="One fewer ${label.toLowerCase()} for ${esc(f[t].name)}">−</button>
      <b class="halfv">${d[t][k] || 0}</b>
      <button data-act="manual-inc" data-team="${t}" data-kind="${k}" data-d="1" aria-label="One more ${label.toLowerCase()} for ${esc(f[t].name)}">+</button></div></div>`).join('')}</section>`;
  const player = (t, n) => { const p = f[t].sheet.find(x => x.shirt === n); return p ? `${n} ${p.name}` : `No. ${n}`; };
  return `<header class="bar"><button class="ghost" data-act="manual-close">‹ Match</button><b>Result after the match</b></header>
    <div class="pad"><p class="muted small">For a match recorded on paper. Enter each team's scores and every card; the score is worked out from the laws (${esc(f.setup.format)}).</p>
      <div class="final"><div>${esc(f.home.name)}</div><div class="fs">${sc.home} – ${sc.away}</div><div>${esc(f.away.name)}</div></div></div>
    ${side('home')}${side('away')}
    <div class="pad"><h3>Cards</h3>
      ${d.cards.length ? d.cards.map((c, i) => `<div class="li availli"><span><span class="card ${c.colour}"></span> ${esc(CARD_LABEL[c.colour] || c.colour)}${c.minute ? ` · ${c.minute}'` : ''}</span>
        <span>${esc(f[c.team].name)}: ${esc(player(c.team, c.player))} <button class="ghost small" data-act="manual-card-del" data-i="${i}" aria-label="Remove this card">Remove</button></span></div>`).join('') : '<p class="muted">No cards.</p>'}
      <button class="wide" data-act="manual-card">Add a card</button>
      <button class="primary big wide" data-act="manual-done">Review and finish</button></div>`;
}

function setupBar(f) {
  const su = f.setup, r = f.rules;
  if (isFB(f)) return fbSetupBar(f);
  if (isCK(f)) return ckSetupBar(f);
  if (isBB(f)) return `<button class="setupbar" data-act="setup-open"><span><b>Match setup</b><small>${su.periodMinutes}-min quarters · ${countDown ? 'count down' : 'count up'}</small></span>
    <span class="sws"><span class="sw" style="background:${f.home.colour}"></span><span class="sw" style="background:${f.away.colour}"></span>›</span></button>`;
  if (isNB(f)) return `<button class="setupbar" data-act="setup-open"><span><b>Match setup</b><small>${su.periodMinutes}-min quarters · first centre pass ${esc(f[su.firstCentre === 'away' ? 'away' : 'home'].short || f[su.firstCentre === 'away' ? 'away' : 'home'].name)} · ${countDown ? 'count down' : 'count up'}</small></span>
    <span class="sws"><span class="sw" style="background:${f.home.colour}"></span><span class="sw" style="background:${f.away.colour}"></span>›</span></button>`;
  return `<button class="setupbar" data-act="setup-open"><span><b>Match setup</b><small>${esc(su.format)} · ${su.periodMinutes}-min halves · sin bin ${r.cards.yellow?.minutes ?? '–'} min · ${countDown ? 'count down' : 'count up'}</small></span>
    <span class="sws"><span class="sw" style="background:${f.home.colour}"></span><span class="sw" style="background:${f.away.colour}"></span>›</span></button>`;
}
function viewSetup() {
  const m = M(), f = fixture();
  if (!f || m.period > 0) { S.view = f ? 'match' : 'list'; return f ? viewMatch() : viewList(); }
  return `<header class="bar"><button class="ghost" data-act="setup-close">‹ Match</button><b>Match setup</b></header>
    <div class="pad"><p class="muted small">${esc(f.home.name)} v ${esc(f.away.name)}. Set before kick-off; it can't change once the match starts.</p></div>
    ${setupHtml(f)}
    <div class="pad"><button class="primary big wide" data-act="setup-close">Done</button></div>`;
}

function setupHtml(f) {
  if (isNB(f)) return nbSetupHtml(f);
  if (isBB(f)) return bbSetupHtml(f);
  if (isFB(f)) return fbSetupHtml(f);
  if (isCK(f)) return ckSetupHtml(f);
  const su = f.setup, r = f.rules;
  const yellow = r.cards.yellow?.minutes;
  const fmtBtn = v => `<button class="${su.format === v ? 'primary' : ''}" data-act="fmt" data-v="${v}">${v}</button>`;
  const swatch = t => `<button class="swatchbtn" data-act="colour" data-team="${t}">
      <span class="sw" style="background:${f[t].colour}"></span><span>${esc(f[t].short || f[t].name)}</span></button>`;
  return `<section class="setup"><h3>Match setup</h3>
    <div class="setrow"><span>Laws</span><div class="seg">${fmtBtn('15s')}${fmtBtn('7s')}</div></div>
    <div class="setrow"><span>Half length</span><div class="seg"><button data-act="half" data-d="-1">−</button>
      <b class="halfv">${su.periodMinutes} min</b><button data-act="half" data-d="1">+</button></div></div>
    <div class="setrow"><span>Sin bin (yellow)</span><div class="seg"><button data-act="card-min" data-c="yellow" data-d="-1">−</button>
      <b class="halfv">${yellow} min</b><button data-act="card-min" data-c="yellow" data-d="1">+</button></div></div>
    ${r.cards.red20 ? `<div class="setrow"><span>20-min red</span><div class="seg"><button data-act="card-min" data-c="red20" data-d="-1">−</button>
      <b class="halfv">${r.cards.red20.minutes} min</b><button data-act="card-min" data-c="red20" data-d="1">+</button></div></div>` : ''}
    <div class="setrow"><span>Clock</span><div class="seg">
      <button class="${countDown ? '' : 'primary'}" data-act="clockdir" data-v="up">Count up</button>
      <button class="${countDown ? 'primary' : ''}" data-act="clockdir" data-v="down">Count down</button></div></div>
    <div class="setrow"><span>Jersey colours</span><div class="seg">${swatch('home')}${swatch('away')}</div></div>
    <p class="muted small">${r.squad.starters} + ${r.squad.bench} players · sin bin ${yellow} min · conversion ${r.conversionSeconds}s · penalty kick ${r.penaltyKickSeconds ?? 60}s</p>
  </section>`;
}


// ---------- Voice comms (major games, when the league switches it on) ----------
// Referee: hears everyone; the lapel mic goes through the pitch hub, or this phone sends it ("my phone is my mic").
// AR1, AR2, 4th official: hold to talk. 5th official and referee coach: listen.
const V = { s: null, fid: null, msg: '', own: false, joining: false };
const voiceRole = f => f.role === 'referee' ? 'referee' : (f.role === 'ar1' || f.role === 'ar2' || f.role === 'fourth') ? 'ptt' : 'listen';
function loadVoiceLib() {
  return window.Sport101Voice ? Promise.resolve() : new Promise((ok, fail) => { const x = document.createElement('script'); x.src = APP ? 'voice/voice.js' : '/voice/voice.js'; x.onload = ok; x.onerror = () => fail(new Error('offline')); document.head.appendChild(x); });
}
async function voiceUpload(blob, m) {
  const r = await fetch(`${API}/api/voice/${V.fid}/clips?kind=${m.kind}&ms=${m.ms}&started=${encodeURIComponent(m.started)}`, { method: 'POST', headers: { 'Content-Type': blob.type.split(';')[0], Authorization: `Bearer ${S.token}` }, body: blob });
  if (!r.ok) throw new Error('upload');
}
async function voiceJoin(f, own) {
  if (V.joining) return; V.joining = true; V.msg = 'Joining Match Comms…'; render();
  try {
    await loadVoiceLib();
    const info = await api(`/api/voice/${f.id}/join`);
    if (info.mode === 'open' && !own) info.mode = 'listen';   // the pitch hub sends the referee's mic
    if (V.s) await V.s.leave();
    V.fid = f.id; V.own = !!own;
    V.s = await window.Sport101Voice.join({ info, upload: voiceUpload, onChange: () => { const el = document.getElementById('voicebar'); if (el) el.outerHTML = voiceBar(fixture()); } });
    V.msg = '';
    try { V.lock = await navigator.wakeLock.request('screen'); } catch {}   // the screen must stay on for voice and the clicker
    // Installed app: keep the screen on, keep voice running in the background, and let the earpiece button talk.
    const N = window.Capacitor && window.Capacitor.Plugins;
    if (N) {
      try { await N.KeepAwake?.keepAwake(); } catch {}
      try { await N.OfficialsAudio?.startVoice({ title: `Match Comms: ${info.role}`, mic: info.mode !== 'listen' }); } catch {}
      if (info.mode === 'ptt' && N.OfficialsAudio) try { V.btn = await N.OfficialsAudio.addListener('mediaButton', () => { if (V.s) clickTalk(!V.s.state.talking); }); } catch {}
    }
    if (info.mode === 'ptt' && navigator.mediaSession) {   // an earpiece button press toggles talking, where the phone allows it
      try { navigator.mediaSession.setActionHandler('play', () => V.s && V.s.talk(!V.s.state.talking)); navigator.mediaSession.setActionHandler('pause', () => V.s && V.s.talk(!V.s.state.talking)); } catch {}
    }
  } catch (e) { V.msg = e.status === 409 ? 'Match Comms is switched off for this match.' : e.status === 503 ? 'The voice server is not set up yet.' : e.message === 'offline' ? 'Match Comms needs a connection.' : `Match Comms didn't connect: ${e.message}`; }
  V.joining = false; render();
}
async function voiceLeave() { try { V.lock && V.lock.release(); } catch {} V.lock = null;
  const N = window.Capacitor && window.Capacitor.Plugins;
  if (N) { try { V.btn && V.btn.remove(); } catch {} V.btn = null; try { await N.KeepAwake?.allowSleep(); } catch {} try { await N.OfficialsAudio?.stopVoice(); } catch {} } if (V.s) { const s = V.s; V.s = null; V.fid = null; await s.leave(); } }
function voiceBar(f) {
  if (!f || !f.voice) return '';
  const kind = voiceRole(f), s = V.s && V.fid === f.id ? V.s.state : null;
  const who = s ? s.people.filter(p => s.speaking.has(p.id)).map(p => p.name).join(', ') : '';
  if (!s) return `<section class="voice" id="voicebar"><div><b>Match Comms</b><small>${kind === 'ptt' ? 'Hold to talk to the referee' : kind === 'referee' ? 'Hear your ARs and 4th official' : 'Listen to the officials'}</small>${V.msg ? `<small class="err">${esc(V.msg)}</small>` : ''}</div>
    <button class="primary" data-act="voice-join"${V.joining ? ' disabled' : ''}>Join</button></section>`;
  return `<section class="voice on" id="voicebar"><div><b>${s.status === 'connected' ? (s.talking ? 'You are live' : kind === 'referee' && V.own ? 'Your mic is live' : 'Match Comms on') : esc(s.status)}</b>
      <small>${who ? `Talking: ${esc(who)}` : `${s.people.length} in the room`}${s.needsTap ? ' · <a href="#" data-act="voice-tap">tap to hear</a>' : ''}</small>
      ${kind === 'ptt' ? `<small>${V.lastKey ? `Clicker works (${esc(V.lastKey)})` : 'Clicker: press it once to test'}</small>` : ''}</div>
    ${kind === 'ptt' ? `<button class="ptt ${s.talking ? 'down' : ''}" data-ptt="1">${s.talking ? 'Talking…' : 'Hold to talk'}</button>` : ''}
    ${kind === 'referee' ? `<button class="ghost small" data-act="voice-own">${V.own ? 'Use the pitch hub' : 'No hub: use my phone as my mic'}</button>` : ''}
    <button class="ghost small" data-act="voice-leave">Leave</button></section>`;
}
// Hold to talk: press on the button, release anywhere (the screen may redraw while the button is held).
document.addEventListener('pointerdown', e => { if (e.target.closest('[data-ptt]') && V.s) { e.preventDefault(); V.s.talk(true); buzz([30]); } });
['pointerup', 'pointercancel'].forEach(t => document.addEventListener(t, () => { if (V.s && V.s.state.talking) V.s.talk(false); }));
document.addEventListener('contextmenu', e => { if (e.target.closest('[data-ptt]')) e.preventDefault(); });

// ---------- Bluetooth clicker (e.g. a presentation clicker or ring button clipped to an AR's flag) ----------
// A clicker pairs with the phone as a keyboard and sends a key such as Page Down. Hold it to talk; many clickers
// can't be held (they send one short press), so a short press starts talking and the next press stops.
// A rising beep in the earpiece means you are live, a falling beep that you have stopped. Stops by itself after 30 s.
const CLICK_KEYS = new Set(['PageDown', 'PageUp', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Enter', ' ', 'MediaPlayPause', 'b', 'B', 'Period']);
const ptt = () => V.s && V.s.state.mode === 'ptt' && V.s.state.status === 'connected';
let clickDown = 0, clickTimer = null, beepCtx = null;
function beep(up) {
  try {
    beepCtx = beepCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = beepCtx.createOscillator(), g = beepCtx.createGain(), t = beepCtx.currentTime;
    o.frequency.setValueAtTime(up ? 660 : 880, t); o.frequency.linearRampToValueAtTime(up ? 880 : 520, t + 0.12);
    g.gain.setValueAtTime(0.15, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    o.connect(g).connect(beepCtx.destination); o.start(t); o.stop(t + 0.17);
  } catch {}
}
async function clickTalk(on) {
  if (!ptt() || V.s.state.talking === on) return;
  clearTimeout(clickTimer);
  await V.s.talk(on); beep(on); buzz([on ? 30 : 15]);
  if (on) clickTimer = setTimeout(() => clickTalk(false), 30_000);
}
document.addEventListener('keydown', e => {
  if (!ptt() || !CLICK_KEYS.has(e.key) || e.target.closest('input,textarea,select')) return;
  e.preventDefault();
  V.lastKey = e.key === ' ' ? 'Space' : e.key;
  if (e.repeat) return;                                   // held: the key repeats; keep talking
  clickDown = Date.now();
  if (V.s.state.talking) { clickDown = 0; clickTalk(false); } // a press while live stops (toggle)
  else clickTalk(true);
});
document.addEventListener('keyup', e => {
  if (!ptt() || !CLICK_KEYS.has(e.key) || !clickDown) return;
  e.preventDefault();
  if (Date.now() - clickDown > 400) clickTalk(false);     // held down: release stops; a short press stays live
  clickDown = 0;
});

// ---------- Replacements mode (4th official while the 5th records) ----------
// The 5th official, recording, also pulls the 4th official's replacements so the players on the pitch stay right.
const pullsReps = f => FOURTH && f && f.role === 'fifth' && f.recordedBy === 'fifth' && !!f.fourthOfficial;
async function pullState() {
  const f = fixture(); if (!repsMode(f) && !pullsReps(f)) return;
  try {
    const st = await api(`/api/fixtures/${f.id}/state`);
    const m = M(); if (!m || m.fid !== f.id) return;
    if (!repsMode(f)) { m.remote = st.events.filter(e => e.type === 'sub').map(e => ({ ...e, remote: true })); save(m); if ($sheet.hidden) render(true); return; }
    Object.assign(m, { period: st.period, running: st.running, accMs: st.ms, since: st.at ? Date.parse(st.at) : Date.now(), periodLens: st.periodLens,
      remote: st.events.map(e => ({ ...e, remote: true })), remoteStatus: st.ended ? 'ended' : st.status, pulledAt: Date.now() });
    if (!st.running) m.accMs = st.ms;   // stopped: the clock stands where the last event left it
    save(m); if ($sheet.hidden) render(true);
  } catch { /* offline: keep the last state; the clock runs on */ }
}
setInterval(() => { if (S.view === 'match') pullState(); }, 5000);
function viewReps(m, f) {
  const s = score(m, f), c = clockMs(m), bins = sinBins(m, f);
  const mine = live(m).filter(e => !e.remote && e.type === 'sub').reverse();
  const before = !m.period, done = m.remoteStatus === 'ended' || m.remoteStatus === 'submitted';
  const side = t => `<div class="col ${t}"><div class="nm">${esc(f[t].short || f[t].name)}</div><div class="pts">${s[t]}</div>
      <button class="act try" data-act="sub" data-team="${t}" ${done ? 'disabled' : ''}>Replacement</button></div>`;
  const teamVars = `<style>:root{--home:${f.home.colour};--away:${f.away.colour};--home-ink:${inkOn(f.home.colour)};--away-ink:${inkOn(f.away.colour)}}</style>`;
  return `${teamVars}<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header>${voiceBar(f)}
    <div class="pad"><div class="okbox"><b>You enter replacements.</b> The 5th official${f.fifthOfficial ? `, ${esc(f.fifthOfficial)},` : ''} records the match; your replacements, HIA and blood go straight into the match record.</div></div>
    <section class="clock ${m.running ? 'run' : ''}">
      <div class="per">${before ? 'Not started yet' : done ? 'Full time' : !m.running ? `<span class="off">Time off</span> · ${periodName(f, m.period)}` : periodName(f, m.period)}</div>
      <div id="clock" class="time">${clockText(c, f, Math.max(1, m.period))}</div>
      <div class="dir">${m.pulledAt ? `Clock from the 5th official · updated ${Math.max(0, Math.round((Date.now() - m.pulledAt) / 1000))}s ago` : 'Waiting for the 5th official'}</div>
    </section>
    <div id="bins">${binsHtml(bins, f, tempSubs(m, f))}</div>
    <section class="cols">${side('home')}${side('away')}</section>
    <section class="log"><div class="loghead"><h3>Your replacements</h3>${mine.length ? '<button class="ghost small" data-act="undo">Undo last</button>' : ''}</div>
      ${mine.map(e => logLi(e, f, m)).join('') || '<p class="muted">None yet.</p>'}</section>`;
}

function binsHtml(bins, f, temps = []) {
  const m = M(), rugby = !isNB(f) && !isBB(f) && !isFB(f); const fr = m && rugby ? frPending(m, f) : [], covers = m && rugby ? frCovers(m, f) : [], unc = m && rugby ? frUncontested(m, f) : [];
  if (!bins.length && !temps.length && !fr.length && !covers.length && !unc.length) return '';
  const team = e => esc(f[e.team].short || f[e.team].name);
  return `<section class="bins">${fr.map(e => `<div class="bin fr"><span><b>Front row · ${team(e)} #${e.player}</b> <small>${CARD_LABEL[e.data.colour]}: can they still contest scrums?</small></span>
    <button class="primary small" data-act="fr" data-id="${e.id}">Sort out</button></div>`).join('')}
  ${covers.map(({ e, remaining }) => `<div class="bin temp fr ${remaining <= 0 ? 'due' : ''}"><span><b>${team(e)} front-row cover #${e.data.on}</b> <small>(#${e.data.off} nominated off)</small></span>
    ${remaining <= 0 ? `<button class="primary small" data-act="fr-back" data-id="${e.id}">Sin bin over: #${e.data.on} off, #${e.data.off} on</button>` : `<span class="muted small">until the sin bin ends</span>`}</div>`).join('')}
  ${unc.map(e => `<div class="bin fr"><span><b>Uncontested scrums · ${team(e)}</b> <small>8 players a side in the scrum (Law 3.15)</small></span>
    <button class="ghost small" data-act="dismiss" data-id="${e.id}">Contested again</button></div>`).join('')}${bins.map(({ e, remaining }) => `<div class="bin ${remaining <= 0 ? 'due' : remaining < 60000 ? 'soon' : ''} ${e.data.colour}">
    <span><b>${team(e)} #${e.player ?? '?'}</b> ${CARD_LABEL[e.data.colour]}</span>
    <span class="rem" data-id="${e.id}">${remaining <= 0 ? 'Can return' : mmss(remaining)}</span>
    ${remaining <= 0 ? `<button class="ghost small" data-act="dismiss" data-id="${e.id}">Done</button>` : ''}</div>`).join('')}
  ${temps.map(({ e, remaining }) => `<div class="bin temp ${e.data.kind} ${remaining <= 0 ? 'due' : remaining < 60000 ? 'soon' : ''}">
    <span><b>${team(e)} ${SUB_LABEL[e.data.kind]} #${e.data.off}</b> <small>(#${e.data.on} on${e.data.kind === 'hia' ? ', real time' : ''})</small></span>
    <span class="rem" data-id="${e.id}">${remaining <= 0 ? 'Time up' : mmss(remaining)}</span>
    <button class="ghost small" data-act="return" data-id="${e.id}">Back on</button>
    ${remaining <= 0 ? `<button class="ghost small" data-act="dismiss" data-id="${e.id}">Stays off</button>` : ''}</div>`).join('')}</section>`;
}

function describe(e, f) {
  if (isFB(f)) { const d = fbDescribe(e, f); if (d) return d; }
  if (isCK(f)) { const d = ckDescribe(e, f); if (d) return d; }
  const who = e.player != null ? ` #${e.player}${playerName(f, e.team, e.player) ? ' ' + playerName(f, e.team, e.player).split(' ').slice(-1)[0] : ''}` : '';
  const t = e.team ? (f[e.team].short || f[e.team].name) + ' ' : '';
  switch (e.type) {
    case 'foul': return `${t}${BB_FOUL[e.data.kind] || 'Foul'}${who || (e.data.kind === 'technical' ? ' (coach or bench)' : '')}`;
    case 'timeout': return `${t}timeout`;
    case 'score': return BB_LABEL[e.data.kind] ? `${t}${BB_LABEL[e.data.kind]}${who}` : e.data.kind === 'goal' || e.data.kind === 'super_shot' ? `${t}${e.data.kind === 'super_shot' ? 'Super Shot' : 'Goal'}${e.data.pos ? ' ' + e.data.pos : ''}${who}` : `${t}${SCORE_LABEL[e.data.kind]}${who}`;
    case 'shot_missed': return e.data.shot ? `${t}${BB_MISS[e.data.shot]} missed${who}` : `${t}${e.data.super ? 'Super Shot' : 'shot'} missed${e.data.pos ? ' ' + e.data.pos : ''}${who}`;
    case 'conversion_missed': return `${t}conversion missed${who}`;
    case 'penalty_missed': return `${t}penalty kick missed${who}`;
    case 'drop_missed': return `${t}drop goal missed${who}`;
    case 'setup': return `Setup: ${e.data.format}, ${e.data.periodMinutes}-min halves`;
    case 'card': return `${t}${CARD_LABEL[e.data.colour]}${isNB(f) ? '' : ' card'}${who}`;
    case 'note': return e.data.kind === 'uncontested' ? `${t}uncontested scrums (front row)` : e.data.kind === 'swap' ? `${t}${e.data.a} and ${e.data.b} swap` : 'Note';
    case 'sub': return e.data.kind === 'return' ? `${t}#${e.data.on} back on, #${e.data.off} off`
      : e.data.kind === 'front_row' ? `${t}front-row replacement #${e.data.on} on, #${e.data.off} nominated off`
      : e.data.notReplaced ? `${t}${SUB_LABEL[e.data.kind]} #${e.data.off} off, not replaced`
      : `${t}${e.data.kind !== 'tactical' ? SUB_LABEL[e.data.kind] + ' ' : ''}sub #${e.data.on} on, #${e.data.off ?? '–'} off${e.data.pos ? ' (' + e.data.pos + ')' : ''}`;
    case 'period_start': return e.period === 1 ? (isNB(f) ? 'First centre pass' : isBB(f) ? 'Tip-off' : 'Kick-off') : `${periodName(f, e.period)} started`;
    case 'period_end': return `End of ${periodName(f, e.period).toLowerCase()}`;
    case 'match_end': return 'Full time';
    default: return e.type;
  }
}

function viewFulltime() {
  const m = M(), f = fixture();
  if (!f) return `<div class="pad"><button data-act="back">Back</button></div>`;
  const s = score(m, f), cards = live(m).filter(e => e.type === 'card');
  const done = m.submit?.state === 'done', waiting = m.submit?.state === 'pending';
  return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header>
    <div class="pad">
      <div class="final"><div>${esc(f.home.name)}</div><div class="fs">${s.home} – ${s.away}</div><div>${esc(f.away.name)}</div></div>
      <p class="muted center">${isCK(f) ? (() => { const a = ckState(m, f, 1), b2 = m.periodLens.length > 1 || live(m).some(e => e.period === 2) ? ckState(m, f, 2) : null;
        return `${esc(f[a.bat].short || f[a.bat].name)} ${a.runs}/${a.wkts} (${ckOv(a.legal, ckPer(f))})${b2 ? ` v ${esc(f[b2.bat].short || f[b2.bat].name)} ${b2.runs}/${b2.wkts} (${ckOv(b2.legal, ckPer(f))})` : ''}`; })() : isFB(f) ? (() => { const so = live(m).some(e => e.type === 'shootout') ? fbShootout(m, f) : null, red = cards.filter(e => e.data.colour === 'red').length, y = cards.length - red;
        return `${so ? `${so.g.home}–${so.g.away} on penalties · ` : ''}${y} yellow · ${red} red`; })() : isBB(f) ? (sh => `FG ${sh('home')} v ${sh('away')}`)(t => { const x = bbShooting(m, t); return `${x.fg[0]}/${x.fg[1]}`; }) : isNB(f) ? (sh => `Shooting ${sh('home')} v ${sh('away')} · ${cards.length} sanction${cards.length === 1 ? '' : 's'}`)(t => { const x = nbShots(m, t); return x.all ? `${x.made}/${x.all}` : '0/0'; }) : `${s.ht} tries v ${s.at} tries · ${cards.length} card${cards.length === 1 ? '' : 's'}`}</p>
      ${done ? `<div class="okbox">Report submitted. The result, table and discipline log are updated.
          <a href="${esc(SITE + m.submit.reportUrl)}" target="_blank" rel="noopener">Open match report (PDF)</a></div>
          ${cards.length && FOURTH ? `<p class="muted small center">The referee writes the card report${cards.length === 1 ? '' : 's'} (${cards.length}).</p>` : ''}
          ${(isFB(f) ? cards.some(e => e.data.colour === 'red') : cards.length) && !FOURTH && !isNB(f) && !isBB(f) ? `<button class="primary big wide" data-act="reports">Write the card report${cards.length === 1 ? '' : 's'} (${cards.length})</button>
          <p class="muted small center">Due within 2 hours. You can also do it later on a computer at ${esc(APP ? APP.api.replace(/^https?:\/\//, '') : location.host)}/reports</p>` : ''}`
      : waiting ? `<div class="warnbox">Report saved on your phone. It will submit automatically once ${pending(m).length ? `the last ${pending(m).length} event(s) upload` : 'you are online'}.</div>`
      : `<form id="submit" class="stack">
          <label>${FOURTH ? 'Match notes for the league (optional)' : "Referee's notes (optional)"}<textarea name="notes" rows="5" placeholder="Injuries, incidents, ground or crowd issues, anything the league should know">${esc(m.notes || '')}</textarea></label>
          <button class="primary big">Submit match report</button>
          <button type="button" class="ghost" data-act="reopen-local">Back to match (correct something)</button>
        </form>`}
      <h3>Match record</h3>
      ${!m.submit ? '<p class="muted small">Before you submit, tap an event to delete it or change its time. Once submitted, the record can’t be changed.</p>' : ''}
      ${live(m).filter(e => !['clock_pause', 'clock_resume', 'setup'].includes(e.type)).map(e => logLi(e, f, m)).join('')}
    </div>`;
}

// ---------- Availability: a month calendar; tap a day you can't referee ----------
async function loadAvail() {
  try { S.avail = (await api('/api/availability')).unavailable; S.availMsg = ''; }
  catch { S.availMsg = S.avail ? '' : 'Needs a connection to load your calendar.'; }
  render();
}
const minText = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const awayText = x => x.from_min == null ? 'All day' : `${minText(x.from_min)}–${minText(x.to_min)}`;
const dayLabel = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
// Send a change; if it clashes with matches you are appointed to, ask before taking you off them.
async function saveAvail(body) {
  try {
    const r = await api('/api/availability', { method: 'POST', body: JSON.stringify(body) });
    S.avail = r.unavailable; S.availMsg = r.withdrawn ? `Taken off ${r.withdrawn} match${r.withdrawn === 1 ? '' : 'es'}. The referee manager has been told.` : '';
    closeSheet(); if (r.withdrawn) loadFixtures();
  } catch (e) {
    if (e.status === 409 && e.body?.clashes) {
      S.availPending = body;
      const fmt = iso => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      openSheet('You are appointed then', `<p>You are appointed to ${e.body.clashes.length === 1 ? 'this match' : 'these matches'} at that time:</p>
        ${e.body.clashes.map(c => `<div class="li availli"><span>${esc(fmt(c.kickoff))}</span><span><b>${esc(c.label)}</b> · ${esc(c.role)}</span></div>`).join('')}
        <p>If you mark yourself unavailable you will be <b>taken off ${e.body.clashes.length === 1 ? 'this match' : 'these matches'}</b> and the referee manager is told to appoint someone else.</p>
        <button class="danger big wide" data-act="avail-confirm">Yes, take me off</button><button class="ghost wide" data-act="close">Cancel, keep my appointment${e.body.clashes.length === 1 ? '' : 's'}</button>`);
    } else { S.availMsg = e.status ? `Not saved: ${e.body?.error || e.message}` : 'Not saved: no connection.'; closeSheet(); }
  }
}
// Venue address with a map link (the league adds addresses under Expenses → Fees and venues).
const venueLink = f => f.venueAddress ? `<br><a href="${/^https?:\/\//.test(f.venueAddress) ? esc(f.venueAddress) : 'https://maps.google.com/?q=' + encodeURIComponent(f.venueAddress)}" target="_blank" rel="noopener">${/^https?:\/\//.test(f.venueAddress) ? 'Open the venue map' : esc(f.venueAddress)}</a>` : '';

// ---------- My profile: home address (for travel fees), home emirate, phone ----------
function viewProfile() {
  const p = S.profile;
  return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button><b>My profile</b></header><div class="pad">
    ${S.profileMsg ? `<p class="${S.profileMsg.startsWith('Saved') ? 'okbox' : 'err'}">${esc(S.profileMsg)}</p>` : ''}
    ${p ? `<p><b>${esc(p.name)}</b><br><span class="muted">${esc(p.email)}${p.level ? ' · ' + esc(p.level) : ''}</span></p>
      <form id="profileform" class="stack">
        <label>Home address<textarea name="homeAddress" rows="3" required placeholder="Street, area, city">${esc(p.homeAddress)}</textarea></label>
        <label>Home emirate<select name="homeEmirate" required><option value="">Choose…</option>${p.emirates.map(e => `<option${e === p.homeEmirate ? ' selected' : ''}>${esc(e)}</option>`).join('')}</select></label>
        <label>Mobile number<input type="tel" name="phone" value="${esc(p.phone)}" placeholder="+971 50 123 4567"></label>
        <p class="muted small">Your home emirate decides in- or out-of-Emirate match fees. Only the referee managers see these details.${p.member ? ' You are a UAE Referee Association member.' : ''}</p>
        <button class="primary big wide">Save</button></form>` : '<p class="muted">Needs a connection to load your profile.</p>'}
  </div>`;
}

// ---------- My dues: fees earned from appointments, payments, what is still owed ----------
function viewDues() {
  const d = S.dues, money = n => `AED ${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button><b>My dues</b></header><div class="pad">
    ${S.duesMsg ? `<p class="muted">${esc(S.duesMsg)}</p>` : ''}
    ${d ? `<div class="duegrid"><div><small>Owed to you</small><b>${d.balance.outstanding < 0 ? '−' : ''}${money(Math.abs(d.balance.outstanding))}</b></div><div><small>Earned this month</small><b>${money(d.month.earned)}</b></div>
        <div><small>Earned ${esc(d.season.replace('Season ', ''))}</small><b>${money(d.seasonTotals.earned)}</b></div><div><small>Expected (to be played)</small><b>${money(d.seasonTotals.expected)}</b></div></div>
      <p class="muted small">Fees are earned when the match report is submitted. Paid so far: ${money(d.balance.paid)}. Questions: your referee manager.</p>
      ${d.member && d.membership ? `<div class="li availli"><span>Membership</span><span>UAE Referee Association, ${money(d.membership.fee)} a season (${esc(d.membership.seasons.join(', '))})<br><small class="muted">${d.membership.mode === 'deduct' ? `Deducted from your fees: ${money(d.membership.charged)}` : d.membership.owed ? `Still to pay: ${money(d.membership.owed)}` : 'Paid. Thank you.'}</small></span></div>` : ''}
      <h3>Matches this season</h3>${d.lines.length ? d.lines.map(l => `<div class="li availli"><span>${esc(day(l.kickoff))}</span><span>${esc(l.match)} · ${esc(l.role)}<br><small class="muted">${esc(l.fee)} · ${money(l.amount)} · ${l.status === 'earned' ? 'earned' : 'expected'}</small></span></div>`).join('') : '<p class="muted">No paid appointments yet this season.</p>'}
      ${d.payments.length ? `<h3>Payments</h3>${d.payments.map(x => `<div class="li availli"><span>${esc(day(x.paidOn + 'T08:00:00Z'))}</span><span>${money(x.amount)}${x.kind === 'membership' ? ' · membership you paid' : ''}${x.reference ? ` · ${esc(x.reference)}` : ''}</span></div>`).join('')}` : ''}` : ''}
  </div>`;
}

// ---------- My fitness: distance, steps and heart rate in each match, from the referee's watch ----------
function viewFitness() {
  const d = S.fitness, day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const km = m => m == null ? '–' : `${(m / 1000).toFixed(1)} km`;
  return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button><b>My fitness</b></header><div class="pad">
    ${S.fitnessMsg ? `<p class="muted">${esc(S.fitnessMsg)}</p>` : ''}
    ${d ? (d.matches.length ? `<div class="duegrid"><div><small>Matches</small><b>${d.totals.matches}</b></div><div><small>Average distance</small><b>${d.totals.avgKm == null ? '–' : d.totals.avgKm.toFixed(1) + ' km'}</b></div>
        <div><small>Highest heart rate</small><b>${d.totals.maxHr ?? '–'}</b></div></div>
      ${d.matches.map(r => `<div class="li availli"><span>${esc(day(r.kickoff))}</span><span>${esc(r.match)}<br><small class="muted">${km(r.distanceM)}${r.distanceEstimated ? ' (est.)' : ''} · ${r.steps != null ? r.steps.toLocaleString('en-GB') + ' steps' : '– steps'} · ${r.hrMax != null ? `HR ${r.hrMin}–${r.hrMax}, avg ${r.hrAvg}` : 'no heart rate'}${r.kcal ? ` · ${r.kcal} kcal` : ''}</small></span></div>`).join('')}`
      : '<p class="muted">Nothing yet. Record a match on your watch (Apple Watch, Wear OS or Garmin): after full time it sends your distance, steps and heart rate here.</p>') : ''}
    <p class="muted small">Only you and your referee managers see this.</p></div>`;
}

function viewAvail() {
  const [y, mo] = S.availMonth.split('-').map(Number);
  const first = new Date(Date.UTC(y, mo - 1, 1)), days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;   // weeks start on Monday
  const marks = new Map((S.avail || []).map(x => [x.day, x]));
  const off = new Set([...marks.values()].filter(x => x.from_min == null).map(x => x.day));
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const mine = new Set(S.fixtures.map(f => new Date(Date.parse(f.kickoff) - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)));
  const cells = [...Array(lead).fill('<span></span>'), ...Array.from({ length: days }, (_, i) => {
    const d = `${S.availMonth}-${String(i + 1).padStart(2, '0')}`, past = d < today;
    const part = marks.has(d) && !off.has(d);
    return `<button class="day ${off.has(d) ? 'off' : ''} ${part ? 'part' : ''} ${d === today ? 'today' : ''} ${mine.has(d) ? 'has' : ''}" data-act="avail-day" data-day="${d}" ${past || !S.avail ? 'disabled' : ''}
      aria-label="${d}${off.has(d) ? ', unavailable' : part ? ', unavailable ' + awayText(marks.get(d)) : ''}">${i + 1}${part ? `<small>${minText(marks.get(d).from_min)}</small>` : ''}</button>`;
  })].join('');
  const title = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const upcoming = (S.avail || []).filter(x => x.day >= today);
  return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button><b>My availability</b></header>
    <div class="pad"><p class="muted">You are available every day unless you mark it. Tap a day you can't ${FOURTH ? 'officiate' : 'referee'}: all day or only some hours. Tap it again to change or undo. The referee manager sees it when appointing.</p>
      ${S.availMsg ? `<${/^Taken off/.test(S.availMsg) ? 'div class="okbox"' : 'p class="err"'}>${esc(S.availMsg)}</${/^Taken off/.test(S.availMsg) ? 'div' : 'p'}>` : ''}
      <div class="calhead"><button class="ghost" data-act="avail-month" data-d="-1" aria-label="Previous month">‹</button><b>${esc(title)}</b><button class="ghost" data-act="avail-month" data-d="1" aria-label="Next month">›</button></div>
      <div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span class="dow">${d}</span>`).join('')}${cells}</div>
      <p class="muted small"><span class="key off"></span> Unavailable &nbsp; <span class="key part"></span> Part of the day &nbsp; <span class="key has"></span> You have a match</p>
      ${upcoming.length ? `<h3>Marked unavailable</h3>${upcoming.map(x => `<div class="li availli"><span>${esc(new Date(x.day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }))}</span><span>${esc(awayText(x))}${x.note ? ' · ' + esc(x.note) : ''}</span></div>`).join('')}` : ''}
    </div>`;
}

function render(soft) {
  if (soft && $sheet.hidden === false) return; // don't yank the screen while a picker is open
  // Background refreshes (every 5 s) must not wipe a form being filled in (profile, match setup, notes…).
  if (S.dirty && S.dirty !== S.view) S.dirty = null;
  const typing = document.activeElement && $app.contains(document.activeElement) && document.activeElement.matches('input, textarea, select');
  if (soft && (typing || S.dirty === S.view)) return;
  if (S.authLost && S.view !== 'login') {
    $app.innerHTML = `<div class="pad"><div class="warnbox">Your sign-in has expired. Match data is safe on this phone. Sign in again to upload it.</div><button class="primary big wide" data-act="relogin">Sign in again</button></div>`;
    return;
  }
  $app.innerHTML = { login: viewLogin, list: viewList, match: viewMatch, fulltime: viewFulltime, avail: viewAvail, setup: viewSetup, manual: viewManual, dues: viewDues, fitness: viewFitness, profile: viewProfile }[S.view]();
}

// ---------- Bottom sheet pickers ----------
function openSheet(title, body) {
  $sheet.innerHTML = `<div class="sheet-card" role="dialog" aria-label="${esc(title)}"><div class="sheet-head"><h3>${esc(title)}</h3><button class="ghost" data-act="close">Cancel</button></div>${body}</div>`;
  $sheet.hidden = false;
}
const closeSheet = () => { $sheet.hidden = true; $sheet.innerHTML = ''; clearInterval(convTimer); render(); };
function numberGrid(f, team, act, extraData = '', opts = {}) {
  const sheetPlayers = f[team].sheet;
  const max = f.rules.squad.starters + f.rules.squad.bench;
  const nums = opts.range ? opts.range : Array.from({ length: max }, (_, i) => i + 1);
  const ok = n => !opts.enabled || opts.enabled.has(n);   // greyed out = not selectable here
  return `${opts.enabled ? `<p class="muted small">${opts.note || 'Only players on the pitch can be picked.'}</p>` : ''}<div class="grid">${nums.map(n => {
    const p = sheetPlayers.find(x => x.shirt === n);
    return `<button class="num ${n > f.rules.squad.starters ? 'bench' : ''} ${ok(n) ? '' : 'off'} ${opts.mark && opts.mark.has(n) && ok(n) ? 'mark' : ''}" ${ok(n) ? '' : 'disabled'} data-act="${act}" data-team="${team}" data-n="${n}" ${extraData}><b>${n}</b><small>${esc(p ? p.name.split(' ').slice(-1)[0] : '')}</small></button>`;
  }).join('')}</div>${opts.unknown === false ? '' : `<button class="ghost wide" data-act="${act}" data-team="${team}" data-n="" ${extraData}>Not sure who</button>`}`;
}

let convTimer;
// Shot clock for a kick at goal. Made or missed, the kicker is asked next.
function kickSheet(team, kind) {
  const f = fixture();
  const secs = kind === 'conversion' ? f.rules.conversionSeconds : (f.rules.penaltyKickSeconds ?? 60);
  const end = Date.now() + secs * 1000;
  openSheet(`${KICK_LABEL[kind]} · ${f[team].short || f[team].name}`, `<div class="conv"><div id="conv" class="time">${mmss(secs * 1000)}</div>
    <div class="row2"><button class="primary big" data-act="kick" data-kind="${kind}" data-team="${team}" data-made="1">Made</button><button class="danger big" data-act="kick" data-kind="${kind}" data-team="${team}" data-made="0">Missed</button></div></div>`);
  let warned = false;
  convTimer = setInterval(() => {
    const left = end - Date.now(), el = document.getElementById('conv');
    if (el) { el.textContent = mmss(left); el.classList.toggle('over', left <= 0); }
    if (left <= 0 && !warned) { warned = true; buzz([500]); }
  }, 250);
}

function startScoring(act, team, kind) {
  const f = fixture();
  if (act === 'try') return openSheet(`Try · ${f[team].short || f[team].name}`, numberGrid(f, team, 'try-who', '', { enabled: onField(M(), f, team) }));
  if (act === 'pen') return kickSheet(team, 'penalty_goal');
  // Drop goal: made or missed, then the kicker, like a conversion (no shot clock: it's kicked in open play).
  if (kind === 'drop_goal') return openSheet(`Drop goal · ${f[team].short || f[team].name}`, `<div class="conv"><div class="row2"><button class="primary big" data-act="kick" data-kind="drop_goal" data-team="${team}" data-made="1">Made</button><button class="danger big" data-act="kick" data-kind="drop_goal" data-team="${team}" data-made="0">Missed</button></div></div>`);
  if (kind === 'penalty_try') return openSheet('Penalty try?', `<p>${f.rules.scoring.penalty_try} points to ${esc(f[team].name)}. No conversion is taken.</p><button class="primary big wide" data-act="score-ok" data-team="${team}" data-kind="penalty_try" data-n="">Award penalty try</button>`);
  openSheet(`${SCORE_LABEL[kind]} · ${f[team].short || f[team].name}`, numberGrid(f, team, 'score-ok', `data-kind="${kind}"`, { enabled: onField(M(), f, team) }));
}

// ---------- Actions ----------
document.addEventListener('submit', async ev => {
  ev.preventDefault();
  const fd = Object.fromEntries(new FormData(ev.target));
  if (ev.target.id === 'login') {
    S.msg = '';
    try {
      const r = await api('/api/login', { method: 'POST', body: JSON.stringify(fd) });
      S.token = r.token; S.official = r.official; S.authLost = false;
      LS.set(P + 'token', r.token); LS.set(P + 'official', r.official);
      S.view = 'list'; await loadFixtures(); sync();
    } catch (e) { S.msg = e.status === 401 ? 'Email or PIN not recognised.' : e.status === 429 ? 'Too many tries. Wait 15 minutes.' : 'No connection. Sign in needs signal the first time.'; render(); }
  }
  if (ev.target.id === 'manualcard') {
    const m = M(), d = manualDraft(m), t = fd.team === 'away' ? 'away' : 'home';
    d.cards.push({ team: t, player: Number(fd[`player_${t}`]), colour: fd.colour, minute: fd.minute ? Math.max(1, Math.min(120, Number(fd.minute))) : null });
    m.manualDraft = d; save(m); closeSheet(); render(); return;
  }
  if (ev.target.id === 'availform') {
    const how = ev.submitter?.value || 'all', day = ev.target.dataset.day;
    saveAvail({ from: day, unavailable: true, note: fd.note || '', ...(how === 'part' ? { fromTime: fd.fromTime, toTime: fd.toTime } : {}) });
    return;
  }
  if (ev.target.id === 'profileform') { S.dirty = null;
    try { S.profile = await api('/api/profile', { method: 'POST', body: JSON.stringify(fd) }); LS.set(P + 'profile', S.profile); S.profileMsg = 'Saved. Thank you.'; }
    catch (e) { S.profileMsg = e.status ? `Not saved: ${e.body?.error || e.message}` : 'Not saved: no connection.'; }
    render(); return;
  }
  if (ev.target.id === 'submit') {
    const m = M(); m.notes = fd.notes; m.submit = { state: 'pending', notes: fd.notes }; save(m); render(); sync();
  }
});

$sheet.addEventListener('click', e => { if (e.target === $sheet) closeSheet(); });
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b || b.disabled) return;
  const act = b.dataset.act, team = b.dataset.team, m = M(), f = fixture();
  const n = b.dataset.n === undefined ? undefined : b.dataset.n === '' ? null : Number(b.dataset.n);
  // Netball actions (netball.js): 'sheet' = a picker is open; 'done' = it closed itself; true = re-render.
  if (act.startsWith('nb-')) { const r = nbAct(act, b, m, f, team, n); if (r === true) render(); return; }
  if (act.startsWith('bb-')) { const r = bbAct(act, b, m, f, team, n); if (r === true) render(); return; }
  if (act.startsWith('fb-')) { const r = fbAct(act, b, m, f, team, n); if (r === true) render(); return; }
  if (act.startsWith('ck-')) { const r = ckAct(act, b, m, f, team, n); if (r === true) render(); return; }
  switch (act) {
    case 'open': {
      S.fid = Number(b.dataset.id); LS.set(P + 'current', S.fid);
      const mm = M(); if (!LS.get(`${P}match:${S.fid}`)) save(mm);
      S.view = mm.ended ? 'fulltime' : 'match'; pullState(); break;
    }
    case 'back': voiceLeave(); S.view = 'list'; LS.del(P + 'current'); S.fid = null; loadFixtures(); break;
    case 'voice-join': voiceJoin(f, false); return;
    case 'voice-own': voiceJoin(f, !V.own); return;
    case 'voice-leave': voiceLeave().then(() => render()); return;
    case 'voice-tap': ev.preventDefault(); V.s && V.s.tapToHear(); return;
    case 'refresh': loadFixtures(); return;
    case 'quick': {
      const q = S.quick.find(x => x.id === Number(b.dataset.id)); if (!q) return;
      openSheet(`${q.home} ${q.home_score}–${q.away_score} ${q.away}`, '<p class="muted">Loading…</p>');
      try {
        const d = await api(`/api/quick-matches/${q.id}`);
        openSheet(`${q.home} ${q.home_score}–${q.away_score} ${q.away}`, `<p class="muted small">${esc(q.format)}, ${q.period_minutes}-min halves · unscheduled</p>
          <div class="qlog">${d.timeline.map(t => `<div class="li"><span>${esc(t.minute)}</span><span>${t.teamName ? `<b>${esc(t.teamName)}</b> ` : ''}${esc(t.text)}${t.score ? ` <span class="muted">${esc(t.score)}</span>` : ''}</span></div>`).join('')}</div>
          ${d.notes ? `<p><b>Notes:</b> ${esc(d.notes)}</p>` : ''}`);
      } catch { openSheet('Unscheduled match', '<p>Needs a connection. Try again when you have signal.</p>'); }
      return;
    }
    case 'relogin': S.token = null; LS.del(P + 'token'); S.authLost = false; S.view = 'login'; break;
    case 'menu': openSheet('Menu', `<div class="stack">
        <button class="wide" data-act="avail">My availability</button>
        <button class="wide" data-act="dues">My dues</button>
        <button class="wide" data-act="fitness">My fitness</button>
        <button class="wide" data-act="profile">My profile${S.profile && !S.profile.complete ? ' (add your address)' : ''}</button>
        ${FOURTH ? '' : `<button class="wide" data-act="pair">Pair watch (Apple or Android)</button>
        <button class="wide" data-act="reports">Disciplinary reports${S.reportsDue ? ` (${S.reportsDue} to do)` : ''}</button>
        <button class="wide" data-act="reports" data-next="/reports/certificates">My certificates${S.profile?.certs?.length ? ` (${S.profile.certs.length} expiring)` : ''}</button>
        <button class="wide" data-act="reports" data-next="/reports/matches">Game plans and reviews</button>
        <button class="wide" data-act="reports" data-next="/reports/plan">My season plan</button>`}
        ${APP ? '<button class="wide ghost" data-act="switch-app">Switch: referee, 4th official or pitch hub</button>' : ''}
        <button class="wide ghost" data-act="logout">Sign out</button>
        <p class="muted small">Device ${esc(deviceId)}</p></div>`); return;
    case 'pair':
      try { const r = await api('/api/pair', { method: 'POST', body: '{}' });
        openSheet('Pair your watch', `<p>On the watch, open the Ref app and enter this code. It works for 10 minutes.</p><div class="code">${r.code.slice(0, 3)} ${r.code.slice(3)}</div>`);
      } catch { openSheet('Pair your watch', '<p>Pairing needs a connection. Try again when you have signal.</p>'); }
      return;
    case 'switch-app': voiceLeave(); try { localStorage.removeItem('s101:mode'); } catch {} location.href = 'index.html'; return;
    case 'logout': {
      const anyPending = Object.keys(localStorage).filter(k => k.startsWith(P + 'match:')).some(k => pending(LS.get(k)).length);
      if (anyPending && !confirm('Some match data has not uploaded yet. Sign out anyway? It stays on this phone.')) return;
      api('/api/logout', { method: 'POST', body: '{}' }).catch(() => {});
      S.token = null; LS.del(P + 'token'); S.view = 'login'; $sheet.hidden = true; break;
    }
    case 'close': closeSheet(); return;
    case 'setup-open': S.view = 'setup'; break;
    case 'manual-open': S.view = 'manual'; break;
    case 'manual-close': S.view = 'match'; break;
    case 'manual-inc': {
      const d = manualDraft(m), t = b.dataset.team, k = b.dataset.kind;
      d[t][k] = Math.max(0, Math.min(40, (d[t][k] || 0) + Number(b.dataset.d))); m.manualDraft = d; save(m); break;
    }
    case 'manual-card': {
      const opt = t => f[t].sheet.length ? f[t].sheet.map(p => `<option value="${p.shirt}">${p.shirt} ${esc(p.name)}</option>`).join('') : Array.from({ length: 23 }, (_, i) => `<option value="${i + 1}">No. ${i + 1}</option>`).join('');
      openSheet('Add a card', `<form id="manualcard" class="stack">
        <div class="seg wide"><label class="radio"><input type="radio" name="team" value="home" checked> ${esc(f.home.name)}</label><label class="radio"><input type="radio" name="team" value="away"> ${esc(f.away.name)}</label></div>
        <label>Player (${esc(f.home.name)})<select name="player_home">${opt('home')}</select></label>
        <label>Player (${esc(f.away.name)})<select name="player_away">${opt('away')}</select></label>
        <label>Card<select name="colour">${Object.keys(f.rules.cards).map(c => `<option value="${c}">${esc(CARD_LABEL[c] || c)}</option>`).join('')}</select></label>
        <label>Minute (optional)<input name="minute" type="number" min="1" max="120" inputmode="numeric" placeholder="e.g. 34"></label>
        <button class="primary big wide">Add card</button></form>`);
      return;
    }
    case 'manual-card-del': { const d = manualDraft(m); d.cards.splice(Number(b.dataset.i), 1); m.manualDraft = d; save(m); break; }
    case 'manual-done': {
      const d = manualDraft(m), sc = manualScore(f, d);
      openSheet('Finish the match?', `<div class="final"><div>${esc(f.home.name)}</div><div class="fs">${sc.home} – ${sc.away}</div><div>${esc(f.away.name)}</div></div>
        <p class="muted center">${d.cards.length} card${d.cards.length === 1 ? '' : 's'}. Next: notes and submit. It is sent as soon as the phone has signal.</p>
        <button class="primary big wide" data-act="manual-commit">Finish</button>`);
      return;
    }
    case 'manual-commit': {
      // The same match record as a live match: setup, kick-off, the scores and cards, full time. Marked manual: no clock.
      const d = manualDraft(m), half = f.rules.periodMinutes;
      record(m, 'setup', { data: { format: f.setup.format, periodMinutes: f.setup.periodMinutes, homeColour: f.setup.homeColour, awayColour: f.setup.awayColour, manual: true } });
      record(m, 'period_start', { period: 1, clockMs: 0, data: { manual: true } });
      for (const t of ['home', 'away']) for (const [k] of manualKinds(f)) for (let i = 0; i < (d[t][k] || 0); i++)
        record(m, 'score', { team: t, period: 1, clockMs: 0, data: { kind: k, manual: true } });
      for (const c of d.cards) {
        const p = c.minute ? Math.min(f.rules.periods, Math.floor((c.minute - 1) / half) + 1) : 1;
        record(m, 'card', { team: c.team, player: c.player, period: p, clockMs: c.minute ? Math.max(0, (c.minute - 1 - (p - 1) * half) * 60000) : 0,
          data: { colour: c.colour, manual: true, ...(c.minute ? { minute: c.minute } : {}) } });
      }
      record(m, 'match_end', { period: 1, clockMs: 0, data: { manual: true } });
      m.period = 1; m.ended = true; m.manual = true; delete m.manualDraft; save(m); closeSheet(); S.view = 'fulltime'; break;
    }
    case 'setup-close': S.view = 'match'; break;
    case 'profile': $sheet.hidden = true; S.view = 'profile'; S.profileMsg = ''; render();
      try { S.profile = await api('/api/profile'); LS.set(P + 'profile', S.profile); } catch { S.profile = S.profile || LS.get(P + 'profile'); if (!S.profile) S.profileMsg = 'Needs a connection to load your profile.'; }
      break;
    case 'dues': $sheet.hidden = true; S.view = 'dues'; S.dues = LS.get(P + 'dues'); render();
      try { S.dues = await api('/api/dues'); LS.set(P + 'dues', S.dues); S.duesMsg = ''; } catch { S.duesMsg = S.dues ? 'Offline: showing the last figures.' : 'Needs a connection to load your dues.'; }
      break;
    case 'fitness': $sheet.hidden = true; S.view = 'fitness'; S.fitness = LS.get(P + 'fitness'); render();
      try { S.fitness = await api('/api/fitness'); LS.set(P + 'fitness', S.fitness); S.fitnessMsg = ''; } catch { S.fitnessMsg = S.fitness ? 'Offline: showing the last figures.' : 'Needs a connection to load your fitness.'; }
      render(); break;
    case 'avail': $sheet.hidden = true; S.view = 'avail'; S.availMonth = S.availMonth || new Date().toISOString().slice(0, 7); loadAvail(); break;
    case 'avail-month': {
      const [y, mo] = S.availMonth.split('-').map(Number), d = new Date(Date.UTC(y, mo - 1 + Number(b.dataset.d), 1));
      S.availMonth = d.toISOString().slice(0, 7); break;
    }
    case 'avail-day': {
      const day = b.dataset.day, cur = (S.avail || []).find(x => x.day === day);
      if (!navigator.onLine) { S.availMsg = 'Needs a connection. Try again when you have signal.'; break; }
      openSheet(dayLabel(day), `${cur ? `<p>Marked unavailable: <b>${esc(awayText(cur))}</b>${cur.note ? ` · ${esc(cur.note)}` : ''}</p>
          <button class="primary big wide" data-act="avail-clear" data-day="${day}">I'm available again</button><h3>Or change it</h3>` : ''}
        <form id="availform" class="stack" data-day="${day}">
          <button class="${cur ? '' : 'danger big '}wide" name="how" value="all">Unavailable all day</button>
          <div class="timerow"><label>From<input type="time" name="fromTime" value="${cur?.from_min != null ? minText(cur.from_min) : '14:00'}"></label>
            <label>To<input type="time" name="toTime" value="${cur?.to_min != null ? minText(cur.to_min) : '18:00'}"></label></div>
          <button class="wide" name="how" value="part">Unavailable only these hours</button>
          <label>Note for the referee manager (optional)<input name="note" maxlength="200" value="${esc(cur?.note || '')}" placeholder="e.g. Work until 2pm"></label>
        </form>`);
      return;
    }
    case 'avail-clear': saveAvail({ from: b.dataset.day, unavailable: false }); return;
    case 'avail-confirm': if (S.availPending) saveAvail({ ...S.availPending, confirm: true }); return;
    case 'sport': LS.set(`${P}sport`, b.dataset.v); render(true); return;
    case 'reports': {
      // Opens the reports pages already signed in, using this phone's sign-in.
      if (!navigator.onLine) { openSheet('Referee pages', '<p>These pages need a connection. Try again when you have signal, or later on a computer.</p>'); return; }
      const form = Object.assign(document.createElement('form'), { method: 'post', action: SITE + '/reports/handoff' });
      form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'token', value: S.token }));
      if (APP) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'back', value: location.href.split('#')[0] }));
      if (b.dataset.next) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'next', value: b.dataset.next }));
      document.body.append(form); form.submit(); return;
    }

    case 'start-period':
      if (m.period === 0) record(m, 'setup', { data: { format: f.setup.format, periodMinutes: f.setup.periodMinutes, ...(isNB(f) ? { firstCentre: f.setup.firstCentre || 'home' } : {}),
        yellowMinutes: f.rules.cards.yellow?.minutes ?? undefined, red20Minutes: f.rules.cards.red20?.minutes ?? undefined,
        homeColour: f.setup.homeColour, awayColour: f.setup.awayColour } });
      m.period += 1; m.accMs = 0; m.running = true; m.since = Date.now();
      record(m, 'period_start'); keepAwake(true); buzz([80]); break;
    case 'toggle':
      if (m.running) { m.accMs += Date.now() - m.since; m.running = false; record(m, 'clock_pause'); }
      else { m.since = Date.now(); m.running = true; record(m, 'clock_resume'); keepAwake(true); }
      buzz([60]); break;
    case 'end-period':
      { const nm = isFB(f) ? fbPeriodName(f, m.period).toLowerCase() : isNB(f) ? (m.period > f.rules.periods ? 'extra time' : `quarter ${m.period}`) : `period ${m.period}`;
      openSheet(`End ${nm}?`, `<p>Stops the clock at ${mmss(clockMs(m))}.</p><button class="danger big wide" data-act="end-period-ok">End ${nm}</button>`); return; }
    case 'end-period-ok':
      if (m.running) { m.accMs += Date.now() - m.since; m.running = false; }
      m.periodLens[m.period - 1] = m.accMs; record(m, 'period_end'); buzz([200, 100, 200]); closeSheet(); return;
    case 'end-match':
      openSheet('Full time?', `<p>${m.period < f.rules.periods ? `Only ${m.period} of ${f.rules.periods} periods played. ` : ''}You can still correct the record before submitting.</p><button class="danger big wide" data-act="end-match-ok">Full time</button>`); return;
    case 'end-match-ok':
      record(m, 'match_end'); m.ended = true; save(m); keepAwake(false); S.view = 'fulltime'; closeSheet(); return;
    case 'reopen-local': m.ended = false; m.events = m.events.filter(e => e.type !== 'match_end' || m.sent.includes(e.id));
      if (m.events.some(e => e.type === 'match_end')) record(m, 'void', { data: { target: m.events.filter(e => e.type === 'match_end').pop().id } });
      save(m); S.view = 'match'; break;

    case 'try': case 'pen': case 'score':
      if (isTimeOff(m)) {
        openSheet('Time is off', `<p>Points can only be recorded with the clock running.</p>
          <button class="primary big wide" data-act="timeon-then" data-next="${act}" data-team="${team}" data-kind="${b.dataset.kind || ''}">Time on &amp; record</button>`);
        return;
      }
      startScoring(act, team, b.dataset.kind); return;
    case 'timeon-then':
      m.since = Date.now(); m.running = true; record(m, 'clock_resume'); keepAwake(true); buzz([60]);
      startScoring(b.dataset.next, team, b.dataset.kind); return;
    case 'try-who':
      // In extra time the conversion is still taken; full time is offered after the kick.
      record(m, 'score', { team, player: n, data: { kind: 'try' } }); buzz([60]); $sheet.hidden = true;
      kickSheet(team, 'conversion'); return;
    case 'kick': {
      // Made or missed, World Rugby statistics want the kicker.
      clearInterval(convTimer);
      const made = b.dataset.made === '1', kind = b.dataset.kind;
      openSheet(`${KICK_LABEL[kind]} ${made ? 'made' : 'missed'} · kicked by`, numberGrid(f, team, 'kick-ok', `data-kind="${kind}" data-made="${made ? 1 : 0}"`, { enabled: onField(m, f, team) }));
      return;
    }
    case 'kick-ok': {
      const kind = b.dataset.kind;
      if (b.dataset.made === '1') record(m, 'score', { team, player: n, data: { kind } });
      else record(m, { conversion: 'conversion_missed', penalty_goal: 'penalty_missed', drop_goal: 'drop_missed' }[kind], { team, player: n });
      buzz([60]); closeSheet();
      // Golden try: after the conversion (made or missed), or a penalty goal, offer full time.
      if (isExtra(f, m.period) && (kind === 'conversion' || b.dataset.made === '1')) return goldenSheet(f, team);
      return;
    }

    case 'clockdir': countDown = b.dataset.v === 'down'; LS.set(P + 'countDown', countDown); break;
    case 'clockdir-flip': countDown = !countDown; LS.set(P + 'countDown', countDown); break;
    case 'fmt': {
      const base = rulesForFormat(rawFixture(), b.dataset.v);
      m.setup = { ...f.setup, format: b.dataset.v, periodMinutes: base.periodMinutes, yellowMinutes: undefined, red20Minutes: undefined }; save(m); break;
    }
    case 'card-min': {
      const key = b.dataset.c === 'red20' ? 'red20Minutes' : 'yellowMinutes';
      const now = f.rules.cards[b.dataset.c]?.minutes ?? 10;
      m.setup = { ...f.setup, [key]: Math.max(1, Math.min(30, now + Number(b.dataset.d))) }; save(m); break;
    }
    case 'half':
      m.setup = { ...f.setup, periodMinutes: Math.max(1, Math.min(60, f.setup.periodMinutes + Number(b.dataset.d))) }; save(m); break;
    case 'colour': {
      const palette = f.colours || [{ name: 'Sky blue', hex: '#5aa9ff' }, { name: 'Orange', hex: '#f57c00' }];
      openSheet(`${f[team].name} jersey colour`, `<div class="palette">${palette.map(c =>
        `<button class="pal ${c.hex === f[team].colour ? 'sel' : ''}" data-act="colour-ok" data-team="${team}" data-hex="${c.hex}">
          <span class="sw" style="background:${c.hex}"></span><small>${esc(c.name)}</small></button>`).join('')}</div>`);
      return;
    }
    case 'colour-ok':
      m.setup = { ...f.setup, [team === 'home' ? 'homeColour' : 'awayColour']: b.dataset.hex }; save(m); closeSheet(); return;
    case 'score-ok': record(m, 'score', { team, player: n, data: { kind: b.dataset.kind } }); buzz([60]); closeSheet();
      if (isExtra(f, m.period)) return goldenSheet(f, team);
      return;

    case 'card': openSheet(`${isNB(f) ? 'Sanction' : 'Card'} · ${f[team].short || f[team].name}`, `<div class="stack">${Object.entries(f.rules.cards).map(([k, c]) =>
        `<button class="cardpick ${k}" data-act="card-colour" data-team="${team}" data-colour="${k}">${esc(c.label)}${c.minutes && !/min/.test(c.label) ? ` · ${c.minutes} min` : ''}</button>`).join('')}</div>`); return;
    case 'card-colour': openSheet(`${CARD_LABEL[b.dataset.colour]}${isNB(f) ? '' : ' card'} · who?`, numberGrid(f, team, 'card-who', `data-colour="${b.dataset.colour}"`)); return;
    case 'card-who': openSheet('Reason (optional)', `<div class="stack">${(isNB(f) ? NB_REASONS : REASONS).map(r => `<button class="wide ghost" data-act="card-ok" data-team="${team}" data-n="${n ?? ''}" data-colour="${b.dataset.colour}" data-reason="${esc(r)}">${esc(r)}</button>`).join('')}
        <button class="primary wide" data-act="card-ok" data-team="${team}" data-n="${n ?? ''}" data-colour="${b.dataset.colour}" data-reason="">Skip</button></div>`); return;
    case 'card-ok': {
      const c = record(m, 'card', { team, player: n, data: { colour: b.dataset.colour, ...(b.dataset.reason ? { reason: b.dataset.reason } : {}) } }); buzz([60]); closeSheet();
      if (!isNB(f) && n != null && frontRow(m, team).has(n)) { frSheet(m, f, c); return; }   // a front-row player: can they still contest scrums?
      return;
    }
    case 'fr': { const c = live(m).find(x => x.id === b.dataset.id); if (c) frSheet(m, f, c); return; }
    case 'fr-later': closeSheet(); break;
    case 'fr-ok': m.fr = { ...(m.fr || {}), [b.dataset.id]: 'contested' }; save(m); closeSheet(); break;
    case 'fr-cover': { const c = live(m).find(x => x.id === b.dataset.id); if (!c) return; const off = offField(m, f, c.team), fb = frBench(f);
      openSheet('Front-row replacement · coming ON', numberGrid(f, c.team, 'fr-on', `data-id="${c.id}"`, { unknown: false, enabled: off,
        note: `${fb.length ? `Usually ${fb.join(', ')}. ` : ''}A player replaced earlier may come back to play front row (Law 3.33).${fb.length && off ? ` Front-row bench still available: ${fb.filter(x => off.has(x)).join(', ') || 'none'}.` : ''}` })); return; }
    case 'fr-on': { const c = live(m).find(x => x.id === b.dataset.id); if (!c) return; const on = onField(m, f, c.team), fr = frontRow(m, c.team);
      openSheet(`#${n} on · player NOMINATED to leave`, numberGrid(f, c.team, 'fr-off', `data-id="${c.id}" data-on="${n}"`, { unknown: false,
        enabled: on && new Set([...on].filter(x => !fr.has(x))), note: 'The captain nominates a player who is not in the front row.' })); return; }
    case 'fr-off': { const c = live(m).find(x => x.id === b.dataset.id); if (!c) return;
      record(m, 'sub', { team: c.team, data: { kind: 'front_row', off: n, on: Number(b.dataset.on), ref: c.id, card: c.data.colour } }); buzz([60]); closeSheet(); break; }
    case 'fr-unc': { const c = live(m).find(x => x.id === b.dataset.id); if (!c) return;
      record(m, 'note', { team: c.team, data: { kind: 'uncontested', ref: c.id } });
      openSheet('Uncontested scrums', `<p>Scrums are uncontested for ${esc(f[c.team].short || f[c.team].name)}, with 8 players a side in the scrum (Law 3.15). Contested scrums come back when #${c.player} returns or another front-row player comes on.</p>
        <p class="muted small">Where the competition applies Law 3.17, the player whose departure caused uncontested scrums can't be replaced.</p><button class="primary wide" data-act="fr-later">OK</button>`); return; }
    case 'fr-inj-unc': openSheet(`Uncontested scrums · player coming ON for #${b.dataset.off}`, numberGrid(f, team, 'fr-inj-unc-ok', `data-kind="${b.dataset.kind}" data-off="${b.dataset.off}"`, { unknown: false, enabled: offField(m, f, team), note: 'Any player may come on; scrums are uncontested (Law 3.18).' })); return;
    case 'fr-inj-unc-ok': { const e = record(m, 'sub', { team, data: { kind: b.dataset.kind, off: Number(b.dataset.off), on: n } });
      record(m, 'note', { team, data: { kind: 'uncontested', ref: e.id } }); buzz([60]); closeSheet(); break; }
    case 'fr-inj-none': { const e = record(m, 'sub', { team, data: { kind: 'injury', off: Number(b.dataset.off), on: null, notReplaced: true } });
      record(m, 'note', { team, data: { kind: 'uncontested', ref: e.id } }); buzz([60]); closeSheet(); break; }
    case 'fr-back': { const e = live(m).find(x => x.id === b.dataset.id); if (!e) return;
      record(m, 'sub', { team: e.team, data: { kind: 'return', off: e.data.on, on: e.data.off, ref: e.id } }); buzz([60]); break; }

    case 'sub': openSheet(`Replacement · ${f[team].short || f[team].name}`, `<div class="stack">
        <button class="wide" data-act="sub-kind" data-team="${team}" data-kind="tactical">Tactical</button>
        <button class="wide" data-act="sub-kind" data-team="${team}" data-kind="injury">Injury</button>
        <button class="wide" data-act="sub-kind" data-team="${team}" data-kind="hia">HIA · ${f.rules.hiaMinutes ?? 12} min real time</button>
        <button class="wide" data-act="sub-kind" data-team="${team}" data-kind="blood">Blood · ${f.rules.bloodMinutes ?? 15} min match time</button></div>`); return;
    case 'return': {
      const e = live(m).find(x => x.id === b.dataset.id); if (!e) return;
      record(m, 'sub', { team: e.team, data: { kind: 'return', off: e.data.on, on: e.data.off, ref: e.id } }); buzz([60]); break;
    }
    case 'sub-kind': openSheet(`${SUB_LABEL[b.dataset.kind]} · player coming OFF`, numberGrid(f, team, 'sub-off', `data-kind="${b.dataset.kind}"`, { unknown: false, enabled: onField(m, f, team) })); return;
    case 'sub-off': if (FOURTH && ['injury', 'hia', 'blood'].includes(b.dataset.kind) && frontRow(m, team).has(n)) { frInjSheet(m, f, team, b.dataset.kind, n); return; }
      openSheet(`#${n} off · player coming ON`, numberGrid(f, team, 'sub-ok', `data-kind="${b.dataset.kind}" data-off="${n}"`, { unknown: false, enabled: offField(m, f, team), note: 'Players already on the pitch are greyed out.' })); return;
    case 'sub-ok': record(m, 'sub', { team, data: { kind: b.dataset.kind, off: Number(b.dataset.off), on: n } }); closeSheet(); return;

    case 'undo': {
      const last = live(m).filter(e => !e.remote && (['score', 'card', 'sub', 'conversion_missed', 'penalty_missed', 'drop_missed', 'shot_missed', 'foul', 'timeout', 'shootout'].includes(e.type) || (e.type === 'note' && e.data.kind === 'swap'))).pop();
      if (!last) return;
      openSheet('Undo?', `<p>Remove “${esc(describe(last, f))}” at ${stampOf(last, f)}? It stays in the audit log as corrected.</p><button class="danger big wide" data-act="undo-ok" data-id="${last.id}">Undo</button>`); return;
    }
    case 'undo-ok': if (m.submit) return; record(m, 'void', { data: { target: b.dataset.id } }); closeSheet(); return;
    // Tap an event in the log: delete it (the score and everything that follows from it update) or change its match time.
    case 'ev': {
      const e = live(m).find(x => x.id === b.dataset.id); if (!e || !canEdit(m, f, e)) return;
      const t = e.type === 'shootout' ? null : (quarterly(f) ? e.clockMs : periodBase(f, e.period) * 60000 + e.clockMs) / 1000;
      openSheet(describe(e, f), `<p class="muted">${esc(periodName(f, e.period))} · recorded at <b>${e.type === 'shootout' ? 'penalties' : stampOf(e, f)}</b></p>
        ${t == null ? '' : `<form id="retime" class="stack"><label>Change the time (${quarterly(f) ? 'into the quarter' : 'match time'}, minutes and seconds)
          <span class="mmss"><input name="mm" type="number" inputmode="numeric" min="0" max="199" value="${Math.floor(t / 60)}" aria-label="Minutes"> : <input name="ss" type="number" inputmode="numeric" min="0" max="59" value="${String(Math.floor(t % 60)).padStart(2, '0')}" aria-label="Seconds"></span></label>
          <p id="rt-err" class="errline small" role="alert"></p><button class="primary wide" data-id="${e.id}">Save time</button></form>`}
        <button class="danger wide" data-act="ev-del" data-id="${e.id}">Delete this event</button>
        <p class="muted small">Only before the report is submitted. The change is kept in the audit log.</p>`);
      const fm = document.getElementById('retime');
      if (fm) fm.onsubmit = ev => { ev.preventDefault();
        const secs = Number(fm.mm.value) * 60 + Number(fm.ss.value);
        const err = msg => { document.getElementById('rt-err').textContent = msg; };
        if (!Number.isFinite(secs) || secs < 0 || Number(fm.ss.value) > 59) { err('Enter minutes and seconds (0–59).'); return; }
        const ms = secs * 1000 - (quarterly(f) ? 0 : periodBase(f, e.period) * 60000);
        // Within the event's own period: not before it started, not after it ended (or now, for the period being played).
        const max = e.period < m.period || (e.period === m.period && m.periodLens[e.period - 1] != null) ? m.periodLens[e.period - 1] : clockMs(m);
        if (ms < 0 || (max != null && ms > max)) { err(`That time is outside ${periodName(f, e.period).toLowerCase()} (${stampOf({ ...e, clockMs: 0 }, f)}–${stampOf({ ...e, clockMs: max ?? 0 }, f)}).`); return; }
        record(m, 'retime', { period: e.period, data: { target: e.id, clockMs: ms } }); closeSheet(); };
      return;
    }
    case 'ev-del': { const e = live(m).find(x => x.id === b.dataset.id); if (!e || !canEdit(m, f, e)) return;
      openSheet('Delete this event?', `<p>Delete “${esc(describe(e, f))}” at ${e.type === 'shootout' ? 'penalties' : stampOf(e, f)}? The score and everything that follows from it update. It stays in the audit log as deleted.</p>
        <button class="danger big wide" data-act="undo-ok" data-id="${e.id}">Delete</button><button class="ghost wide" data-act="close">Keep it</button>`); return; }
    case 'dismiss': m.dismissed[b.dataset.id] = true; save(m); break;
  }
  render();
});

// ---------- Ticker: clock, sin bins, alerts ----------
setInterval(() => {
  if (S.view !== 'match') return;
  const m = M(), f = fixture(); if (!m || !f) return;
  const el = document.getElementById('clock');
  const c = clockMs(m);
  if (el) { el.textContent = clockText(c, f, m.period); el.parentElement.classList.toggle('over', c >= periodLen(f, m.period) * 60000); }
  if (m.running && c >= periodLen(f, m.period) * 60000 && !m.alerted[`p${m.period}`]) { m.alerted[`p${m.period}`] = true; save(m); buzz([600, 200, 600]); }
  const bins = [...sinBins(m, f), ...tempSubs(m, f)];
  for (const { e, remaining } of bins) {
    if (remaining <= 0 && !m.alerted[e.id]) { m.alerted[e.id] = true; save(m); buzz(); if ($sheet.hidden) render(); }
    const r = document.querySelector(`.rem[data-id="${e.id}"]`);
    if (r && remaining > 0) { r.textContent = mmss(remaining); r.parentElement.classList.toggle('soon', remaining < 60000); }
  }
  const binsEl = document.getElementById('bins');
  if (binsEl && binsEl.querySelectorAll('.bin:not(.fr)').length !== bins.length && $sheet.hidden) render();
}, 250);

if (!APP && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});   // the installed app carries its own files
render();
if (S.token) { loadFixtures(); sync(); }
