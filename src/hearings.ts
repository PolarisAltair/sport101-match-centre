// Disciplinary hearings. A red card leads to a hearing, held by a judicial officer, with the team manager, the coach,
// the player and the referee present. The league (or UAERF) sets the date and place, everyone with an email is
// notified, and afterwards the finding and any suspension are recorded. Team managers and club administrators of
// the player's team see the hearing on the card's page.
import { all, one, run, tx, nowIso } from './db.ts';
import { html, raw, fmtDateTime, SITE, type Raw } from './html.ts';
import { sendMail } from './mail.ts';
import { type Who, fedFor, sportOfComp } from './staff.ts';
import { cardById, who, type CardInfo } from './discipline.ts';

const TZ_OFFSET = '+04:00';   // Asia/Dubai
export const NEEDS_HEARING = (colour: string) => colour === 'red';

/** Arranges hearings and records outcomes: UAERF and the league body running the competition. */
export const canHear = (w: Who, compId: number) => fedFor(w, sportOfComp(compId)) || w.leagueOrgs.includes(one('SELECT organisation_id FROM competitions WHERE id = ?', compId)?.organisation_id);

export const PEOPLE_ROLES: [string, string][] = [['judicial', 'Judicial officer'], ['referee', 'Referee'], ['manager', 'Team manager'], ['coach', 'Coach'], ['player', 'Player'], ['other', 'Other']];
const roleName = (r: string) => PEOPLE_ROLES.find(([k]) => k === r)?.[1] ?? r;
export const FINDINGS: [string, string][] = [['upheld', 'Red card upheld'], ['reduced', 'Upheld, sanction reduced'], ['not_upheld', 'Not upheld: player cleared']];

export interface Hearing { id: number; event_id: string; fixture_id: number; starts_at: string; place: string; status: string; finding: string | null; sanction: string | null; weeks: number | null; notes: string | null; notified_at: string | null }
export interface Person { role: string; name: string; email: string | null }

export const hearingFor = (eventId: string) => one<Hearing>('SELECT * FROM hearings WHERE event_id = ?', eventId);
export const peopleOf = (hearingId: number) => all<Person>('SELECT role, name, email FROM hearing_people WHERE hearing_id = ? ORDER BY id', hearingId);
export function hearingsByEvent() {
  return new Map(all<Hearing>('SELECT * FROM hearings').map(h => [h.event_id, h]));
}

/** Who should be there, before anyone has been entered: the referee and the player's team managers. */
export function suggestedPeople(c: CardInfo): Person[] {
  const out: Person[] = [];
  const ref = c.fixture.referee_id ? one('SELECT name, email FROM officials WHERE id = ?', c.fixture.referee_id) : null;
  if (ref) out.push({ role: 'referee', name: ref.name, email: ref.email ?? null });
  const t = one('SELECT club_team_id FROM teams WHERE id = ?', c.teamId);
  if (t?.club_team_id) for (const u of all(`SELECT DISTINCT u.name, u.email FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.active = 1 AND r.role = 'team_manager'
      AND ((r.scope_kind = 'team' AND r.scope_id = ?) OR (r.scope_kind = 'group' AND r.scope_id = (SELECT age_group_id FROM club_teams WHERE id = ?)))`, t.club_team_id, t.club_team_id))
    out.push({ role: 'manager', name: u.name, email: u.email });
  out.push({ role: 'player', name: c.playerName ?? '', email: null }, { role: 'coach', name: '', email: null }, { role: 'judicial', name: '', email: null });
  return out;
}

const validEmail = (e: string) => /^[^\s@<>]{1,64}@[^\s@<>]+\.[a-z]{2,}$/i.test(e);
function readPeople(b: any): Person[] {
  const list: Person[] = [];
  for (let i = 0; i < 20; i++) {
    const role = String(b[`p${i}_role`] ?? ''), name = String(b[`p${i}_name`] ?? '').trim().slice(0, 100), email = String(b[`p${i}_email`] ?? '').trim().toLowerCase().slice(0, 200);
    if (!role || !name) continue;
    if (!PEOPLE_ROLES.some(([k]) => k === role)) continue;
    if (email && !validEmail(email)) throw new Error(`${name}'s email doesn't look right.`);
    list.push({ role, name, email: email || null });
  }
  if (!list.some(p => p.role === 'judicial')) throw new Error('Name the judicial officer.');
  return list;
}

/** Create or change the hearing for a card. Returns the hearing id. */
export function saveHearing(w: Who, eventId: string, b: any) {
  const c = cardById(eventId);
  if (!c) throw new Error('No such card.');
  if (!canHear(w, c.fixture.competition_id)) throw new Error('Only the league or UAERF arranges hearings.');
  const date = String(b.date ?? ''), time = String(b.time ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new Error('Give the date and time of the hearing.');
  const starts = new Date(`${date}T${time}:00${TZ_OFFSET}`);
  if (Number.isNaN(starts.getTime())) throw new Error('Give the date and time of the hearing.');
  const place = String(b.place ?? '').trim().slice(0, 200);
  if (!place) throw new Error('Say where the hearing is (a room, or "Video call" with the link).');
  const people = readPeople(b);
  const now = nowIso();
  return tx(() => {
    const h = hearingFor(eventId);
    const id = h ? h.id : Number(run(`INSERT INTO hearings (event_id, fixture_id, starts_at, place, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
      eventId, c.fixture.id, starts.toISOString(), place, w.email ?? w.name, now, now).lastInsertRowid);
    if (h) run(`UPDATE hearings SET starts_at = ?, place = ?, status = CASE status WHEN 'cancelled' THEN 'scheduled' ELSE status END, updated_at = ? WHERE id = ?`, starts.toISOString(), place, now, id);
    run('DELETE FROM hearing_people WHERE hearing_id = ?', id);
    for (const p of people) run('INSERT INTO hearing_people (hearing_id, role, name, email) VALUES (?,?,?,?)', id, p.role, p.name, p.email);
    return id;
  });
}

export function recordOutcome(w: Who, eventId: string, b: any) {
  const c = cardById(eventId), h = hearingFor(eventId);
  if (!c || !h) throw new Error('No hearing for this card.');
  if (!canHear(w, c.fixture.competition_id)) throw new Error('Only the league or UAERF records the outcome.');
  if (!FINDINGS.some(([k]) => k === b.finding)) throw new Error('Choose the finding.');
  const weeks = b.weeks === '' || b.weeks == null ? null : Number(b.weeks);
  if (weeks != null && (!Number.isInteger(weeks) || weeks < 0 || weeks > 520)) throw new Error('Weeks suspended must be a whole number.');
  run(`UPDATE hearings SET status = 'held', finding = ?, sanction = ?, weeks = ?, notes = ?, updated_at = ? WHERE id = ?`,
    b.finding, String(b.sanction ?? '').trim().slice(0, 300) || null, b.finding === 'not_upheld' ? 0 : weeks, String(b.notes ?? '').trim().slice(0, 2000) || null, nowIso(), h.id);
}

export function cancelHearing(w: Who, eventId: string) {
  const c = cardById(eventId), h = hearingFor(eventId);
  if (!c || !h) throw new Error('No hearing for this card.');
  if (!canHear(w, c.fixture.competition_id)) throw new Error('Only the league or UAERF can cancel it.');
  run(`UPDATE hearings SET status = 'cancelled', updated_at = ? WHERE id = ?`, nowIso(), h.id);
}

/** Email everyone with an address: when, where, who. Returns how many were sent. Never throws. */
export async function notifyHearing(eventId: string, baseUrl: string, kind: 'scheduled' | 'cancelled' | 'outcome', log: (e: unknown) => void = () => {}) {
  const c = cardById(eventId), h = hearingFor(eventId);
  if (!c || !h) return 0;
  const people = peopleOf(h.id);
  const when = `${fmtDateTime(h.starts_at)} (UAE time)`, match = `${c.fixture.home} v ${c.fixture.away}, ${fmtDateTime(c.fixture.kickoff)}`;
  const strip = (v: string) => v.replace(/[<>&]/g, '');
  const finding = FINDINGS.find(([k]) => k === h.finding)?.[1];
  const subject = kind === 'cancelled' ? `Hearing cancelled: ${who(c)}` : kind === 'outcome' ? `Hearing outcome: ${who(c)}` : `Disciplinary hearing: ${who(c)}, ${fmtDateTime(h.starts_at)}`;
  const body = kind === 'cancelled' ? [`The disciplinary hearing for ${who(c)} (${c.team}), red card in ${match}, set for ${when}, has been cancelled.`]
    : kind === 'outcome' ? [`The hearing for ${who(c)} (${c.team}), red card in ${match}, has been held.`, `Finding: ${finding ?? ''}.`,
      ...(h.weeks ? [`Suspension: ${h.weeks} week${h.weeks === 1 ? '' : 's'}.`] : []), ...(h.sanction ? [`Sanction: ${h.sanction}`] : [])]
    : [`A disciplinary hearing has been arranged for ${who(c)} (${c.team}), shown a red card in ${match} (${c.minute}).`,
      `When: ${when}`, `Where: ${h.place}`, `Attending: ${people.map(p => `${p.name} (${roleName(p.role)})`).join(', ')}`,
      'Please confirm with the league that you can attend.'];
  let sent = 0;
  for (const p of people.filter(p => p.email)) {
    try {
      await sendMail({ to: p.email!, subject,
        text: `Hello ${p.name},\n\n${body.join('\n\n')}\n\n--\n${SITE}\n`,
        html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:560px">
          <p style="font-weight:700;color:#0f6b45">${SITE}</p><p>Hello ${strip(p.name)},</p>${body.map(l => `<p>${strip(l)}</p>`).join('')}</div>` });
      sent++;
    } catch (e) { log(e); }
  }
  if (kind === 'scheduled') run('UPDATE hearings SET notified_at = ? WHERE id = ?', nowIso(), h.id);
  return sent;
}

/** Short status for lists. */
export function hearingChip(c: CardInfo, h: Hearing | undefined): Raw {
  if (!h) return NEEDS_HEARING(c.colour) ? html`<span class="badge overdue">Hearing to arrange</span>` : html``;
  if (h.status === 'cancelled') return html`<span class="badge muted">Hearing cancelled</span>`;
  if (h.status === 'held') return html`<span class="badge done">${FINDINGS.find(([k]) => k === h.finding)?.[1] ?? 'Held'}${h.weeks ? `, ${h.weeks} wk` : ''}</span>`;
  return html`<span class="badge muted">Hearing ${fmtDateTime(h.starts_at)}</span>`;
}

const sel = (name: string, opts: [string, string][], v: unknown) => html`<select name="${name}">${opts.map(([k, l]) => html`<option value="${k}"${raw(k === String(v ?? '') ? ' selected' : '')}>${l}</option>`)}</select>`;
const localParts = (iso: string) => { const d = new Date(Date.parse(iso) + 4 * 3600_000).toISOString(); return { date: d.slice(0, 10), time: d.slice(11, 16) }; };

/** The hearing box on a card's admin page: a form for the league, read-only for the clubs. */
export function hearingBox(c: CardInfo, w: Who): Raw {
  const h = hearingFor(c.eventId);
  const edit = canHear(w, c.fixture.competition_id);
  const people = h ? peopleOf(h.id) : [];
  const info = h ? html`<p><b>${fmtDateTime(h.starts_at)}</b> · ${h.place} ${hearingChip(c, h)}</p>
    <ul class="links">${people.map(p => html`<li>${p.name} <small>${roleName(p.role)}${edit && p.email ? ` · ${p.email}` : ''}</small></li>`)}</ul>
    ${h.status === 'held' ? html`<p><b>${FINDINGS.find(([k]) => k === h.finding)?.[1]}</b>${h.weeks ? html` · suspended ${h.weeks} week${h.weeks === 1 ? '' : 's'}` : ''}</p>${h.sanction ? html`<p>${h.sanction}</p>` : ''}${h.notes && edit ? html`<p class="note">${h.notes}</p>` : ''}` : ''}
    ${edit && h.status === 'scheduled' ? html`<p class="note">${h.notified_at ? `Everyone with an email was notified ${fmtDateTime(h.notified_at)}.` : 'Not notified yet.'}</p>` : ''}` : '';
  if (!edit) return h ? html`<section class="card form"><h2>Hearing</h2>${info}</section>`
    : NEEDS_HEARING(c.colour) ? html`<section class="card form"><h2>Hearing</h2><p class="note">A red card leads to a hearing. The league will set the date and let you know.</p></section>` : html``;
  const list = h ? people : suggestedPeople(c);
  const rows = [...list, { role: 'other', name: '', email: null }, { role: 'other', name: '', email: null }];
  const at = h ? localParts(h.starts_at) : { date: '', time: '' };
  const form = html`<form method="post" action="/admin/discipline/${c.eventId}/hearing">
      <div class="formgrid"><label>Date<input type="date" name="date" required value="${at.date}"></label><label>Time<input type="time" name="time" required value="${at.time}"></label>
      <label class="wide2">Place<input name="place" required value="${h?.place ?? ''}" placeholder="e.g. UAERF office, Dubai Sports City, or Video call"></label></div>
      <p class="note">Who attends. Everyone with an email is notified. Add the player's or a parent's email for junior players.</p>
      ${rows.map((p, i) => html`<div class="formgrid hearing-person">${sel(`p${i}_role`, PEOPLE_ROLES, p.role)}
        <input name="p${i}_name" value="${p.name}" placeholder="Name" aria-label="Name">
        <input type="email" name="p${i}_email" value="${p.email ?? ''}" placeholder="Email" aria-label="Email"></div>`)}
      <label class="check"><input type="checkbox" name="notify" value="1" checked> Email everyone now</label>
      <button>${h ? 'Save hearing' : 'Arrange hearing'}</button></form>`;
  return html`<section class="card form" id="hearing"><h2>Hearing</h2>
    ${h ? info : html`<p class="note">${NEEDS_HEARING(c.colour) ? 'A red card leads to a hearing with the team manager, coach, player, referee and a judicial officer.' : 'Not needed for this card, but you can arrange one.'}</p>`}
    ${h?.status === 'held' ? html`<details><summary class="btn small secondary">Change the hearing</summary>${form}</details>` : h ? html`<details><summary class="btn small secondary">Change date, place or people</summary>${form}</details>` : form}
    ${h && h.status !== 'cancelled' ? html`<form method="post" action="/admin/discipline/${c.eventId}/hearing/outcome" class="outcome"><h3>Outcome</h3>
      <label>Finding${sel('finding', [['', 'Choose…'], ...FINDINGS], h.finding)}</label>
      <label>Weeks suspended<input type="number" name="weeks" min="0" max="520" value="${h.weeks ?? ''}"></label>
      <label>Sanction (as it should appear)<input name="sanction" value="${h.sanction ?? ''}" placeholder="e.g. Suspended until 21 December, including 2 matches"></label>
      <label>Notes (league only)<textarea name="notes" rows="3" class="prose">${h.notes ?? ''}</textarea></label>
      <label class="check"><input type="checkbox" name="notify" value="1" checked> Email the outcome to everyone</label>
      <button>Record outcome</button></form>
      ${h.status === 'scheduled' ? html`<form method="post" action="/admin/discipline/${c.eventId}/hearing/cancel" onsubmit="return confirm('Cancel this hearing and tell everyone?')"><button class="small warn">Cancel hearing</button></form>` : ''}` : ''}
  </section>`;
}
