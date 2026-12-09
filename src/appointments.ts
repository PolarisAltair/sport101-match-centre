// Referee appointments in bulk: every match of an event (or one competition) on one day, with a referee
// picker per row, clash and rest warnings, a workload count, a fair automatic proposal for the empty
// slots, and an email to each referee with their list. Planned knockout matches (teams not yet known)
// can be appointed too; the referee carries over when the fixture is created.
import { createHash } from 'node:crypto';
import { all, one, run, tx } from './db.ts';
import { html, raw, fmtTime, fmtDate, SITE, type Raw } from './html.ts';
import { normaliseRules } from './ruleset.ts';
import { bracketView } from './knockout.ts';
import { sendMail } from './mail.ts';
import { getSetting, setSetting } from './viewers.ts';
import { canComp, canAppoint, canAppointKo, tourKeyOf, sportOfComp, sportsOfOfficial, officialSportSql, type Who } from './staff.ts';
import { sportLabel } from './sport.ts';
import { compKind, statusFor, ensureInvited } from './officiating.ts';
import { unavailableOn, overlaps, awayText } from './availability.ts';

const OFFSET_MS = 4 * 3600_000;   // Asia/Dubai
export const dayOf = (iso: string) => new Date(Date.parse(iso) + OFFSET_MS).toISOString().slice(0, 10);
const dayRange = (day: string) => { const t = Date.parse(`${day}T00:00:00+04:00`); return [new Date(t).toISOString(), new Date(t + 86_400_000).toISOString()]; };

export interface Scope { kind: 'e' | 'c'; value: string }
export const parseScope = (s: unknown): Scope | null => {
  const m = /^([ec]):(.+)$/.exec(String(s ?? ''));
  return m ? { kind: m[1] as 'e' | 'c', value: m[2] } : null;
};
const scopeKey = (s: Scope) => `${s.kind}:${s.value}`;

export interface Item {
  key: string; compId: number; comp: string; label: string; home: string; away: string;
  start: number | null; len: number; pitch: string | null; referee: number | null; locked: boolean; editable: boolean;
  ko: boolean;   // a knockout match: tournament referee managers appoint these
  sport: string; // the competition's sport: only its officials can be appointed
  ar1: number | null; ar2: number | null; fourth: number | null; fifth: number | null; coach: number | null;
}

/** The match officials: referee, assistant referees 1 and 2, and the 4th official (who records the match when appointed). */
export const ROLES = [
  { key: 'referee', field: 'ref', column: 'referee_id', label: 'Referee', short: 'Ref' },
  { key: 'ar1', field: 'ar1', column: 'ar1_id', label: 'Assistant referee 1', short: 'AR1' },
  { key: 'ar2', field: 'ar2', column: 'ar2_id', label: 'Assistant referee 2', short: 'AR2' },
  { key: 'fourth', field: 'fourth', column: 'fourth_official_id', label: '4th official', short: '4th' },
  { key: 'fifth', field: 'fifth', column: 'fifth_official_id', label: '5th official', short: '5th' },
  { key: 'coach', field: 'coach', column: 'coach_id', label: 'Referee coach', short: 'Coach' },
] as const;
type RoleKey = typeof ROLES[number]['key'];
/** Every appointment on a match: [role, official]. */
export const duties = (i: Item) => ROLES.filter(r => i[r.key]).map(r => [r, i[r.key] as number] as const);

/** Minutes a match occupies: the event schedule's slot when there is one, otherwise play plus a changeover. */
export function slotOf(compId: number, periodOverride: number | null) {
  const c = one('SELECT event, ruleset FROM competitions WHERE id = ?', compId);
  const r = normaliseRules(JSON.parse(c.ruleset));
  let slot = r.periods * r.periodMinutes + (r.format === '7s' ? 8 : 25);
  const saved = c.event ? one('SELECT settings FROM event_schedules WHERE event = ?', c.event) : null;
  if (saved) slot = (JSON.parse(saved.settings).comps ?? []).find((x: any) => x.id === compId)?.slot ?? slot;
  return periodOverride ? slot + r.periods * (periodOverride - r.periodMinutes) : slot;
}

const compsIn = (s: Scope) => s.kind === 'e'
  ? all(`SELECT * FROM competitions WHERE event = ? ORDER BY age_group, division, name`, s.value)
  : all('SELECT * FROM competitions WHERE id = ?', Number(s.value));
const shortName = (c: any) => c.age_group || c.division ? [c.age_group, c.division].filter(Boolean).join(' ') : c.name;


/** Every match in scope, in kickoff order; untimed planned knockouts last. day = '' for all days. */
export function itemsOf(w: Who, s: Scope, day: string): Item[] {
  const out: Item[] = [];
  for (const c of compsIn(s)) {
    if (!canAppointKo(w, c.id)) continue;
    const full = canAppoint(w, c.id);   // otherwise a tournament referee manager: knockout matches only
    const sport = sportOfComp(c.id);
    const comp = shortName(c);
    const ko = new Map(bracketView(c.id).map(m => [m.fixture_id ?? `k${m.id}`, m]));
    for (const f of all(`SELECT f.*, h.name AS home, a.name AS away, p.name AS pool,
        (f.status != 'scheduled' OR EXISTS (SELECT 1 FROM match_events e WHERE e.fixture_id = f.id)) AS locked
        FROM fixtures f JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id
        LEFT JOIN pools p ON p.id = h.pool_id AND h.pool_id = a.pool_id WHERE f.competition_id = ?`, c.id)) {
      const k = ko.get(f.id), isKo = !!k || (f.stage ?? 'pool') !== 'pool';
      out.push({ key: `f:${f.id}`, compId: c.id, comp, label: k?.label ?? f.pool ?? (f.stage === 'knockout' ? 'Knockout' : ''), home: f.home, away: f.away,
        start: Date.parse(f.kickoff), len: slotOf(c.id, f.period_minutes), pitch: f.venue, referee: f.referee_id, locked: !!f.locked, editable: !f.locked && (full || isKo), ko: isKo, sport,
        ar1: f.ar1_id, ar2: f.ar2_id, fourth: f.fourth_official_id, fifth: f.fifth_official_id, coach: f.coach_id });
    }
    for (const m of bracketView(c.id)) if (!m.fixture_id)
      out.push({ key: `k:${m.id}`, compId: c.id, comp, label: m.label, home: m.home, away: m.away,
        start: m.kickoff ? Date.parse(m.kickoff) : null, len: slotOf(c.id, m.period_minutes), pitch: m.venue, referee: m.referee_id, locked: false, editable: true, ko: true, sport,
        ar1: (m as any).ar1_id ?? null, ar2: (m as any).ar2_id ?? null, fourth: (m as any).fourth_official_id ?? null, fifth: (m as any).fifth_official_id ?? null, coach: (m as any).coach_id ?? null });
  }
  return out.filter(i => i.start == null || !day || dayOf(new Date(i.start).toISOString()) === day)
    .sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity) || String(a.pitch ?? '').localeCompare(String(b.pitch ?? '')));
}

/** Days with matches in scope, for the day picker. */
export function daysOf(w: Who, s: Scope): string[] {
  return [...new Set(itemsOf(w, s, '').filter(i => i.start != null).map(i => dayOf(new Date(i.start!).toISOString())))].sort();
}

/** Officials of these sports (null = all), each with the sports they officiate and their grade in each. */
export const officials = (sports: string[] | null = null) => {
  const grades = new Map<number, Map<string, string | null>>();
  for (const r of all<{ official_id: number; sport: string; grade: string | null }>('SELECT official_id, sport, grade FROM official_sports')) (grades.get(r.official_id) ?? grades.set(r.official_id, new Map()).get(r.official_id)!).set(r.sport, r.grade);
  return all<{ id: number; name: string; grade: string | null; email: string; is_coach: number; coach_grade: string | null }>(`SELECT id, name, grade, email, is_coach, coach_grade FROM officials o WHERE ${officialSportSql(sports)} ORDER BY name`)
    .map(o => { const g = grades.get(o.id) ?? new Map([['rugby', o.grade]]); return { ...o, sports: [...g.keys()], gradeIn: (sp: string) => g.get(sp) ?? null }; });
};
export type OfficialRow = ReturnType<typeof officials>[number];
/** The sports of the competitions in these items. */
const itemSports = (items: Item[]) => [...new Set(items.map(i => i.sport))];

/** A referee's other matches that day, outside this page (other events or competitions). */
function elsewhere(day: string, keys: Set<string>) {
  const [from, to] = dayRange(day);
  return all(`SELECT f.id, f.referee_id, f.ar1_id, f.ar2_id, f.fourth_official_id, f.fifth_official_id, f.coach_id, f.kickoff, f.competition_id, f.period_minutes FROM fixtures f
    WHERE COALESCE(f.referee_id, f.ar1_id, f.ar2_id, f.fourth_official_id, f.fifth_official_id, f.coach_id) IS NOT NULL AND f.kickoff >= ? AND f.kickoff < ?`, from, to)
    .filter(f => !keys.has(`f:${f.id}`))
    .flatMap(f => [f.referee_id, f.ar1_id, f.ar2_id, f.fourth_official_id, f.fifth_official_id, f.coach_id].filter(Boolean)
      .map((ref: number) => ({ ref, start: Date.parse(f.kickoff), len: slotOf(f.competition_id, f.period_minutes) })));
}

export interface Check { warnings: Map<string, string>; load: Map<number, { n: number; first: number; last: number; outside: number }> }

/** Double-bookings and short rests, per match, with each referee's workload for the day. */
export function check(items: Item[], day: string, rest: number, max: number | null): Check {
  const warnings = new Map<string, string>();
  const load = new Map<number, { n: number; first: number; last: number; outside: number }>();
  const byRef = new Map<number, { key: string | null; start: number; end: number }[]>();
  const add = (ref: number, key: string | null, start: number, len: number) => {
    if (!byRef.has(ref)) byRef.set(ref, []);
    byRef.get(ref)!.push({ key, start, end: start + len * 60_000 });
  };
  for (const i of items) if (i.start != null) for (const [, id] of duties(i)) add(id, i.key, i.start, i.len);
  if (day) for (const o of elsewhere(day, new Set(items.map(i => i.key)))) add(o.ref, null, o.start, o.len);
  // One person, two jobs in the same match.
  for (const i of items) {
    const d = duties(i), seen = new Map<number, string>();
    for (const [r, id] of d) { if (seen.has(id)) warnings.set(i.key, `Same person as ${seen.get(id)} and ${r.short}`); else seen.set(id, r.short); }
  }
  for (const [ref, list] of byRef) {
    list.sort((a, b) => a.start - b.start);
    for (let i = list.length - 1; i > 0; i--) if (list[i].key && list[i].key === list[i - 1].key) list.splice(i, 1);   // same match counted once
    list.sort((a, b) => a.start - b.start);
    load.set(ref, { n: list.length, first: list[0].start, last: list[list.length - 1].start, outside: list.filter(x => !x.key).length });
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i], gap = Math.round((b.start - a.end) / 60_000);
      const why = b.start < a.end ? `Double-booked: also has a match at ${fmtTime(new Date(a.start).toISOString())}`
        : gap < rest ? `Only ${gap} min rest after the ${fmtTime(new Date(a.start).toISOString())} match` : '';
      if (why && b.key && !warnings.has(b.key)) warnings.set(b.key, why);
      if (why && a.key && !warnings.has(a.key)) warnings.set(a.key, b.start < a.end ? `Double-booked: also has a match at ${fmtTime(new Date(b.start).toISOString())}` : `Only ${gap} min rest before the ${fmtTime(new Date(b.start).toISOString())} match`);
    }
    if (max && list.length > max) for (const x of list) if (x.key && !warnings.has(x.key)) warnings.set(x.key, `${list.length} matches today (limit ${max})`);
  }
  // A referee who marked the day as unavailable comes first: that is the warning that matters.
  const off = new Map<string, ReturnType<typeof unavailableOn>>();
  for (const i of items) if (i.start != null) {
    const d = dayOf(new Date(i.start).toISOString());
    if (!off.has(d)) off.set(d, unavailableOn(d));
    const hit = duties(i).find(([, id]) => overlaps(off.get(d)!.get(id), d, i.start!, i.len));
    if (hit) {
      const w = off.get(d)!.get(hit[1])!, when = w.from_min == null ? 'on this day' : `${awayText(w)}`;
      warnings.set(i.key, hit[0].key === 'referee' ? `Marked unavailable ${when}` : `${hit[0].short} marked unavailable ${when}`);
    }
  }
  return { warnings, load };
}

/** Apply the referee choices posted from the form (ref_<key>) to the items, without saving. */
export function withChoices(items: Item[], b: Record<string, string>) {
  return items.map(i => {
    if (!i.editable) return i;
    const next = { ...i };
    for (const r of ROLES) if (`${r.field}_${i.key}` in b) next[r.key] = b[`${r.field}_${i.key}`] ? Number(b[`${r.field}_${i.key}`]) : null;
    return next;
  });
}

/**
 * Fill the empty, timed slots from the chosen referees. In kickoff order, each match goes to the free
 * referee (no overlap, enough rest, under the daily limit) with the fewest matches so far; ties go to
 * the one who has waited longest. Existing choices are kept. Returns the items and how many stayed empty.
 */
export function autoFill(items: Item[], pool: number[], day: string, rest: number, max: number | null) {
  const offDay = day ? unavailableOn(day) : new Map();   // never fill with a referee who is unavailable at that time
  const busy = new Map<number, { start: number; end: number }[]>(pool.map(r => [r, []]));
  const push = (ref: number, start: number, len: number) => busy.get(ref)?.push({ start, end: start + len * 60_000 });
  for (const i of items) if (i.start != null) for (const [, id] of duties(i)) push(id, i.start, i.len);
  if (day) for (const o of elsewhere(day, new Set(items.map(i => i.key)))) push(o.ref, o.start, o.len);
  const restMs = rest * 60_000;
  let empty = 0;
  const out = items.map(i => {
    if (i.referee || !i.editable || i.start == null) return i;
    const s = i.start, e = s + i.len * 60_000;
    const crew = new Set(duties(i).map(([, id]) => id));   // not the AR or 4th official of this same match
    const free = pool.filter(r => {
      const list = busy.get(r)!;
      if (crew.has(r) || !sportsOfOfficial(r).includes(i.sport)) return false;   // only officials of the match's sport
      if (overlaps(offDay.get(r), day, s, i.len)) return false;
      return (!max || list.length < max) && list.every(x => e + restMs <= x.start || x.end + restMs <= s);
    });
    if (!free.length) { empty++; return i; }
    const lastEnd = (r: number) => Math.max(0, ...busy.get(r)!.filter(x => x.end <= s).map(x => x.end));
    free.sort((a, b) => busy.get(a)!.length - busy.get(b)!.length || lastEnd(a) - lastEnd(b) || pool.indexOf(a) - pool.indexOf(b));
    push(free[0], s, i.len);
    return { ...i, referee: free[0] };
  });
  return { items: out, empty };
}

/** Save the referee on every editable match whose choice changed. Returns how many changed. */
export function saveAppointments(w: Who, items: Item[], b: Record<string, string>) {
  const offs = new Map(officials().map(o => [o.id, o]));
  let n = 0;
  tx(() => {
    for (const i of items) for (const r of ROLES) {
      if (!i.editable || !(`${r.field}_${i.key}` in b)) continue;
      const v = b[`${r.field}_${i.key}`] ? Number(b[`${r.field}_${i.key}`]) : null;
      if (v != null && !offs.has(v)) throw new Error('unknown official.');
      if (v != null && v !== i[r.key] && !offs.get(v)!.sports.includes(i.sport)) throw new Error(`${offs.get(v)!.name} doesn't officiate ${sportLabel(i.sport).toLowerCase()}.`);
      if (v === i[r.key]) continue;
      if (!canAppoint(w, i.compId) && !(i.ko && canAppointKo(w, i.compId))) continue;
      const id = Number(i.key.slice(2));
      if (i.key[0] === 'f') {
        run(`UPDATE fixtures SET ${r.column} = ? WHERE id = ? AND status = 'scheduled'`, v, id);
        run(`UPDATE ko_matches SET ${r.column} = ? WHERE fixture_id = ?`, v, id);
      } else run(`UPDATE ko_matches SET ${r.column} = ? WHERE id = ? AND fixture_id IS NULL`, v, id);
      n++;
      // A tournament: the official answers once for the whole tournament. Appointments by a tournament referee
      // manager (knockouts) need no answer: they are put on the tournament's list as accepted.
      if (v != null && compKind(i.compId) === 'tournament') {
        const c = one('SELECT event, name FROM competitions WHERE id = ?', i.compId), ev = tourKeyOf(c);
        if (!canAppoint(w, i.compId)) run(`INSERT INTO tournament_officials (event, sport, official_id, status, invited_by, invited_at, answered_at) VALUES (?,?,?,'accepted',?,?,?)
          ON CONFLICT(event, sport, official_id) DO NOTHING`, ev, i.sport, v, w.name, new Date().toISOString(), new Date().toISOString());
        else ensureInvited(ev, i.sport, [v], w.name);
      }
    }
  });
  return n;
}

/** Email each referee their list for the day. With onlyChanged, skip referees whose list is unchanged since their last email. */
export async function emailReferees(items: Item[], s: Scope, day: string, onlyChanged: boolean, baseUrl: string) {
  const byRef = new Map<number, (Item & { role: string })[]>();
  for (const i of items) if (i.start != null) for (const [r, id] of duties(i)) (byRef.get(id) ?? byRef.set(id, []).get(id)!).push({ ...i, role: r.key === 'referee' ? '' : ` (${r.short})` });
  for (const list of byRef.values()) list.sort((a, b) => a.start! - b.start!);
  const title = s.kind === 'e' ? s.value : one('SELECT name FROM competitions WHERE id = ?', Number(s.value))?.name ?? '';
  let sent = 0, skipped = 0;
  for (const o of officials()) {
    const list = byRef.get(o.id);
    if (!list) continue;
    const lines = list.map(i => `${fmtTime(new Date(i.start!).toISOString())}  ${i.pitch ?? ''}  ${i.comp} ${i.label}: ${i.home} v ${i.away}${i.role}`.replace(/\s{3,}/g, '  '));
    const key = `appt_mail:${scopeKey(s)}:${day}:${o.id}`;
    const hash = createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
    if (onlyChanged && getSetting(key) === hash) { skipped++; continue; }
    const date = day ? fmtDate(new Date(list[0].start!).toISOString()) : [...new Set(list.map(i => fmtDate(new Date(i.start!).toISOString())))].join(', ');
    const strip = (v: string) => v.replace(/[<>&]/g, '');
    const league = list.some(i => compKind(i.compId) === 'league');
    const ask = league ? 'Please accept or decline each league match in the referee app (or on the website: My appointments).' : "If you can't make one of these, tell your referee manager as soon as possible.";
    await sendMail({ to: o.email, subject: `Your appointments: ${title}, ${date}`,
      text: `Hello ${o.name},\n\nYou are appointed to ${list.length} match${list.length === 1 ? '' : 'es'} at ${title} on ${date}:\n\n${lines.join('\n')}\n\n${ask}\n${baseUrl}/reports/appointments\n\nYour matches, team sheets and watch pairing:\n${baseUrl}/ref/\n\n--\n${SITE}\n`,
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:560px">
        <p style="font-weight:700;color:#0f6b45">${SITE}</p><p>Hello ${strip(o.name)},</p>
        <p>You are appointed to ${list.length} match${list.length === 1 ? '' : 'es'} at <b>${strip(title)}</b> on ${date}:</p>
        <table style="border-collapse:collapse;font-size:15px">${list.map(i => `<tr><td style="padding:4px 12px 4px 0;font-weight:700">${fmtTime(new Date(i.start!).toISOString())}</td><td style="padding:4px 12px 4px 0;color:#5d6a63">${strip(i.pitch ?? '')}</td><td style="padding:4px 0">${strip(i.comp)} ${strip(i.label)}: ${strip(i.home)} v ${strip(i.away)}<b>${i.role}</b></td></tr>`).join('')}</table>
        <p><a href="${baseUrl}/ref/" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Open the referee app</a></p>
        <p>${ask}</p>${league ? `<p><a href="${baseUrl}/reports/appointments">Accept or decline</a></p>` : ''}</div>` });
    setSetting(key, hash);
    sent++;
  }
  return { sent, skipped };
}

// ---------- The page ----------

export interface PageState { rest: number; max: number | null; pool: number[]; proposed: Set<string>; empty?: number; label?: string; crew?: boolean }

export function readOptions(b: Record<string, string>, refs: { id: number }[]) {
  const rest = Number(b.rest ?? 20), max = b.max ? Number(b.max) : null;
  if (!Number.isInteger(rest) || rest < 0 || rest > 240) throw new Error('Rest must be 0 to 240 minutes.');
  if (max != null && (!Number.isInteger(max) || max < 1 || max > 20)) throw new Error('Matches per day must be 1 to 20.');
  return { rest, max, pool: refs.filter(r => b[`use_${r.id}`]).map(r => r.id) };
}

export function scopes(w: Who) {
  const evs = all<{ event: string }>('SELECT DISTINCT event FROM competitions WHERE event IS NOT NULL ORDER BY event').map(e => e.event)
    .filter(e => compsIn({ kind: 'e', value: e }).some(c => canAppointKo(w, c.id)));
  const comps = all(`SELECT c.id, c.name, c.season, c.event FROM competitions c ORDER BY c.event IS NULL, c.event, c.name`).filter(c => canAppointKo(w, c.id));
  return { evs, comps };
}

export function appointmentsBody(w: Who, s: Scope | null, day: string, items: Item[], st: PageState): Raw {
  const { evs, comps } = scopes(w);
  const refs = officials(itemSports(items));   // only officials of the sports on this page
  const days = s ? daysOf(w, s) : [];
  const picker = html`<form method="get" action="/admin/appointments" class="filters">
    <label>Event or competition <select name="scope" onchange="this.form.submit()"><option value="">Choose…</option>
      ${evs.length ? html`<optgroup label="Events">${evs.map(e => html`<option value="e:${e}"${raw(s && scopeKey(s) === `e:${e}` ? ' selected' : '')}>${e} (all age groups)</option>`)}</optgroup>` : ''}
      <optgroup label="Competitions">${comps.map(c => html`<option value="c:${c.id}"${raw(s && scopeKey(s) === `c:${c.id}` ? ' selected' : '')}>${c.event ? `${c.event}: ` : ''}${c.name} ${c.season ?? ''}</option>`)}</optgroup>
    </select></label>
    ${s ? html`<label>Day <select name="day" onchange="this.form.submit()">${days.map(d => html`<option value="${d}"${raw(d === day ? ' selected' : '')}>${fmtDate(`${d}T08:00:00Z`)}</option>`)}<option value=""${raw(day ? '' : ' selected')}>All days</option></select></label>` : ''}
    <noscript><button class="small">Show</button></noscript></form>`;
  if (!s) return html`<h1>Appointments</h1><p class="note">Choose an event (every age group together) or one competition.</p>${picker}`;
  const c = check(items, day, st.rest, st.max);
  const qs = `scope=${encodeURIComponent(scopeKey(s))}&day=${encodeURIComponent(day)}${st.crew ? '&crew=1' : ''}`;
  const toggle = `/admin/appointments?scope=${encodeURIComponent(scopeKey(s))}&day=${encodeURIComponent(day)}${st.crew ? '' : '&crew=1'}`;
  const empty = items.filter(i => !i.referee && i.editable).length;
  const refName = new Map(refs.map(r => [r.id, r.name]));
  const away = day ? unavailableOn(day) : new Map();   // whole-day only for the labels; part-day shows its times
  // The coach picker lists referee coaches only (plus whoever is already appointed).
  const opts = (v: number | null, role = 'referee', sport = 'rugby') => html`<option value="">—</option>${refs.filter(r => (r.sports.includes(sport) || r.id === v) && (role !== 'coach' || r.is_coach || r.id === v)).map(r => html`<option value="${r.id}"${raw(r.id === v ? ' selected' : '')}>${r.name}${(role === 'coach' ? r.coach_grade : r.gradeIn(sport)) ? ` (${role === 'coach' ? r.coach_grade : r.gradeIn(sport)})` : ''}${away.has(r.id) ? ` · unavailable ${awayText(away.get(r.id)).toLowerCase()}` : ''}</option>`)}`;
  // Each official's answer: league matches are accepted one by one, tournaments once for the whole tournament.
  const answers = (i: Item) => {
    if (st.proposed.has(i.key)) return '';
    const f = i.key[0] === 'f' ? { id: Number(i.key.slice(2)), competition_id: i.compId, status: i.locked ? 'live' : 'scheduled',
      ...Object.fromEntries(ROLES.map(r => [r.column, i[r.key]])) } : null;
    const list = duties(i).map(([r, id]) => ({ r, s: statusFor(i.compId, f, id) })).filter(x => x.s && x.s.cls !== 'ok');
    return list.length ? html`<small class="apnote">${list.map((x, k) => html`${k ? ' · ' : ''}<span class="apst ${x.s!.cls}">${x.r.short}: ${x.s!.text}</span>`)}</small>` : '';
  };
  let lastDay = '';
  const rows = items.map(i => {
    const d = i.start != null ? dayOf(new Date(i.start).toISOString()) : 'none';
    const head = !day && d !== lastDay ? html`<tr class="dayrow"><th colspan="5" class="l">${d === 'none' ? 'Time not set yet' : fmtDate(new Date(i.start!).toISOString())}</th></tr>` : '';
    lastDay = d;
    const warn = c.warnings.get(i.key);
    return html`${head}<tr class="${[warn ? 'clash' : '', st.proposed.has(i.key) ? 'proposed' : ''].join(' ')}">
      <td class="slot" data-label="Time"><span>${i.start != null ? fmtTime(new Date(i.start).toISOString()) : '—'}</span></td>
      <td class="l" data-label="Pitch"><span>${i.pitch ?? ''}</span></td>
      <td class="l" data-label="Match"><span><small class="tag">${i.comp}${i.label ? ` · ${i.label}` : ''}</small> ${i.home} <small>v</small> ${i.away}</span></td>
      <td class="l" data-label="${st.crew ? 'Officials' : 'Referee'}"><span>${(st.crew ? ROLES : ROLES.slice(0, 1)).map(r => i.editable
        ? html`<label class="${st.crew ? 'crewsel' : ''}">${st.crew ? html`<small>${r.short}</small>` : ''}<select name="${r.field}_${i.key}" aria-label="${r.label} for ${i.home} v ${i.away}">${opts(i[r.key], r.key, i.sport)}</select></label>`
        : html`<span class="${st.crew ? 'crewsel' : ''}">${st.crew ? html`<small>${r.short}</small>` : ''}${i[r.key] ? refName.get(i[r.key]!) ?? '' : '—'}${r.key === 'referee' ? html` <small class="note">(${i.locked ? 'started' : 'fixed'})</small>` : ''}</span>`)}
        ${answers(i)}${warn ? html`<small class="clashnote">⚠ ${warn}</small>` : ''}${st.proposed.has(i.key) ? html`<small class="propnote">${st.label ?? 'Proposed'}</small>` : ''}</span></td></tr>`;
  });
  // A long list folds away the referees not involved yet; a short one shows everyone.
  const involved = refs.filter(r => c.load.has(r.id) || st.pool.includes(r.id));
  const used = refs.length <= 15 || !involved.length ? refs : involved;
  const others = refs.filter(r => !used.includes(r));
  const fmtT = (t: number) => fmtTime(new Date(t).toISOString());
  const refRow = (r: typeof refs[0]) => {
    const l = c.load.get(r.id);
    if (away.has(r.id) && away.get(r.id).from_min == null) return html`<tr class="away"><td class="l"><span class="check">${r.name}</span> <small class="note">${r.grade ?? ''}</small> <span class="badge muted">Unavailable</span></td>
      <td>${l?.n ?? 0}</td><td class="l">${l && day ? `${fmtT(l.first)}–${fmtT(l.last)}` : ''}</td></tr>`;
    return html`<tr><td class="l"><label class="check"><input type="checkbox" name="use_${r.id}" value="1"${raw(st.pool.includes(r.id) ? ' checked' : '')}> ${r.name}</label>${r.grade ? html` <small class="note">${r.grade}</small>` : ''}${r.is_coach ? html` <span class="badge muted">Coach</span>` : ''}${away.has(r.id) ? html` <span class="badge muted">Away ${awayText(away.get(r.id))}</span>` : ''}</td>
      <td>${l?.n ?? 0}${l?.outside ? html` <small class="note">(${l.outside} elsewhere)</small>` : ''}</td><td class="l">${l && day ? `${fmtT(l.first)}–${fmtT(l.last)}` : ''}</td></tr>`;
  };
  return html`<p class="crumb">${w.refManager || w.authority ? html`<a href="/admin/referees">← Referees</a>` : html`<a href="/admin/competitions">← Competitions</a>`}</p>
    <h1>Appointments</h1>
    ${picker}
    ${items.some(i => !i.editable && !i.locked) ? html`<p class="note">You are tournament referee manager: you appoint the knockout matches. Pool matches are shown for information; the referee managers appoint them.</p>` : ''}
    ${items.length ? html`<p class="note">${compKind(items[0].compId) === 'league' ? 'League: each official accepts or declines every appointment in the referee app. Saved appointments still waiting for an answer are marked.' : 'Tournament: officials accept or decline the whole tournament once (Referees → Tournaments). Knockout appointments need no answer.'}</p>` : ''}
    <p class="note">${items.length} matches · ${empty ? html`<b>${empty} without a referee</b>` : 'every match has a referee'}${c.warnings.size ? html` · <b class="clashtext">${c.warnings.size} with a warning</b>` : ''}${st.proposed.size ? html` · <b>${st.proposed.size} ${st.label === 'Changed' ? 'changed' : 'proposed'}, not saved yet</b>${st.empty ? `, ${st.empty} could not be filled` : ''}` : ''}</p>
    <p><a class="btn small secondary" href="${toggle}">${st.crew ? 'Referees only' : 'Show AR1, AR2, 4th and 5th officials and coach'}</a>${st.crew ? html` <small class="note">Fill automatically appoints referees; pick assistant referees, 4th officials and referee coaches by hand. Clashes count every role.</small>` : ''}</p>
    <div class="appttop"><button form="apptform" name="do" value="save">Save appointments</button>
      <button form="apptform" name="do" value="auto" class="secondary">Fill empty matches automatically</button>
      <button form="apptform" name="do" value="check" class="secondary">Check</button>
      <span class="note">Tick available referees in the panel ${raw('<span class="wideonly">on the right</span><span class="narrowonly">below the matches</span>')} before filling automatically.</span></div>
    <form method="post" action="/admin/appointments?${qs}" class="appts" id="apptform">
      ${items.length ? html`<table class="tbl stack appt"><thead><tr><th>Time</th><th class="l">Pitch</th><th class="l">Match</th><th class="l">${st.crew ? 'Officials' : 'Referee'}</th></tr></thead><tbody>${rows}</tbody></table>`
        : html`<p class="empty">No matches${day ? ' on this day' : ''}.</p>`}
      <div class="apptside">
        <h2>Referees <small>${day ? 'matches this day' : 'matches'}</small></h2>
        <p class="note">Tick the referees available for automatic filling.</p>
        <table class="tbl"><thead><tr><th class="l">Referee</th><th>Matches</th><th class="l">${day ? 'From–to' : ''}</th></tr></thead><tbody>
          ${used.map(refRow)}
          ${others.length ? html`<tr><td colspan="3" class="l"><details><summary>${others.length} more referees</summary><table class="tbl"><tbody>${others.map(refRow)}</tbody></table></details></td></tr>` : ''}
        </tbody></table>
        <div class="row">
          <label>Rest between matches (min) <input type="number" name="rest" min="0" max="240" value="${st.rest}"></label>
          <label>Most matches per referee per day <input type="number" name="max" min="1" max="20" value="${st.max ?? ''}" placeholder="No limit"></label>
        </div>
        <div class="actions">
          <button name="do" value="auto" class="secondary">Fill empty matches automatically</button>
          <button name="do" value="check" class="secondary">Check</button>
          <button name="do" value="save">Save appointments</button>
        </div>
        <p class="note">Filling automatically only proposes: review the highlighted rows, then save. Matches that already have a referee are kept.</p>
      </div>
    </form>
    <div class="savebar" id="savebar" data-pending="${st.proposed.size}" hidden><span id="savecount"></span>
      <button form="apptform" name="do" value="check" class="secondary small">Check</button><button form="apptform" name="do" value="save">Save appointments</button></div>
    <script>(() => {
      // Keep Save in reach on long lists: a bar at the foot of the screen whenever something isn't saved yet.
      const f = document.getElementById('apptform'), bar = document.getElementById('savebar'), n = document.getElementById('savecount');
      const base = Number(bar.dataset.pending || 0), orig = new Map([...f.querySelectorAll('select')].map(s => [s, s.value]));
      const update = () => { const c = base + [...orig].filter(([s, v]) => s.value !== v).length;
        bar.hidden = !c; n.textContent = c + (c === 1 ? ' change' : ' changes') + ' not saved'; };
      f.addEventListener('change', update); update();
    })();</script>
    <form method="post" action="/admin/appointments?${qs}" class="mailform">
      <h2>Email the referees</h2>
      <p class="note">Each appointed referee gets their list of matches${day ? ' for this day' : ''}, with a link to the referee app. Save first: the email uses saved appointments.</p>
      <label class="check"><input type="radio" name="who" value="changed" checked> Only referees whose list changed since their last email</label>
      <label class="check"><input type="radio" name="who" value="all"> Every appointed referee</label>
      <button name="do" value="email" class="small">Send emails</button>
    </form>`;
}
