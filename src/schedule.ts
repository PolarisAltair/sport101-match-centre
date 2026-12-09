// Event schedule: lays out every match of an event's competitions (pool matches and knockout plans)
// across shared pitches, within each day's playing hours and breaks, with a minimum rest per team.
// Knockout matches wait for their pool stage and for the matches they depend on. Preview first, then apply.
import { all, one, run, tx, nowIso } from './db.ts';
import { html, fmtTime, fmtDate, type Raw } from './html.ts';
import { normaliseRules } from './ruleset.ts';
import { koMatches, bracketView } from './knockout.ts';

const OFFSET_MS = 4 * 3600_000;   // Asia/Dubai, no daylight saving
const local = (date: string, time: string) => { const d = Date.parse(`${date}T${time}:00+04:00`); if (Number.isNaN(d)) throw new Error(`Check the date and times (${date} ${time}).`); return d; };

export interface DaySpec { date: string; start: string; end: string; breakFrom?: string; breakTo?: string }
export interface CompSpec { id: number; slot: number; pitches: string[] }
export interface Settings { pitches: string[]; days: DaySpec[]; rest: number; comps: CompSpec[] }

// ---------- The pure scheduler ----------

export interface Item {
  key: string; comp: number; len: number;          // minutes the match occupies its pitch
  teams: number[];                                 // known teams (rest between their matches)
  deps: string[];                                  // matches that must finish first (knockout sources)
  afterPools: boolean;                             // knockout: waits for the competition's pool stage
  pitches: string[];                               // allowed pitches (empty = any)
}
export interface Fixed { pitch: string | null; start: number; end: number; teams: number[]; comp: number; pool: boolean }
export interface Placed { key: string; pitch: string; start: number; end: number }

export function windowsOf(days: DaySpec[]): [number, number][] {
  const out: [number, number][] = [];
  for (const d of days) {
    const s = local(d.date, d.start), e = local(d.date, d.end);
    if (e <= s) throw new Error(`On ${d.date} the end time must be after the start time.`);
    if (d.breakFrom && d.breakTo) {
      const bf = local(d.date, d.breakFrom), bt = local(d.date, d.breakTo);
      if (bt <= bf || bf < s || bt > e) throw new Error(`On ${d.date} the break must be inside the playing hours.`);
      out.push([s, bf], [bt, e]);
    } else out.push([s, e]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Earliest start on each match, in the given order. Matches that don't fit are returned as unplaced. */
export function scheduleItems(items: Item[], fixed: Fixed[], s: { pitches: string[]; windows: [number, number][]; rest: number }) {
  const restMs = s.rest * 60_000;
  const busy = new Map<string, [number, number][]>(s.pitches.map(p => [p, []]));
  const teamFree = new Map<number, number>();
  const end = new Map<string, number>();
  const poolEnd = new Map<number, number>();
  for (const f of fixed) {
    if (f.pitch && busy.has(f.pitch)) busy.get(f.pitch)!.push([f.start, f.end]);
    for (const t of f.teams) teamFree.set(t, Math.max(teamFree.get(t) ?? 0, f.end + restMs));
    if (f.pool) poolEnd.set(f.comp, Math.max(poolEnd.get(f.comp) ?? 0, f.end));
  }
  const placed: Placed[] = [], unplaced: string[] = [];
  for (const it of items) {
    let ready = Math.max(0, ...it.teams.map(t => teamFree.get(t) ?? 0));
    for (const d of it.deps) { const e = end.get(d); if (e == null) { ready = Infinity; break; } ready = Math.max(ready, e + restMs); }
    if (it.afterPools) ready = Math.max(ready, (poolEnd.get(it.comp) ?? 0) + restMs);
    const lenMs = it.len * 60_000;
    let best: Placed | null = null;
    for (const p of it.pitches.length ? it.pitches.filter(x => busy.has(x)) : s.pitches) {
      const booked = busy.get(p)!;
      for (const [ws, we] of s.windows) {
        if (we < ready || (best && ws >= best.start)) continue;
        // Candidates: the window start (or ready time), and the end of every booking on this pitch.
        const cands = [Math.max(ws, ready), ...booked.map(b => b[1]).filter(t => t >= Math.max(ws, ready))].sort((a, b) => a - b);
        const t = cands.find(c => c + lenMs <= we && !booked.some(([bs, be]) => c < be && bs < c + lenMs));
        if (t != null) { if (!best || t < best.start) best = { key: it.key, pitch: p, start: t, end: t + lenMs }; break; }
      }
    }
    if (!best) { unplaced.push(it.key); continue; }
    placed.push(best); busy.get(best.pitch)!.push([best.start, best.end]); end.set(it.key, best.end);
    for (const t of it.teams) teamFree.set(t, best.end + restMs);
    if (!it.afterPools && !it.key.startsWith('k:')) poolEnd.set(it.comp, Math.max(poolEnd.get(it.comp) ?? 0, best.end));
  }
  return { placed, unplaced };
}

// ---------- From the database ----------

export const events = () => all<{ event: string; n: number }>(`SELECT event, COUNT(*) AS n FROM competitions WHERE event IS NOT NULL GROUP BY event ORDER BY event`);
export const eventComps = (event: string) => all(`SELECT * FROM competitions WHERE event = ? ORDER BY age_group, division, name`, event);

export function defaultSettings(event: string): Settings {
  const saved = one('SELECT settings FROM event_schedules WHERE event = ?', event);
  const comps = eventComps(event);
  const slotOf = (c: any) => { const r = normaliseRules(JSON.parse(c.ruleset)); return r.periods * r.periodMinutes + (r.format === '7s' ? 8 : 25); };
  const first = one(`SELECT MIN(kickoff) AS k FROM fixtures WHERE competition_id IN (SELECT id FROM competitions WHERE event = ?)`, event)?.k;
  const day = first ? new Date(Date.parse(first) + OFFSET_MS).toISOString().slice(0, 10) : new Date(Date.now() + OFFSET_MS).toISOString().slice(0, 10);
  const base: Settings = { pitches: ['Pitch 1', 'Pitch 2'], days: [{ date: day, start: '08:00', end: '18:00' }], rest: 22,
    comps: comps.map(c => ({ id: c.id, slot: slotOf(c), pitches: [] })) };
  if (!saved) return base;
  const s = JSON.parse(saved.settings) as Settings;
  // Competitions added to the event since: give them the standard slot.
  return { ...s, comps: comps.map(c => s.comps.find(x => x.id === c.id) ?? { id: c.id, slot: slotOf(c), pitches: [] }) };
}

/** Read the settings form: pitches, day rows, rest, and per-competition slot and pitches. */
export function settingsFromForm(event: string, b: Record<string, string>): Settings {
  const list = (v: unknown) => String(v ?? '').split(',').map(x => x.trim().slice(0, 40)).filter(Boolean);
  const pitches = list(b.pitches);
  if (!pitches.length) throw new Error('Name at least one pitch.');
  const days: DaySpec[] = [];
  for (let i = 0; i < 4; i++) if (b[`day${i}`]) days.push({ date: b[`day${i}`], start: b[`start${i}`] || '08:00', end: b[`end${i}`] || '18:00',
    breakFrom: b[`bf${i}`] || undefined, breakTo: b[`bt${i}`] || undefined });
  if (!days.length) throw new Error('Add at least one day.');
  const rest = Number(b.rest);
  if (!Number.isInteger(rest) || rest < 0 || rest > 240) throw new Error('Rest between matches must be 0 to 240 minutes.');
  const comps = eventComps(event).map(c => {
    const slot = Number(b[`slot_${c.id}`]);
    if (!Number.isInteger(slot) || slot < 5 || slot > 240) throw new Error(`Minutes per match for ${c.name} must be 5 to 240.`);
    const allowed = list(b[`pitches_${c.id}`]);
    const bad = allowed.find(p => !pitches.includes(p));
    if (bad) throw new Error(`${c.name}: "${bad}" is not one of the event's pitches.`);
    return { id: c.id, slot, pitches: allowed };
  });
  return { pitches, days, rest, comps };
}

const started = (fixtureId: number | null) => !!fixtureId && !!one(`SELECT 1 AS k FROM fixtures f WHERE f.id = ? AND (f.status != 'scheduled' OR EXISTS (SELECT 1 FROM match_events e WHERE e.fixture_id = f.id))`, fixtureId);

/** Work out the whole schedule without saving anything. */
export function buildSchedule(event: string, s: Settings) {
  const comps = eventComps(event);
  const spec = new Map(s.comps.map(c => [c.id, c]));
  const fixed: Fixed[] = [];
  const pools: Item[][] = [];
  const kos: Item[] = [];
  const lenOf = (compId: number, ruleset: string, override: number | null) => {
    const r = normaliseRules(JSON.parse(ruleset)), slot = spec.get(compId)?.slot ?? 22;
    return override ? slot + r.periods * (override - r.periodMinutes) : slot;   // longer finals take longer
  };
  for (const c of comps) {
    const sp = spec.get(c.id);
    const list: Item[] = [];
    for (const f of all(`SELECT * FROM fixtures WHERE competition_id = ? AND COALESCE(stage, 'pool') = 'pool' ORDER BY kickoff, id`, c.id)) {
      const len = lenOf(c.id, c.ruleset, f.period_minutes);
      if (started(f.id)) fixed.push({ pitch: f.venue, start: Date.parse(f.kickoff), end: Date.parse(f.kickoff) + len * 60_000, teams: [f.home_team_id, f.away_team_id], comp: c.id, pool: true });
      else list.push({ key: `f:${f.id}`, comp: c.id, len, teams: [f.home_team_id, f.away_team_id], deps: [], afterPools: false, pitches: sp?.pitches ?? [] });
    }
    pools.push(list);
    const ko = koMatches(c.id);
    const byLabel = new Map(ko.map(m => [m.label, m]));
    for (const m of ko) {
      const len = lenOf(c.id, c.ruleset, m.period_minutes);
      const f = m.fixture_id ? one('SELECT * FROM fixtures WHERE id = ?', m.fixture_id) : null;
      if (f && started(f.id)) { fixed.push({ pitch: f.venue, start: Date.parse(f.kickoff), end: Date.parse(f.kickoff) + len * 60_000, teams: [f.home_team_id, f.away_team_id], comp: c.id, pool: false }); continue; }
      const deps = [m.home_src, m.away_src].filter(x => /^[WL]:/.test(x)).map(x => byLabel.get(x.slice(2))).filter(Boolean).map(d => `k:${d!.id}`);
      kos.push({ key: `k:${m.id}`, comp: c.id, len, teams: f ? [f.home_team_id, f.away_team_id] : [], deps, afterPools: true, pitches: sp?.pitches ?? [] });
    }
  }
  // Fixed matches whose dependency we need: a played knockout match counts as finished at its end time.
  const keyEnds = new Map<string, number>();
  for (const c of comps) for (const m of koMatches(c.id)) if (m.fixture_id && started(m.fixture_id)) {
    const f = one('SELECT kickoff, period_minutes FROM fixtures WHERE id = ?', m.fixture_id);
    keyEnds.set(`k:${m.id}`, Date.parse(f.kickoff) + lenOf(c.id, c.ruleset, f.period_minutes) * 60_000);
  }
  // Pool matches: competitions take turns, so every age group progresses together.
  const order: Item[] = [];
  for (let i = 0; pools.some(p => i < p.length); i++) for (const p of pools) if (p[i]) order.push(p[i]);
  // Knockouts: round by round across competitions (sort follows round, main final last).
  const koOrder = [...kos].sort((a, b) => {
    const ma = one('SELECT round, sort FROM ko_matches WHERE id = ?', Number(a.key.slice(2))), mb = one('SELECT round, sort FROM ko_matches WHERE id = ?', Number(b.key.slice(2)));
    return ma.round - mb.round || ma.sort - mb.sort;
  });
  const windows = windowsOf(s.days);
  // Played knockout matches as fixed "dependencies": add zero-length markers via deps already known.
  const items = [...order, ...koOrder].map(it => ({ ...it, deps: it.deps.filter(d => !keyEnds.has(d)) }));
  const result = scheduleItems(items, fixed, { pitches: s.pitches, windows, rest: s.rest });
  return { ...result, fixed, items };
}

/** Save the schedule: every unplayed pool match, knockout plan entry and knockout fixture gets its time and pitch. */
export function applySchedule(event: string, s: Settings) {
  const { placed, unplaced } = buildSchedule(event, s);
  tx(() => {
    for (const p of placed) {
      const iso = new Date(p.start).toISOString();
      const [kind, id] = [p.key[0], Number(p.key.slice(2))];
      if (kind === 'f') run(`UPDATE fixtures SET kickoff = ?, venue = ? WHERE id = ? AND status = 'scheduled'`, iso, p.pitch, id);
      else {
        run('UPDATE ko_matches SET kickoff = ?, venue = ? WHERE id = ?', iso, p.pitch, id);
        run(`UPDATE fixtures SET kickoff = ?, venue = ? WHERE id = (SELECT fixture_id FROM ko_matches WHERE id = ?) AND status = 'scheduled'`, iso, p.pitch, id);
      }
    }
    run(`INSERT INTO event_schedules (event, settings, updated_at) VALUES (?,?,?) ON CONFLICT(event) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
      event, JSON.stringify(s), nowIso());
  });
  return { placed: placed.length, unplaced: unplaced.length };
}

// ---------- The page ----------

/** Names for each scheduled match: competition, teams or placeholders. */
function describeItems(event: string) {
  const out = new Map<string, { comp: string; label: string; home: string; away: string }>();
  for (const c of eventComps(event)) {
    const short = c.age_group || c.division ? [c.age_group, c.division].filter(Boolean).join(' ') : c.name;
    for (const f of all(`SELECT f.id, h.name AS home, a.name AS away, p.name AS pool FROM fixtures f JOIN teams h ON h.id = f.home_team_id JOIN teams a ON a.id = f.away_team_id
      LEFT JOIN pools p ON p.id = h.pool_id AND h.pool_id = a.pool_id WHERE f.competition_id = ? AND COALESCE(f.stage, 'pool') = 'pool'`, c.id))
      out.set(`f:${f.id}`, { comp: short, label: f.pool ?? 'Pool', home: f.home, away: f.away });
    for (const m of bracketView(c.id)) out.set(`k:${m.id}`, { comp: short, label: m.label, home: m.home, away: m.away });
  }
  return out;
}

const timeInput = (name: string, v?: string) => html`<input type="time" name="${name}" value="${v ?? ''}">`;

export function schedulePage(event: string, s: Settings, preview: boolean, editable: boolean): Raw {
  const comps = eventComps(event);
  let built: ReturnType<typeof buildSchedule> | null = null, error = '';
  if (preview) { try { built = buildSchedule(event, s); } catch (e: any) { error = e.message; } }
  const names = describeItems(event);
  const days = [...s.days, ...Array(Math.max(0, 4 - s.days.length)).fill(null)].slice(0, 4);
  const form = html`<form class="card form" method="post" action="/admin/schedule?event=${encodeURIComponent(event)}">
    <h2>Settings</h2>
    <div class="formgrid">
      <label class="wide2">Pitches, comma separated<input name="pitches" required value="${s.pitches.join(', ')}"></label>
      <label>Minimum rest between a team's matches (minutes)<input type="number" name="rest" min="0" max="240" value="${s.rest}"></label>
    </div>
    <h3>Days</h3>
    <table class="tbl days"><thead><tr><th class="l">Date</th><th class="l">First kick-off</th><th class="l">Last match ends</th><th class="l">Break from</th><th class="l">Break to</th></tr></thead><tbody>
      ${days.map((d, i) => html`<tr><td class="l"><input type="date" name="day${i}" value="${d?.date ?? ''}"></td><td class="l">${timeInput(`start${i}`, d?.start)}</td>
        <td class="l">${timeInput(`end${i}`, d?.end)}</td><td class="l">${timeInput(`bf${i}`, d?.breakFrom)}</td><td class="l">${timeInput(`bt${i}`, d?.breakTo)}</td></tr>`)}
    </tbody></table>
    <h3>Competitions</h3>
    <table class="tbl"><thead><tr><th class="l">Competition</th><th>Pool matches</th><th>Knockout matches</th><th>Minutes per match</th><th class="l">Only these pitches (optional)</th></tr></thead><tbody>
      ${comps.map(c => { const sp = s.comps.find(x => x.id === c.id);
        const poolN = one(`SELECT COUNT(*) AS n FROM fixtures WHERE competition_id = ? AND COALESCE(stage, 'pool') = 'pool'`, c.id).n;
        return html`<tr><td class="l"><a href="/admin/competitions/${c.id}">${c.name}</a></td><td>${poolN}</td><td>${koMatches(c.id).length}</td>
          <td><input class="num" type="number" name="slot_${c.id}" min="5" max="240" value="${sp?.slot ?? 22}"></td>
          <td class="l"><input name="pitches_${c.id}" value="${sp?.pitches.join(', ') ?? ''}" placeholder="All pitches"></td></tr>`; })}
    </tbody></table>
    <p class="note">Minutes per match is the time a match holds its pitch: both halves, half time and changeover (e.g. 7 + 1 + 7 + 7 = 22). Finals with longer halves get the extra time automatically.
      Played and live matches keep their times. Knockout matches start after their pool stage and the matches they depend on, plus the rest time.</p>
    <div class="actions"><button name="do" value="preview" class="secondary">Preview</button>${editable ? html`<button name="do" value="apply" onclick="return confirm('Give every unplayed match its new time and pitch?')">Apply schedule</button>` : ''}</div>
  </form>`;
  if (!built) return html`${error ? html`<p class="msg bad">${error}</p>` : ''}${form}`;
  // Grid: one column per pitch, one row per start time, grouped by day.
  const rows = new Map<number, Map<string, string>>();
  for (const p of built.placed) { if (!rows.has(p.start)) rows.set(p.start, new Map()); rows.get(p.start)!.set(p.pitch, p.key); }
  for (const f of built.fixed) if (f.pitch) { if (!rows.has(f.start)) rows.set(f.start, new Map()); if (!rows.get(f.start)!.has(f.pitch)) rows.get(f.start)!.set(f.pitch, 'played'); }
  const times = [...rows.keys()].sort((a, b) => a - b);
  const byDay = new Map<string, number[]>();
  for (const t of times) { const d = fmtDate(new Date(t).toISOString()); byDay.set(d, [...(byDay.get(d) ?? []), t]); }
  const last = built.placed.reduce((m, p) => Math.max(m, p.end), 0);
  const cell = (key?: string) => {
    if (!key) return html`<td></td>`;
    if (key === 'played') return html`<td class="played">Played</td>`;
    const n = names.get(key);
    return html`<td class="${key[0] === 'k' ? 'kom' : ''}"><b>${n?.comp ?? ''}</b> · ${n?.label ?? ''}<br>${n?.home ?? '?'} <i>v</i> ${n?.away ?? '?'}</td>`;
  };
  return html`${form}
    <section class="card"><h2>Preview</h2>
      <p>${built.placed.length} matches placed${last ? html`, the last one ending ${fmtTime(new Date(last).toISOString())} on ${fmtDate(new Date(last).toISOString())}` : ''}.
        ${built.unplaced.length ? html`<b class="bad">${built.unplaced.length} don't fit</b> in the days and hours given: add time, a pitch or a day, or shorten the rest.` : 'Everything fits.'}
        Nothing is saved until you press Apply schedule.</p>
      ${[...byDay].map(([day, ts]) => html`<h3>${day}</h3><div class="gridwrap"><table class="tbl schedgrid"><thead><tr><th>Time</th>${s.pitches.map(p => html`<th>${p}</th>`)}</tr></thead><tbody>
        ${ts.map(t => html`<tr><td class="slot">${fmtTime(new Date(t).toISOString())}</td>${s.pitches.map(p => cell(rows.get(t)!.get(p)))}</tr>`)}
      </tbody></table></div>`)}
      ${built.unplaced.length ? html`<h3>Not placed</h3><ul>${built.unplaced.map(k => { const n = names.get(k); return html`<li>${n?.comp} · ${n?.label}: ${n?.home} v ${n?.away}</li>`; })}</ul>` : ''}
    </section>`;
}
