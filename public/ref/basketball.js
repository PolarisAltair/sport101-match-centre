// Basketball scoring screen (FIBA) for the scorer or referee: quarters and overtime, 2s, 3s and free throws by player,
// missed shots, personal / technical / unsportsmanlike / disqualifying fouls with foul-outs, team fouls and the
// penalty (free throws from the 5th team foul in a quarter), and timeouts left.
// Loaded before app.js; it uses app.js's helpers (record, live, score, openSheet…) when it runs.
'use strict';

const isBB = f => !!(f && f.rules && f.rules.sport === 'basketball');
const BB_PTS = { two: 2, three: 3, free_throw: 1 };
const BB_LABEL = { two: '2 points', three: '3 points', free_throw: 'Free throw' };
const BB_MISS = { two: '2-point shot', three: '3-point shot', ft: 'Free throw' };
const BB_FOUL = { personal: 'Personal foul', technical: 'Technical foul', unsportsmanlike: 'Unsportsmanlike foul', disqualifying: 'Disqualifying foul' };

// A player's fouls: personal, technical and unsportsmanlike all count towards fouling out (5).
// Disqualified: a disqualifying foul, or two technicals, two unsportsmanlikes, or one of each.
function bbPlayerFouls(m, team, n) {
  const list = live(m).filter(e => e.type === 'foul' && e.team === team && e.player === n);
  const t = list.filter(e => e.data.kind === 'technical').length, u = list.filter(e => e.data.kind === 'unsportsmanlike').length;
  return { total: list.filter(e => e.data.kind !== 'disqualifying').length, dq: list.some(e => e.data.kind === 'disqualifying') || t + u >= 2 };
}
const bbOut = (m, f, team, n) => { const x = bbPlayerFouls(m, team, n); return x.dq ? 'Disqualified' : x.total >= (f.rules.foulLimit || 5) ? 'Fouled out' : ''; };
// Team fouls in this quarter (overtime counts as the 4th quarter): every foul by a player; not those on the coach or bench.
function bbTeamFouls(m, f, team) {
  const q = Math.max(1, m.period), from = q > f.rules.periods ? f.rules.periods : q;
  return live(m).filter(e => e.type === 'foul' && e.team === team && e.period >= from && (q > f.rules.periods || e.period === q) && e.player != null).length;
}
// Timeouts: 2 in the first half, 3 in the second, 1 in each overtime.
function bbTimeoutsLeft(m, f, team) {
  const q = Math.max(1, m.period), T = f.rules.timeouts || { firstHalf: 2, secondHalf: 3, overtime: 1 };
  const used = p => live(m).filter(e => e.type === 'timeout' && e.team === team && p(e.period)).length;
  if (q <= 2) return T.firstHalf - used(p => p <= 2);
  if (q <= f.rules.periods) return T.secondHalf - used(p => p > 2 && p <= f.rules.periods);
  return T.overtime - used(p => p === q);
}
function bbShooting(m, team) {
  const r = { fg: [0, 0], three: [0, 0], ft: [0, 0] };
  for (const e of live(m)) {
    if (e.team !== team) continue;
    const k = e.type === 'score' ? e.data.kind : e.type === 'shot_missed' ? e.data.shot : null, made = e.type === 'score' ? 1 : 0;
    if (k === 'two' || k === 'three') { r.fg[0] += made; r.fg[1]++; }
    if (k === 'three') { r.three[0] += made; r.three[1]++; }
    if (k === 'free_throw' || k === 'ft') { r.ft[0] += made; r.ft[1]++; }
  }
  return r;
}
const bbPeriodName = (f, p) => p > f.rules.periods ? `Overtime${p - f.rules.periods > 1 ? ' ' + (p - f.rules.periods) : ''}` : `Quarter ${p}`;

function bbView(m, f) {
  const s = score(m, f), c = clockMs(m), pmax = periodLen(f, Math.max(1, m.period)) * 60000;
  const before = m.period === 0, between = !m.running && m.periodLens[m.period - 1] != null;
  const level = s.home === s.away, regEnd = m.period >= f.rules.periods;
  const recent = live(m).filter(e => !['clock_pause', 'clock_resume', 'setup'].includes(e.type)).slice(-6).reverse();
  const off = before ? 'disabled' : '';
  const side = t => { const tf = bbTeamFouls(m, f, t), pen = tf >= (f.rules.teamFoulLimit || 4), to = bbTimeoutsLeft(m, f, t), sh = bbShooting(m, t);
    return `<div class="col ${t}">
      <div class="nm">${esc(f[t].short || f[t].name)}</div>
      <div class="pts">${s[t]}</div>
      <div class="tr">Fouls ${tf}${pen ? ' · <b class="pen">PENALTY</b>' : ''} · TO left ${Math.max(0, to)}</div>
      <div class="row3"><button class="act try" data-act="bb-score" data-team="${t}" data-kind="two" ${off}>+2</button>
        <button class="act try" data-act="bb-score" data-team="${t}" data-kind="three" ${off}>+3</button>
        <button class="act try" data-act="bb-score" data-team="${t}" data-kind="free_throw" ${off}>FT</button></div>
      <div class="row2"><button class="act" data-act="bb-miss" data-team="${t}" ${off}>Miss</button>
        <button class="act card-btn" data-act="bb-foul" data-team="${t}" ${off}>Foul</button></div>
      <button class="act" data-act="bb-timeout" data-team="${t}" ${before || to <= 0 ? 'disabled' : ''}>Timeout</button>
      <div class="tr small">FG ${sh.fg[0]}/${sh.fg[1]} · 3P ${sh.three[0]}/${sh.three[1]} · FT ${sh.ft[0]}/${sh.ft[1]}</div>
    </div>`; };
  const teamVars = `<style>:root{--home:${f.home.colour};--away:${f.away.colour};--home-ink:${inkOn(f.home.colour)};--away-ink:${inkOn(f.away.colour)}}</style>`;
  // After the 4th quarter or an overtime: level means another overtime; otherwise full time.
  const nextBtn = between && regEnd
    ? (level ? `<button class="primary big" data-act="start-period">Start overtime (${f.rules.extraTimeMinutes} min)</button><p class="muted small">Level: play overtime until there is a winner.</p>`
             : `<button class="danger big" data-act="end-match">Full time</button>`)
    : between ? `<button class="primary big" data-act="start-period">Start quarter ${m.period + 1}</button>` : '';
  return `${teamVars}<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header>${voiceBar(f)}${S.lockBanner ? `<div class="pad">${S.lockBanner}</div>` : ''}
    ${before ? setupBar(f) : ''}
    ${before && !m.events.length ? `<button class="setupbar manualbar" data-act="manual-open"><span><b>Scored on paper?</b><small>Enter the result after the match</small></span><span class="sws">›</span></button>` : ''}
    <section class="clock ${m.running ? 'run' : ''} ${c >= pmax ? 'over' : ''}">
      <div class="per">${before ? `Not started · ${f.rules.periodMinutes}-min quarters` : between ? (m.period === 2 ? 'Half time' : `End of ${bbPeriodName(f, m.period).toLowerCase()}`)
        : !m.running ? `<span class="off">Time off</span> · ${bbPeriodName(f, m.period)}` : bbPeriodName(f, m.period)}</div>
      <div id="clock" class="time" data-act="clockdir-flip" title="Tap to count ${countDown ? 'up' : 'down'}">${clockText(c, f, m.period)}</div>
      <div class="dir">${countDown ? 'Counting down' : 'Counting up'} · tap clock to switch</div>
      ${before ? `<button class="primary big" data-act="start-period">Tip-off</button>` : between ? nextBtn
        : `<div class="row2"><button class="${m.running ? 'timeoff' : 'primary'} big" data-act="toggle">${m.running ? 'Time off' : 'Time on'}</button>
             <button class="ghost" data-act="end-period">End ${m.period > f.rules.periods ? 'overtime' : 'quarter'}</button></div>`}
    </section>
    <section class="cols">${side('home')}${side('away')}</section>
    <section class="log"><div class="loghead"><h3>Recent</h3>${recent.some(e => ['score', 'shot_missed', 'foul', 'timeout'].includes(e.type)) ? `<button class="ghost small" data-act="undo">Undo last</button>` : ''}</div>
      ${recent.map(e => logLi(e, f, m)).join('') || '<p class="muted">Nothing yet.</p>'}
    </section>`;
}

function bbSetupHtml(f) {
  const su = f.setup, swatch = t => `<button class="swatchbtn" data-act="colour" data-team="${t}"><span class="sw" style="background:${f[t].colour}"></span><span>${esc(f[t].short || f[t].name)}</span></button>`;
  return `<section class="setup"><h3>Match setup</h3>
    <div class="setrow"><span>Quarter length</span><div class="seg"><button data-act="half" data-d="-1">−</button>
      <b class="halfv">${su.periodMinutes} min</b><button data-act="half" data-d="1">+</button></div></div>
    <div class="setrow"><span>Clock</span><div class="seg">
      <button class="${countDown ? '' : 'primary'}" data-act="clockdir" data-v="up">Count up</button>
      <button class="${countDown ? 'primary' : ''}" data-act="clockdir" data-v="down">Count down</button></div></div>
    <div class="setrow"><span>Shirt colours</span><div class="seg">${swatch('home')}${swatch('away')}</div></div>
    <p class="muted small">5 on court + 7 · overtime ${f.rules.extraTimeMinutes} min · fouled out on ${f.rules.foulLimit || 5} fouls · penalty from the ${(f.rules.teamFoulLimit || 4) + 1}th team foul a quarter. The competition sets these.</p>
  </section>`;
}

// Who: the team's players by shirt number (fouled-out and disqualified players greyed out), or the team.
function bbPicker(m, f, team, act, data, title, opts = {}) {
  const sheet = f[team].sheet;
  const btns = sheet.map(p => { const out = opts.allowOut ? '' : bbOut(m, f, team, p.shirt), pf = bbPlayerFouls(m, team, p.shirt).total;
    return `<button class="num ${out ? 'off' : ''}" ${out ? 'disabled' : ''} data-act="${act}" data-team="${team}" data-n="${p.shirt}" ${data}><b>${p.shirt}</b><small>${esc(p.name.split(' ').slice(-1)[0])}${pf ? ` · ${pf}F` : ''}</small></button>`; }).join('');
  openSheet(title, `${sheet.length ? `<div class="grid">${btns}</div>` : ''}
    <button class="ghost wide" data-act="${act}" data-team="${team}" data-n="" ${data}>${opts.bench ? 'Coach or bench' : sheet.length ? 'Not sure who' : 'Record for the team'}</button>`);
}

// Actions. 'sheet' = a picker is open; 'done' = it closed itself; true = re-render.
function bbAct(act, b, m, f, team, n) {
  const T = f[team] ? (f[team].short || f[team].name) : '';
  switch (act) {
    case 'bb-score': bbPicker(m, f, team, 'bb-score-ok', `data-kind="${b.dataset.kind}"`, `${BB_LABEL[b.dataset.kind]} · ${T} · who scored?`); return 'sheet';
    case 'bb-score-ok': record(m, 'score', { team, player: n, data: { kind: b.dataset.kind } }); buzz([40]); closeSheet(); return 'done';
    case 'bb-miss': openSheet(`Missed · ${T}`, `<div class="stack">${Object.entries(BB_MISS).map(([k, l]) => `<button class="wide" data-act="bb-miss-kind" data-team="${team}" data-shot="${k}">${l}</button>`).join('')}</div>`); return 'sheet';
    case 'bb-miss-kind': bbPicker(m, f, team, 'bb-miss-ok', `data-shot="${b.dataset.shot}"`, `${BB_MISS[b.dataset.shot]} missed · who?`); return 'sheet';
    case 'bb-miss-ok': record(m, 'shot_missed', { team, player: n, data: { shot: b.dataset.shot } }); closeSheet(); return 'done';
    case 'bb-foul': openSheet(`Foul · ${T}`, `<div class="stack">${Object.entries(BB_FOUL).map(([k, l]) =>
        `<button class="wide ${k === 'personal' ? 'primary big' : k === 'disqualifying' ? 'danger' : ''}" data-act="bb-foul-kind" data-team="${team}" data-kind="${k}">${l}</button>`).join('')}</div>`); return 'sheet';
    case 'bb-foul-kind': bbPicker(m, f, team, 'bb-foul-ok', `data-kind="${b.dataset.kind}"`, `${BB_FOUL[b.dataset.kind]} · who?`, { bench: b.dataset.kind === 'technical' }); return 'sheet';
    case 'bb-foul-ok': {
      record(m, 'foul', { team, player: n, data: { kind: b.dataset.kind } }); buzz([60]);
      const out = n != null && bbOut(m, f, team, n), tf = bbTeamFouls(m, f, team), lim = f.rules.teamFoulLimit || 4;
      if (out) { buzz([300, 100, 300]); openSheet(`${T} #${n} ${out.toLowerCase()}`, `<p><b>#${n} ${esc(playerName(f, team, n) || '')}</b> ${out === 'Fouled out' ? `has ${f.rules.foulLimit || 5} fouls and must leave the game` : 'is disqualified and must leave the game and its surroundings'}. A substitute comes on.</p><button class="primary wide" data-act="close">OK</button>`); return 'sheet'; }
      if (tf === lim) { openSheet(`${T}: ${lim} team fouls`, `<p>From the next foul this quarter, ${esc(f[team === 'home' ? 'away' : 'home'].short || f[team === 'home' ? 'away' : 'home'].name)} shoot free throws (team foul penalty).</p><button class="primary wide" data-act="close">OK</button>`); return 'sheet'; }
      closeSheet(); return 'done';
    }
    case 'bb-timeout': {
      if (m.running) { m.accMs += Date.now() - m.since; m.running = false; record(m, 'clock_pause'); }
      record(m, 'timeout', { team }); buzz([60]); return true;
    }
  }
  return false;
}
