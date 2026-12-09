// Stats app: chart line-outs, scrums, rucks and tackles for both teams on a tablet.
// Every tap is stored on the tablet first and uploaded in the background (safe to resend), so a weak signal at
// the pitch loses nothing. Two people can chart the same match (one per team): each sees the other's taps.
'use strict';
const $app = document.getElementById('app');
const LS = { get: (k, d = null) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }, del: k => { try { localStorage.removeItem(k); } catch {} } };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const device = LS.get('st:device') || (() => { const d = uuid().slice(0, 12); LS.set('st:device', d); return d; })();
const buzz = () => { try { navigator.vibrate && navigator.vibrate(25); } catch {} };
const inkOn = hex => { const n = parseInt(String(hex || '#888888').slice(1), 16); return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255 > 0.6 ? '#111' : '#fff'; };

const S = { view: 'loading', name: '', matches: LS.get('st:matches', []), fid: null, data: null, online: navigator.onLine, half: null, flash: null, msg: '', tab: {}, flip: LS.get('st:flip', {}) };
// Per match on the tablet: taps not yet uploaded, deletions not yet uploaded, and the last copy from the server.
const key = fid => `st:m:${fid}`;
const local = fid => LS.get(key(fid), { queue: [], deletes: [], mine: [], server: null });
const saveLocal = (fid, l) => LS.set(key(fid), l);

async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || r.statusText), { status: r.status });
  return body;
}

async function loadMe() {
  try { const r = await api('/api/stats/me'); S.name = r.name; S.home = r.home; LS.set('st:home', r.home); S.matches = r.matches; LS.set('st:matches', r.matches); S.online = true;
    if (S.view === 'loading' || S.view === 'signin') S.view = 'list'; }
  catch (e) { if (e.status === 401) S.view = 'signin'; else { S.online = false; if (S.view === 'loading') S.view = 'list'; } }
  route(); render();
}
function route() {
  const id = Number(location.hash.slice(1));
  if (id && S.view !== 'signin') { if (S.fid !== id) { S.fid = id; S.half = null; S.data = local(id).server; loadMatch(); } S.view = 'match'; }
  else if (S.view === 'match') { S.view = 'list'; S.fid = null; }
}
addEventListener('hashchange', () => { route(); render(); });

async function loadMatch() {
  const fid = S.fid; if (!fid) return;
  try { const d = await api(`/api/stats/${fid}`); const l = local(fid); l.server = d; saveLocal(fid, l); if (S.fid === fid) { S.data = d; S.online = true; render(); } }
  catch (e) { if (e.status === 401) { S.view = 'signin'; render(); } else if (e.status === 404) { S.msg = "This match isn't one you can chart."; render(); } else S.online = false; }
}

// ---------- Counting: the server's rows, plus this tablet's taps not yet uploaded, minus deletions ----------
function rows(fid) {
  const l = local(fid), srv = l.server?.rows || [];
  const del = new Set(l.deletes), seen = new Set(srv.map(r => r.id));
  return [...srv, ...l.queue.filter(q => !seen.has(q.id))].filter(r => !del.has(r.id));
}
function tally(rs, half) {
  const t = {};
  for (const r of rs) { if (half && r.period !== half) continue; const k = `${r.team}|${r.kind}|${r.outcome}`; t[k] = (t[k] || 0) + 1; }
  return t;
}

// ---------- Upload ----------
let syncing = false;
async function sync() {
  if (syncing || !navigator.onLine) return;
  syncing = true;
  try {
    for (const k of Object.keys(localStorage).filter(k => k.startsWith('st:m:'))) {
      const fid = Number(k.slice(5)), l = local(fid);
      if (l.queue.length) {
        const r = await api(`/api/stats/${fid}`, { method: 'POST', body: JSON.stringify({ entries: l.queue.slice(0, 200), device }) });
        const done = new Set([...r.accepted, ...r.rejected.map(x => x.id)]);
        const now = local(fid); now.queue = now.queue.filter(q => !done.has(q.id)); saveLocal(fid, now);
      }
      const l2 = local(fid);
      if (l2.deletes.length) {
        await api(`/api/stats/${fid}/delete`, { method: 'POST', body: JSON.stringify({ ids: l2.deletes }) });
        const now = local(fid); const sent = new Set(l2.deletes);
        if (now.server) now.server.rows = now.server.rows.filter(r => !sent.has(r.id));
        now.deletes = now.deletes.filter(x => !sent.has(x)); saveLocal(fid, now);
      }
    }
    S.online = true;
    if (S.fid) await loadMatch();
  } catch (e) { if (e.status === 401) S.view = 'signin'; else if (!e.status) S.online = false; }
  finally { syncing = false; render(true); }
}
setInterval(sync, 4000);
setInterval(() => { if (S.view === 'match') loadMatch(); else if (S.view === 'list') loadMe(); }, 20000);
addEventListener('online', () => { S.online = true; sync(); });
addEventListener('offline', () => { S.online = false; render(true); });

function syncBadge() {
  const n = Object.keys(localStorage).filter(k => k.startsWith('st:m:')).reduce((a, k) => { const l = LS.get(k); return a + (l?.queue?.length || 0) + (l?.deletes?.length || 0); }, 0);
  return `<span class="sync ${n ? (S.online ? 'busy' : 'off') : ''}">${n ? `${n} to upload${S.online ? '' : ' · offline'}` : S.online ? 'All uploaded' : 'Offline · saved on tablet'}</span>`;
}

// ---------- Views ----------
function viewSignin() {
  return `<header class="bar"><b>Stats</b><span class="sp"></span><a class="ghost small" href="/">Public site</a></header><div class="pad"><div class="box"><p><b>Sign in to chart team stats.</b></p>
    <p class="muted">Use your Match Centre staff account (club, team manager, league or stats analyst).</p>
    <a class="btn primary" href="/login?next=${encodeURIComponent('/stats/')}">Sign in</a></div></div>`;
}
function viewList() {
  const fmt = iso => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const home = S.home || LS.get('st:home');
  return `<header class="bar"><b>Stats</b><span class="sp"></span>${syncBadge()}<span class="muted small">${esc(S.name)}</span>
    ${home && home !== '/stats/' ? `<a class="ghost small" href="${esc(home)}">Home</a>` : ''}
    <form method="post" action="/admin/logout" data-signout><button class="ghost small">Sign out</button></form></header>
    <div class="pad"><p class="muted">Choose a match to chart line-outs, scrums, rucks and tackles for both teams. Matches from the last 3 days and the next 2 weeks that you can chart.</p>
    <div class="list">${S.matches.map(m => `<button class="fx" data-act="open" data-id="${m.id}"><span class="t">${esc(m.home.name)} v ${esc(m.away.name)}</span>
      <span class="n">${m.charted ? `${m.charted} charted` : ''}</span>
      <span class="m">${m.status === 'live' ? '<span class="live">Live</span> · ' : ''}${esc(fmt(m.kickoff))}${m.venue ? ' · ' + esc(m.venue) : ''} · ${esc(m.competition)}</span></button>`).join('')
      || '<p class="muted">No matches to chart right now.</p>'}</div></div>`;
}
// What a row says in the recent list (team stats, match stats and play moving between zones).
function rowText(d, r) {
  const f = d.fixture, nm = t => f[t].short || f[t].name;
  if (r.kind === 'zone') return `Play: <b>${esc(nm(r.team))}</b> ${r.outcome === 'quarter' ? '22' : 'half'}`;
  const C = d.match && d.match.counts && d.match.counts[r.kind];
  if (C) return `<b>${esc(nm(r.team))}</b> ${esc(C.one)}`;
  const M = d.match && d.match.kinds[r.kind];
  if (M) return `<b>${esc(nm(r.team))}</b> ${esc(M.label.replace(/s$/, ''))}: ${esc(M[r.outcome])}`;
  const K = d.kinds[r.kind]; return K ? `<b>${esc(nm(r.team))}</b> ${esc(K.label.replace(/s$/, ''))}: ${esc(K.outcomes[r.outcome])}` : esc(r.kind);
}
const tabOf = d => S.tab[d.fixture.id] || (d.match && (d.match.mine || d.rows.some(r => r.kind in d.match.kinds || (d.match.counts && r.kind in d.match.counts) || r.kind === 'zone')) ? 'match' : 'team');   // the appointed official starts on Match stats
const tabs = d => `<div class="tabs"><button data-act="tab" data-tab="match" aria-pressed="${tabOf(d) === 'match'}">Match stats <small>possession · territory</small></button><button data-act="tab" data-tab="team" aria-pressed="${tabOf(d) === 'team'}">Team stats <small>coach</small></button></div>`;

// ---------- Match stats: the appointed official's possession and territory record ----------
function viewMatchStats(d) {
  const f = d.fixture, M = d.match, half = S.half || f.period || 1, rs = rows(f.id), t = tally(rs), th = tally(rs, half);
  const can = M.canRecord;
  const won = side => Object.keys(M.kinds).reduce((a, k) => a + (t[`${side}|${k}|won`] || 0), 0), lost = side => Object.keys(M.kinds).reduce((a, k) => a + (t[`${side}|${k}|lost`] || 0), 0);
  const ph = won('home') + lost('away'), pa = won('away') + lost('home'), pos = ph + pa ? Math.round(100 * ph / (ph + pa)) : null;
  const ter = M.stats && M.stats.full.territory;
  const bar = (label, h, note) => `<div class="msbar"><div class="lab"><b>${h == null ? '–' : h + '%'}</b><span>${label}${note ? ` <small>${note}</small>` : ''}</span><b>${h == null ? '–' : (100 - h) + '%'}</b></div>
    <div class="track">${h == null ? '' : `<i style="width:${h}%;background:var(--home)"></i><i style="width:${100 - h}%;background:var(--away)"></i>`}</div></div>`;
  const team = side => `<section class="team ${side}"><h2><span>${esc(f[side].name)}</span><small>own ball</small></h2>${Object.entries(M.kinds).map(([k, K]) => {
    const w = t[`${side}|${k}|won`] || 0, l = t[`${side}|${k}|lost`] || 0;
    return `<div class="grp"><div class="hd"><b>${esc(K.label)}</b><span class="rate">${w + l ? `${w}/${w + l}` : ''}</span></div>
      <div class="btns two">${['won', 'lost'].map(o => `<button class="tap ${o === 'won' ? 'good' : 'bad'} ${S.flash === `${side}|${k}|${o}` ? 'flash' : ''}" data-act="tap" data-team="${side}" data-kind="${k}" data-outcome="${o}"${can ? '' : ' disabled'}>
        <span>${esc(K[o])}</span><b>${th[`${side}|${k}|${o}`] || 0}</b></button>`).join('')}</div></div>`;
  }).join('')}${M.counts ? `<div class="grp"><div class="hd"><b>Open play</b><span class="rate">${(t[`${side}|m_kick|count`] || 0)} kicks · ${(t[`${side}|m_break|count`] || 0)} breaks · ${(t[`${side}|m_error|count`] || 0)} errors</span></div>
      <div class="btns three">${Object.entries(M.counts).map(([k, C]) => `<button class="tap ${k === 'm_error' ? 'bad' : 'good'} ${S.flash === `${side}|${k}|count` ? 'flash' : ''}" data-act="tap" data-team="${side}" data-kind="${k}" data-outcome="count"${can ? '' : ' disabled'} title="${esc(C.note)}">
        <span>${esc(C.label)}</span><b>${th[`${side}|${k}|count`] || 0}</b></button>`).join('')}</div></div>` : ''}</section>`;
  // Where play is: always one zone on. Named after the team whose try line it is; the order can be swapped to match the pitch.
  const zone = [...rs].filter(r => r.kind === 'zone').sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  const zs = [['home', 'quarter'], ['home', 'half'], ['away', 'half'], ['away', 'quarter']];
  if (S.flip[f.id]) zs.reverse();
  const zbtn = ([side, z]) => { const on = zone && zone.team === side && zone.outcome === z;
    return `<button class="zone ${side} ${z} ${on ? 'on' : ''}" data-act="zone" data-team="${side}" data-zone="${z}"${can ? '' : ' disabled'} aria-pressed="${!!on}"><b>${esc(f[side].short || f[side].name)} ${z === 'quarter' ? '22' : 'half'}</b><small>${z === 'quarter' ? 'quarter' : 'half'}${on ? ' · play is here' : ''}</small></button>`; };
  return `<div class="msum">${bar('Possession', pos, 'won + the other side’s losses')}${bar('Territory', ter ? ter.home : null, 'time in the other half · updates every few seconds')}</div>
    ${can ? '' : `<p class="note warn">${M.appointed ? 'Only the appointed match stats official (or the organisers) records these.' : 'Only the match stats official or the organisers record these.'}</p>`}
    <div class="cols">${team('home')}${team('away')}</div>
    <section class="pitch"><div class="hd"><b>Where is play?</b><button class="ghost small" data-act="flip">⇄ Swap ends</button></div>
      <div class="zones">${zs.map(zbtn).join('')}</div>
      <p class="muted small">${zone ? 'One zone is always on. Tap where play moves to; time counts while the referee’s clock runs.' : '<b>Tap where play is at kick-off.</b> From then on one zone is always on.'}</p></section>`;
}

function viewMatch() {
  const d = S.data;
  if (!d) return `<header class="bar"><button class="ghost" data-act="back">‹ Matches</button><span class="sp"></span>${syncBadge()}</header><div class="pad"><p class="muted">${esc(S.msg || 'Loading…')}</p></div>`;
  const f = d.fixture, half = S.half || f.period || 1, rs = rows(f.id), t = tally(rs), th = tally(rs, half), mode = d.match ? tabOf(d) : 'team';
  const vars = `<style>:root{--home:${f.home.colour || '#5aa9ff'};--away:${f.away.colour || '#ffb35a'};--home-ink:${inkOn(f.home.colour || '#5aa9ff')};--away-ink:${inkOn(f.away.colour || '#ffb35a')}}</style>`;
  const team = side => `<section class="team ${side}"><h2><span>${esc(f[side].name)}</span></h2>${Object.entries(d.kinds).map(([k, K]) => {
    const total = Object.keys(K.outcomes).reduce((a, o) => a + (t[`${side}|${k}|${o}`] || 0), 0), good = K.good.reduce((a, o) => a + (t[`${side}|${k}|${o}`] || 0), 0);
    return `<div class="grp"><div class="hd"><b>${esc(K.label)} <small>${esc(K.note)}</small></b><span class="rate">${total ? `${good}/${total} · ${Math.round(100 * good / total)}%` : ''}</span></div>
      <div class="btns">${Object.entries(K.outcomes).map(([o, label]) => `<button class="tap ${K.good.includes(o) ? 'good' : 'bad'} ${S.flash === `${side}|${k}|${o}` ? 'flash' : ''}" data-act="tap" data-team="${side}" data-kind="${k}" data-outcome="${o}">
        <span>${esc(label)}</span><b>${th[`${side}|${k}|${o}`] || 0}</b></button>`).join('')}</div></div>`;
  }).join('')}</section>`;
  const recent = rs.slice(-8).reverse();
  const mineLast = local(f.id).mine.filter(id => rs.some(r => r.id === id)).at(-1);
  return `${vars}<header class="bar"><button class="ghost" data-act="back">‹ Matches</button><b>${esc(f.home.short || f.home.name)} v ${esc(f.away.short || f.away.name)}</b>
      <span class="sp"></span><span class="halves">${[1, 2].map(h => `<button data-act="half" data-h="${h}" aria-pressed="${half === h}">${h === 1 ? '1st' : '2nd'} half</button>`).join('')}</span>${syncBadge()}</header>
    ${d.match ? tabs(d) : ''}
    <p class="muted small" style="margin:8px 14px 0">Counts on the buttons are for the ${half === 1 ? 'first' : 'second'} half; the figure beside each heading is the whole match.${f.status === 'live' ? ' The half follows the referee when the match is live.' : ''}</p>
    ${mode === 'match' ? viewMatchStats(d) : `<div class="cols">${team('home')}${team('away')}</div>`}
    <section class="log"><h3><span>Recent</span>${mineLast ? '<button class="ghost" data-act="undo">Undo my last</button>' : ''}</h3>
      ${recent.map(r => `<div class="li"><span>${new Date(r.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · H${r.period}</span><span>${rowText(d, r)}</span></div>`).join('') || '<p class="muted">Nothing charted yet.</p>'}
      <p class="muted small"><a href="/api/stats/${f.id}.csv" style="color:inherit">Download CSV</a></p></section>`;
}
function render(soft) {
  if (soft && S.view === 'match' && document.activeElement && document.activeElement.tagName === 'INPUT') return;
  $app.innerHTML = ({ loading: () => '<div class="pad muted">Loading…</div>', signin: viewSignin, list: viewList, match: viewMatch })[S.view]();
}

// Signing out with stats still waiting to upload loses them on this tablet's next sign-in, so ask first.
document.addEventListener('submit', ev => {
  if (!ev.target.matches('[data-signout]')) return;
  const n = Object.keys(localStorage).filter(k => k.startsWith('st:m:')).reduce((a, k) => { const l = LS.get(k); return a + (l?.queue?.length || 0) + (l?.deletes?.length || 0); }, 0);
  if (n && !window.confirm(`${n} stats haven't uploaded yet. Sign out anyway?`)) ev.preventDefault();
});
document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'open') { location.hash = b.dataset.id; return; }
  if (act === 'back') { location.hash = ''; loadMe(); return; }
  if (act === 'half') { S.half = Number(b.dataset.h); render(); return; }
  if (act === 'tab') { S.tab[S.data.fixture.id] = b.dataset.tab; render(); return; }
  if (act === 'flip') { const id = S.data.fixture.id; S.flip[id] = !S.flip[id]; LS.set('st:flip', S.flip); render(); return; }
  if (act === 'zone') {
    const f = S.data.fixture, half = S.half || f.period || 1, rs = rows(f.id);
    const cur = rs.filter(r => r.kind === 'zone').sort((a, c) => a.at.localeCompare(c.at)).at(-1);
    if (cur && cur.team === b.dataset.team && cur.outcome === b.dataset.zone) return;   // already on: one is always on
    const e = { id: uuid(), team: b.dataset.team, kind: 'zone', outcome: b.dataset.zone, period: half, at: new Date().toISOString() };
    const l = local(f.id); l.queue.push(e); l.mine.push(e.id); l.mine = l.mine.slice(-50); saveLocal(f.id, l); buzz(); render(); sync();
    return;
  }
  if (act === 'tap') {
    const f = S.data.fixture, half = S.half || f.period || 1;
    const e = { id: uuid(), team: b.dataset.team, kind: b.dataset.kind, outcome: b.dataset.outcome, period: half, at: new Date().toISOString() };
    const l = local(f.id); l.queue.push(e); l.mine.push(e.id); l.mine = l.mine.slice(-50); saveLocal(f.id, l);
    S.flash = `${e.team}|${e.kind}|${e.outcome}`; buzz(); render(); setTimeout(() => { S.flash = null; render(true); }, 250); sync();
    return;
  }
  if (act === 'undo') {
    const f = S.data.fixture, l = local(f.id), rs = rows(f.id), id = l.mine.filter(x => rs.some(r => r.id === x)).at(-1); if (!id) return;
    if (l.queue.some(q => q.id === id)) l.queue = l.queue.filter(q => q.id !== id); else l.deletes.push(id);
    l.mine = l.mine.filter(x => x !== id); saveLocal(f.id, l); render(); sync();
  }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render(); loadMe();
