// Netball scoring screen for the umpire or scorer: four quarters, centre pass, goals by GS or GA (and the Super Shot
// where the competition uses it), missed shots for the shooting percentage, sanctions and line-up changes.
// Loaded before app.js; it uses app.js's helpers (record, live, score, openSheet…) when it runs.
'use strict';

const NB_POS = ['GS', 'GA', 'WA', 'C', 'WD', 'GD', 'GK'];
const NB_SHOOTERS = ['GS', 'GA'];
const NB_REASONS = ['Contact', 'Obstruction', 'Dangerous play', 'Unsporting behaviour', 'Repeated infringements', 'Delaying play'];
const isNB = f => !!(f && f.rules && f.rules.sport === 'netball');
const nbOther = t => t === 'home' ? 'away' : 'home';

// Who is in each position. The starting seven are the team sheet's starters in shirt order (GS, GA, WA, C, WD, GD, GK);
// the scorer can change them before the start. Changes during the match are events: a substitution in a position,
// two players swapping positions, a player ordered off (the position stays empty).
function nbLineup(m, f, team) {
  const starters = f[team].sheet.filter(p => p.starter).map(p => p.shirt).sort((a, b) => a - b);
  const start = (m.nbStart && m.nbStart[team]) || NB_POS.map((_, i) => starters[i] ?? null);
  const lu = Object.fromEntries(NB_POS.map((p, i) => [p, start[i] ?? null]));
  for (const e of live(m)) {
    if (e.team !== team) continue;
    if (e.type === 'sub' && e.data.pos) lu[e.data.pos] = e.data.on ?? null;
    if (e.type === 'note' && e.data.kind === 'swap') { const x = lu[e.data.a]; lu[e.data.a] = lu[e.data.b]; lu[e.data.b] = x; }
    if (e.type === 'card' && e.data.colour === 'ordered_off') for (const p of NB_POS) if (lu[p] === e.player) lu[p] = null;
  }
  return lu;
}
const nbName = (f, team, n) => { const nm = n != null && playerName(f, team, n); return nm ? nm.split(' ').slice(-1)[0] : n != null ? `#${n}` : '—'; };

// Centre pass: the teams take turns to start each quarter; after every goal the other team takes it.
function nbCentre(m, f) {
  const first = f.setup.firstCentre === 'away' ? 'away' : 'home', q = Math.max(1, m.period);
  let t = q % 2 === 1 ? first : nbOther(first);
  if (live(m).filter(e => e.type === 'score' && e.period === q).length % 2) t = nbOther(t);
  return t;
}
function nbShots(m, team) {
  let made = 0, all = 0;
  for (const e of live(m)) if (e.team === team) {
    if (e.type === 'score') { made++; all++; } else if (e.type === 'shot_missed') all++;
  }
  return { made, all };
}
// Super Shot: in the last minutes of each quarter (not extra time), where the competition uses it.
const nbSuperOn = (m, f) => !!f.rules.superShot && m.running && m.period >= 1 && m.period <= f.rules.periods
  && clockMs(m) >= (f.rules.periodMinutes - (f.rules.superShotMinutes || 5)) * 60000;
const nbPeriodName = (f, p) => p > f.rules.periods ? `Extra time ${p - f.rules.periods}` : `Quarter ${p}`;
const NB_BREAK = ['Quarter time', 'Half time', 'Three-quarter time'];

function nbView(m, f) {
  const s = score(m, f), bins = sinBins(m, f), c = clockMs(m), pmax = periodLen(f, Math.max(1, m.period)) * 60000;
  const before = m.period === 0, between = !m.running && m.periodLens[m.period - 1] != null;
  const off = before || between ? 'disabled' : '';
  const centre = !before && !between ? nbCentre(m, f) : null, sup = nbSuperOn(m, f);
  const recent = live(m).filter(e => !['clock_pause', 'clock_resume', 'setup'].includes(e.type)).slice(-5).reverse();
  const side = t => { const lu = nbLineup(m, f, t), sh = nbShots(m, t);
    return `<div class="col ${t}">
      <div class="nm">${esc(f[t].short || f[t].name)}${centre === t ? ' <span class="cp" title="Centre pass">● CP</span>' : ''}</div>
      <div class="pts">${s[t]}</div><div class="tr">${sh.all ? `${sh.made}/${sh.all} shots · ${Math.round(100 * sh.made / sh.all)}%` : 'No shots yet'}</div>
      ${NB_SHOOTERS.map(p => `<button class="act try" data-act="nb-goal" data-team="${t}" data-pos="${p}" ${off}>Goal ${p}<small>${esc(nbName(f, t, lu[p]))}</small></button>`).join('')}
      ${f.rules.superShot ? `<div class="row2">${NB_SHOOTERS.map(p => `<button class="act super" data-act="nb-goal" data-team="${t}" data-pos="${p}" data-super="1" ${sup ? '' : 'disabled'}>Super ${p}</button>`).join('')}</div>` : ''}
      <button class="act" data-act="nb-miss" data-team="${t}" ${off}>Missed shot</button>
      <div class="row2"><button class="act card-btn" data-act="card" data-team="${t}" ${before ? 'disabled' : ''}>Sanction</button>
        <button class="act" data-act="nb-lineup" data-team="${t}">Positions</button></div>
    </div>`; };
  const teamVars = `<style>:root{--home:${f.home.colour};--away:${f.away.colour};--home-ink:${inkOn(f.home.colour)};--away-ink:${inkOn(f.away.colour)}}</style>`;
  const level = s.home === s.away;
  return `${teamVars}<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header>${voiceBar(f)}${S.lockBanner ? `<div class="pad">${S.lockBanner}</div>` : ''}
    ${before ? setupBar(f) : ''}
    ${before && !m.events.length ? `<button class="setupbar manualbar" data-act="manual-open"><span><b>Scored on paper?</b><small>Enter the result after the match: goals and sanctions</small></span><span class="sws">›</span></button>` : ''}
    <section class="clock ${m.running ? 'run' : ''} ${c >= pmax ? 'over' : ''}">
      <div class="per">${before ? `Not started · ${f.rules.periodMinutes}-min quarters${f.rules.superShot ? ' · Super Shot' : ''}`
        : between ? (m.period <= f.rules.periods ? NB_BREAK[m.period - 1] || 'Full time?' : `End of ${nbPeriodName(f, m.period).toLowerCase()}`)
        : !m.running ? `<span class="off">Time off</span> · ${nbPeriodName(f, m.period)}` : `${nbPeriodName(f, m.period)}${m.period <= f.rules.periods ? ` of ${f.rules.periods}` : ''}${sup ? ' · <b class="supnow">Super Shot</b>' : ''}`}</div>
      <div id="clock" class="time" data-act="clockdir-flip" title="Tap to count ${countDown ? 'up' : 'down'}">${clockText(c, f, m.period)}</div>
      <div class="dir">${countDown ? 'Counting down' : 'Counting up'} · tap clock to switch</div>
      ${before ? `<button class="primary big" data-act="start-period">First centre pass: ${esc(f[f.setup.firstCentre === 'away' ? 'away' : 'home'].short || f[f.setup.firstCentre === 'away' ? 'away' : 'home'].name)}</button>`
        : between ? (isExtra(f, m.period + 1) && !extraAllowed(f, m, s)
            ? `<div class="row2"><button class="danger big" data-act="end-match">Full time</button></div>`
            : `<div class="row2"><button class="primary" data-act="start-period">${isExtra(f, m.period + 1) ? `Start extra time (${f.rules.extraTimeMinutes} min)` : `Start quarter ${m.period + 1}`}</button>${m.period >= f.rules.periods ? '<button class="danger" data-act="end-match">Full time</button>' : ''}</div>`
              + (m.period === f.rules.periods && level ? `<p class="muted small">Level at full time in a knockout match: play extra time, ${f.rules.extraTimeMinutes} minutes each way.</p>` : ''))
        : `<div class="row2"><button class="${m.running ? 'timeoff' : 'primary'} big" data-act="toggle">${m.running ? 'Time off' : 'Time on'}</button>
             <button class="ghost" data-act="end-period">End quarter</button></div>`}
    </section>
    <div id="bins">${binsHtml(bins, f, [])}</div>
    <section class="cols">${side('home')}${side('away')}</section>
    <section class="log"><div class="loghead"><h3>Recent</h3>${recent.some(e => ['score', 'card', 'sub', 'shot_missed', 'note'].includes(e.type) && !(e.type === 'note' && e.data.kind !== 'swap')) ? `<button class="ghost small" data-act="undo">Undo last</button>` : ''}</div>
      ${recent.map(e => logLi(e, f, m)).join('') || '<p class="muted">Nothing yet.</p>'}
    </section>`;
}

function nbSetupHtml(f) {
  const su = f.setup, swatch = t => `<button class="swatchbtn" data-act="colour" data-team="${t}"><span class="sw" style="background:${f[t].colour}"></span><span>${esc(f[t].short || f[t].name)}</span></button>`;
  const cp = t => `<button class="${(su.firstCentre === 'away' ? 'away' : 'home') === t ? 'primary' : ''}" data-act="nb-first" data-team="${t}">${esc(f[t].short || f[t].name)}</button>`;
  return `<section class="setup"><h3>Match setup</h3>
    <div class="setrow"><span>Quarter length</span><div class="seg"><button data-act="half" data-d="-1">−</button>
      <b class="halfv">${su.periodMinutes} min</b><button data-act="half" data-d="1">+</button></div></div>
    <div class="setrow"><span>First centre pass (won the toss)</span><div class="seg">${cp('home')}${cp('away')}</div></div>
    <div class="setrow"><span>Clock</span><div class="seg">
      <button class="${countDown ? '' : 'primary'}" data-act="clockdir" data-v="up">Count up</button>
      <button class="${countDown ? 'primary' : ''}" data-act="clockdir" data-v="down">Count down</button></div></div>
    <div class="setrow"><span>Bib colours</span><div class="seg">${swatch('home')}${swatch('away')}</div></div>
    <p class="muted small">${f.rules.squad.starters} on court + ${f.rules.squad.bench} · suspension ${f.rules.cards.suspension?.minutes ?? 2} min${f.rules.superShot ? ` · Super Shot in the last ${f.rules.superShotMinutes || 5} min of each quarter` : ''}. The competition sets these.</p>
  </section>`;
}

// Picking a player for a position: on-court players swap positions; a bench player comes on.
function nbPosSheet(m, f, team, pos) {
  const lu = nbLineup(m, f, team), here = lu[pos], onCourt = new Set(Object.values(lu).filter(x => x != null));
  const sheet = f[team].sheet;
  const sent = new Set(live(m).filter(e => e.type === 'card' && e.team === team && e.data.colour === 'ordered_off').map(e => e.player));
  const row = (p, label, act) => `<button class="wide left" data-act="${act}" data-team="${team}" data-pos="${pos}" data-n="${p.shirt}"><b>${label}</b> #${p.shirt} ${esc(p.name)}</button>`;
  const posOf = n => NB_POS.find(p => lu[p] === n);
  openSheet(`${f[team].short || f[team].name} · ${pos}${here != null ? `: #${here} ${esc(nbName(f, team, here))}` : ''}`, sheet.length ? `<div class="stack">
    <p class="muted small">${m.period === 0 ? 'Set the starting seven.' : 'Substitutions are made at an interval, or during play for injury, illness or blood (time off).'}</p>
    ${sheet.filter(p => onCourt.has(p.shirt) && p.shirt !== here).map(p => row(p, `Swap with ${posOf(p.shirt)}`, 'nb-swap')).join('')}
    ${sheet.filter(p => !onCourt.has(p.shirt) && !sent.has(p.shirt)).map(p => row(p, 'On', 'nb-on')).join('')}</div>`
    : '<p>No team sheet for this team. Goals are recorded by position only.</p>');
}

// Actions. Returns true when handled (app.js then re-renders unless told otherwise).
function nbAct(act, b, m, f, team, n) {
  switch (act) {
    case 'nb-first': m.setup = { ...f.setup, firstCentre: team }; save(m); return true;
    case 'nb-goal': {
      if (isTimeOff(m)) { openSheet('Time is off', `<p>Goals are only scored in play.</p><button class="primary big wide" data-act="nb-timeon-goal" data-team="${team}" data-pos="${b.dataset.pos}" data-super="${b.dataset.super || ''}">Time on &amp; record</button>`); return 'sheet'; }
      const pos = b.dataset.pos, lu = nbLineup(m, f, team);
      record(m, 'score', { team, player: lu[pos] ?? null, data: { kind: b.dataset.super ? 'super_shot' : 'goal', pos } }); buzz([60]);
      return true;
    }
    case 'nb-timeon-goal': {
      m.since = Date.now(); m.running = true; record(m, 'clock_resume'); keepAwake(true);
      const lu = nbLineup(m, f, team), pos = b.dataset.pos;
      record(m, 'score', { team, player: lu[pos] ?? null, data: { kind: b.dataset.super ? 'super_shot' : 'goal', pos } }); buzz([60]); closeSheet(); return 'done';
    }
    case 'nb-miss': {
      const lu = nbLineup(m, f, team), sup = nbSuperOn(m, f);
      openSheet(`Missed shot · ${f[team].short || f[team].name}`, `<div class="stack">${NB_SHOOTERS.map(p => `<button class="wide" data-act="nb-miss-ok" data-team="${team}" data-pos="${p}">${p} · ${esc(nbName(f, team, lu[p]))}</button>`).join('')}
        ${sup ? NB_SHOOTERS.map(p => `<button class="wide ghost" data-act="nb-miss-ok" data-team="${team}" data-pos="${p}" data-super="1">Super Shot missed · ${p}</button>`).join('') : ''}</div>`);
      return 'sheet';
    }
    case 'nb-miss-ok': {
      const lu = nbLineup(m, f, team), pos = b.dataset.pos;
      record(m, 'shot_missed', { team, player: lu[pos] ?? null, data: { pos, ...(b.dataset.super ? { super: true } : {}) } }); closeSheet(); return 'done';
    }
    case 'nb-lineup': {
      const lu = nbLineup(m, f, team);
      openSheet(`Positions · ${f[team].short || f[team].name}`, `<div class="lineup">${NB_POS.map(p => `<button class="pos" data-act="nb-pos" data-team="${team}" data-pos="${p}"><b>${p}</b><span>${lu[p] != null ? `#${lu[p]} ${esc(nbName(f, team, lu[p]))}` : '—'}</span></button>`).join('')}</div>
        <p class="muted small">Tap a position to change who plays there.</p>`);
      return 'sheet';
    }
    case 'nb-pos': nbPosSheet(m, f, team, b.dataset.pos); return 'sheet';
    case 'nb-swap': case 'nb-on': {
      const pos = b.dataset.pos, lu = nbLineup(m, f, team);
      if (m.period === 0) {   // before the start: just the starting seven, nothing recorded
        const start = NB_POS.map(p => lu[p]);
        const i = NB_POS.indexOf(pos), j = start.indexOf(n);
        if (j >= 0) start[j] = start[i];
        start[i] = n;
        m.nbStart = { ...(m.nbStart || {}), [team]: start }; save(m); closeSheet(); return 'done';
      }
      if (act === 'nb-swap') { record(m, 'note', { team, data: { kind: 'swap', a: pos, b: NB_POS.find(p => lu[p] === n) } }); closeSheet(); return 'done'; }
      openSheet(`#${n} on at ${pos} · why?`, `<div class="stack">${[['tactical', 'Tactical (at an interval)'], ['injury', 'Injury or illness'], ['blood', 'Blood']].map(([k, l]) =>
        `<button class="wide" data-act="nb-sub-ok" data-team="${team}" data-pos="${pos}" data-n="${n}" data-kind="${k}">${l}</button>`).join('')}</div>`);
      return 'sheet';
    }
    case 'nb-sub-ok': {
      const pos = b.dataset.pos, lu = nbLineup(m, f, team);
      record(m, 'sub', { team, data: { kind: b.dataset.kind, on: n, off: lu[pos], pos } }); buzz([60]); closeSheet(); return 'done';
    }
  }
  return false;
}
