// Match officials' expenses. Every appointment earns a fee from the rules the referee manager keeps:
// in-Emirate match, out-of-Emirate match, or tournament. Dues are always worked out from the current
// match record, so they update as matches finish, are reopened or officials change. "Earned" once the
// match report is submitted; "expected" while it is still to be played. Payments are recorded per official.
import { siteSeasonStart, seasonStartYear, seasonLabel, seasonDays } from './season.ts';
import { all, one, run, nowIso } from './db.ts';
import { html, raw, fmtDate, fmtTime, type Raw } from './html.ts';
import { getSetting, setSetting } from './viewers.ts';
import { sportKey, sportLabel } from './sport.ts';
// Each sport keeps its own fees, payments and balances: a rugby referee manager never sees netball fees.
const sportSql = (sport: string | undefined, alias = 'c') => sport ? `(CASE WHEN ${alias}.sport = 'other' THEN replace(lower(trim(COALESCE(${alias}.sport_name, 'other'))), ' ', '-') ELSE ${alias}.sport END) = '${sport.replace(/'/g, "''")}'` : '1=1';

export const EMIRATES = ['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'];
const ROLE_COLS = [['referee', 'referee_id', 'Referee'], ['ar1', 'ar1_id', 'AR1'], ['ar2', 'ar2_id', 'AR2'],
  ['fourth', 'fourth_official_id', '4th official'], ['fifth', 'fifth_official_id', '5th official'], ['coach', 'coach_id', 'Referee coach']] as const;
type RoleKey = typeof ROLE_COLS[number][0];

export interface FeeRules {
  inEmirate: number; outEmirate: number; tournament: number;
  tournamentBasis: 'tournament' | 'day' | 'match';   // the tournament fee: once per tournament, per tournament day, or per match
  roles: Record<RoleKey, boolean>;                   // which appointments are paid
  membershipFee: number;                             // UAE Referee Association, per season (the site season, Settings), for members
  membershipMode: 'deduct' | 'separate';             // taken off the fees owed, or paid by the official separately
}
export const DEFAULT_RULES: FeeRules = { inEmirate: 180, outEmirate: 280, tournament: 380, tournamentBasis: 'tournament',
  roles: { referee: true, ar1: true, ar2: true, fourth: true, fifth: true, coach: false }, membershipFee: 500, membershipMode: 'deduct' };
const rulesKey = (sport: string) => sport === 'rugby' ? 'expense_rules' : `expense_rules:${sport}`;
/** A sport's fees. The association membership is rugby's (other sports start with none). */
export function feeRules(sport = 'rugby'): FeeRules {
  const base = sport === 'rugby' ? DEFAULT_RULES : { ...DEFAULT_RULES, membershipFee: 0 };
  try { const r = JSON.parse(getSetting(rulesKey(sport)) ?? '{}'); return { ...base, ...r, roles: { ...base.roles, ...(r.roles ?? {}) } }; }
  catch { return base; }
}
export function saveFeeRules(b: Record<string, string>, sport = 'rugby') {
  const n = (k: string) => { const v = Number(b[k]); if (!Number.isFinite(v) || v < 0 || v > 100000) throw new Error('Fees must be amounts between 0 and 100,000.'); return Math.round(v * 100) / 100; };
  const basis = ['tournament', 'day', 'match'].includes(b.tournamentBasis) ? b.tournamentBasis as FeeRules['tournamentBasis'] : 'tournament';
  const roles = Object.fromEntries(ROLE_COLS.map(([k]) => [k, !!b[`role_${k}`]])) as FeeRules['roles'];
  const mode = b.membershipMode === 'separate' ? 'separate' : 'deduct';
  setSetting(rulesKey(sport), JSON.stringify({ inEmirate: n('inEmirate'), outEmirate: n('outEmirate'), tournament: n('tournament'), tournamentBasis: basis, roles,
    membershipFee: b.membershipFee === undefined ? feeRules(sport).membershipFee : n('membershipFee'), membershipMode: mode }));
}

// ---------- Venues: which emirate each venue is in, and its address ----------
export const venueEmirate = (name: string | null) => name ? one<{ emirate: string }>('SELECT emirate FROM venues WHERE name = ? COLLATE NOCASE', name.trim())?.emirate || null : null;
export function venueList() {
  const used = all<{ name: string; n: number }>(`SELECT TRIM(venue) AS name, COUNT(*) AS n FROM fixtures WHERE venue IS NOT NULL AND TRIM(venue) != '' GROUP BY TRIM(venue) COLLATE NOCASE ORDER BY name`);
  const saved = new Map(all<{ name: string; emirate: string; address: string | null }>('SELECT name, emirate, address FROM venues').map(v => [v.name.toLowerCase(), v]));
  return used.map(v => ({ ...v, emirate: saved.get(v.name.toLowerCase())?.emirate ?? null, address: saved.get(v.name.toLowerCase())?.address ?? null }));
}
export const venueAddress = (name: string | null) => name ? one<{ address: string | null }>('SELECT address FROM venues WHERE name = ? COLLATE NOCASE', name.trim())?.address ?? null : null;
export function saveVenues(b: Record<string, string>) {
  let n = 0;
  for (const [k, v] of Object.entries(b)) {
    if (!k.startsWith('venue_')) continue;
    const name = Buffer.from(k.slice(6), 'base64url').toString('utf8').trim();
    if (!name) continue;
    if (v && !EMIRATES.includes(v)) throw new Error('Unknown emirate.');
    const address = String(b[`addr_${k.slice(6)}`] ?? '').trim().slice(0, 300) || null;
    if (v || address) run('INSERT INTO venues (name, emirate, address) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET emirate = excluded.emirate, address = excluded.address', name, v || '', address);
    else run('DELETE FROM venues WHERE name = ? COLLATE NOCASE', name);
    n++;
  }
  return n;
}
export const venueKey = (name: string) => `venue_${Buffer.from(name, 'utf8').toString('base64url')}`;

// ---------- Dues ----------
export interface Line {
  officialId: number; official: string; role: string; fixtureId: number; kickoff: string; match: string;
  league: string; tournament: string | null; type: 'in' | 'out' | 'tournament'; amount: number; status: 'earned' | 'expected';
  flag: string | null;   // a missing emirate: charged as in-Emirate until it is set
}
export interface Period { from: string | null; to: string | null; label: string }

const OFFSET = 4 * 3600_000;
const localDay = (iso: string) => new Date(Date.parse(iso) + OFFSET).toISOString().slice(0, 10);
const startOf = (day: string) => new Date(Date.parse(`${day}T00:00:00+04:00`)).toISOString();

/** This month, last month, this season (the site's season, Admin → Settings), all time, or from–to. */
export function readPeriod(q: any): Period & { key: string } {
  const today = localDay(new Date().toISOString()), y = Number(today.slice(0, 4)), mo = Number(today.slice(5, 7));
  const month = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  const key = ['month', 'lastmonth', 'season', 'all', 'custom'].includes(q?.period) ? q.period : 'season';
  if (key === 'month') return { key, from: startOf(month(y, mo)), to: startOf(mo === 12 ? month(y + 1, 1) : month(y, mo + 1)), label: 'This month' };
  if (key === 'lastmonth') return { key, from: startOf(mo === 1 ? month(y - 1, 12) : month(y, mo - 1)), to: startOf(month(y, mo)), label: 'Last month' };
  if (key === 'all') return { key, from: null, to: null, label: 'All time' };
  if (key === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(q.from ?? '') && /^\d{4}-\d{2}-\d{2}$/.test(q.to ?? ''))
    return { key, from: startOf(q.from), to: new Date(Date.parse(startOf(q.to)) + 86400_000).toISOString(), label: `${fmtDate(startOf(q.from))} – ${fmtDate(startOf(q.to))}` };
  const start = siteSeasonStart(), sy = mo >= start ? y : y - 1, days = seasonDays(sy, start);
  return { key: 'season', from: startOf(days.from), to: startOf(days.to), label: `Season ${seasonLabel(sy, start)}` };
}

/** Every fee in the period (by kick-off), worked out from the current appointments and match status. */
export function dues(p: { from: string | null; to: string | null }, officialId?: number, sport?: string): Line[] {
  // Each match uses its own sport's fees (sport given: that sport's matches only).
  const cache = new Map<string, FeeRules>(), rulesOf = (sp: string) => cache.get(sp) ?? cache.set(sp, feeRules(sp)).get(sp)!;
  const roles = ROLE_COLS;
  const who = officialId ? `AND (${roles.map(([, c]) => `f.${c} = ?`).join(' OR ')})` : '';
  const rows = all(`SELECT f.id, f.kickoff, f.status, f.venue, ${roles.map(([, c]) => `f.${c}`).join(', ')}, c.event, c.name AS comp, c.season, c.sport, c.sport_name,
      COALESCE(o.short, o.name, 'UAERF') AS league, h.name AS home, a.name AS away
    FROM fixtures f JOIN competitions c ON c.id = f.competition_id LEFT JOIN organisations o ON o.id = c.organisation_id
    JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id
    WHERE (? IS NULL OR f.kickoff >= ?) AND (? IS NULL OR f.kickoff < ?) ${who} AND ${sportSql(sport)} ORDER BY f.kickoff, f.id`,
    p.from, p.from, p.to, p.to, ...(officialId ? roles.map(() => officialId) : []));
  const officials = new Map(all<{ id: number; name: string; home_emirate: string | null }>('SELECT id, name, home_emirate FROM officials').map(o => [o.id, o]));
  const out: Line[] = [], seen = new Map<string, Line>();
  for (const f of rows) for (const [k, col, label] of roles) {
    const rules = rulesOf(sportKey(f));
    if (!rules.roles[k]) continue;
    const id = f[col] as number | null;
    if (!id || (officialId && id !== officialId)) continue;
    const o = officials.get(id)!;
    const status: Line['status'] = f.status === 'submitted' ? 'earned' : 'expected';
    const base = { officialId: id, official: o.name, role: label, fixtureId: f.id, kickoff: f.kickoff, match: `${f.home} v ${f.away}`, league: f.league, tournament: f.event ?? null };
    if (f.event) {
      // Tournament fee: once per tournament (or per day / per match), whatever role or how many matches.
      const key = rules.tournamentBasis === 'match' ? `${id}|${f.id}` : rules.tournamentBasis === 'day' ? `${id}|${f.event}|${sportKey(f)}|${localDay(f.kickoff)}` : `${id}|${f.event}|${sportKey(f)}`;
      const had = seen.get(key);
      if (had) { if (status === 'earned') had.status = 'earned'; continue; }
      const line: Line = { ...base, match: rules.tournamentBasis === 'match' ? base.match : `${f.event}${rules.tournamentBasis === 'day' ? `, ${fmtDate(f.kickoff)}` : ''}`,
        type: 'tournament', amount: rules.tournament, status, flag: null };
      seen.set(key, line); out.push(line);
    } else {
      const ve = venueEmirate(f.venue), he = o.home_emirate;
      const known = !!ve && !!he, inside = !known || ve === he;
      out.push({ ...base, type: inside ? 'in' : 'out', amount: inside ? rules.inEmirate : rules.outEmirate, status,
        flag: known ? null : !he ? `${o.name}'s home emirate not set` : `emirate of venue "${f.venue ?? 'not set'}" not set` });
    }
  }
  return out;
}

export const payments = (officialId?: number, p?: { from: string | null; to: string | null }, kind: 'fees' | 'membership' | 'all' = 'fees', sport?: string) =>
  all<{ id: number; official_id: number; official: string; amount: number; paid_on: string; reference: string | null; note: string | null; kind: string }>(
    `SELECT x.*, o.name AS official FROM expense_payments x JOIN officials o ON o.id = x.official_id
     WHERE (? IS NULL OR x.official_id = ?) AND (? IS NULL OR x.paid_on >= ?) AND (? IS NULL OR x.paid_on < ?) AND (? = 'all' OR x.kind = ?) AND (? IS NULL OR x.sport = ?) ORDER BY x.paid_on DESC, x.id DESC`,
    officialId ?? null, officialId ?? null, p?.from ? localDay(p.from) : null, p?.from ? localDay(p.from) : null, p?.to ? localDay(p.to) : null, p?.to ? localDay(p.to) : null, kind, kind, sport ?? null, sport ?? null);

// ---------- UAE Referee Association membership ----------
/** The season a date falls in, by its first year (the site's season start, Admin → Settings). */
const seasonYear = (iso: string) => seasonStartYear(iso);
export const seasonName = (y: number) => seasonLabel(y);
/**
 * The seasons a member is charged for: this season, and every earlier season in which they had an appointment.
 * Non-members (the box on their referee page) are not charged.
 */
export function membershipSeasons(officialId: number, sport = 'rugby'): number[] {
  const o = one('SELECT association_member FROM officials WHERE id = ?', officialId);
  if (!o?.association_member || !(feeRules(sport).membershipFee > 0)) return [];
  const cols = ROLE_COLS.map(([, c]) => `f.${c} = ?`).join(' OR ');
  const years = new Set(all<{ kickoff: string }>(`SELECT f.kickoff FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE (${cols}) AND ${sportSql(sport)}`, ...ROLE_COLS.map(() => officialId)).map(f => seasonYear(f.kickoff)));
  const now = seasonYear(new Date().toISOString());
  years.add(now);
  return [...years].filter(y => y <= now).sort();
}
export function membership(officialId: number, sport = 'rugby') {
  const rules = feeRules(sport), seasons = membershipSeasons(officialId, sport);
  const charged = seasons.length * rules.membershipFee;
  const received = payments(officialId, undefined, 'membership', sport).reduce((a, x) => a + x.amount, 0);
  return { fee: rules.membershipFee, mode: rules.membershipMode, seasons: seasons.map(seasonName), charged, received,
    owed: rules.membershipMode === 'separate' ? Math.max(0, charged - received) : 0 };
}

/**
 * All-time position for one official. Earned fees less payments made to them; when membership is deducted,
 * it comes off too (a negative outstanding means they owe the association).
 */
export function balance(officialId: number, sport = 'rugby') {
  const earned = dues({ from: null, to: null }, officialId, sport).filter(l => l.status === 'earned').reduce((a, l) => a + l.amount, 0);
  const paid = payments(officialId, undefined, 'fees', sport).reduce((a, x) => a + x.amount, 0);
  const m = membership(officialId, sport);
  const deducted = m.mode === 'deduct' ? m.charged : 0;
  return { earned, paid, membership: m, deducted, outstanding: earned - deducted - paid };
}

export function recordPayment(officialId: number, b: Record<string, string>, by: string, sport = 'rugby') {
  const amount = Math.round(Number(b.amount) * 100) / 100;
  if (!(amount > 0 && amount <= 1_000_000)) throw new Error('Enter the amount paid.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.paid_on ?? '')) throw new Error('Enter the date paid.');
  if (!one('SELECT 1 AS k FROM officials WHERE id = ?', officialId)) throw new Error('No such official.');
  const kind = b.kind === 'membership' ? 'membership' : 'fees';
  run('INSERT INTO expense_payments (official_id, amount, paid_on, reference, note, created_by, created_at, kind, sport) VALUES (?,?,?,?,?,?,?,?,?)',
    officialId, amount, b.paid_on, String(b.reference ?? '').trim().slice(0, 80) || null, String(b.note ?? '').trim().slice(0, 200) || null, by, nowIso(), kind, sport);
}
/** Deletes a payment of one of these sports (null = any). */
export const deletePayment = (id: number, sports: string[] | null = null) => {
  const x = one<{ sport: string }>('SELECT sport FROM expense_payments WHERE id = ?', id);
  if (x && sports && !sports.includes(x.sport)) throw new Error('That payment belongs to another sport.');
  run('DELETE FROM expense_payments WHERE id = ?', id);
};
/** The sport chosen on an expenses page: one of the manager's sports. */
export const pickSport = (q: any, sports: string[]) => sports.includes(q?.sport) ? q.sport as string : sports[0] ?? 'rugby';
const sportTabs = (path: string, sports: string[], cur: string, extra = '') => sports.length > 1 ? html`<p class="btns">${sports.map(sp => html`<a class="btn small ${sp === cur ? '' : 'secondary'}" href="${path}?sport=${sp}${extra}">${sportLabel(sp)}</a> `)}</p>` : html``;

// ---------- Pages ----------
export const aed = (n: number) => `AED ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const TYPE_LABEL = { in: 'In-Emirate', out: 'Out-of-Emirate', tournament: 'Tournament' } as const;

function periodForm(path: string, pr: ReturnType<typeof readPeriod>, extra: Raw = html``) {
  const opt = (v: string, l: string) => html`<option value="${v}"${raw(pr.key === v ? ' selected' : '')}>${l}</option>`;
  return html`<form class="filters" method="get" action="${path}">${extra}
    <select name="period" aria-label="Period" onchange="this.form.submit()">${opt('month', 'This month')}${opt('lastmonth', 'Last month')}${opt('season', 'This season')}${opt('all', 'All time')}${opt('custom', 'From – to')}</select>
    ${pr.key === 'custom' ? html`<input type="date" name="from" aria-label="From" value="${pr.from ? localDay(pr.from) : ''}"><input type="date" name="to" aria-label="To" value="${pr.to ? localDay(new Date(Date.parse(pr.to) - 1).toISOString()) : ''}"><button class="small">Show</button>` : ''}
  </form>`;
}

/** Totals by referee, league or tournament for the period, with the lines behind the chosen row. */
export function expensesBody(q: any, sports: string[]): Raw {
  const sport = pickSport(q, sports);
  const pr = readPeriod(q), by = ['referee', 'league', 'tournament'].includes(q.by) ? q.by : 'referee';
  const lines = dues(pr, undefined, sport), rules = feeRules(sport);
  const keyOf = (l: Line) => by === 'referee' ? String(l.officialId) : by === 'league' ? l.league : l.tournament ?? '';
  const nameOf = (l: Line) => by === 'referee' ? l.official : by === 'league' ? l.league : l.tournament ?? '';
  const groups = new Map<string, { name: string; earned: number; expected: number; n: number; flags: number; id: number }>();
  for (const l of lines) {
    if (by === 'tournament' && !l.tournament) continue;
    const g = groups.get(keyOf(l)) ?? { name: nameOf(l), earned: 0, expected: 0, n: 0, flags: 0, id: l.officialId };
    g[l.status] += l.amount; g.n++; if (l.flag) g.flags++;
    groups.set(keyOf(l), g);
  }
  const rows = [...groups.entries()].sort((a, b) => b[1].earned + b[1].expected - (a[1].earned + a[1].expected));
  const sum = (k: 'earned' | 'expected') => rows.reduce((a, [, g]) => a + g[k], 0);
  const paidIn = payments(undefined, pr, 'fees', sport).reduce((a, x) => a + x.amount, 0);
  const qs = (o: Record<string, string>) => new URLSearchParams({ period: pr.key, ...(pr.key === 'custom' ? { from: q.from, to: q.to } : {}), by, sport, ...o }).toString();
  const shown = q.show ? lines.filter(l => keyOf(l) === q.show) : [];
  const flags = lines.filter(l => l.flag).length;
  const tab = (v: string, l: string) => html`<a href="/admin/expenses?${qs({ by: v })}"${raw(by === v ? ' aria-current="page"' : '')}>${l}</a>`;
  return html`<div class="head"><h1>${sports.length > 1 || sport !== 'rugby' ? `${sportLabel(sport)} expenses` : 'Expenses'} <small>${pr.label}</small></h1>
      <span class="links"><a class="btn small secondary" href="/admin/expenses.csv?${qs({})}">Download CSV</a> <a class="btn small secondary" href="/admin/expenses/settings?sport=${sport}">Fees and venues</a></span></div>
    ${sportTabs('/admin/expenses', sports, sport)}
    <p class="note">${aed(rules.inEmirate)} in-Emirate · ${aed(rules.outEmirate)} out-of-Emirate · ${aed(rules.tournament)} per tournament${rules.tournamentBasis === 'day' ? ' day' : rules.tournamentBasis === 'match' ? ' match' : ''}. Earned when the match report is submitted; expected while the match is still to be played.</p>
    ${flags ? html`<p class="warnbox-admin card">${flags} fee${flags === 1 ? '' : 's'} charged as in-Emirate because an emirate is missing. <a href="/admin/expenses/settings">Set venue emirates</a> or the officials' home emirates (Referees → edit).</p>` : ''}
    <p class="stats"><span class="stat good"><b>${aed(sum('earned'))}</b> earned</span><span class="stat"><b>${aed(sum('expected'))}</b> expected</span><span class="stat"><b>${aed(paidIn)}</b> paid in this period</span></p>
    <nav class="subnav small">${tab('referee', 'By official')}${tab('league', 'By league')}${tab('tournament', 'By tournament')}</nav>
    ${periodForm('/admin/expenses', pr, html`<input type="hidden" name="by" value="${by}"><input type="hidden" name="sport" value="${sport}">`)}
    ${rows.length ? html`<table class="tbl stack"><thead><tr><th class="l">${by === 'referee' ? 'Official' : by === 'league' ? 'League' : 'Tournament'}</th><th>Fees</th><th>Earned</th><th>Expected</th>${by === 'referee' ? html`<th>Outstanding (all time)</th>` : ''}<th></th></tr></thead><tbody>
      ${rows.map(([k, g]) => { const bal = by === 'referee' ? balance(g.id, sport) : null;
        return html`<tr${raw(q.show === k ? ' class="proposed"' : '')}><td class="l" data-label="Name"><span>${by === 'referee' ? html`<a href="/admin/expenses/official/${g.id}?${qs({})}">${g.name}</a>` : g.name}${g.flags ? html` <small class="clashtext">${g.flags} missing emirate</small>` : ''}</span></td>
          <td data-label="Fees"><span>${g.n}</span></td><td data-label="Earned"><span>${aed(g.earned)}</span></td><td data-label="Expected"><span>${aed(g.expected)}</span></td>
          ${bal ? html`<td data-label="Outstanding"><span><b>${aed(bal.outstanding)}</b></span></td>` : ''}
          <td class="r" data-label=""><span><a class="btn small secondary" href="/admin/expenses?${qs({ show: k })}#lines">Matches</a></span></td></tr>`; })}
    </tbody></table>` : html`<p class="empty">No paid appointments in this period.</p>`}
    ${shown.length ? html`<h2 id="lines">${nameOf(shown[0])}</h2>${linesTable(shown, by !== 'referee')}` : ''}`;
}

export function linesTable(lines: Line[], showOfficial = true) {
  return html`<table class="tbl stack"><thead><tr><th class="l">Date</th>${showOfficial ? html`<th class="l">Official</th>` : ''}<th class="l">Match</th><th class="l">Role</th><th class="l">Fee</th><th>Amount</th><th class="l">Status</th></tr></thead><tbody>
    ${lines.map(l => html`<tr><td class="l" data-label="Date"><span>${fmtDate(l.kickoff)} ${fmtTime(l.kickoff)}</span></td>${showOfficial ? html`<td class="l" data-label="Official"><span>${l.official}</span></td>` : ''}
      <td class="l" data-label="Match"><span><a href="/admin/fixtures/${l.fixtureId}">${l.match}</a> <small>${l.league}</small></span></td>
      <td class="l" data-label="Role"><span>${l.role}</span></td>
      <td class="l" data-label="Fee"><span>${TYPE_LABEL[l.type]}${l.flag ? html` <small class="clashtext">(${l.flag})</small>` : ''}</span></td>
      <td data-label="Amount"><span>${aed(l.amount)}</span></td>
      <td class="l" data-label="Status"><span>${l.status === 'earned' ? html`<span class="badge done">Earned</span>` : html`<span class="badge muted">Expected</span>`}</span></td></tr>`)}
  </tbody></table>`;
}

/** One official: their fees in the period, all-time balance, payments and a form to record one. */
export function officialExpensesBody(id: number, q: any, sports: string[]): Raw | null {
  const o = one('SELECT id, name, home_emirate, home_address, phone, association_member FROM officials WHERE id = ?', id);
  if (!o) return null;
  const sport = pickSport(q, sports);
  const pr = readPeriod(q), lines = dues(pr, id, sport), bal = balance(id, sport), pays = payments(id, undefined, 'all', sport), m = bal.membership;
  const sep = m.mode === 'separate';
  const today = localDay(new Date().toISOString());
  return html`<p class="crumb"><a href="/admin/expenses?sport=${sport}">← Expenses</a></p>
    <div class="head"><h1>${o.name} <small>${sports.length > 1 ? `${sportLabel(sport)} · ` : ''}${o.home_emirate ?? 'home emirate not set'}</small></h1>${periodForm(`/admin/expenses/official/${id}`, pr, html`<input type="hidden" name="sport" value="${sport}">`)}</div>
    ${sportTabs(`/admin/expenses/official/${id}`, sports, sport)}
    <p class="note">${o.home_address ? html`Home address: ${o.home_address}` : 'Home address not filled in yet (the official adds it under My profile in the referee app).'}${o.phone ? html` · ${o.phone}` : ''}</p>
    <p class="stats"><span class="stat good"><b>${aed(bal.earned)}</b> earned (all time)</span>
      ${bal.deducted ? html`<span class="stat"><b>${aed(bal.deducted)}</b> membership deducted</span>` : ''}
      <span class="stat"><b>${aed(bal.paid)}</b> paid</span>
      <span class="stat ${bal.outstanding > 0 ? 'warn' : bal.outstanding < 0 ? 'bad' : ''}"><b>${aed(Math.abs(bal.outstanding))}</b> ${bal.outstanding < 0 ? 'owed by the official' : 'outstanding'}</span>
      ${sep && m.owed ? html`<span class="stat bad"><b>${aed(m.owed)}</b> membership owed</span>` : ''}</p>
    <p class="note">${m.fee <= 0 ? html`No association membership fee in ${sportLabel(sport).toLowerCase()}.` : o.association_member ? html`UAE Referee Association member: ${aed(m.fee)} a season (${m.seasons.join(', ')}), ${sep ? `paid separately; ${aed(m.received)} received.` : 'deducted from the fees owed.'}` : 'Not a UAE Referee Association member: no membership fee.'}
      <a href="/admin/referees/${id}">Change</a></p>
    <div class="grid2"><section><h2>Fees · ${pr.label}</h2>${lines.length ? linesTable(lines, false) : html`<p class="empty">No paid appointments in this period.</p>`}</section>
    <aside><form class="card form" method="post" action="/admin/expenses/official/${id}/pay?sport=${sport}"><h2>Record a ${sports.length > 1 ? `${sportLabel(sport).toLowerCase()} ` : ''}payment</h2>
      ${sep && o.association_member ? html`<label>What is it<select name="kind"><option value="fees">Fees paid to the official</option><option value="membership">Membership fee received from the official</option></select></label>` : ''}
      <label>Amount (AED)<input type="number" name="amount" min="0.01" step="0.01" value="${bal.outstanding > 0 ? bal.outstanding : ''}" required></label>
      <label>Date paid<input type="date" name="paid_on" value="${today}" required></label>
      <label>Reference (optional)<input name="reference" maxlength="80" placeholder="e.g. bank transfer ref"></label>
      <label>Note (optional)<input name="note" maxlength="200"></label><button>Record payment</button></form>
      <section class="card form"><h2>Payments</h2>${pays.length ? html`<ul class="plain">${pays.map(x => html`<li><b>${aed(x.amount)}</b>${x.kind === 'membership' ? html` <span class="badge muted">Membership received</span>` : ''} · ${fmtDate(`${x.paid_on}T08:00:00Z`)}${x.reference ? html` · ${x.reference}` : ''}${x.note ? html` <small>${x.note}</small>` : ''}
        <form method="post" action="/admin/expenses/payments/${x.id}/delete?official=${id}&sport=${sport}" class="inline" onsubmit="return confirm('Delete this payment?')"><button class="link">Delete</button></form></li>`)}</ul>` : html`<p class="empty">No payments recorded.</p>`}</section></aside></div>`;
}

export function settingsBody(q: any, sports: string[], officialsSql = '1=1'): Raw {
  const sport = pickSport(q, sports);
  const r = feeRules(sport), venues = venueList();
  const missing = all<{ id: number; name: string }>(`SELECT id, name FROM officials o WHERE home_emirate IS NULL AND ${officialsSql} ORDER BY name`);
  const emSel = (name: string, v: string | null) => html`<select name="${name}"><option value="">Not set</option>${EMIRATES.map(e => html`<option${raw(e === v ? ' selected' : '')}>${e}</option>`)}</select>`;
  return html`<p class="crumb"><a href="/admin/expenses?sport=${sport}">← Expenses</a></p><h1>Fees and venues</h1>
    ${sportTabs('/admin/expenses/settings', sports, sport)}
    <div class="grid2"><section><form class="card form" method="post" action="/admin/expenses/settings?sport=${sport}"><h2>${sportLabel(sport)} fees (AED)</h2>
      <div class="formgrid"><label>In-Emirate match<input type="number" name="inEmirate" min="0" step="0.01" value="${r.inEmirate}" required></label>
      <label>Out-of-Emirate match<input type="number" name="outEmirate" min="0" step="0.01" value="${r.outEmirate}" required></label>
      <label>Tournament<input type="number" name="tournament" min="0" step="0.01" value="${r.tournament}" required></label>
      <label>Tournament fee is paid<select name="tournamentBasis">${([['tournament', 'once per tournament'], ['day', 'once per tournament day'], ['match', 'for every tournament match']] as const).map(([v, l]) => html`<option value="${v}"${raw(r.tournamentBasis === v ? ' selected' : '')}>${l}</option>`)}</select></label></div>
      <div class="formgrid"><label>UAE Referee Association membership, per season<input type="number" name="membershipFee" min="0" step="0.01" value="${r.membershipFee}" required></label>
      <label>Membership is<select name="membershipMode"><option value="deduct"${raw(r.membershipMode === 'deduct' ? ' selected' : '')}>deducted from the fees owed</option><option value="separate"${raw(r.membershipMode === 'separate' ? ' selected' : '')}>paid by the official separately</option></select></label></div>
      <fieldset><legend>Paid appointments</legend>${ROLE_COLS.map(([k, , l]) => html`<label class="check"><input type="checkbox" name="role_${k}" value="1"${raw(r.roles[k] ? ' checked' : '')}> ${l}</label>`)}</fieldset>
      <p class="note">A match is in-Emirate when the venue is in the official's home emirate. Matches in a tournament (an event) earn the tournament fee instead. Changing a fee changes every total, past ones too.</p>
      <button>Save fees</button></form>
      ${missing.length ? html`<section class="card form"><h2>Home emirate not set (${missing.length})</h2><p class="note">Set it on each official (Referees → edit). Until then their matches count as in-Emirate.</p>
        <p>${missing.map((o, i) => html`${i ? ', ' : ''}<a href="/admin/referees/${o.id}">${o.name}</a>`)}</p></section>` : ''}</section>
    <aside><form class="card form" method="post" action="/admin/expenses/venues"><h2>Venues</h2><p class="note">Every venue used in fixtures. Choose the emirate it is in and add its address: officials see it with their appointments.</p>
      ${venues.length ? html`<table class="tbl stack"><tbody>${venues.map(v => html`<tr><td class="l" data-label="Venue"><span>${v.name} <small class="note">${v.n} match${v.n === 1 ? '' : 'es'}</small></span></td>
        <td class="l" data-label="Emirate"><span>${emSel(venueKey(v.name), v.emirate)}</span></td>
        <td class="l" data-label="Address"><span><input name="addr_${venueKey(v.name).slice(6)}" value="${v.address ?? ''}" placeholder="Address or map link" aria-label="Address of ${v.name}"></span></td></tr>`)}</tbody></table>
        <button>Save venues</button>` : html`<p class="empty">No venues in fixtures yet.</p>`}</form></aside></div>`;
}

export function csv(q: any, sports: string[]) {
  const pr = readPeriod(q), lines = dues(pr, undefined, pickSport(q, sports));
  const cell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return ['Date,Time,Official,Role,Match,League,Tournament,Fee,Amount (AED),Status,Note',
    ...lines.map(l => [localDay(l.kickoff), fmtTime(l.kickoff), l.official, l.role, l.match, l.league, l.tournament ?? '', TYPE_LABEL[l.type], l.amount, l.status, l.flag ?? ''].map(cell).join(','))].join('\n');
}

/** The official's balance over every sport they officiate (the referee app shows one total). */
function allBalance(officialId: number) {
  const sports = [...new Set([...all<{ sport: string }>('SELECT sport FROM official_sports WHERE official_id = ?', officialId).map(r => r.sport), 'rugby'])];
  const bs = sports.map(sp => balance(officialId, sp));
  return { membership: bs[0].membership, earned: bs.reduce((a, b) => a + b.earned, 0), paid: bs.reduce((a, b) => a + b.paid, 0), deducted: bs.reduce((a, b) => a + b.deducted, 0), outstanding: bs.reduce((a, b) => a + b.outstanding, 0) };
}
/** What the referee app shows: this season's fees, all-time balance, recent payments. */
export function myDues(officialId: number) {
  const season = readPeriod({ period: 'season' }), month = readPeriod({ period: 'month' });
  const lines = dues(season, officialId), m = dues(month, officialId);
  const tot = (ls: Line[], s: Line['status']) => ls.filter(l => l.status === s).reduce((a, l) => a + l.amount, 0);
  return { currency: 'AED', season: season.label, month: { earned: tot(m, 'earned'), expected: tot(m, 'expected') },
    seasonTotals: { earned: tot(lines, 'earned'), expected: tot(lines, 'expected') }, balance: (({ membership: _m, ...b }) => b)(allBalance(officialId)),
    membership: (m => ({ fee: m.fee, mode: m.mode, seasons: m.seasons, charged: m.charged, received: m.received, owed: m.owed }))(membership(officialId)),
    member: !!one('SELECT association_member FROM officials WHERE id = ?', officialId)?.association_member,
    lines: lines.map(l => ({ kickoff: l.kickoff, match: l.match, role: l.role, fee: TYPE_LABEL[l.type], amount: l.amount, status: l.status })).reverse(),
    payments: payments(officialId, undefined, 'all').slice(0, 20).map(x => ({ amount: x.amount, paidOn: x.paid_on, reference: x.reference, kind: x.kind })) };
}

// ---------- The official's own profile (referee app → My profile) ----------
export function profileOf(officialId: number) {
  const o = one('SELECT name, email, grade, phone, home_address, home_emirate, association_member, profile_updated_at FROM officials WHERE id = ?', officialId);
  return o && { name: o.name, email: o.email, level: o.grade, phone: o.phone ?? '', homeAddress: o.home_address ?? '', homeEmirate: o.home_emirate ?? '',
    member: !!o.association_member, updatedAt: o.profile_updated_at, emirates: EMIRATES, complete: !!(o.home_address && o.home_emirate) };
}
export function saveProfile(officialId: number, b: any) {
  const address = String(b?.homeAddress ?? '').trim().slice(0, 300), emirate = String(b?.homeEmirate ?? ''), phone = String(b?.phone ?? '').trim().slice(0, 30);
  if (!address) throw new Error('Please add your home address.');
  if (!EMIRATES.includes(emirate)) throw new Error('Please choose your home emirate.');
  if (phone && !/^[+\d][\d\s()-]{5,29}$/.test(phone)) throw new Error("That phone number doesn't look right.");
  run('UPDATE officials SET home_address = ?, home_emirate = ?, phone = ?, profile_updated_at = ? WHERE id = ?', address, emirate, phone || null, nowIso(), officialId);
  return profileOf(officialId);
}
