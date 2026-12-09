// Unscheduled ("quick") matches: a referee starts a match on the watch with no fixture,
// e.g. a friendly or training game. Only shirt numbers and jersey colours are known.
// They never touch fixtures, tables or the discipline log, and are visible only to the
// referee (phone app) and referee managers (admin).
import { all, one, run, nowIso } from './db.ts';
import { html, fmtDateTime, type Raw } from './html.ts';
import { PRESETS, applySetup, validateEvent, type Format, type MatchEvent, type Ruleset } from './ruleset.ts';
import { fmtClock, periodText } from './derive.ts';
import { SCORE_LABEL, SUB_LABEL, CARD_LABEL } from './pages.ts';

export interface QuickBody {
  clientId?: string; startedAt?: string; notes?: string; deviceId?: string;
  home?: { name?: string; colour?: string }; away?: { name?: string; colour?: string };
  events?: MatchEvent[];
}

const hex = (v: unknown) => /^#[0-9a-fA-F]{6}$/.test(String(v ?? '')) ? String(v) : null;
const label = (v: unknown, fallback: string) => String(v ?? '').trim().slice(0, 40) || fallback;

/** The rules the referee chose on the watch (7s/15s, half length, card times), from the setup event. */
function rulesFrom(events: MatchEvent[]): Ruleset {
  const setup = events.find(e => e?.type === 'setup')?.data ?? {};
  const fmt = (String(setup.format ?? '15s') in PRESETS ? setup.format : '15s') as Format;
  return applySetup(PRESETS[fmt], setup as any);
}

/** Live (not undone) events in match order, with points. */
function liveEvents(events: MatchEvent[], rules: Ruleset) {
  const voided = new Set(events.filter(e => e.type === 'void').map(e => String(e.data?.target)));
  return events.filter(e => e.type !== 'void' && !voided.has(e.id))
    .sort((a, b) => a.period - b.period || a.clockMs - b.clockMs || a.at.localeCompare(b.at) || a.seq - b.seq)
    .map(e => ({ ...e, points: e.type === 'score' ? rules.scoring[e.data.kind as keyof Ruleset['scoring']] ?? 0 : 0 }));
}

/** Store (or replace) an unscheduled match. Safe to repeat: the watch resends until it hears back. */
export function saveQuickMatch(officialId: number, b: QuickBody): { id: number } | { error: string } {
  const clientId = String(b?.clientId ?? '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) return { error: 'invalid_clientId' };
  const events = Array.isArray(b.events) ? b.events.slice(0, 2000) : [];
  if (!events.length) return { error: 'no_events' };
  const rules = rulesFrom(events);
  for (const e of events) {
    const bad = validateEvent({ ...e, data: e?.data ?? {} }, rules);
    if (bad) return { error: `invalid_${bad}` };
  }
  const live = liveEvents(events, rules);
  const s = { home: 0, away: 0, homeTries: 0, awayTries: 0, cards: 0 };
  for (const e of live) {
    if (e.type === 'card') s.cards++;
    if (e.type !== 'score' || !e.team) continue;
    s[e.team] += e.points;
    if (e.data.kind === 'try' || e.data.kind === 'penalty_try') e.team === 'home' ? s.homeTries++ : s.awayTries++;
  }
  const setup = events.find(e => e.type === 'setup')?.data ?? {};
  const started = !Number.isNaN(Date.parse(String(b.startedAt))) ? new Date(String(b.startedAt)).toISOString()
    : events.map(e => e.at).sort()[0];
  const row = [String(b.deviceId ?? events[0].deviceId ?? '').slice(0, 64),
    label(b.home?.name, 'Home'), label(b.away?.name, 'Away'),
    hex(b.home?.colour) ?? hex(setup.homeColour), hex(b.away?.colour) ?? hex(setup.awayColour),
    rules.format, rules.periodMinutes, started, s.home, s.away, s.homeTries, s.awayTries, s.cards,
    String(b.notes ?? '').slice(0, 4000) || null, JSON.stringify(events), nowIso()];
  const existing = one<{ id: number }>('SELECT id FROM quick_matches WHERE official_id = ? AND client_id = ?', officialId, clientId);
  if (existing) {
    run(`UPDATE quick_matches SET device_id=?, home=?, away=?, home_colour=?, away_colour=?, format=?, period_minutes=?, started_at=?,
      home_score=?, away_score=?, home_tries=?, away_tries=?, cards=?, notes=?, events=?, received_at=? WHERE id = ?`, ...row, existing.id);
    return { id: existing.id };
  }
  const r = run(`INSERT INTO quick_matches (official_id, client_id, device_id, home, away, home_colour, away_colour, format, period_minutes,
    started_at, home_score, away_score, home_tries, away_tries, cards, notes, events, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    officialId, clientId, ...row);
  return { id: Number(r.lastInsertRowid) };
}

const LIST_SQL = `SELECT q.id, q.official_id, o.name AS referee, q.home, q.away, q.home_colour, q.away_colour, q.format, q.period_minutes,
  q.started_at, q.home_score, q.away_score, q.home_tries, q.away_tries, q.cards, q.notes FROM quick_matches q JOIN officials o ON o.id = q.official_id`;
export const listQuick = (officialId?: number) => officialId
  ? all(`${LIST_SQL} WHERE q.official_id = ? ORDER BY q.started_at DESC`, officialId)
  : all(`${LIST_SQL} ORDER BY q.started_at DESC LIMIT 300`);
export const quickRow = (id: number) => one(`${LIST_SQL} WHERE q.id = ?`, id);

/** The match record as lines of text, for the phone app and the admin page. */
export function quickTimeline(id: number) {
  const q = one('SELECT events, home, away FROM quick_matches WHERE id = ?', id);
  if (!q) return [];
  const events: MatchEvent[] = JSON.parse(q.events);
  const rules = rulesFrom(events);
  const running = { home: 0, away: 0 };
  return liveEvents(events, rules).filter(e => !['clock_pause', 'clock_resume', 'setup'].includes(e.type)).map(e => {
    const d = e.data as any;
    const who = e.player != null ? ` – #${e.player}` : '';
    let text: string;
    switch (e.type) {
      case 'score': text = `${SCORE_LABEL[d.kind] ?? d.kind}${who}`; break;
      case 'conversion_missed': text = `Conversion missed${who}`; break;
      case 'penalty_missed': text = `Penalty kick missed${who}`; break;
      case 'drop_missed': text = `Drop goal missed${who}`; break;
      case 'card': text = `${CARD_LABEL[d.colour] ?? 'Card'}${who}`; break;
      case 'sub': text = d.kind === 'return' ? `#${d.on ?? '?'} returns, #${d.off ?? '?'} off`
        : `${SUB_LABEL[d.kind] ?? 'Replacement'}: #${d.on ?? '?'} on, #${d.off ?? '?'} off`; break;
      case 'period_start': case 'period_end': text = periodText(e.type, e.period, rules); break;
      case 'match_end': text = 'Full time'; break;
      default: text = e.type.replace('_', ' ');
    }
    if (e.type === 'score' && e.team) running[e.team] += e.points;
    return { minute: fmtClock(e.period, e.clockMs, rules), team: e.team ?? null, teamName: e.team ? q[e.team] : null, type: e.type,
      colour: d.colour ?? null, text, score: e.type === 'score' ? `${running.home}–${running.away}` : null };
  });
}

// ---------- Admin (referee managers) ----------

const dot = (c: string | null) => c ? html`<span class="dot" style="background:${c}"></span>` : '';

export function quickTable(list: any[], showReferee: boolean): Raw {
  if (!list.length) return html`<p class="empty">None yet.</p>`;
  return html`<table class="tbl stack"><thead><tr><th class="l">Date</th>${showReferee ? html`<th class="l">Referee</th>` : ''}<th class="l">Match</th><th>Score</th><th>Cards</th><th class="l">Laws</th></tr></thead><tbody>
    ${list.map(q => html`<tr><td class="l" data-l="Date"><a href="/admin/unscheduled/${q.id}">${fmtDateTime(q.started_at)}</a></td>
      ${showReferee ? html`<td class="l" data-l="Referee">${q.referee}</td>` : ''}
      <td class="l" data-l="Match">${dot(q.home_colour)}${q.home} v ${dot(q.away_colour)}${q.away}</td>
      <td data-l="Score"><b>${q.home_score}–${q.away_score}</b></td><td data-l="Cards">${q.cards || ''}</td>
      <td class="l" data-l="Laws">${q.format}, ${q.period_minutes} min</td></tr>`)}
  </tbody></table>`;
}

export function quickPageBody(id: number): Raw | null {
  const q = quickRow(id);
  if (!q) return null;
  const rows = quickTimeline(id);
  return html`<p class="crumb"><a href="/admin/unscheduled">← Unscheduled matches</a></p>
    <h1>${dot(q.home_colour)}${q.home} ${q.home_score}–${q.away_score} ${dot(q.away_colour)}${q.away}</h1>
    <p class="meta">${fmtDateTime(q.started_at)} · ${q.format}, ${q.period_minutes}-min halves · Referee <a href="/admin/referees/${q.official_id}">${q.referee}</a> · Unscheduled match (not public)</p>
    <div class="grid2"><section><h2>Match record</h2>
      ${rows.length ? html`<ul class="timeline">${rows.map(r => html`<li class="ev ${r.team ?? 'mid'} t-${r.type} c-${r.colour ?? ''}"><span class="min">${r.minute}</span>
        <span class="what">${r.teamName ? html`<span class="tm ${r.team}">${r.teamName}</span> ` : ''}${r.text}</span>${r.score ? html`<span class="run">${r.score}</span>` : ''}</li>`)}</ul>` : html`<p class="empty">Nothing recorded.</p>`}
    </section><aside>${q.notes ? html`<h2>Referee's notes</h2><p class="notes">${q.notes}</p>` : ''}
      <p class="note">Recorded on the watch without a scheduled fixture. Players are known by shirt number only. Not shown on the public site, in tables or in the discipline log.</p></aside></div>`;
}
