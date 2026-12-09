// Football scoring screen for the referee (IFAB Laws of the Game): two halves on a running match clock
// (45:00, then added time), goals by player (penalty or own goal), cautions and sendings-off (a second yellow
// sends the player off), substitutions, and for a knockout match level at full time: extra time and/or
// kicks from the penalty mark, as the competition's rules say.
// Loaded before app.js; it uses app.js's helpers (record, live, score, openSheet…) when it runs.
'use strict';

const isFB = f => !!(f && f.rules && f.rules.sport === 'football');
const FB_CAUTION = ['Unsporting behaviour', 'Dissent', 'Persistent offences', 'Delaying the restart', 'Not respecting the distance', 'Entering or leaving without permission'];
const FB_SENDOFF = ['Serious foul play', 'Violent conduct', 'Spitting or biting', 'Denying an obvious goal (handball)', 'Denying an obvious goal-scoring opportunity', 'Offensive or abusive language'];
const fbOther = t => t === 'home' ? 'away' : 'home';
const fbShootP = f => f.rules.periods + 3;
const fbPeriodName = (f, p) => p === fbShootP(f) ? 'Penalties' : p > f.rules.periods ? `Extra time ${p === f.rules.periods + 1 ? '1st' : '2nd'} half` : p === 1 ? '1st half' : '2nd half';
// Minutes played before this period: the 2nd half starts at 45:00, extra time at 90:00 and 105:00.
const fbBase = (f, p) => p > f.rules.periods ? f.rules.periods * f.rules.periodMinutes + (p - f.rules.periods - 1) * f.rules.extraTimeMinutes : (p - 1) * f.rules.periodMinutes;
// The referee's watch shows match time: 45:00 then "+1:23" of added time. Counting down shows time left in the half.
function fbClockText(ms, f, p) {
  const len = periodLen(f, p) * 60000, base = fbBase(f, Math.max(1, p)) * 60000;
  if (countDown) { const left = len - ms; return left >= 0 ? mmss(left + 999) : '+' + mmss(-left); }
  return ms <= len ? mmss(base + ms) : `${mmss(base + len)}+${mmss(ms - len).replace(/^0/, '')}`;
}
const fbYellows = (m, team, n) => live(m).filter(e => e.type === 'card' && e.team === team && e.player === n && e.data.colour === 'yellow').length;
const fbSentOff = (m, team) => new Set(live(m).filter(e => e.type === 'card' && e.team === team && e.data.colour === 'red' && e.player != null).map(e => e.player));
// The team's shirt numbers (from the team sheet), else 1–18, for the pickers.
const fbRange = (f, team) => f[team].sheet.length ? f[team].sheet.map(p => p.shirt).sort((a, b) => a - b) : Array.from({ length: f.rules.squad.starters + f.rules.squad.bench }, (_, i) => i + 1);
const fbGrid = (f, team, act, data, opts = {}) => numberGrid(f, team, act, data, { range: fbRange(f, team), ...opts });

// Kicks from the penalty mark: five each, then one each until one team has scored more from the same number of kicks.
function fbShootout(m, f) {
  const ks = live(m).filter(e => e.type === 'shootout'), first = m.soFirst || 'home';
  const k = { home: ks.filter(e => e.team === 'home'), away: ks.filter(e => e.team === 'away') };
  const g = { home: k.home.filter(e => e.data.scored).length, away: k.away.filter(e => e.data.scored).length };
  const n = { home: k.home.length, away: k.away.length };
  let won = null;
  if (n.home <= 5 && n.away <= 5) {
    if (g.home > g.away + (5 - n.away)) won = 'home';
    else if (g.away > g.home + (5 - n.home)) won = 'away';
  }
  if (!won && n.home === n.away && n.home >= 5 && g.home !== g.away) won = g.home > g.away ? 'home' : 'away';
  return { ks, k, g, n, won, next: ks.length % 2 === 0 ? first : fbOther(first), first };
}

function fbView(m, f) {
  const s = score(m, f), c = clockMs(m), R = f.rules, SP = fbShootP(f);
  const before = m.period === 0, between = !m.running && m.periodLens[m.period - 1] != null, shoot = m.period === SP;
  const pmax = periodLen(f, Math.max(1, Math.min(m.period, R.periods + 2))) * 60000;
  const off = before || shoot ? 'disabled' : '';
  const level = s.home === s.away, ko = f.knockout !== false;
  const recent = live(m).filter(e => !['clock_pause', 'clock_resume', 'setup'].includes(e.type)).slice(-5).reverse();
  const teamVars = `<style>:root{--home:${f.home.colour};--away:${f.away.colour};--home-ink:${inkOn(f.home.colour)};--away-ink:${inkOn(f.away.colour)}}</style>`;
  const cardsOf = t => { const y = live(m).filter(e => e.type === 'card' && e.team === t && e.data.colour === 'yellow').length, r = fbSentOff(m, t).size;
    return `${y ? `<span class="fbc y">${y}</span>` : ''}${r ? `<span class="fbc r">${r}</span>` : ''}`; };
  const side = t => `<div class="col ${t}">
      <div class="nm">${esc(f[t].short || f[t].name)} ${cardsOf(t)}</div>
      <div class="pts">${s[t]}</div>
      <button class="act try big" data-act="fb-goal" data-team="${t}" ${off}>Goal</button>
      <div class="row2"><button class="act card-btn" data-act="fb-card" data-team="${t}" ${before ? 'disabled' : ''}>Card</button>
        <button class="act" data-act="fb-sub" data-team="${t}" ${before || shoot ? 'disabled' : ''}>Sub</button></div>
      <button class="act" data-act="fb-penmiss" data-team="${t}" ${off}>Penalty missed</button>
    </div>`;
  // Between periods: what comes next.
  let next = '';
  if (between) {
    if (m.period === 1) next = `<button class="primary big" data-act="start-period">Start 2nd half</button>`;
    else if (m.period === R.periods + 1) next = `<button class="primary big" data-act="start-period">Start extra time 2nd half</button>`;
    else if (m.period === R.periods && level && ko) next = `<div class="stack"><button class="primary big" data-act="start-period">Extra time (2 × ${R.extraTimeMinutes} min)</button>
        <button class="primary big" data-act="fb-shootout">Penalties (kicks from the penalty mark)</button>
        <button class="ghost" data-act="end-match">Full time: a draw</button></div><p class="muted small">Level in a knockout match. Follow the competition's rules: extra time, then penalties if still level; or straight to penalties.</p>`;
    else if (m.period === R.periods + 2 && level) next = `<button class="primary big" data-act="fb-shootout">Penalties (kicks from the penalty mark)</button>`;
    else next = `<button class="danger big" data-act="end-match">Full time</button>`;
  }
  let clock;
  if (shoot) {
    const so = fbShootout(m, f), dot = e => `<span class="so ${e.data.scored ? 'in' : 'out'}">${e.data.scored ? '●' : '○'}</span>`;
    const row = t => `<div class="sorow"><b>${esc(f[t].short || f[t].name)}</b><span>${so.k[t].map(dot).join('')}${'<span class="so">·</span>'.repeat(Math.max(0, 5 - so.k[t].length))}</span><b class="sog">${so.g[t]}</b></div>`;
    clock = `<section class="clock shootout"><div class="per">Penalties · ${s.home}–${s.away} after ${live(m).some(e => e.period > R.periods && e.period < SP) ? 'extra time' : 'full time'}</div>
      ${row(so.first)}${row(fbOther(so.first))}
      ${so.won ? `<p class="sowin">${esc(f[so.won].name)} win ${so.g[so.won]}–${so.g[fbOther(so.won)]} on penalties</p><button class="danger big" data-act="end-match">Full time</button>`
        : `<p class="sonext">Kick ${Math.floor(so.ks.length / 2) + 1}: <b>${esc(f[so.next].short || f[so.next].name)}</b>${so.n.home >= 5 && so.n.away >= 5 ? ' · sudden death' : ''}</p>
           <div class="row2"><button class="primary big" data-act="fb-kick" data-team="${so.next}" data-scored="1">Scored</button><button class="danger big" data-act="fb-kick" data-team="${so.next}" data-scored="0">Missed or saved</button></div>`}
    </section>`;
  } else clock = `<section class="clock ${m.running ? 'run' : ''} ${c >= pmax && !before ? 'over' : ''}">
      <div class="per">${before ? `Not started · ${R.periodMinutes}-min halves` : between ? (m.period === 1 ? 'Half time' : m.period === R.periods + 1 ? 'Extra time: half time' : m.period > R.periods ? 'End of extra time' : 'Full time?')
        : !m.running ? `<span class="off">Clock stopped</span> · ${fbPeriodName(f, m.period)}` : `${fbPeriodName(f, m.period)}${c >= pmax ? ' · <b class="added">added time</b>' : ''}`}</div>
      <div id="clock" class="time" data-act="clockdir-flip" title="Tap to count ${countDown ? 'up' : 'down'}">${fbClockText(c, f, Math.max(1, m.period))}</div>
      <div class="dir">${countDown ? 'Time left in the half' : 'Match time'} · tap clock to switch</div>
      ${before ? `<button class="primary big" data-act="start-period">Kick-off</button>` : between ? next
        : `<div class="row2"><button class="${m.running ? 'timeoff' : 'primary'} big" data-act="toggle">${m.running ? 'Stop clock' : 'Restart clock'}</button>
             <button class="ghost" data-act="end-period">End ${m.period > R.periods ? 'extra-time half' : 'half'}</button></div>`}
    </section>`;
  return `${teamVars}<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header>${voiceBar(f)}${S.lockBanner ? `<div class="pad">${S.lockBanner}</div>` : ''}
    ${before ? setupBar(f) : ''}
    ${before && !m.events.length ? `<button class="setupbar manualbar" data-act="manual-open"><span><b>Refereed without the app?</b><small>Enter the result after the match: goals and cards</small></span><span class="sws">›</span></button>` : ''}
    ${clock}
    <section class="cols">${side('home')}${side('away')}</section>
    <section class="log"><div class="loghead"><h3>Recent</h3>${recent.some(e => ['score', 'card', 'sub', 'penalty_missed', 'shootout'].includes(e.type)) ? `<button class="ghost small" data-act="undo">Undo last</button>` : ''}</div>
      ${recent.map(e => logLi(e, f, m)).join('') || '<p class="muted">Nothing yet.</p>'}
    </section>`;
}

function fbSetupHtml(f) {
  const su = f.setup, swatch = t => `<button class="swatchbtn" data-act="colour" data-team="${t}"><span class="sw" style="background:${f[t].colour}"></span><span>${esc(f[t].short || f[t].name)}</span></button>`;
  return `<section class="setup"><h3>Match setup</h3>
    <div class="setrow"><span>Half length</span><div class="seg"><button data-act="half" data-d="-1">−</button>
      <b class="halfv">${su.periodMinutes} min</b><button data-act="half" data-d="1">+</button></div></div>
    <div class="setrow"><span>Clock</span><div class="seg">
      <button class="${countDown ? '' : 'primary'}" data-act="clockdir" data-v="up">Match time</button>
      <button class="${countDown ? 'primary' : ''}" data-act="clockdir" data-v="down">Time left</button></div></div>
    <div class="setrow"><span>Shirt colours</span><div class="seg">${swatch('home')}${swatch('away')}</div></div>
    <p class="muted small">${f.rules.squad.starters} a side + ${f.rules.squad.bench} substitutes · extra time ${f.rules.extraTimeMinutes} min each way in a level knockout match, then penalties. The competition sets these.</p>
  </section>`;
}

function fbSetupBar(f) {
  const su = f.setup;
  return `<button class="setupbar" data-act="setup-open"><span><b>Match setup</b><small>${su.periodMinutes}-min halves · ${countDown ? 'time left' : 'match time'}</small></span>
    <span class="sws"><span class="sw" style="background:${f.home.colour}"></span><span class="sw" style="background:${f.away.colour}"></span>›</span></button>`;
}

function fbDescribe(e, f) {
  const nameOf = (team, n) => { const nm = playerName(f, team, n); return ` #${n}${nm ? ' ' + nm.split(' ').slice(-1)[0] : ''}`; };
  const t = e.team ? (f[e.team].short || f[e.team].name) + ' ' : '';
  if (e.type === 'score') return e.data.og ? `${t}own goal${e.player != null ? ` by${nameOf(fbOther(e.team), e.player)}` : ''}` : `${t}goal${e.data.pen ? ' (penalty)' : ''}${e.player != null ? nameOf(e.team, e.player) : ''}`;
  if (e.type === 'shootout') return `${t}penalty ${e.data.scored ? 'scored' : 'missed'}${e.player != null ? nameOf(e.team, e.player) : ''}`;
  if (e.type === 'penalty_missed') return `${t}penalty missed${e.player != null ? nameOf(e.team, e.player) : ''}`;
  if (e.type === 'card') return `${t}${e.data.colour === 'yellow' ? 'yellow' : e.data.secondYellow ? 'red (second yellow)' : 'red'} card${e.player != null ? nameOf(e.team, e.player) : ' (team official)'}`;
  if (e.type === 'sub') return `${t}sub #${e.data.on ?? '?'} on, #${e.data.off ?? '?'} off`;
  if (e.type === 'period_start') return e.period === 1 ? 'Kick-off' : e.period === fbShootP(f) ? 'Penalties' : `${fbPeriodName(f, e.period)} started`;
  if (e.type === 'period_end') return `End of ${fbPeriodName(f, e.period).toLowerCase()}`;
  return null;
}

// Actions. 'sheet' = a picker is open; 'done' = it closed itself; true = re-render.
function fbAct(act, b, m, f, team, n) {
  const T = f[team] ? (f[team].short || f[team].name) : '';
  switch (act) {
    case 'fb-goal':
      if (isTimeOff(m)) { openSheet('Clock stopped', `<p>Goals are scored in play.</p><button class="primary big wide" data-act="fb-timeon-goal" data-team="${team}">Restart clock &amp; record</button>`); return 'sheet'; }
      // falls through
    case 'fb-goal-kind':
      openSheet(`Goal · ${T}`, `<div class="stack"><button class="primary big wide" data-act="fb-goal-pick" data-team="${team}" data-how="">Goal</button>
        <button class="wide" data-act="fb-goal-pick" data-team="${team}" data-how="pen">Penalty kick</button>
        <button class="wide ghost" data-act="fb-goal-pick" data-team="${team}" data-how="og">Own goal (by a ${esc(f[fbOther(team)].short || f[fbOther(team)].name)} player)</button></div>`); return 'sheet';
    case 'fb-timeon-goal':
      m.since = Date.now(); m.running = true; record(m, 'clock_resume'); keepAwake(true); return fbAct('fb-goal-kind', b, m, f, team, n);
    case 'fb-goal-pick': {
      const how = b.dataset.how, side = how === 'og' ? fbOther(team) : team;
      openSheet(how === 'og' ? `Own goal · which ${f[side].short || f[side].name} player?` : `${how === 'pen' ? 'Penalty' : 'Goal'} · ${T} · who scored?`,
        fbGrid(f, side, 'fb-goal-ok', `data-for="${team}" data-how="${how}"`, { enabled: onField(m, f, side) || undefined, note: 'Players on the pitch.' })); return 'sheet';
    }
    case 'fb-goal-ok': {
      const how = b.dataset.how;
      record(m, 'score', { team: b.dataset.for, player: n, data: { kind: 'goal', ...(how === 'pen' ? { pen: true } : how === 'og' ? { og: true } : {}) } }); buzz([60, 60, 60]); closeSheet(); return 'done';
    }
    case 'fb-penmiss': openSheet(`Penalty missed · ${T} · who took it?`, fbGrid(f, team, 'fb-penmiss-ok', '', { enabled: onField(m, f, team) || undefined, note: 'Players on the pitch.' })); return 'sheet';
    case 'fb-penmiss-ok': record(m, 'penalty_missed', { team, player: n }); closeSheet(); return 'done';
    case 'fb-card': openSheet(`Card · ${T}`, `<div class="stack"><button class="cardpick yellow" data-act="fb-card-who" data-team="${team}" data-colour="yellow">Yellow card (caution)</button>
        <button class="cardpick red" data-act="fb-card-who" data-team="${team}" data-colour="red">Red card (sending off)</button></div>`); return 'sheet';
    case 'fb-card-who': {
      const sent = fbSentOff(m, team), all = new Set(fbRange(f, team).filter(x => !sent.has(x)));
      openSheet(`${b.dataset.colour === 'yellow' ? 'Yellow' : 'Red'} card · ${T} · who?`, fbGrid(f, team, 'fb-card-why', `data-colour="${b.dataset.colour}"`,
        { enabled: all, note: 'Players on the pitch or on the bench. "Not sure who" for a team official.' })); return 'sheet';
    }
    case 'fb-card-why': {
      const colour = b.dataset.colour, list = colour === 'yellow' ? FB_CAUTION : FB_SENDOFF;
      openSheet('Reason', `<div class="stack">${list.map(r => `<button class="wide ghost" data-act="fb-card-ok" data-team="${team}" data-n="${n ?? ''}" data-colour="${colour}" data-reason="${esc(r)}">${esc(r)}</button>`).join('')}
        <button class="primary wide" data-act="fb-card-ok" data-team="${team}" data-n="${n ?? ''}" data-colour="${colour}" data-reason="">Skip</button></div>`); return 'sheet';
    }
    case 'fb-card-ok': {
      const colour = b.dataset.colour, reason = b.dataset.reason;
      record(m, 'card', { team, player: n, data: { colour, ...(reason ? { reason } : {}) } }); buzz([60]);
      // A second caution in the match: the player is sent off.
      if (colour === 'yellow' && n != null && fbYellows(m, team, n) === 2) {
        record(m, 'card', { team, player: n, data: { colour: 'red', secondYellow: true, reason: 'Second caution' } }); buzz([300, 100, 300]);
        openSheet(`${T} #${n}: second yellow`, `<p><b>#${n} ${esc(playerName(f, team, n) || '')}</b> has a second caution and is sent off (red card). ${esc(f[team].short || f[team].name)} play with one player fewer.</p><button class="primary wide" data-act="close">OK</button>`); return 'sheet';
      }
      closeSheet(); return 'done';
    }
    case 'fb-sub': openSheet(`Substitution · ${T} · player coming OFF`, fbGrid(f, team, 'fb-sub-off', '', { unknown: false, enabled: onField(m, f, team) || undefined, note: 'Players on the pitch.' })); return 'sheet';
    case 'fb-sub-off': {
      const offf = offField(m, f, team), gone = new Set(live(m).filter(e => e.type === 'sub' && e.team === team).map(e => e.data.off));
      // A player who has been substituted can't come back on (unless the competition allows return substitutions).
      const can = offf && new Set([...offf].filter(x => !gone.has(x)));
      openSheet(`#${n} off · player coming ON`, fbGrid(f, team, 'fb-sub-ok', `data-off="${n}"`, { unknown: false, enabled: can || undefined, note: 'Substitutes not yet used.' })); return 'sheet';
    }
    case 'fb-sub-ok': record(m, 'sub', { team, data: { kind: 'tactical', off: Number(b.dataset.off), on: n } }); buzz([60]); closeSheet(); return 'done';
    case 'fb-shootout': openSheet('Penalties · who kicks first?', `<p class="muted small">The referee tosses a coin; the winner chooses the goal or to kick first or second.</p><div class="stack">
        ${['home', 'away'].map(t => `<button class="wide primary" data-act="fb-shootout-go" data-team="${t}">${esc(f[t].name)} first</button>`).join('')}</div>`); return 'sheet';
    case 'fb-shootout-go':
      if (m.running) { m.accMs += Date.now() - m.since; m.running = false; }
      m.soFirst = team; m.period = fbShootP(f); m.accMs = 0; m.periodLens[m.period - 1] = undefined;
      record(m, 'period_start'); buzz([80]); closeSheet(); return 'done';
    case 'fb-kick': openSheet(`Penalty ${b.dataset.scored === '1' ? 'scored' : 'missed'} · ${T} · who took it?`, fbGrid(f, team, 'fb-kick-ok', `data-scored="${b.dataset.scored}"`,
        { enabled: (() => { const s = fbSentOff(m, team); return new Set(fbRange(f, team).filter(x => !s.has(x))); })(), note: 'Players on the pitch at the end of the match take the kicks.' })); return 'sheet';
    case 'fb-kick-ok': record(m, 'shootout', { team, player: n, data: { scored: b.dataset.scored === '1' } }); buzz(b.dataset.scored === '1' ? [60, 60, 60] : [200]); closeSheet(); return 'done';
  }
  return false;
}
