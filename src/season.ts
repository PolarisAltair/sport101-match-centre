// The season. Each sport and league sets its own: northern-hemisphere rugby usually runs September to August
// ("2026/27"), southern-hemisphere seasons January to December ("2026").
//  · The site's season (Admin → Settings) is the sport's default; referee fees, membership and referee season plans use it.
//  · A governing body can set its own (Admin → Governing bodies); its new competitions are named for it.
import { one } from './db.ts';
import { getSetting, setSetting } from './viewers.ts';
import { html, raw, TZ, type Raw } from './html.ts';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const valid = (m: unknown) => { const n = Number(m); return Number.isInteger(n) && n >= 1 && n <= 12 ? n : null; };

/** The month the season starts (1–12): the body's own, else the site's, else September. */
export const siteSeasonStart = () => valid(getSetting('season_start_month')) ?? 9;
export const orgSeasonStart = (orgId?: number | null) => (orgId ? valid(one('SELECT season_start FROM organisations WHERE id = ?', orgId)?.season_start) : null) ?? siteSeasonStart();
export function setSiteSeasonStart(m: unknown) {
  const n = valid(m); if (!n) throw new Error('choose the month the season starts.');
  setSetting('season_start_month', String(n));
}

const localYM = (d: Date) => { const s = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' }).format(d); return [Number(s.slice(0, 4)), Number(s.slice(5, 7))]; };
/** The season a date falls in, by the year it starts. */
export function seasonStartYear(d: Date | string = new Date(), start = siteSeasonStart()) {
  const [y, m] = localYM(typeof d === 'string' ? new Date(d) : d);
  return m >= start ? y : y - 1;
}
/** "2026/27" when the season crosses the new year, "2026" when it runs January to December. */
export const seasonLabel = (y: number, start = siteSeasonStart()) => start === 1 ? String(y) : `${y}/${String(y + 1).slice(2)}`;
export const currentSeason = (start = siteSeasonStart(), d: Date = new Date()) => seasonLabel(seasonStartYear(d, start), start);
/** First and last day after the season (local dates, YYYY-MM-DD), for date ranges. */
export function seasonDays(y: number, start = siteSeasonStart()) {
  const ymd = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  return { from: ymd(y, start), to: ymd(y + 1, start) };
}
/** e.g. "1 September – 31 August", "1 January – 31 December". */
export const seasonSpan = (start = siteSeasonStart()) => `1 ${MONTHS[start - 1]} – ${new Date(Date.UTC(2001, start - 1, 0)).getUTCDate()} ${MONTHS[(start + 10) % 12]}`;
/** The mid-season check-in for referee plans: end of December for a September season (the UAERF form), otherwise the end of the sixth month. */
export const midSeasonMonth = (start = siteSeasonStart()) => start === 9 ? 'December' : MONTHS[(start + 4) % 12];

export const monthSelect = (name: string, cur: number | null, blank?: string): Raw =>
  html`<select name="${name}">${blank ? html`<option value="">${blank}</option>` : ''}${MONTHS.map((m, i) => html`<option value="${i + 1}" ${cur === i + 1 ? raw('selected') : ''}>${m}</option>`)}</select>`;
