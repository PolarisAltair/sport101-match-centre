// Cricket scoring for the scorer (limited overs, MCC Laws): every ball is a "ball" event; the openers, each new
// batter and each over's bowler are notes in the same record. Who is on strike, the bowler's figures, the free hit and
// the chase are all worked out again from that record, so Undo always leaves the screen right.
// Loaded before app.js; it uses app.js's helpers (record, live, openSheet…) when it runs.
'use strict';

const isCK = f => !!(f && f.rules && f.rules.sport === 'cricket');
const CK_OUT = [['bowled', 'Bowled'], ['caught', 'Caught'], ['lbw', 'LBW'], ['run_out', 'Run out'], ['stumped', 'Stumped'], ['hit_wicket', 'Hit wicket']];
const CK_SHORT = { bowled: 'b', caught: 'c', lbw: 'lbw', run_out: 'run out', stumped: 'st', hit_wicket: 'hit wkt', retired: 'retired' };
const ckOther = t => t === 'home' ? 'away' : 'home';
const ckPer = f => f.rules.ballsPerOver || 6;
const ckOvers = f => Number(f.setup.overs) || f.rules.overs || 20;
const ckOv = (balls, per = 6) => `${Math.floor(balls / per)}${balls % per ? '.' + (balls % per) : ''}`;
const ckBatting = (f, p) => { const first = f.setup.battingFirst === 'away' ? 'away' : 'home'; return p === 2 ? ckOther(first) : first; };
const ckName = (f, team, n) => { if (n == null) return '—'; const nm = playerName(f, team, n); return nm ? nm.split(' ').slice(-1)[0] : `#${n}`; };
// The playing XI: the team sheet's starters (or everyone named).
const ckXI = (f, team) => { const s = f[team].sheet; const xi = s.filter(p => p.starter); return (xi.length ? xi : s).map(p => p.shirt).sort((a, b) => a - b); };

// Replays this innings: who is in, the bowler, figures, this over, the free hit, what the scorer must choose next.
function ckState(m, f, p = m.period) {
  const per = ckPer(f), bat = ckBatting(f, p), st = { p, bat, bowl: ckOther(bat), striker: null, non: null, bowler: null, lastBowler: null,
    runs: 0, wkts: 0, legal: 0, over: [], freeHit: false, openers: false, batters: {}, bowlers: {}, out: new Set(), lastOverRuns: 0 };
  const B = n => st.batters[n] ??= { runs: 0, balls: 0, fours: 0, sixes: 0 };
  const W = n => st.bowlers[n] ??= { balls: 0, runs: 0, wkts: 0, maidens: 0 };
  let overRuns = 0;
  for (const e of live(m).filter(e => e.period === p)) {
    const d = e.data || {};
    if (e.type === 'note' && d.kind === 'ck_openers') { st.striker = d.striker; st.non = d.nonStriker; st.bowler = d.bowler; st.openers = true; B(d.striker); B(d.nonStriker); }
    else if (e.type === 'note' && d.kind === 'ck_batter') { if (st.striker == null) st.striker = d.in; else if (st.non == null) st.non = d.in; B(d.in); }
    else if (e.type === 'note' && d.kind === 'ck_bowler') st.bowler = d.bowler;
    else if (e.type === 'note' && d.kind === 'ck_swap') [st.striker, st.non] = [st.non, st.striker];
    else if (e.type === 'note' && d.kind === 'ck_retired') { st.out.add(d.out); if (st.striker === d.out) st.striker = null; else if (st.non === d.out) st.non = null; }
    else if (e.type === 'ball') {
      const legal = d.extra !== 'wd' && d.extra !== 'nb', total = (d.runs || 0) + (d.extraRuns || 0);
      const toBowler = d.extra === 'b' || d.extra === 'lb' ? d.runs || 0 : total;
      st.runs += total;
      if (d.striker != null) { const b = B(d.striker); if (d.extra !== 'wd') b.balls++; if (!['b', 'lb', 'wd'].includes(d.extra)) { b.runs += d.runs || 0; if (d.runs === 4 && !d.ran) b.fours++; if (d.runs === 6) b.sixes++; } }
      if (d.bowler != null) { const w = W(d.bowler); if (legal) w.balls++; w.runs += toBowler; if (d.wicket && ['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket'].includes(d.wicket.kind)) w.wkts++; }
      overRuns += toBowler;
      // Runs ran change ends: off the bat, byes and leg byes, and runs ran on a wide (not the 1-run penalty).
      const ran = d.extra === 'wd' ? (d.extraRuns || 1) - 1 : d.extra === 'b' || d.extra === 'lb' ? d.extraRuns || 0 : d.runs || 0;
      if (ran % 2 === 1 && !(d.runs === 4 && !d.ran) && d.runs !== 6) [st.striker, st.non] = [st.non, st.striker];
      if (d.wicket) {
        if (d.wicket.kind !== 'retired') st.wkts++;
        const o = d.wicket.out ?? d.striker; st.out.add(o);
        if (st.striker === o) st.striker = null; else if (st.non === o) st.non = null;
      }
      st.over.push(e);
      st.freeHit = d.extra === 'nb' ? true : legal ? false : st.freeHit;
      if (legal) {
        st.legal++;
        if (st.legal % per === 0) {   // end of the over: batters change ends, a new bowler
          if (d.bowler != null && overRuns === 0) W(d.bowler).maidens++;
          [st.striker, st.non] = [st.non, st.striker]; st.lastBowler = st.bowler; st.bowler = null; st.lastOverRuns = overRuns; overRuns = 0; st.over = [];
        }
      }
    }
  }
  const quota = ckOvers(f) * per, xi = ckXI(f, bat).length || 11;
  st.allOut = st.wkts >= xi - 1;
  st.target = p === 2 ? ckFirst(m, f) + 1 : null;
  st.chased = st.target != null && st.runs >= st.target;
  st.done = st.allOut || st.legal >= quota || st.chased;
  st.quota = quota;
  return st;
}
const ckFirst = (m, f) => live(m).filter(e => e.type === 'ball' && e.period === 1).reduce((a, e) => a + (e.data.runs || 0) + (e.data.extraRuns || 0), 0);
const ckWkts = (m, p) => live(m).filter(e => e.type === 'ball' && e.period === p && e.data.wicket && e.data.wicket.kind !== 'retired').length;
const ckBallText = e => { const d = e.data, r = (d.runs || 0) + (d.extraRuns || 0);
  if (d.wicket) return 'W'; if (d.extra === 'wd') return `${r > 1 ? r : ''}wd`; if (d.extra === 'nb') return `${d.runs ? d.runs : ''}nb`; if (d.extra === 'b' || d.extra === 'lb') return `${d.extraRuns}${d.extra}`; return String(d.runs || 0); };

function ckView(m, f) {
  const before = m.period === 0, between = !before && m.periodLens[m.period - 1] != null;
  const per = ckPer(f), teamVars = `<style>:root{--home:${f.home.colour};--away:${f.away.colour};--home-ink:${inkOn(f.home.colour)};--away-ink:${inkOn(f.away.colour)}}</style>`;
  const head = `${teamVars}<header class="bar"><button class="ghost" data-act="back">‹ Matches</button>${syncBadge(m)}</header>${voiceBar(f)}${S.lockBanner ? `<div class="pad">${S.lockBanner}</div>` : ''}`;
  const T = t => esc(f[t].short || f[t].name);
  if (before) {
    const first = ckBatting(f, 1);
    return `${head}${setupBar(f)}<section class="clock ck"><div class="per">Not started · ${ckOvers(f)} overs a side</div>
      <p class="ckbig">${T(first)} bat first</p><p class="muted small">Change the toss result and the overs in Match setup.</p>
      <button class="primary big" data-act="ck-open" data-p="1">Choose openers and bowler</button></section>`;
  }
  const s = ckState(m, f), inn1 = m.period === 2 ? ckState(m, f, 1) : null;
  if (between) {
    const first = ckState(m, f, 1);
    return `${head}<section class="clock ck"><div class="per">${m.period === 1 ? 'Innings break' : 'End of the match'}</div>
      <p class="ckbig">${T(first.bat)} ${first.runs}/${first.wkts} <small>(${ckOv(first.legal, per)} ov)</small></p>
      ${m.period === 1 ? `<p>${T(ckOther(first.bat))} need <b>${first.runs + 1}</b> to win from ${ckOvers(f)} overs.</p><button class="primary big" data-act="ck-open" data-p="2">Start the 2nd innings: choose openers and bowler</button>`
        : `<button class="danger big" data-act="end-match">Full time</button>`}</section>`;
  }
  const bt = s.bat, fd = s.bowl, bb = n => s.batters[n] || { runs: 0, balls: 0 }, bw = s.bowler != null ? s.bowlers[s.bowler] || { balls: 0, runs: 0, wkts: 0, maidens: 0 } : null;
  const needBatter = !s.done && s.openers && (s.striker == null || s.non == null), needBowler = !s.done && s.openers && s.bowler == null && !needBatter;
  const left = s.quota - s.legal, crr = s.legal ? (s.runs / (s.legal / per)).toFixed(2) : '–';
  const chase = s.target != null ? (s.chased ? `<p class="ckchase won">${T(bt)} win by ${(ckXI(f, bt).length || 11) - 1 - s.wkts} wickets</p>`
    : s.done ? `<p class="ckchase won">${s.runs === s.target - 1 ? 'Match tied' : `${T(fd)} win by ${s.target - 1 - s.runs} runs`}</p>`
    : `<p class="ckchase">Need <b>${s.target - s.runs}</b> from <b>${left}</b> ball${left === 1 ? '' : 's'} · RRR ${left ? ((s.target - s.runs) / (left / per)).toFixed(2) : '–'}</p>`) : '';
  const pad = !s.openers ? `<button class="primary big wide" data-act="ck-open" data-p="${m.period}">Choose openers and bowler</button>`
    : s.done ? `<div class="stack"><p class="ckdone">${s.chased ? 'Target reached.' : s.allOut ? 'All out.' : 'Overs complete.'}</p>
        <button class="danger big wide" data-act="ck-end-innings">${m.period === 1 ? 'End of the 1st innings' : 'End the match'}</button></div>`
    : needBatter ? `<button class="primary big wide" data-act="ck-batter">New batter in</button>`
    : needBowler ? `<button class="primary big wide" data-act="ck-bowler">Next over: choose the bowler</button>`
    : `<div class="ckpad">${[0, 1, 2, 3, 4, 6].map(r => `<button class="act ${r === 4 || r === 6 ? 'try' : ''}" data-act="ck-runs" data-r="${r}">${r === 0 ? '•' : r}${r === 4 || r === 6 ? '<small>boundary</small>' : ''}</button>`).join('')}
        <button class="act ckx" data-act="ck-extra" data-x="wd">Wide</button><button class="act ckx" data-act="ck-extra" data-x="nb">No ball</button>
        <button class="act ckx" data-act="ck-extra" data-x="b">Bye</button><button class="act ckx" data-act="ck-extra" data-x="lb">Leg bye</button>
        <button class="act danger ckw" data-act="ck-wicket">Wicket</button><button class="act" data-act="ck-more">5+ / ran 4</button></div>`;
  const lastEv = live(m).filter(e => e.period === m.period && (e.type === 'ball' || (e.type === 'note' && /^ck_/.test(e.data.kind)))).pop();
  return `${head}
    <section class="clock ck"><div class="per">${m.period === 1 ? '1st' : '2nd'} innings · ${T(bt)} batting</div>
      <div class="ckscore">${s.runs}/${s.wkts} <small>${ckOv(s.legal, per)} / ${ckOvers(f)} ov</small></div>
      <div class="dir">CRR ${crr}${inn1 ? ` · ${T(inn1.bat)} ${inn1.runs}/${inn1.wkts}` : ''}</div>${chase}
      ${s.freeHit && !s.done ? '<p class="freehit">FREE HIT</p>' : ''}</section>
    <section class="ckwho">
      <div class="${s.striker != null ? 'on' : ''}"><b>${s.striker != null ? ckName(f, bt, s.striker) + ' *' : '—'}</b><span>${s.striker != null ? `${bb(s.striker).runs} (${bb(s.striker).balls})` : ''}</span></div>
      <div><b>${s.non != null ? ckName(f, bt, s.non) : '—'}</b><span>${s.non != null ? `${bb(s.non).runs} (${bb(s.non).balls})` : ''}</span></div>
      <div class="bowl"><b>${s.bowler != null ? ckName(f, fd, s.bowler) : 'Bowler —'}</b><span>${bw ? `${ckOv(bw.balls, per)}-${bw.maidens}-${bw.runs}-${bw.wkts}` : ''}</span></div>
      <div class="over">This over: ${s.over.map(e => `<span class="cb ${e.data.wicket ? 'w' : e.data.runs >= 4 && !e.data.extra ? 'b' : e.data.extra ? 'x' : ''}">${ckBallText(e)}</span>`).join('') || '<span class="muted">—</span>'}</div>
    </section>
    <section class="pad">${pad}
      <div class="row2 ckfoot">${lastEv ? `<button class="ghost" data-act="ck-undo">Undo last</button>` : '<span></span>'}
        ${s.openers && !s.done ? `<button class="ghost" data-act="ck-menu">More…</button>` : ''}</div></section>`;
}

function ckSetupHtml(f) {
  const su = f.setup, btn = t => `<button class="${ckBatting(f, 1) === t ? 'primary' : ''}" data-act="ck-first" data-team="${t}">${esc(f[t].short || f[t].name)}</button>`;
  return `<section class="setup"><h3>Match setup</h3>
    <div class="setrow"><span>Overs per innings</span><div class="seg"><button data-act="ck-overs" data-d="-1">−</button><b class="halfv">${ckOvers(f)}</b><button data-act="ck-overs" data-d="1">+</button></div></div>
    <div class="setrow"><span>Batting first (after the toss)</span><div class="seg">${btn('home')}${btn('away')}</div></div>
    <div class="setrow"><span>Shirt colours</span><div class="seg"><button class="swatchbtn" data-act="colour" data-team="home"><span class="sw" style="background:${f.home.colour}"></span><span>${esc(f.home.short || f.home.name)}</span></button><button class="swatchbtn" data-act="colour" data-team="away"><span class="sw" style="background:${f.away.colour}"></span><span>${esc(f.away.short || f.away.name)}</span></button></div></div>
    <p class="muted small">${f.rules.squad.starters} a side · ${ckPer(f)} balls an over · a no-ball gives a free hit. Fewer overs on the day (weather, light): change them here before the start.</p></section>`;
}
const ckSetupBar = f => `<button class="setupbar" data-act="setup-open"><span><b>Match setup</b><small>${ckOvers(f)} overs · ${esc(f[ckBatting(f, 1)].short || f[ckBatting(f, 1)].name)} bat first</small></span>
    <span class="sws"><span class="sw" style="background:${f.home.colour}"></span><span class="sw" style="background:${f.away.colour}"></span>›</span></button>`;

function ckDescribe(e, f) {
  const d = e.data || {}, bt = e.team, fd = bt ? ckOther(bt) : null;
  if (e.type === 'ball') return `${ckName(f, bt, d.striker)}: ${d.wicket ? `OUT ${CK_SHORT[d.wicket.kind] || d.wicket.kind}${d.wicket.out != null && d.wicket.out !== d.striker ? ` (${ckName(f, bt, d.wicket.out)})` : ''}` : ckBallText(e)} · ${ckName(f, fd, d.bowler)} bowling`;
  if (e.type === 'note' && d.kind === 'ck_openers') return 'Openers in';
  if (e.type === 'note' && d.kind === 'ck_batter') return 'New batter in';
  if (e.type === 'note' && d.kind === 'ck_bowler') return 'New bowler';
  if (e.type === 'note' && d.kind === 'ck_swap') return 'Batters swapped ends';
  if (e.type === 'period_start') return e.period === 1 ? '1st innings' : '2nd innings';
  if (e.type === 'period_end') return e.period === 1 ? 'Innings break' : 'End of the match';
  return null;
}

// Pickers. A batter not yet out and not in; a bowler of the fielding side, not the one who bowled the last over.
function ckPick(f, team, act, data, title, allow, note) {
  const xi = ckXI(f, team), list = xi.length ? xi : Array.from({ length: 11 }, (_, i) => i + 1);
  openSheet(title, `${note ? `<p class="muted small">${note}</p>` : ''}<div class="grid">${list.map(n => { const ok = !allow || allow(n);
    return `<button class="num ${ok ? '' : 'off'}" ${ok ? '' : 'disabled'} data-act="${act}" data-team="${team}" data-n="${n}" ${data}><b>${n}</b><small>${esc(ckName(f, team, n))}</small></button>`; }).join('')}</div>`);
}
function ckBall(m, f, data) {
  const s = ckState(m, f);
  if (!m.running) { m.since = Date.now(); m.running = true; record(m, 'clock_resume'); }
  record(m, 'ball', { team: s.bat, player: s.striker, data: { striker: s.striker, nonStriker: s.non, bowler: s.bowler, ...data } });
}

function ckAct(act, b, m, f, team, n) {
  const s = m.period > 0 ? ckState(m, f) : null, num = k => Number(b.dataset[k]);
  switch (act) {
    case 'ck-first': m.setup = { ...f.setup, battingFirst: team }; save(m); return true;
    case 'ck-overs': m.setup = { ...f.setup, overs: Math.max(1, Math.min(50, ckOvers(f) + num('d'))) }; save(m); return true;
    case 'ck-open': { const p = num('p'), bt = ckBatting(f, p);
      ckPick(f, bt, 'ck-open2', `data-p="${p}"`, `${esc(f[bt].short || f[bt].name)} · opening batter on strike`); return 'sheet'; }
    case 'ck-open2': { const p = num('p');
      ckPick(f, team, 'ck-open3', `data-p="${p}" data-s="${n}"`, `Other opening batter (non-striker)`, x => x !== n); return 'sheet'; }
    case 'ck-open3': { const p = num('p'), fd = ckOther(team);
      ckPick(f, fd, 'ck-open-go', `data-p="${p}" data-s="${b.dataset.s}" data-ns="${n}"`, `${esc(f[fd].short || f[fd].name)} · bowler of the first over`); return 'sheet'; }
    case 'ck-open-go': {
      const p = num('p');
      if (m.period === 0) record(m, 'setup', { data: { format: 'cricket', overs: ckOvers(f), battingFirst: ckBatting(f, 1), homeColour: f.setup.homeColour, awayColour: f.setup.awayColour } });
      if (m.period < p) { m.period = p; m.accMs = 0; m.running = true; m.since = Date.now(); record(m, 'period_start'); keepAwake(true); }
      record(m, 'note', { data: { kind: 'ck_openers', striker: num('s'), nonStriker: num('ns'), bowler: n } }); buzz([80]); closeSheet(); return 'done';
    }
    case 'ck-batter': {
      const bt = s.bat, inNow = new Set([s.striker, s.non, ...s.out]);
      ckPick(f, bt, 'ck-batter-ok', '', `${esc(f[bt].short || f[bt].name)} · new batter`, x => !inNow.has(x) && !(s.batters[x] && s.out.has(x))); return 'sheet';
    }
    case 'ck-batter-ok': record(m, 'note', { data: { kind: 'ck_batter', in: n } }); closeSheet(); return 'done';
    case 'ck-bowler': {
      const fd = s.bowl, maxOvers = Math.ceil(ckOvers(f) / 5);   // limited overs: a bowler bowls at most a fifth of the overs
      ckPick(f, fd, 'ck-bowler-ok', '', `${esc(f[fd].short || f[fd].name)} · bowler of over ${Math.floor(s.legal / ckPer(f)) + 1}`,
        x => x !== s.lastBowler && !((s.bowlers[x]?.balls || 0) >= maxOvers * ckPer(f)), `Not the bowler of the last over; at most ${maxOvers} overs each.`); return 'sheet';
    }
    case 'ck-bowler-ok': record(m, 'note', { data: { kind: 'ck_bowler', bowler: n } }); closeSheet(); return 'done';
    case 'ck-runs': { const r = num('r'); ckBall(m, f, { runs: r, ...(r === 4 || r === 6 ? { boundary: true } : {}) }); buzz([30]); return true; }
    case 'ck-more': openSheet('Runs', `<div class="stack">${[[4, 'Ran 4 (not a boundary)', 1], [5, '5 runs', 1], [5, '5 penalty runs (to the batting side)', 0], [7, '7 runs', 1]].map(([r, l, ran]) =>
        ran ? `<button class="wide" data-act="ck-ran" data-r="${r}">${l}</button>` : `<button class="wide ghost" data-act="ck-penalty">${l}</button>`).join('')}</div>`); return 'sheet';
    case 'ck-ran': ckBall(m, f, { runs: num('r'), ran: true }); closeSheet(); return 'done';
    case 'ck-penalty': ckBall(m, f, { runs: 0, extra: 'b', extraRuns: 5, penalty: true }); closeSheet(); return 'done';
    case 'ck-extra': {
      const x = b.dataset.x, L = { wd: 'Wide: runs ran or boundary', nb: 'No ball: runs off the bat', b: 'Byes', lb: 'Leg byes' }[x];
      const opts = x === 'wd' ? [[0, 'Wide (1)'], [1, '+1 ran'], [2, '+2 ran'], [3, '+3 ran'], [4, '+4 boundary']] : x === 'nb' ? [[0, 'No ball (1)'], [1, '+1'], [2, '+2'], [3, '+3'], [4, '+4 boundary'], [6, '+6']] : [[1, '1'], [2, '2'], [3, '3'], [4, '4 boundary']];
      openSheet(L, `<div class="grid">${opts.map(([r, l]) => `<button class="num" data-act="ck-extra-ok" data-x="${x}" data-r="${r}"><b>${l}</b></button>`).join('')}</div>`); return 'sheet';
    }
    case 'ck-extra-ok': {
      const x = b.dataset.x, r = num('r');
      ckBall(m, f, x === 'wd' ? { runs: 0, extra: 'wd', extraRuns: 1 + r } : x === 'nb' ? { runs: r, extra: 'nb', extraRuns: 1, ...(r === 4 || r === 6 ? { boundary: true } : {}) } : { runs: 0, extra: x, extraRuns: r });
      buzz([30]); closeSheet(); return 'done';
    }
    case 'ck-wicket': openSheet(`Wicket · ${esc(ckName(f, s.bat, s.striker))} on strike${s.freeHit ? ' · FREE HIT: only run out' : ''}`, `<div class="stack">${CK_OUT.map(([k, l]) =>
        `<button class="wide ${k === 'run_out' ? '' : s.freeHit ? 'off' : ''}" ${k !== 'run_out' && k !== 'retired' && s.freeHit ? 'disabled' : ''} data-act="ck-out" data-k="${k}">${l}</button>`).join('')}</div>`); return 'sheet';
    case 'ck-out': {
      const k = b.dataset.k;
      if (k === 'caught' || k === 'stumped') { ckPick(f, s.bowl, 'ck-out-ok', `data-k="${k}" data-o="${s.striker}"`, k === 'caught' ? 'Caught by' : 'Stumped by (wicket-keeper)'); return 'sheet'; }
      if (k === 'run_out') { openSheet('Run out · which batter?', `<div class="stack">${[s.striker, s.non].filter(x => x != null).map(x =>
        `<button class="wide" data-act="ck-ro" data-k="${k}" data-o="${x}">${esc(ckName(f, s.bat, x))}${x === s.striker ? ' (striker)' : ''}</button>`).join('')}</div>`); return 'sheet'; }
      return ckAct('ck-out-ok', { dataset: { k, o: String(s.striker) } }, m, f, team, null);
    }
    case 'ck-ro': openSheet('Run out · runs completed before', `<div class="grid">${[0, 1, 2, 3].map(r => `<button class="num" data-act="ck-ro2" data-o="${b.dataset.o}" data-r="${r}"><b>${r}</b></button>`).join('')}</div>`); return 'sheet';
    case 'ck-ro2': ckPick(f, s.bowl, 'ck-out-ok', `data-k="run_out" data-o="${b.dataset.o}" data-r="${b.dataset.r}"`, 'Run out by (fielder)'); return 'sheet';
    case 'ck-out-ok': {
      const k = b.dataset.k, out = Number(b.dataset.o), r = Number(b.dataset.r || 0);
      ckBall(m, f, { runs: r, wicket: { kind: k, out, ...(n != null ? { fielder: n } : {}) } });
      buzz([200, 80, 200]); closeSheet(); return 'done';
    }
    case 'ck-menu': openSheet('More', `<div class="stack"><button class="wide" data-act="ck-swap">Batters swapped ends (correct the striker)</button>
        <button class="wide" data-act="ck-bowler">Change the bowler (injury)</button>
        ${[s.striker, s.non].filter(x => x != null).map(x => `<button class="wide ghost" data-act="ck-retire" data-o="${x}">${esc(ckName(f, s.bat, x))} retires (not out)</button>`).join('')}
        <button class="wide danger" data-act="ck-end-confirm">End the innings now (declared, rain or bad light)</button></div>`); return 'sheet';
    case 'ck-swap': record(m, 'note', { data: { kind: 'ck_swap' } }); closeSheet(); return 'done';
    case 'ck-retire': record(m, 'note', { team: s.bat, data: { kind: 'ck_retired', out: Number(b.dataset.o) } }); closeSheet(); return 'done';
    case 'ck-end-confirm': openSheet('End the innings?', `<p>${s.runs}/${s.wkts} after ${ckOv(s.legal, ckPer(f))} overs.</p><button class="danger big wide" data-act="ck-end-innings">End the innings</button>`); return 'sheet';
    case 'ck-end-innings':
      if (m.running) { m.accMs += Date.now() - m.since; m.running = false; }
      m.periodLens[m.period - 1] = m.accMs; record(m, 'period_end'); buzz([200, 100, 200]);
      if (m.period === 2) { closeSheet(); return ckAct('end-match-now', b, m, f, team, n); }
      closeSheet(); return 'done';
    case 'end-match-now': record(m, 'match_end'); m.ended = true; save(m); keepAwake(false); S.view = 'fulltime'; render(); return 'done';
    case 'ck-undo': {
      const last = live(m).filter(e => e.period === m.period && (e.type === 'ball' || (e.type === 'note' && /^ck_/.test(e.data.kind)))).pop();
      if (!last) return 'sheet';
      openSheet('Undo?', `<p>Remove “${esc(ckDescribe(last, f))}”? It stays in the audit log as corrected.</p><button class="danger big wide" data-act="undo-ok" data-id="${last.id}">Undo</button>`); return 'sheet';
    }
  }
  return false;
}
