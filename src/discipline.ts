// Referee's disciplinary report on each card, following World Rugby Regulation 17:
// every card is reported by the referee after the match (ordinarily within 2 hours),
// giving the date, venue and teams, the player and team, the circumstances of the
// incident, the reason for the card, and anything else relevant. Facts only: the
// disciplinary committee decides seriousness and sanctions.
import PDFDocument from 'pdfkit';
import { all, one, run, nowIso } from './db.ts';
import { html, raw, page, fmtDateTime, fmtTime, SITE, type Raw } from './html.ts';
import { getFixture, listFixtures, timeline, summary, fmtClock, fmtClockSecs, eventMinute, matchRules, type FixtureRow } from './derive.ts';

export const REPORT_HOURS = 2;

export const OFFENCES: [string, string][] = [
  ['high_tackle', 'Dangerous tackle: high / contact with the head'],
  ['tackle_other', 'Dangerous tackle: no arms, early, late or in the air'],
  ['tip_tackle', 'Dangerous tackle: lifting and dropping (tip tackle)'],
  ['striking', 'Striking with hand, arm, elbow, shoulder or knee'],
  ['kicking', 'Kicking, stamping or trampling'],
  ['headbutt', 'Head-butt'],
  ['ruck_maul_scrum', 'Dangerous play in a ruck, maul or scrum'],
  ['charging', 'Dangerous charge, obstruction or tackling a player without the ball'],
  ['cynical', 'Deliberate / cynical offence (e.g. deliberate knock-on, killing the ball)'],
  ['repeated', 'Repeated infringements'],
  ['dangerous_other', 'Other dangerous play'],
  ['abuse_official', 'Abuse of a match official'],
  ['misconduct', 'Verbal abuse, discriminatory language or other misconduct'],
  ['two_yellows', 'Second yellow card (red card)'],
  ['other', 'Other (describe below)'],
];
const DETECTED: [string, string][] = [['referee', 'Referee'], ['ar', 'Assistant referee'], ['tmo', 'TMO / video review'], ['other', 'Other match official']];
const VIEW: [string, string][] = [['clear', 'Clear view'], ['partial', 'Partly obstructed'], ['obstructed', 'Obstructed']];
const HEAD: [string, string][] = [['', '—'], ['no', 'No'], ['yes', 'Yes'], ['unsure', 'Not sure']];
const INJURY: [string, string][] = [['', '—'], ['none', 'Not injured'], ['continued', 'Injured, continued playing'], ['left', 'Left the field'], ['hia', 'Removed for HIA'], ['unknown', 'Not known']];
const REACTION: [string, string][] = [['', '—'], ['accepted', 'Accepted the decision'], ['dissent', 'Showed dissent'], ['other', 'Other (see below)']];
const CARD_NAME: Record<string, string> = { yellow: 'Yellow card (temporary suspension)', red20: '20-minute red card', red: 'Red card (ordered off)',
  suspension: 'Suspension (2 minutes)', ordered_off: 'Ordered off', disqualifying: 'Disqualifying foul' };
const label = (opts: [string, string][], v: unknown) => opts.find(([k]) => k === v)?.[1] ?? '';

export interface CardInfo {
  eventId: string; fixture: FixtureRow; colour: string; minute: string; clock?: string | null; player: number | null; playerName: string | null;
  team: string; teamId: number; opponent: string; reasonOnDevice: string | null; score: string;
  report: { data: Record<string, string>; status: string; return_note: string | null; submitted_at: string | null; updated_at: string } | null;
  dueBy: string | null; overdue: boolean;
}

/** Every card in the given fixtures, with its report (if started) and deadline. Voided cards need no report. */
function cardsIn(fixtures: FixtureRow[]): CardInfo[] {
  const out: CardInfo[] = [];
  for (const f of fixtures) {
    if (f.status === 'scheduled') continue;
    const tl = timeline(f); const rules = matchRules(f); const s = summary(f, tl);
    const end = tl.find(e => e.type === 'match_end')?.at ?? f.submitted_at;
    for (const e of tl) {
      // Basketball: a disqualifying foul needs a report, like a red card; other fouls don't.
      if (!e.team || !(e.type === 'card' || (e.type === 'foul' && e.data.kind === 'disqualifying'))) continue;
      // Netball: warnings and cautions need no report; a suspension or an ordering off does.
      if (e.data.colour === 'warning' || e.data.colour === 'caution') continue;
      // Football: a caution (yellow) needs no report; a sending off (red, including a second yellow) does.
      if (rules.sport === 'football' && e.data.colour === 'yellow') continue;
      const r = one('SELECT * FROM discipline_reports WHERE event_id = ?', e.id);
      const dueBy = end ? new Date(Date.parse(end) + REPORT_HOURS * 3600_000).toISOString() : null;
      out.push({
        eventId: e.id, fixture: f, colour: e.type === 'foul' ? 'disqualifying' : e.data.colour, minute: eventMinute(e, rules), clock: e.data?.manual ? null : fmtClockSecs(e.period, e.clockMs, rules),
        player: e.player, playerName: e.playerName, team: e.team === 'home' ? f.home : f.away, teamId: e.team === 'home' ? f.home_team_id : f.away_team_id, opponent: e.team === 'home' ? f.away : f.home,
        reasonOnDevice: e.data.reason ?? null, score: `${s.home}–${s.away}`,
        report: r ? { ...r, data: JSON.parse(r.data) } : null,
        dueBy, overdue: !!dueBy && r?.status !== 'submitted' && Date.now() > Date.parse(dueBy),
      });
    }
  }
  return out.sort((a, b) => b.fixture.kickoff.localeCompare(a.fixture.kickoff) || a.minute.localeCompare(b.minute));
}
export const cardsForReferee = (officialId: number) => cardsIn(listFixtures('f.referee_id = ?', officialId));
export const allCards = () => cardsIn(listFixtures(`f.status != 'scheduled'`));
export function cardById(eventId: string): CardInfo | undefined {
  const ev = one("SELECT fixture_id FROM match_events WHERE id = ? AND type IN ('card', 'foul')", eventId);
  if (!ev) return undefined;
  const f = getFixture(ev.fixture_id);
  return f ? cardsIn([f]).find(c => c.eventId === eventId) : undefined;
}
/** Reports the referee still has to submit. */
export const reportsDue = (officialId: number) => cardsForReferee(officialId).filter(c => c.report?.status !== 'submitted').length;

export function statusOf(c: CardInfo): Raw {
  const s = c.report?.status;
  if (s === 'submitted') return html`<span class="badge done">Submitted</span>`;
  if (s === 'returned') return html`<span class="badge live">Returned for changes</span>`;
  const today = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();
  const due = c.dueBy ? ` · due ${today(c.dueBy) ? fmtTime(c.dueBy) : fmtDateTime(c.dueBy)}` : '';
  if (c.overdue) return html`<span class="badge overdue">Overdue</span><small>${due}</small>`;
  return html`<span class="badge muted">${s === 'draft' ? 'Draft saved' : 'To do'}</span><small>${due}</small>`;
}

// ---------- Saving ----------

const FIELDS = ['offence', 'law', 'detected_by', 'official_name', 'location', 'view', 'distance', 'description', 'head_contact', 'victim', 'victim_injury', 'reaction', 'other', 'confirm'] as const;

export function saveReport(eventId: string, officialId: number, body: any, submit: boolean) {
  const c = cardById(eventId);
  if (!c || c.fixture.referee_id !== officialId) throw new Error('This card is not in one of your matches.');
  if (c.report?.status === 'submitted') throw new Error('This report has already been submitted. Ask the league admin to return it if it needs changes.');
  const data: Record<string, string> = {};
  for (const k of FIELDS) data[k] = String(body?.[k] ?? '').trim().slice(0, k === 'description' || k === 'other' ? 4000 : 200);
  if (submit) {
    const missing = [!data.offence && 'the offence', data.description.length < 20 && 'a description of what happened (a few sentences)', !data.detected_by && 'who saw it', !data.confirm && 'the confirmation box'].filter(Boolean);
    if (missing.length) throw new Error(`Please add ${missing.join(', ')}.`);
  }
  const now = nowIso();
  run(`INSERT INTO discipline_reports (event_id, fixture_id, official_id, data, status, created_at, updated_at, submitted_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(event_id) DO UPDATE SET data = excluded.data, status = excluded.status, updated_at = excluded.updated_at,
      submitted_at = excluded.submitted_at, return_note = CASE WHEN excluded.status = 'submitted' THEN NULL ELSE return_note END`,
    eventId, c.fixture.id, officialId, JSON.stringify(data), submit ? 'submitted' : (c.report?.status === 'returned' ? 'returned' : 'draft'), now, now, submit ? now : null);
}

export function returnReport(eventId: string, note: string) {
  const r = one('SELECT status FROM discipline_reports WHERE event_id = ?', eventId);
  if (r?.status !== 'submitted') throw new Error('Only a submitted report can be returned.');
  run(`UPDATE discipline_reports SET status = 'returned', return_note = ?, updated_at = ? WHERE event_id = ?`, String(note ?? '').trim().slice(0, 1000) || 'Please review.', nowIso(), eventId);
}

// ---------- Pages ----------

export const cardChip = (colour: string) => html`<span class="card ${colour}">${({ yellow: 'Yellow', red20: 'Red 20', red: 'Red', warning: 'Warning', caution: 'Caution', suspension: 'Suspension', ordered_off: 'Ordered off', disqualifying: 'Disqualifying foul', technical: 'Technical', unsportsmanlike: 'Unsportsmanlike' } as Record<string, string>)[colour] ?? 'Red'}</span>`;
export const who = (c: CardInfo) => `${c.playerName ?? 'Player'}${c.player != null ? ` (#${c.player})` : ''}`;

/** The match and card facts at the top of every report: filled in from the match record. */
function factsBox(c: CardInfo) {
  const f = c.fixture;
  return html`<section class="card form facts"><h2>Match and card</h2><dl class="facts">
    <dt>Competition</dt><dd>${f.competition} ${f.season}</dd>
    <dt>Match</dt><dd>${f.home} v ${f.away} · final score ${c.score}</dd>
    <dt>Date and venue</dt><dd>${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''}</dd>
    <dt>Referee</dt><dd>${f.referee ?? ''}</dd>
    <dt>Card</dt><dd>${cardChip(c.colour)} ${CARD_NAME[c.colour] ?? c.colour} at ${c.minute}${c.clock ? html` <small class="note">(match time ${c.clock})</small>` : ''}</dd>
    <dt>Player</dt><dd>${who(c)}, ${c.team}</dd>
    ${c.reasonOnDevice ? html`<dt>Noted on the day</dt><dd>${c.reasonOnDevice}</dd>` : ''}
  </dl></section>`;
}

const opt = (name: string, opts: [string, string][], value: string | undefined, required = false) =>
  html`<select name="${name}"${raw(required ? ' required' : '')}>${opts.map(([k, l]) => html`<option value="${k}"${raw((value ?? '') === k ? ' selected' : '')}>${l}</option>`)}</select>`;

function reportForm(c: CardInfo, action: string) {
  const d = c.report?.data ?? {};
  return html`<form class="card form report" method="post" action="${action}">
    ${c.report?.status === 'returned' ? html`<p class="errbox">Returned by the league: ${c.report.return_note}</p>` : ''}
    <h2>The offence</h2>
    <div class="formgrid">
      <label>What was the offence?${opt('offence', [['', 'Choose…'], ...OFFENCES], d.offence)}</label>
      <label>Law reference (optional)<input name="law" value="${d.law ?? ''}" placeholder="e.g. 9.13"></label>
      <label>Who saw it?${opt('detected_by', [['', 'Choose…'], ...DETECTED], d.detected_by)}</label>
      <label>Assistant referee / TMO name (if involved)<input name="official_name" value="${d.official_name ?? ''}"></label>
    </div>
    <h2>What happened</h2>
    <div class="formgrid">
      <label>Where on the field<input name="location" value="${d.location ?? ''}" placeholder="e.g. 10 m inside own half, left touchline"></label>
      <label>Your view${opt('view', VIEW, d.view || 'clear')}</label>
      <label>Your distance (metres, approx.)<input name="distance" inputmode="numeric" value="${d.distance ?? ''}"></label>
      <label>Contact with the head?${opt('head_contact', HEAD, d.head_contact)}</label>
      <label>Player affected (team and number)<input name="victim" value="${d.victim ?? ''}" placeholder="e.g. ${c.opponent} #9"></label>
      <label>Was that player hurt?${opt('victim_injury', INJURY, d.victim_injury)}</label>
    </div>
    <label class="full">Describe the incident: facts only, in order. Who did what, which part of the body was used, where the contact was, and how forceful it was.
      <textarea name="description" rows="8" class="prose">${d.description ?? ''}</textarea></label>
    <div class="formgrid">
      <label>Player's reaction to the decision${opt('reaction', REACTION, d.reaction)}</label>
    </div>
    <label class="full">Anything else relevant (optional): e.g. what happened just before, the player's behaviour afterwards, the captain's response.
      <textarea name="other" rows="4" class="prose">${d.other ?? ''}</textarea></label>
    <label class="check"><input type="checkbox" name="confirm" value="yes"${raw(d.confirm ? ' checked' : '')}> I confirm this report is a true and accurate account of what I saw.</label>
    <p class="note">Report facts, not opinions on the sanction: the disciplinary committee decides that. Reports are seen only by you and the league.</p>
    <div class="actions"><button name="submit" value="1">Submit report</button><button name="save" value="1" class="secondary" formnovalidate>Save draft</button></div>
  </form>`;
}

/** Read-only view of a report (submitted, or for the admin). */
function reportView(c: CardInfo) {
  const d = c.report?.data ?? {};
  const row = (k: string, v: unknown) => v ? html`<dt>${k}</dt><dd>${v}</dd>` : '';
  return html`<section class="card form"><h2>Referee's report</h2>
    ${c.report ? html`<dl class="facts">
      ${row('Offence', label(OFFENCES, d.offence))}${row('Law', d.law)}${row('Seen by', label(DETECTED, d.detected_by))}${row('AR / TMO', d.official_name)}
      ${row('Where on the field', d.location)}${row("Referee's view", [label(VIEW, d.view), d.distance ? `about ${d.distance} m away` : ''].filter(Boolean).join(', '))}
      ${row('Contact with the head', label(HEAD, d.head_contact))}${row('Player affected', d.victim)}${row('Injury', label(INJURY, d.victim_injury))}
      ${row("Player's reaction", label(REACTION, d.reaction))}
    </dl>
    <h3>Description</h3><p class="notes">${d.description || '—'}</p>
    ${d.other ? html`<h3>Other relevant information</h3><p class="notes">${d.other}</p>` : ''}
    <p class="note">${c.report.status === 'submitted' ? `Submitted ${fmtDateTime(c.report.submitted_at!)} by ${c.fixture.referee}. Confirmed as a true and accurate account.` : `Not submitted yet (last saved ${fmtDateTime(c.report.updated_at)}).`}</p>`
    : html`<p class="empty">The referee hasn't started this report yet.</p>`}</section>`;
}

const cardTable = (cards: CardInfo[], link: (c: CardInfo) => string, showRef = false, extra?: { label: string; cell: (c: CardInfo) => Raw }) => html`<table class="tbl stack"><thead><tr>
    <th class="l">Match</th><th class="l">Card</th><th class="l">Player</th><th>Min</th>${showRef ? html`<th class="l">Referee</th>` : ''}<th class="l">Report</th>${extra ? html`<th class="l">${extra.label}</th>` : ''}<th></th></tr></thead><tbody>
  ${cards.map(c => html`<tr>
    <td class="l" data-label="Match"><span><b>${c.fixture.home} v ${c.fixture.away}</b> <small>${fmtDateTime(c.fixture.kickoff)}</small></span></td>
    <td class="l" data-label="Card"><span>${cardChip(c.colour)}</span></td>
    <td class="l" data-label="Player"><span>${who(c)} <small>${c.team}</small></span></td>
    <td data-label="Minute"><span>${c.minute}</span></td>
    ${showRef ? html`<td class="l" data-label="Referee"><span>${c.fixture.referee ?? ''}</span></td>` : ''}
    <td class="l" data-label="Report"><span>${statusOf(c)}</span></td>
    ${extra ? html`<td class="l" data-label="${extra.label}"><span>${extra.cell(c)}</span></td>` : ''}
    <td class="r" data-label=""><span><a class="btn small" href="${link(c)}">${c.report?.status === 'submitted' || showRef ? 'View' : c.report ? 'Continue' : 'Write report'}</a></span></td></tr>`)}
  </tbody></table>`;

// Referee side: sign in, list of cards, the form.
export function refLoginPage(error = '') {
  return page('Referee reports', html`<h1>Referee reports</h1>
    <p class="note">Sign in with the email and PIN you use in the referee app.</p>
    <form class="card form narrow" method="post" action="/reports/login">
      ${error ? html`<p class="err">${error}</p>` : ''}
      <label>Email<input type="email" name="email" autocomplete="username" required autofocus></label>
      <label>PIN<input type="password" name="pin" inputmode="numeric" autocomplete="current-password" required></label>
      <button>Sign in</button></form>`, { wide: true });
}

export const refFrame = (name: string, body: Raw, msg = '', active = '/reports') => page('Referee reports', html`
  <div class="adminbar"><nav class="subnav">${([['/reports/appointments', 'My appointments'], ['/reports', 'Disciplinary reports'], ['/reports/matches', 'Game plans and reviews'], ['/reports/feedback', 'Coach feedback'], ['/reports/plan', 'My season plan'], ['/reports/certificates', 'My certificates']] as [string, string][])
    .map(([h, l]) => html`<a href="${h}" ${h === active ? raw('aria-current="page"') : ''}>${l}</a>`)}<a href="/ref/">Referee app</a></nav>
    <form method="post" action="/reports/logout"><span class="note">${name}</span> <button class="link">Sign out</button></form></div>
  ${msg ? html`<p class="${msg.startsWith('Not ') || msg.startsWith('Please') ? 'errbox' : 'ok'}">${msg}</p>` : ''}${body}`, { wide: true });

export function refReportsPage(officialId: number, msg = '') {
  const o = one('SELECT name FROM officials WHERE id = ?', officialId);
  const cards = cardsForReferee(officialId);
  const due = cards.filter(c => c.report?.status !== 'submitted');
  return refFrame(o?.name ?? '', html`<h1>Disciplinary reports</h1>
    <p class="note">World Rugby asks the referee to report every card after the match, ordinarily within ${REPORT_HOURS} hours. Fill them in on your phone, tablet or computer.</p>
    ${cards.length ? html`${due.length ? html`<p><b>${due.length} to complete.</b></p>` : html`<p class="ok">All your card reports are submitted. Thank you.</p>`}
      ${cardTable(cards, c => `/reports/${c.eventId}`)}` : html`<p class="empty">No cards in your matches.</p>`}`, msg);
}

export function refReportPage(officialId: number, eventId: string, msg = '') {
  const c = cardById(eventId);
  if (!c || c.fixture.referee_id !== officialId) return null;
  const o = one('SELECT name FROM officials WHERE id = ?', officialId);
  const editable = c.report?.status !== 'submitted';
  return refFrame(o?.name ?? '', html`<p class="crumb"><a href="/reports">← All reports</a></p>
    <div class="head"><h1>${cardChip(c.colour)} ${who(c)}</h1><span>${statusOf(c)}</span></div>
    <div class="grid2 report-layout"><section>${editable ? reportForm(c, `/reports/${c.eventId}`) : reportView(c)}</section>
    <aside>${factsBox(c)}</aside></div>`, msg);
}

// League side.
export function adminDisciplinePage(adminPage: (t: string, a: string, b: Raw, m?: string) => string, msg = '', filter: (c: CardInfo) => boolean = () => true,
    extra?: { label: string; cell: (c: CardInfo) => Raw }) {
  const cards = allCards().filter(filter);
  const waiting = cards.filter(c => c.report?.status !== 'submitted');
  return adminPage('Discipline', '/admin/discipline', html`<div class="head"><h1>Disciplinary reports</h1></div>
    <p class="note">Every card needs a referee's report. ${waiting.length ? html`${waiting.length} not yet submitted${cards.some(c => c.overdue) ? html`, <b>${cards.filter(c => c.overdue).length} overdue</b>` : ''}.` : 'All submitted.'}</p>
    ${cards.length ? cardTable(cards, c => `/admin/discipline/${c.eventId}`, true, extra) : html`<p class="empty">No cards recorded yet.</p>`}`, msg);
}

export function adminReportPage(adminPage: (t: string, a: string, b: Raw, m?: string) => string, eventId: string, msg = '', opts: { canReturn?: boolean; aside?: (c: CardInfo) => Raw } = {}) {
  const c = cardById(eventId);
  if (!c) return null;
  return adminPage('Disciplinary report', '/admin/discipline', html`<p class="crumb"><a href="/admin/discipline">← Disciplinary reports</a></p>
    <div class="head"><h1>${cardChip(c.colour)} ${who(c)} <small>${c.team}</small></h1><span>${statusOf(c)}
      ${c.report?.status === 'submitted' ? html` <a class="btn small" href="/admin/discipline/${c.eventId}/report.pdf">PDF</a>` : ''}</span></div>
    <div class="grid2"><section>${reportView(c)}</section>
    <aside>${factsBox(c)}
      ${opts.aside ? opts.aside(c) : ''}
      ${c.report?.status === 'submitted' && opts.canReturn !== false ? html`<form class="card form" method="post" action="/admin/discipline/${c.eventId}/return"><h2>Needs changes?</h2>
        <label>Note to the referee<textarea name="note" rows="3" class="prose" required placeholder="e.g. Please add where on the field this happened."></textarea></label>
        <button class="warn">Return to the referee</button></form>` : ''}
    </aside></div>`, msg);
}

/** The report as a PDF, for the disciplinary committee. Full names: league use only. */
export function reportPdf(eventId: string): Promise<Buffer> | null {
  const c = cardById(eventId);
  if (!c?.report) return null;
  const d = c.report.data, f = c.fixture;
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Disciplinary report ${who(c)}`, Author: SITE } });
  const chunks: Buffer[] = []; doc.on('data', b => chunks.push(b));
  const done = new Promise<Buffer>(r => doc.on('end', () => r(Buffer.concat(chunks))));
  const X = 48, W = doc.page.width - 96, ink = '#1b1f1d', quiet = '#5f6b66', accent = '#0f6b45';
  doc.fillColor(accent).font('Helvetica-Bold').fontSize(9).text(SITE.toUpperCase(), X, 48, { characterSpacing: 1 });
  doc.fillColor(ink).fontSize(18).text(c.colour === 'disqualifying' ? "Referee's report: disqualifying foul" : c.colour === 'suspension' ? "Umpire's report: suspension" : c.colour === 'ordered_off' ? "Umpire's report: player ordered off" : c.colour === 'yellow' ? "Referee's report: temporary suspension" : "Referee's report: player ordered off");
  doc.fillColor(quiet).font('Helvetica').fontSize(9).text('World Rugby Regulation 17. Confidential: for the league and its disciplinary committee.');
  doc.moveDown(0.8);
  const pair = (k: string, v: string | undefined) => {
    if (!v) return;
    if (doc.y > doc.page.height - 80) doc.addPage();
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(quiet).text(k, X, y, { width: 150 });
    doc.font('Helvetica').fillColor(ink).text(v, X + 160, y, { width: W - 160 });
    doc.y = Math.max(doc.y, y + 14) + 3;
  };
  const section = (t: string) => { doc.moveDown(0.6); doc.fillColor(accent).font('Helvetica-Bold').fontSize(11).text(t, X); doc.moveDown(0.3); };
  section('Match and card');
  pair('Competition', `${f.competition} ${f.season}`);
  pair('Match', `${f.home} v ${f.away} (final score ${c.score})`);
  pair('Date and venue', `${fmtDateTime(f.kickoff)}${f.venue ? `, ${f.venue}` : ''}`);
  pair('Referee', f.referee ?? '');
  pair('Card', `${CARD_NAME[c.colour] ?? c.colour} at ${c.minute}`);
  pair('Player', `${who(c)}, ${c.team}`);
  pair('Noted on the day', c.reasonOnDevice ?? undefined);
  section('The offence');
  pair('Offence', label(OFFENCES, d.offence)); pair('Law', d.law); pair('Seen by', label(DETECTED, d.detected_by)); pair('AR / TMO', d.official_name);
  section('Circumstances');
  pair('Where on the field', d.location);
  pair("Referee's view", [label(VIEW, d.view), d.distance ? `about ${d.distance} m away` : ''].filter(Boolean).join(', '));
  pair('Contact with the head', label(HEAD, d.head_contact)); pair('Player affected', d.victim); pair('Injury', label(INJURY, d.victim_injury));
  pair("Player's reaction", label(REACTION, d.reaction));
  section('Description of the incident');
  doc.font('Helvetica').fontSize(10).fillColor(ink).text(d.description || '—', X, doc.y, { width: W });
  if (d.other) { section('Other relevant information'); doc.font('Helvetica').fontSize(10).fillColor(ink).text(d.other, X, doc.y, { width: W }); }
  doc.moveDown(1.2);
  doc.font('Helvetica').fontSize(9).fillColor(quiet).text(
    `${c.report.status === 'submitted' ? `Submitted ${fmtDateTime(c.report.submitted_at!)}` : 'Draft (not submitted)'} by ${f.referee}, who confirmed it as a true and accurate account.`, X, doc.y, { width: W });
  doc.end();
  return done;
}
