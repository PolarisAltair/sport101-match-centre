// Referee development, on the referee pages (/reports, signed in with email and PIN, or opened from the app):
//
//  · Game plan (per match): the referee's analysis of both teams (tackle/ruck, scrum, line-out/maul, other key
//    areas), the key areas to manage (what and how) and final thoughts. Required where the competition says so
//    (e.g. the West Asia Premiership), optional elsewhere. The match's officials and the referee managers read it.
//  · Performance review (the PR report): the referee coach logs the referee's decisions live or from video (half,
//    time, team, event, comment, clip link, the coach's own call and comment), works out penalty accuracy and
//    decision-making accuracy as the UAERF spreadsheet does, and shares it; the referee then reflects on each line.
//  · Season plan: the referee's own development plan (ranking, SWOT, goals and actions for the start, middle and
//    end of the season, next season and the long term, fitness targets), updated through the season and scored by
//    the referee at the end. Referee coaches and managers can read it.
import { all, one, run, nowIso } from './db.ts';
import { html, raw, esc, fmtDateTime, fmtDate, type Raw } from './html.ts';
import { getFixture, listFixtures, type FixtureRow } from './derive.ts';
import { liveState } from './live.ts';
import { sendMail } from './mail.ts';
import { refFrame } from './discipline.ts';
import { currentSeason, siteSeasonStart, midSeasonMonth, seasonSpan } from './season.ts';

const clip = (v: unknown, n = 1500) => String(v ?? '').trim().slice(0, n) || null;
const link = (v: unknown) => { const s = String(v ?? '').trim(); if (!s) return null; if (!/^https?:\/\/\S+$/i.test(s) || s.length > 500) throw new Error('Not saved: links must start with https://'); return s; };
const nameOf = (id: number | null) => (id ? one('SELECT name FROM officials WHERE id = ?', id)?.name : null) ?? '';

// ---------- The season: the site's (Admin → Settings), e.g. "2026/27" (September–August) or "2026" (January–December) ----------
export const seasonOf = (d = new Date()) => currentSeason(siteSeasonStart(), d);

// ---------- Who may see what ----------
const roleIn = (f: FixtureRow, id: number) =>
  f.referee_id === id ? 'referee' : f.ar1_id === id ? 'AR1' : f.ar2_id === id ? 'AR2' : f.fourth_official_id === id ? '4th official'
    : f.fifth_official_id === id ? '5th official' : f.coach_id === id ? 'referee coach' : null;
export const planRequired = (f: { competition_id: number }) => one('SELECT game_plan FROM competitions WHERE id = ?', f.competition_id)?.game_plan === 'required';

// ---------- Game plan ----------
export const PLAN_AREAS: [string, string][] = [['tackle', 'Tackle / ruck'], ['scrum', 'Scrum'], ['lineout', 'Line-out / maul'], ['other', 'Other / key areas']];
export function gamePlan(fixtureId: number) {
  const f = getFixture(fixtureId); if (!f?.referee_id) return null;
  const r = one('SELECT * FROM game_plans WHERE fixture_id = ? AND official_id = ?', fixtureId, f.referee_id);
  return r ? { ...JSON.parse(r.data), updated_at: r.updated_at } : null;
}
export function saveGamePlan(officialId: number, fixtureId: number, b: any) {
  const f = getFixture(fixtureId);
  if (!f || f.referee_id !== officialId) throw new Error('Not saved: only the match referee writes the game plan.');
  const d: any = { home: {}, away: {}, what: clip(b?.what), how: clip(b?.how), final: clip(b?.final) };
  for (const side of ['home', 'away']) for (const [k] of PLAN_AREAS) d[side][k] = clip(b?.[`${side}_${k}`]);
  run(`INSERT INTO game_plans (fixture_id, official_id, data, created_at, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(fixture_id, official_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, fixtureId, officialId, JSON.stringify(d), nowIso(), nowIso());
}

function matchHead(f: FixtureRow): Raw {
  return html`<table class="tbl kv"><tbody>
    <tr><th class="l">Match</th><td class="l">${f.home} v ${f.away}</td><th class="l">Kick-off</th><td class="l">${fmtDateTime(f.kickoff)}</td></tr>
    <tr><th class="l">Venue</th><td class="l">${f.venue ?? ''}</td><th class="l">Competition</th><td class="l">${f.competition}</td></tr>
    <tr><th class="l">Referee</th><td class="l">${f.referee ?? ''}</td><th class="l">AR1 · AR2</th><td class="l">${[f.ar1, f.ar2].filter(Boolean).join(' · ') || '–'}</td></tr>
    <tr><th class="l">PR (referee coach)</th><td class="l">${f.coach ?? '–'}</td><th class="l">4th · 5th official</th><td class="l">${[f.fourth_official, f.fifth_official].filter(Boolean).join(' · ') || '–'}</td></tr>
  </tbody></table>`;
}

/** The game plan form (the referee) or view (the other officials, managers). */
export function gamePlanBody(f: FixtureRow, editable: boolean, action = ''): Raw {
  const p = gamePlan(f.id) ?? { home: {}, away: {} };
  const area = (side: string, k: string) => editable ? html`<textarea name="${side}_${k}" rows="4" maxlength="1500">${p[side]?.[k] ?? ''}</textarea>` : html`${raw(esc(p[side]?.[k] ?? '–').replace(/\n/g, '<br>'))}`;
  const box = (k: string, label: string, hint: string) => html`<label>${label}${editable ? html`<small>${hint}</small><textarea name="${k}" rows="4" maxlength="1500">${p[k] ?? ''}</textarea>` : html`<div class="plan-text">${raw(esc(p[k] ?? '–').replace(/\n/g, '<br>'))}</div>`}</label>`;
  const body = html`${matchHead(f)}
    <h2>Team analysis</h2>
    <div class="tablewrap"><table class="tbl plan"><thead><tr><th class="l">Team</th>${PLAN_AREAS.map(([, l]) => html`<th class="l">${l}</th>`)}</tr></thead><tbody>
      <tr><th class="l">${f.home}</th>${PLAN_AREAS.map(([k]) => html`<td class="l">${area('home', k)}</td>`)}</tr>
      <tr><th class="l">${f.away}</th>${PLAN_AREAS.map(([k]) => html`<td class="l">${area('away', k)}</td>`)}</tr>
    </tbody></table></div>
    <h2>Key areas</h2>
    ${box('what', 'What', 'The areas of the game to get right in this match')}
    ${box('how', 'How', 'How you will manage them: positioning, communication, with the ARs')}
    ${box('final', 'Final thoughts', '')}
    ${p.updated_at ? html`<p class="note">Last saved ${fmtDateTime(p.updated_at)}.</p>` : ''}`;
  return editable ? html`<form method="post" action="${action}" class="form planform">${body}<button>Save the game plan</button></form>` : body;
}

export function gamePlanPage(officialId: number, fixtureId: number, msg = '') {
  const f = getFixture(fixtureId); if (!f) return null;
  const role = roleIn(f, officialId); if (!role) return null;
  const mine = role === 'referee';
  return refFrame(nameOf(officialId), html`<p class="crumb"><a href="/reports/matches">← Game plans and reviews</a></p>
    <h1>Game plan <small>${planRequired(f) ? 'required for this competition' : 'optional'}</small></h1>
    ${mine ? html`<p class="note">Your plan for this match. You can change it at any time. Your team of officials, the referee coach and the referee managers can read it.</p>`
      : html`<p class="note">${f.referee ?? 'The referee'}'s plan. You see it as the ${role}.</p>`}
    ${mine || gamePlan(f.id) ? gamePlanBody(f, mine, `/reports/game-plan/${f.id}`) : html`<p class="empty">The referee hasn't written a game plan for this match yet.</p>`}`, msg, '/reports/matches');
}

// ---------- Performance review (PR report) ----------
export const REF_EVENTS: [string, string][] = [['PK', 'Penalty kick'], ['FK', 'Free kick'], ['Scrum', 'Scrum'], ['LO', 'Line-out'], ['ND', 'No decision'],
  ['E', 'Error'], ['HID', 'High impact decision'], ['YC', 'Yellow card'], ['RC', 'Red card'], ['Score', 'Score']];
const REF_CODES = REF_EVENTS.map(([k]) => k);
export const REFLECTIONS = ['Good', 'Okay', 'Bad'];
const COUNTED = ['PK', 'FK', 'Scrum', 'LO', 'ND', 'E', 'HID'];

export const reviewOf = (fixtureId: number, coachId: number) => one('SELECT * FROM coach_reviews WHERE fixture_id = ? AND coach_id = ?', fixtureId, coachId);
export const reviewEvents = (fixtureId: number, coachId: number) =>
  all('SELECT * FROM review_events WHERE fixture_id = ? AND coach_id = ? ORDER BY half, COALESCE(time, \'99:99\'), id', fixtureId, coachId);

/** The spreadsheet's figures: counts per team, penalty accuracy and decision-making accuracy (per cent). */
export function reviewStats(events: any[]) {
  const n = (code: string, team?: string) => events.filter(e => e.ref_event === code && (!team || e.team === team)).length;
  const counts = Object.fromEntries(COUNTED.map(c => [c, { home: n(c, 'home'), away: n(c, 'away'), total: n(c) }]));
  const right = counts.PK.total + counts.FK.total, wrong = counts.E.total + counts.HID.total;
  return { counts, penaltyAccuracy: right + wrong ? Math.round((right / (right + wrong)) * 1000) / 10 : null,
    decisionAccuracy: right + wrong + counts.ND.total ? Math.round((right / (right + wrong + counts.ND.total)) * 1000) / 10 : null };
}

function mustCoach(officialId: number, fixtureId: number) {
  const f = getFixture(fixtureId);
  if (!f || f.coach_id !== officialId) throw new Error('Not saved: only the referee coach appointed to this match writes its review.');
  if (!reviewOf(fixtureId, officialId))
    run(`INSERT INTO coach_reviews (fixture_id, coach_id, referee_id, created_at, updated_at) VALUES (?,?,?,?,?)`, fixtureId, officialId, f.referee_id, nowIso(), nowIso());
  return f;
}
export function saveReviewHeader(officialId: number, fixtureId: number, b: any) {
  mustCoach(officialId, fixtureId);
  run('UPDATE coach_reviews SET video_link = ?, tmo = ?, cmo = ?, summary = ?, updated_at = ? WHERE fixture_id = ? AND coach_id = ?',
    link(b?.video_link), clip(b?.tmo, 80), clip(b?.cmo, 80), clip(b?.summary, 4000), nowIso(), fixtureId, officialId);
}
function eventFields(b: any) {
  const half = Math.round(Number(b?.half));
  if (!(half >= 1 && half <= 4)) throw new Error('Not saved: choose the half.');
  const time = String(b?.time ?? '').trim();
  if (time && !/^\d{1,3}:\d{2}$/.test(time)) throw new Error('Not saved: time as minutes:seconds, e.g. 23:40.');
  const team = ['home', 'away'].includes(b?.team) ? b.team : null;
  const ref = REF_CODES.includes(b?.ref_event) ? b.ref_event : null, pr = REF_CODES.includes(b?.pr_event) ? b.pr_event : null;
  if (!ref && !clip(b?.comment)) throw new Error('Not saved: choose the event or write a comment.');
  return { half, time: time ? time.padStart(5, '0') : null, team, ref, comment: clip(b?.comment, 600), clipLink: link(b?.clip_link), pr, prComment: clip(b?.pr_comment, 600) };
}
export function addReviewEvent(officialId: number, fixtureId: number, b: any) {
  mustCoach(officialId, fixtureId);
  const e = eventFields(b);
  run(`INSERT INTO review_events (fixture_id, coach_id, half, time, team, ref_event, comment, clip_link, pr_event, pr_comment, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    fixtureId, officialId, e.half, e.time, e.team, e.ref, e.comment, e.clipLink, e.pr, e.prComment, nowIso(), nowIso());
  run('UPDATE coach_reviews SET updated_at = ? WHERE fixture_id = ? AND coach_id = ?', nowIso(), fixtureId, officialId);
}
export function updateReviewEvent(officialId: number, fixtureId: number, eventId: number, b: any) {
  mustCoach(officialId, fixtureId);
  if (b?.delete) { run('DELETE FROM review_events WHERE id = ? AND fixture_id = ? AND coach_id = ?', eventId, fixtureId, officialId); return 'Line removed.'; }
  const e = eventFields(b);
  run(`UPDATE review_events SET half = ?, time = ?, team = ?, ref_event = ?, comment = ?, clip_link = ?, pr_event = ?, pr_comment = ?, updated_at = ? WHERE id = ? AND fixture_id = ? AND coach_id = ?`,
    e.half, e.time, e.team, e.ref, e.comment, e.clipLink, e.pr, e.prComment, nowIso(), eventId, fixtureId, officialId);
  return 'Line saved.';
}
export async function shareReview(officialId: number, fixtureId: number, baseUrl: string) {
  const f = mustCoach(officialId, fixtureId);
  run('UPDATE coach_reviews SET shared_at = ?, updated_at = ? WHERE fixture_id = ? AND coach_id = ?', nowIso(), nowIso(), fixtureId, officialId);
  const ref = f.referee_id ? one('SELECT name, email FROM officials WHERE id = ?', f.referee_id) : null;
  if (ref?.email) await sendMail({ to: ref.email, subject: `Your match review: ${f.home} v ${f.away}`,
    text: `Hello ${ref.name},\n\n${nameOf(officialId)} has shared the review of your match ${f.home} v ${f.away} (${fmtDateTime(f.kickoff)}).\nRead it and add your reflection on each point: ${baseUrl}/reports/review/${fixtureId}\n`,
    html: `<p>Hello ${esc(ref.name)},</p><p>${esc(nameOf(officialId))} has shared the review of your match <b>${esc(f.home)} v ${esc(f.away)}</b> (${esc(fmtDateTime(f.kickoff))}).</p><p><a href="${baseUrl}/reports/review/${fixtureId}">Read it and add your reflection</a></p>` }).catch(() => {});
}
export function reflect(officialId: number, fixtureId: number, eventId: number, b: any) {
  const f = getFixture(fixtureId);
  if (!f || f.referee_id !== officialId) throw new Error('Not saved: only the referee reflects on the review.');
  const r = one('SELECT e.* FROM review_events e JOIN coach_reviews c ON c.fixture_id = e.fixture_id AND c.coach_id = e.coach_id WHERE e.id = ? AND e.fixture_id = ? AND c.shared_at IS NOT NULL', eventId, fixtureId);
  if (!r) throw new Error('Not saved: that review is not shared with you.');
  run('UPDATE review_events SET reflection = ?, reflection_note = ?, updated_at = ? WHERE id = ?', REFLECTIONS.includes(b?.reflection) ? b.reflection : null, clip(b?.reflection_note, 600), nowIso(), eventId);
}

/** The match clock right now, for logging live (e.g. "23:40"), and the half. */
function clockNow(f: FixtureRow) {
  if (f.status !== 'live') return { half: 1, time: '' };
  try {
    const s: any = liveState(f);
    const ms = (s.clock?.ms ?? 0) + (s.clock?.running && s.clock?.at ? Date.now() - Date.parse(s.clock.at) : 0);
    const t = Math.max(0, Math.floor(ms / 1000));
    return { half: Math.min(4, Math.max(1, s.period ?? 1)), time: `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` };
  } catch { return { half: 1, time: '' }; }
}

const codeOpts = (cur: string | null, blank = '–') => html`<option value="">${blank}</option>${cur && !REF_CODES.includes(cur) ? html`<option value="${cur}" selected>${cur}</option>` : ''}${REF_EVENTS.map(([k, l]) => html`<option value="${k}" ${k === cur ? raw('selected') : ''}>${k}${l !== k ? ` · ${l}` : ''}</option>`)}`;
const teamOpts = (f: FixtureRow, cur: string | null) => html`<option value="">–</option><option value="home" ${cur === 'home' ? raw('selected') : ''}>${f.home}</option><option value="away" ${cur === 'away' ? raw('selected') : ''}>${f.away}</option>`;

export function statsBox(f: FixtureRow, events: any[]): Raw {
  const s = reviewStats(events);
  return html`<div class="two"><table class="tbl"><thead><tr><th class="l">Ref event</th><th>${f.home_short || f.home}</th><th>${f.away_short || f.away}</th><th>Total</th></tr></thead><tbody>
    ${COUNTED.map(c => html`<tr><td class="l">${c} <small>${REF_EVENTS.find(([k]) => k === c)?.[1] !== c ? REF_EVENTS.find(([k]) => k === c)?.[1] : ''}</small></td><td>${s.counts[c].home}</td><td>${s.counts[c].away}</td><td><b>${s.counts[c].total}</b></td></tr>`)}
    </tbody></table>
    <div><div class="statbig"><span>Penalty accuracy</span><b>${s.penaltyAccuracy == null ? '–' : `${s.penaltyAccuracy}%`}</b><small>(PK + FK) ÷ (PK + FK + E + HID)</small></div>
    <div class="statbig"><span>Decision-making accuracy</span><b>${s.decisionAccuracy == null ? '–' : `${s.decisionAccuracy}%`}</b><small>(PK + FK) ÷ (PK + FK + ND + E + HID)</small></div></div></div>`;
}

/** The review page: the coach edits; the referee reads and reflects once it is shared; others see nothing. */
export function reviewPage(officialId: number, fixtureId: number, msg = '') {
  const f = getFixture(fixtureId); if (!f || !f.coach_id) return null;
  const isCoach = f.coach_id === officialId, isRef = f.referee_id === officialId;
  const rv = reviewOf(fixtureId, f.coach_id);
  if (!isCoach && !(isRef && rv?.shared_at)) return null;
  const events = reviewEvents(fixtureId, f.coach_id);
  const base = `/reports/review/${f.id}`;
  const now = clockNow(f);
  const halfSel = (cur: number) => html`<select name="half">${[1, 2, 3, 4].map(h => html`<option value="${h}" ${h === cur ? raw('selected') : ''}>${h <= 2 ? `${h === 1 ? '1st' : '2nd'} half` : `Extra time ${h - 2}`}</option>`)}</select>`;
  const head = isCoach ? html`<form method="post" action="${base}/header" class="form"><div class="formgrid">
      <label>Video link<input name="video_link" value="${rv?.video_link ?? ''}" placeholder="https://…"></label>
      <label>TMO<input name="tmo" value="${rv?.tmo ?? ''}" maxlength="80"></label><label>CMO<input name="cmo" value="${rv?.cmo ?? ''}" maxlength="80"></label></div>
      <label>Summary for the referee<textarea name="summary" rows="4" maxlength="4000">${rv?.summary ?? ''}</textarea></label><button>Save</button></form>`
    : html`${rv?.video_link ? html`<p><a href="${rv.video_link}" target="_blank" rel="noopener">Match video</a></p>` : ''}${rv?.tmo || rv?.cmo ? html`<p class="note">TMO: ${rv?.tmo ?? '–'} · CMO: ${rv?.cmo ?? '–'}</p>` : ''}
      ${rv?.summary ? html`<div class="card"><h3>From your coach</h3><p>${raw(esc(rv.summary).replace(/\n/g, '<br>'))}</p></div>` : ''}`;
  const addForm = isCoach ? html`<form method="post" action="${base}/event" class="form addline"><h3>Add a line ${f.status === 'live' ? html`<small>live: half and time filled from the match clock</small>` : html`<small>from video: type the time on the match clock</small>`}</h3>
      <div class="formgrid">
      <label>Half${halfSel(now.half)}</label><label>Time<input name="time" value="${now.time}" placeholder="23:40" inputmode="numeric" maxlength="6"></label>
      <label>Team<select name="team">${teamOpts(f, null)}</select></label><label>Ref event<select name="ref_event">${codeOpts(null)}</select></label>
      <label>Comment<input name="comment" maxlength="600"></label><label>Clip link<input name="clip_link" placeholder="https://…"></label>
      <label>PR event<select name="pr_event">${codeOpts(null, 'Same as ref / none')}</select></label><label>PR comment<input name="pr_comment" maxlength="600"></label>
      </div><button>Add line</button></form>` : '';
  const lines = events.length ? html`<div class="tablewrap"><table class="tbl review"><thead><tr><th>Half</th><th>Time</th><th class="l">Team</th><th>Ref event</th><th class="l">Comment</th><th class="l">Reflection</th><th>Clip</th><th>PR event</th><th class="l">PR comment</th>${isCoach ? html`<th></th>` : ''}</tr></thead><tbody>
      ${events.map(e => html`<tr><td data-l="Half">${e.half}</td><td data-l="Time">${e.time ?? ''}</td><td class="l" data-l="Team">${e.team === 'home' ? f.home : e.team === 'away' ? f.away : ''}</td><td data-l="Ref event"><b>${e.ref_event ?? ''}</b></td><td class="l" data-l="Comment">${e.comment ?? ''}</td>
        <td class="l" data-l="Reflection">${isRef ? html`<form method="post" action="${base}/reflect/${e.id}" class="inlineform"><select name="reflection"><option value="">–</option>${REFLECTIONS.map(r => html`<option ${r === e.reflection ? raw('selected') : ''}>${r}</option>`)}</select>
            <input name="reflection_note" value="${e.reflection_note ?? ''}" placeholder="Your note" maxlength="600"><button class="small">Save</button></form>`
          : html`${e.reflection ? html`<b>${e.reflection}</b>` : ''}${e.reflection_note ? html` ${e.reflection_note}` : ''}`}</td>
        <td data-l="Clip">${e.clip_link ? html`<a href="${e.clip_link}" target="_blank" rel="noopener">Clip</a>` : ''}</td><td data-l="PR event">${e.pr_event ?? ''}</td><td class="l" data-l="PR comment">${e.pr_comment ?? ''}</td>
        ${isCoach ? html`<td><details><summary>Edit</summary><form method="post" action="${base}/event/${e.id}" class="form">${halfSel(e.half)}<input name="time" value="${e.time ?? ''}" maxlength="6">
          <select name="team">${teamOpts(f, e.team)}</select><select name="ref_event">${codeOpts(e.ref_event)}</select><input name="comment" value="${e.comment ?? ''}" maxlength="600">
          <input name="clip_link" value="${e.clip_link ?? ''}"><select name="pr_event">${codeOpts(e.pr_event, 'Same / none')}</select><input name="pr_comment" value="${e.pr_comment ?? ''}" maxlength="600">
          <button class="small">Save</button> <button class="small link" name="delete" value="1">Remove</button></form></details></td>` : ''}</tr>`)}
    </tbody></table></div>` : html`<p class="empty">No lines yet.</p>`;
  return refFrame(nameOf(officialId), html`<p class="crumb"><a href="/reports/matches">← Game plans and reviews</a></p>
    <h1>Performance review <small>${isCoach ? (rv?.shared_at ? `shared with the referee ${fmtDateTime(rv.shared_at)}` : 'not shared yet') : `by ${f.coach}`}</small></h1>
    ${matchHead(f)}
    ${head}
    <h2>Figures</h2>${statsBox(f, events)}
    ${addForm}
    <h2>Lines <small>${events.length}</small></h2>${lines}
    ${isCoach ? html`<form method="post" action="${base}/share" class="form"><p class="note">${rv?.shared_at ? 'The referee can see it and reflect on each line. Changes you make stay visible to them.' : 'When you share, the referee is emailed and can read it and add a reflection (Good / Okay / Bad and a note) on each line.'}</p>
      <button>${rv?.shared_at ? 'Email the referee again' : 'Share with the referee'}</button></form>` : ''}
    ${isCoach && gamePlan(f.id) ? html`<details class="card"><summary>The referee's game plan</summary>${gamePlanBody(f, false)}</details>` : ''}`, msg, '/reports/matches');
}

// ---------- The list: my matches, plans and reviews ----------
export function matchesPage(officialId: number, msg = '') {
  const since = new Date(Date.now() - 60 * 86400_000).toISOString();
  const list = listFixtures(`f.kickoff >= ? AND ? IN (COALESCE(f.referee_id, 0), COALESCE(f.ar1_id, 0), COALESCE(f.ar2_id, 0), COALESCE(f.fourth_official_id, 0), COALESCE(f.fifth_official_id, 0), COALESCE(f.coach_id, 0))`, since, officialId);
  const row = (f: FixtureRow) => {
    const role = roleIn(f, officialId)!; const plan = gamePlan(f.id); const req = planRequired(f);
    const rv = f.coach_id ? reviewOf(f.id, f.coach_id) : null;
    return html`<tr><td class="l">${fmtDate(f.kickoff)}</td><td class="l">${f.home} v ${f.away}<br><small>${f.competition}</small></td><td class="l">${role}</td>
      <td class="l">${role === 'referee' ? html`<a class="btn small" href="/reports/game-plan/${f.id}">${plan ? 'Game plan ✓' : req ? 'Write the game plan (required)' : 'Write a game plan'}</a>`
        : plan ? html`<a href="/reports/game-plan/${f.id}">Read the game plan</a>` : html`<span class="note">${req ? 'Not written yet' : '–'}</span>`}</td>
      <td class="l">${role === 'referee coach' ? html`<a class="btn small" href="/reports/review/${f.id}">${rv ? (rv.shared_at ? 'Review (shared)' : 'Review (draft)') : 'Start the review'}</a>`
        : role === 'referee' && rv?.shared_at ? html`<a class="btn small" href="/reports/review/${f.id}">Your review</a>` : html`<span class="note">${role === 'referee' && f.coach ? `Coach: ${f.coach}` : ''}</span>`}</td></tr>`;
  };
  const upcoming = list.filter(f => f.status === 'scheduled'), past = list.filter(f => f.status !== 'scheduled').reverse();
  const tbl = (fs: FixtureRow[]) => html`<div class="tablewrap"><table class="tbl"><thead><tr><th class="l">Date</th><th class="l">Match</th><th class="l">You are</th><th class="l">Game plan</th><th class="l">Review</th></tr></thead><tbody>${fs.map(row)}</tbody></table></div>`;
  return refFrame(nameOf(officialId), html`<h1>Game plans and reviews</h1>
    <p class="note">Write your game plan before each match (required for some competitions, such as the West Asia Premiership). Referee coaches review the matches they are appointed to, live or from video, and share the review with the referee.</p>
    <h2>Coming up</h2>${upcoming.length ? tbl(upcoming) : html`<p class="empty">No matches coming up.</p>`}
    <h2>Played (last 60 days)</h2>${past.length ? tbl(past) : html`<p class="empty">None.</p>`}`, msg, '/reports/matches');
}

// ---------- Season plan ----------
export const planStages = (): [string, string][] => [['start', 'Start of season'], ['mid', `Mid-season (end of ${midSeasonMonth()})`], ['end', 'End of season'], ['next', 'Next season'], ['long', 'Long term']];
export function devPlan(officialId: number, season = seasonOf()) {
  const r = one('SELECT * FROM dev_plans WHERE official_id = ? AND season = ?', officialId, season);
  return r ? { ...JSON.parse(r.data), updated_at: r.updated_at, created_at: r.created_at } : null;
}
export function saveDevPlan(officialId: number, b: any, season = seasonOf()) {
  const score = (v: unknown) => { if (v == null || v === '') return null; const n = Math.round(Number(v)); if (!(n >= 1 && n <= 10)) throw new Error('Not saved: scores are 1 to 10.'); return n; };
  const d: any = { ranking: clip(b?.ranking), strengths: clip(b?.strengths), weaknesses: clip(b?.weaknesses), opportunities: clip(b?.opportunities), threats: clip(b?.threats),
    stages: {}, fitness: {}, other: clip(b?.other, 3000), overall: { score: score(b?.overall_score), note: clip(b?.overall_note) } };
  for (const [k] of planStages()) d.stages[k] = { goals: clip(b?.[`${k}_goals`]), actions: clip(b?.[`${k}_actions`]), score: score(b?.[`${k}_score`]), review: clip(b?.[`${k}_review`], 600) };
  for (const t of ['yoyo', 'bronco']) d.fitness[t] = Object.fromEntries(['target', 'start', 'mid', 'end'].map(k => [k, clip(b?.[`${t}_${k}`], 20)]));
  run(`INSERT INTO dev_plans (official_id, season, data, created_at, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(official_id, season) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, officialId, season, JSON.stringify(d), nowIso(), nowIso());
}

/** The plan as a form (the referee) or read-only (coaches and managers). */
export function devPlanBody(officialId: number, editable: boolean, season = seasonOf(), action = '/reports/plan'): Raw {
  const p: any = devPlan(officialId, season) ?? { stages: {}, fitness: {}, overall: {} };
  const t = (name: string, val: any, rows = 4, max = 1500) => editable ? html`<textarea name="${name}" rows="${rows}" maxlength="${max}">${val ?? ''}</textarea>` : html`<div class="plan-text">${raw(esc(val ?? '–').replace(/\n/g, '<br>'))}</div>`;
  const i = (name: string, val: any, ph = '') => editable ? html`<input name="${name}" value="${val ?? ''}" placeholder="${ph}" maxlength="20">` : html`${val ?? '–'}`;
  const sc = (name: string, val: any) => editable ? html`<select name="${name}"><option value="">–</option>${Array.from({ length: 10 }, (_, k) => k + 1).map(n => html`<option ${n === val ? raw('selected') : ''}>${n}</option>`)}</select>` : html`${val ?? '–'}${val ? '/10' : ''}`;
  const body = html`
    <p class="note">The purpose of this plan is to set out your intentions for the season. You own your fitness and development; the coaching team supports you with knowledge, education and feedback against your plan. It isn't enough to state an ambition: outline the work needed to achieve it. Coaches can read this plan.</p>
    <label>Comment on your current ranking within UAERF${t('ranking', p.ranking, 3)}</label>
    <h2>Where you stand</h2>
    <div class="two"><label>My strengths${t('strengths', p.strengths)}</label><label>My weaknesses${t('weaknesses', p.weaknesses)}</label>
      <label>My opportunities${t('opportunities', p.opportunities)}</label><label>My threats${t('threats', p.threats)}</label></div>
    <h2>Goals and actions <small>include fitness (yo-yo / Bronco) targets</small></h2>
    ${planStages().map(([k, label]) => { const s = p.stages?.[k] ?? {}; const scored = ['start', 'mid', 'end'].includes(k);
      return html`<div class="card stage"><h3>${label}</h3><div class="two"><label>My personal goals${t(`${k}_goals`, s.goals, 3)}</label><label>Specific actions to achieve them${t(`${k}_actions`, s.actions, 3)}</label></div>
        ${scored ? html`<div class="two scoreline"><label>My score for this stage (1–10)${sc(`${k}_score`, s.score)}</label><label>How it went${editable ? html`<input name="${k}_review" value="${s.review ?? ''}" maxlength="600">` : html`${s.review ?? '–'}`}</label></div>` : ''}</div>`; })}
    <h2>Fitness</h2>
    <div class="tablewrap"><table class="tbl"><thead><tr><th class="l">Test</th><th>Target</th><th>Start</th><th>Mid-season</th><th>End</th></tr></thead><tbody>
      <tr><td class="l">Yo-yo (level)</td>${['target', 'start', 'mid', 'end'].map(k => html`<td>${i(`yoyo_${k}`, p.fitness?.yoyo?.[k], 'e.g. 18.2')}</td>`)}</tr>
      <tr><td class="l">Bronco (time)</td>${['target', 'start', 'mid', 'end'].map(k => html`<td>${i(`bronco_${k}`, p.fitness?.bronco?.[k], 'e.g. 5:10')}</td>`)}</tr>
    </tbody></table></div>
    <label>Any other comments${t('other', p.other, 3, 3000)}</label>
    <h2>End of season</h2>
    <div class="two"><label>My season overall (1–10)${sc('overall_score', p.overall?.score)}</label><label>My reflection${t('overall_note', p.overall?.note, 3)}</label></div>
    ${p.updated_at ? html`<p class="note">Started ${fmtDate(p.created_at)} · last updated ${fmtDateTime(p.updated_at)}.</p>` : ''}`;
  return editable ? html`<form method="post" action="${action}" class="form planform">${body}<button>Save my plan</button></form>` : body;
}
export function devPlanPage(officialId: number, msg = '') {
  const season = seasonOf();
  const before = all('SELECT season FROM dev_plans WHERE official_id = ? AND season != ? ORDER BY season DESC', officialId, season).map(r => r.season);
  return refFrame(nameOf(officialId), html`<h1>My season plan <small>${season}</small></h1>
    <p class="note">Your season runs ${seasonSpan()}. Fill it in at the start, update it as you go (mid-season is the end of ${midSeasonMonth()}), and score yourself at the end.</p>
    ${devPlanBody(officialId, true, season)}
    ${before.length ? html`<h2>Earlier seasons</h2><ul>${before.map(s => html`<li><a href="/reports/plan?season=${encodeURIComponent(s)}">${s}</a></li>`)}</ul>` : ''}`, msg, '/reports/plan');
}
export function oldPlanPage(officialId: number, season: string) {
  if (!/^\d{4}(\/\d{2})?$/.test(season) || !devPlan(officialId, season)) return null;
  return refFrame(nameOf(officialId), html`<p class="crumb"><a href="/reports/plan">← This season</a></p><h1>My season plan <small>${season}</small></h1>${devPlanBody(officialId, false, season)}`, '', '/reports/plan');
}

// ---------- For referee managers (admin) ----------
export function adminFixtureDev(f: FixtureRow): Raw {
  const plan = gamePlan(f.id); const rv = f.coach_id ? reviewOf(f.id, f.coach_id) : null;
  const ev = rv ? reviewEvents(f.id, f.coach_id!) : [];
  const st = reviewStats(ev);
  return html`<section class="card"><h2>Referee development</h2>
    <p>Game plan: ${plan ? html`<b>written</b> <small>${fmtDateTime(plan.updated_at)}</small>` : planRequired(f) ? html`<span class="badge overdue">required, not written</span>` : 'none'}</p>
    ${plan ? html`<details><summary>Read the game plan</summary>${gamePlanBody(f, false)}</details>` : ''}
    <p>Coach review: ${!f.coach_id ? 'no referee coach appointed' : !rv ? `${f.coach} hasn't started it` : html`${ev.length} lines · penalty accuracy ${st.penaltyAccuracy ?? '–'}% · decision-making ${st.decisionAccuracy ?? '–'}% · ${rv.shared_at ? 'shared with the referee' : 'draft'}`}</p>
    ${rv && ev.length ? html`<details><summary>Read the review</summary>${statsBox(f, ev)}<div class="tablewrap"><table class="tbl"><thead><tr><th>Half</th><th>Time</th><th class="l">Team</th><th>Ref</th><th class="l">Comment</th><th class="l">Reflection</th><th>PR</th><th class="l">PR comment</th></tr></thead><tbody>
      ${ev.map(e => html`<tr><td>${e.half}</td><td>${e.time ?? ''}</td><td class="l">${e.team === 'home' ? f.home : e.team === 'away' ? f.away : ''}</td><td>${e.ref_event ?? ''}</td><td class="l">${e.comment ?? ''}</td><td class="l">${e.reflection ?? ''} ${e.reflection_note ?? ''}</td><td>${e.pr_event ?? ''}</td><td class="l">${e.pr_comment ?? ''}</td></tr>`)}</tbody></table></div></details>` : ''}</section>`;
}
export function adminRefereeDev(officialId: number): Raw {
  const season = seasonOf();
  const plan = devPlan(officialId, season);
  const reviews = all(`SELECT c.*, f.kickoff FROM coach_reviews c JOIN fixtures f ON f.id = c.fixture_id WHERE c.referee_id = ? ORDER BY f.kickoff DESC LIMIT 20`, officialId);
  return html`<section class="card"><h2>Development</h2>
    <p>Season plan ${season}: ${plan ? html`<b>written</b>, updated ${fmtDate(plan.updated_at)}${plan.overall?.score ? ` · self-score ${plan.overall.score}/10` : ''}` : 'not started'}</p>
    ${plan ? html`<details><summary>Read the season plan</summary>${devPlanBody(officialId, false, season)}</details>` : ''}
    ${reviews.length ? html`<h3>Coach reviews</h3><table class="tbl"><thead><tr><th class="l">Match</th><th>Penalty acc.</th><th>Decision acc.</th><th class="l">Status</th></tr></thead><tbody>
      ${reviews.map(r => { const f = getFixture(r.fixture_id)!; const s = reviewStats(reviewEvents(r.fixture_id, r.coach_id));
        return html`<tr><td class="l"><a href="/admin/fixtures/${f.id}">${f.home} v ${f.away}</a><br><small>${fmtDate(f.kickoff)} · ${nameOf(r.coach_id)}</small></td><td>${s.penaltyAccuracy ?? '–'}${s.penaltyAccuracy != null ? '%' : ''}</td><td>${s.decisionAccuracy ?? '–'}${s.decisionAccuracy != null ? '%' : ''}</td><td class="l">${r.shared_at ? 'Shared' : 'Draft'}</td></tr>`; })}
    </tbody></table>` : ''}</section>`;
}

// ---------- For the phone app ----------
/** Game plan status of the referee's matches, for the app's match list. */
export const planStatus = (fixtureId: number, officialId: number) => {
  const f = getFixture(fixtureId); if (!f || f.referee_id !== officialId) return null;
  return { required: planRequired(f), done: !!one('SELECT 1 AS k FROM game_plans WHERE fixture_id = ? AND official_id = ?', fixtureId, officialId) };
};
