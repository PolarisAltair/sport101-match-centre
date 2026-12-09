// Referee availability: every official is available unless they mark a day, or part of a day, as unavailable.
// Officials mark it in the referee app (calendar); referee managers can also mark it in the admin.
// Appointments warn about an unavailable official and the automatic fill skips them.
//
// If an official marks time that clashes with a match they are appointed to (as referee, AR, 4th official or
// coach), the app lists those matches and asks to confirm. On confirming they are removed from those matches,
// the withdrawal is recorded, and the referee managers are emailed to make a new appointment.
import { sportKey } from './sport.ts';
import { all, one, run, tx, nowIso } from './db.ts';
import { fmtTime, fmtDate, SITE } from './html.ts';
import { sendMail } from './mail.ts';
import { slotOf } from './appointments.ts';

const DAY = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const OFFSET_MS = 4 * 3600_000;   // Asia/Dubai
const valid = (d: string) => DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const minText = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dayStart = (day: string) => Date.parse(`${day}T00:00:00+04:00`);

export interface Away { day: string; note: string | null; from_min: number | null; to_min: number | null }
/** "All day" or "14:00–18:00". */
export const awayText = (a: { from_min: number | null; to_min: number | null }) => a.from_min == null ? 'All day' : `${minText(a.from_min)}–${minText(a.to_min!)}`;

export const unavailableDays = (officialId: number, from = '0000-00-00', to = '9999-99-99') =>
  all<Away>('SELECT day, note, from_min, to_min FROM referee_unavailable WHERE official_id = ? AND day >= ? AND day <= ? ORDER BY day', officialId, from, to);

/** Who is unavailable on a day, and when: official → window (null from/to = all day). */
export function unavailableOn(day: string) {
  return new Map(all<{ official_id: number; from_min: number | null; to_min: number | null }>('SELECT official_id, from_min, to_min FROM referee_unavailable WHERE day = ?', day)
    .map(r => [r.official_id, r]));
}
/** True when the window (or the whole day) overlaps a match from start for len minutes. */
export function overlaps(w: { from_min: number | null; to_min: number | null } | undefined, day: string, start: number, len: number) {
  if (!w) return false;
  if (w.from_min == null) return true;
  const a = dayStart(day) + w.from_min * 60_000, b = dayStart(day) + w.to_min! * 60_000;
  return start < b && start + len * 60_000 > a;
}
export const localDay = (ms: number) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10);

export interface Clash { kind: 'f' | 'k'; id: number; column: string; role: string; start: number; label: string }
const ROLE_COLS: [string, string][] = [['referee_id', 'Referee'], ['ar1_id', 'AR1'], ['ar2_id', 'AR2'], ['fourth_official_id', '4th official'], ['fifth_official_id', '5th official'], ['coach_id', 'Referee coach']];

/** Matches the official is appointed to that the marked time would clash with. Started matches are left alone. */
export function clashes(officialId: number, days: string[], fromMin: number | null, toMin: number | null): Clash[] {
  if (!days.length) return [];
  const lo = new Date(dayStart(days[0])).toISOString(), hi = new Date(dayStart(days[days.length - 1]) + 86400_000).toISOString();
  const out: Clash[] = [];
  const window = { from_min: fromMin, to_min: toMin };
  for (const [col, role] of ROLE_COLS) {
    for (const f of all(`SELECT f.id, f.kickoff, f.competition_id, f.period_minutes, h.name AS home, a.name AS away FROM fixtures f
        JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id
        WHERE f.${col} = ? AND f.kickoff >= ? AND f.kickoff < ? AND f.status = 'scheduled'
          AND NOT EXISTS (SELECT 1 FROM match_events e WHERE e.fixture_id = f.id)`, officialId, lo, hi)) {
      const start = Date.parse(f.kickoff), d = localDay(start);
      if (days.includes(d) && overlaps(window, d, start, slotOf(f.competition_id, f.period_minutes)))
        out.push({ kind: 'f', id: f.id, column: col, role, start, label: `${f.home} v ${f.away}` });
    }
    for (const k of all(`SELECT id, kickoff, competition_id, period_minutes, label FROM ko_matches WHERE ${col} = ? AND fixture_id IS NULL AND kickoff >= ? AND kickoff < ?`, officialId, lo, hi)) {
      const start = Date.parse(k.kickoff), d = localDay(start);
      if (days.includes(d) && overlaps(window, d, start, slotOf(k.competition_id, k.period_minutes)))
        out.push({ kind: 'k', id: k.id, column: col, role, start, label: `${k.label} (teams to be decided)` });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface MarkOptions { unavailable: boolean; note?: string; fromTime?: string; toTime?: string; confirm?: boolean; by?: 'official' | 'manager' }
export class AppointedError extends Error {
  clashes: Clash[];
  constructor(clashes: Clash[]) { super(`appointed to ${clashes.length} match${clashes.length === 1 ? '' : 'es'} at that time.`); this.clashes = clashes; }
}

/**
 * Mark (or clear) every day from..to, at most a year; optionally only fromTime–toTime each day.
 * If that clashes with appointments and confirm is not set, throws AppointedError listing them.
 * With confirm, the official is removed from those matches and the withdrawals are recorded.
 * Returns the days changed and the withdrawals made.
 */
export function setUnavailable(officialId: number, from: string, to: string, o: MarkOptions) {
  if (!valid(from) || !valid(to || from)) throw new Error('Choose a date.');
  const start = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to || from}T00:00:00Z`);
  if (end < start) throw new Error('The last day is before the first.');
  if (end - start > 366 * 86400_000) throw new Error('Mark at most a year at a time.');
  let fromMin: number | null = null, toMin: number | null = null;
  if (o.unavailable && (o.fromTime || o.toTime)) {
    if (!TIME.test(o.fromTime ?? '') || !TIME.test(o.toTime ?? '')) throw new Error('Give both times, e.g. 14:00 to 18:00.');
    fromMin = toMin_(o.fromTime!); toMin = toMin_(o.toTime!);
    if (toMin <= fromMin) throw new Error('The end time must be after the start time.');
  }
  const days: string[] = [];
  for (let t = start; t <= end; t += 86400_000) days.push(new Date(t).toISOString().slice(0, 10));
  const hit = o.unavailable ? clashes(officialId, days, fromMin, toMin) : [];
  if (hit.length && !o.confirm) throw new AppointedError(hit);
  const note = String(o.note ?? '').trim().slice(0, 200) || null;
  let changed = 0;
  tx(() => {
    for (const d of days) changed += Number((o.unavailable
      ? run(`INSERT INTO referee_unavailable (official_id, day, note, from_min, to_min, created_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(official_id, day) DO UPDATE SET note = excluded.note, from_min = excluded.from_min, to_min = excluded.to_min`, officialId, d, note, fromMin, toMin, nowIso())
      : run('DELETE FROM referee_unavailable WHERE official_id = ? AND day = ?', officialId, d)).changes);
    for (const c of hit) {
      if (c.kind === 'f') {
        run(`UPDATE fixtures SET ${c.column} = NULL WHERE id = ? AND ${c.column} = ?`, c.id, officialId);
        run(`UPDATE ko_matches SET ${c.column} = NULL WHERE fixture_id = ? AND ${c.column} = ?`, c.id, officialId);
      } else run(`UPDATE ko_matches SET ${c.column} = NULL WHERE id = ? AND ${c.column} = ?`, c.id, officialId);
      run(`INSERT INTO referee_withdrawals (official_id, fixture_id, ko_id, role_column, role, kickoff, label, note, by_whom, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        officialId, c.kind === 'f' ? c.id : null, c.kind === 'k' ? c.id : null, c.column, c.role, new Date(c.start).toISOString(), c.label, note, o.by ?? 'official', nowIso());
    }
  });
  return { changed, withdrawn: hit };
}
const toMin_ = toMin;

/** Withdrawals whose place is still empty: the referee manager needs to appoint someone. */
export function openWithdrawals() {
  return all(`SELECT w.*, o.name AS official, COALESCE((SELECT competition_id FROM fixtures WHERE id = w.fixture_id), (SELECT competition_id FROM ko_matches WHERE id = w.ko_id)) AS competition_id
    FROM referee_withdrawals w JOIN officials o ON o.id = w.official_id
    WHERE w.kickoff >= ? AND (
      (w.fixture_id IS NOT NULL AND EXISTS (SELECT 1 FROM fixtures f WHERE f.id = w.fixture_id AND f.status = 'scheduled' AND (
        (w.role_column = 'referee_id' AND f.referee_id IS NULL) OR (w.role_column = 'ar1_id' AND f.ar1_id IS NULL) OR (w.role_column = 'ar2_id' AND f.ar2_id IS NULL)
        OR (w.role_column = 'fourth_official_id' AND f.fourth_official_id IS NULL) OR (w.role_column = 'fifth_official_id' AND f.fifth_official_id IS NULL) OR (w.role_column = 'coach_id' AND f.coach_id IS NULL))))
      OR (w.ko_id IS NOT NULL AND EXISTS (SELECT 1 FROM ko_matches k WHERE k.id = w.ko_id AND (
        (w.role_column = 'referee_id' AND k.referee_id IS NULL) OR (w.role_column = 'ar1_id' AND k.ar1_id IS NULL) OR (w.role_column = 'ar2_id' AND k.ar2_id IS NULL)
        OR (w.role_column = 'fourth_official_id' AND k.fourth_official_id IS NULL) OR (w.role_column = 'fifth_official_id' AND k.fifth_official_id IS NULL) OR (w.role_column = 'coach_id' AND k.coach_id IS NULL)))))
    ORDER BY w.kickoff`, new Date(Date.now() - 3 * 3600_000).toISOString());
}

/** Email the referee managers: who withdrew from what. Never throws. */
export async function notifyWithdrawal(officialId: number, list: Clash[], note: string | null, baseUrl: string, log: (e: unknown) => void = () => {}, why: 'unavailable' | 'declined' = 'unavailable') {
  if (!list.length) return;
  try {
    const o = one('SELECT name FROM officials WHERE id = ?', officialId);
    // Each sport's referee managers (and UAERF) hear about that sport's matches only.
    const sportOf = (c: Clash) => { const comp = one(c.kind === 'f' ? 'SELECT c.sport, c.sport_name FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.id = ?' : 'SELECT c.sport, c.sport_name FROM ko_matches k JOIN competitions c ON c.id = k.competition_id WHERE k.id = ?', c.id); return comp ? sportKey(comp) : 'rugby'; };
    const byTo = new Map<string, { email: string; name: string; list: Clash[] }>();
    for (const c of list) for (const u of all(`SELECT DISTINCT u.email, u.name FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.active = 1 AND (r.role = 'referee_manager' AND (r.sport IS NULL OR r.sport = ?) OR r.role = 'federation_admin' AND r.scope_id IN (SELECT organisation_id FROM organisation_sports WHERE sport = ?))`, sportOf(c), sportOf(c)))
      (byTo.get(u.email) ?? byTo.set(u.email, { email: u.email, name: u.name, list: [] }).get(u.email)!).list.push(c);
    const to = [...byTo.values()];
    const linesOf = (l: Clash[]) => l.map(c => `${fmtDate(new Date(c.start).toISOString())} ${fmtTime(new Date(c.start).toISOString())}  ${c.label}  (${c.role})`);
    const strip = (v: string) => v.replace(/[<>&]/g, '');
    const did = why === 'declined' ? 'has declined the appointment' : 'has marked themselves unavailable';
    for (const u of to) { const lines = linesOf(u.list); await sendMail({ to: u.email, subject: `New appointment needed: ${o.name} ${why === 'declined' ? 'declined' : 'is unavailable'}`,
      text: `Hello ${u.name},\n\n${o.name} ${did}${note ? ` (${note})` : ''} and has been removed from:\n\n${lines.join('\n')}\n\nPlease appoint someone else:\n${baseUrl}/admin/referees\n\n--\n${SITE}\n`,
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:560px">
        <p style="font-weight:700;color:#0f6b45">${SITE}</p><p>Hello ${strip(u.name)},</p>
        <p><b>${strip(o.name)}</b> ${did}${note ? ` (${strip(note)})` : ''} and has been removed from:</p>
        <ul>${lines.map(l => `<li>${strip(l)}</li>`).join('')}</ul>
        <p><a href="${baseUrl}/admin/referees" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Appoint someone else</a></p></div>` }); }
  } catch (e) { log(e); }
}
