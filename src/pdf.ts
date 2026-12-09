import { words } from './sport.ts';
import PDFDocument from 'pdfkit';
import { playedExtraTime, shooting, getFixture, timeline, summary, sheet, fmtClock, eventMinute, matchRules, shownName, recorderRole, RECORDER_NAMES } from './derive.ts';
import { fmtDateTime, SITE } from './html.ts';
import { innings, cricketResult, oversText, describeOut } from './cricket.ts';
import type { Ruleset } from './ruleset.ts';
type Fx = NonNullable<ReturnType<typeof getFixture>>;

/** Cricket: the scorecard (batting, bowling, extras, fall of wickets) for each innings. */
function cricketPdf(f: Fx, rules: Ruleset, tl: ReturnType<typeof timeline>, mode: string | null): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Scorecard ${f.home} v ${f.away}`, Author: SITE } });
  const chunks: Buffer[] = []; doc.on('data', c => chunks.push(c));
  const done = new Promise<Buffer>(r => doc.on('end', () => r(Buffer.concat(chunks))));
  const W = doc.page.width - 96, X = 48, ink = '#1b1f1d', quiet = '#5f6b66', accent = '#9f1239', per = rules.ballsPerOver ?? 6;
  const inn = innings(tl, rules), res = cricketResult(inn, { home: f.home, away: f.away }, rules, f.status === 'submitted');
  const sheets = { home: sheet(f.id, f.home_team_id), away: sheet(f.id, f.away_team_id) };
  const nm = (t: 'home' | 'away', n: number | null) => { if (n == null) return '?'; const p = sheets[t].find(x => x.shirt === n); return (p && shownName(p.player_name, mode)) || `#${n}`; };
  doc.fillColor(accent).fontSize(9).font('Helvetica-Bold').text((process.env.CRICKET_SITE_NAME ?? 'UAE Cricket Match Centre').toUpperCase(), X, 48, { characterSpacing: 1 });
  doc.fillColor(ink).fontSize(20).text('Official scorecard');
  doc.fillColor(quiet).font('Helvetica').fontSize(10).text(`${f.competition} ${f.season}${f.ko ? `  ·  ${f.ko}` : ''}  ·  ${fmtDateTime(f.kickoff)}${f.venue ? `  ·  ${f.venue}` : ''}  ·  ${rules.overs} overs a side`)
    .text(`Umpire: ${f.referee ?? 'not assigned'}${f.ar1 ? `  ·  Umpire: ${f.ar1}` : ''}  ·  ${f.submitted_at ? `Submitted ${fmtDateTime(f.submitted_at)}` : 'Not yet submitted (provisional)'}`);
  doc.moveDown(0.6).fillColor(ink).font('Helvetica-Bold').fontSize(14).text(res.text || `${f.home} v ${f.away}`, X);
  const row = (cols: [string, number, ('left' | 'right')?][], bold = false) => {
    if (doc.y > doc.page.height - 70) doc.addPage();
    const y = doc.y; let x = X, h = 0;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(bold ? quiet : ink);
    for (const [t, w, a] of cols) { doc.text(t, x, y, { width: w - 6, align: a ?? 'left' }); h = Math.max(h, doc.y - y); x += w; }
    doc.y = y + h + 3;
  };
  inn.forEach((i, k) => {
    const bat = i.team, bowl = bat === 'home' ? 'away' : 'home';
    doc.moveDown(0.8); doc.x = X;
    doc.fillColor(accent).font('Helvetica-Bold').fontSize(11).text(`${k ? '2nd' : '1st'} innings: ${bat === 'home' ? f.home : f.away}  ${i.runs}/${i.wickets} (${oversText(i.balls, per)} overs)`, X);
    doc.moveDown(0.3);
    row([['Batter', 120], ['', 190], ['R', 40, 'right'], ['B', 40, 'right'], ['4s', 35, 'right'], ['6s', 35, 'right'], ['SR', 50, 'right']], true);
    for (const b of i.batting) row([[nm(bat, b.n), 120], [describeOut(b.out, n => nm(bowl, n)), 190], [String(b.runs), 40, 'right'], [String(b.balls), 40, 'right'], [String(b.fours), 35, 'right'], [String(b.sixes), 35, 'right'], [b.balls ? (100 * b.runs / b.balls).toFixed(1) : '–', 50, 'right']]);
    row([['Extras', 120], [(['wd', 'nb', 'b', 'lb'] as const).filter(x => i.extras[x]).map(x => `${i.extras[x]} ${x}`).join(', ') || '–', 190], [String(i.extras.total), 40, 'right']]);
    row([['Total', 120], [`${i.wickets} wickets${i.allOut ? ' (all out)' : ''}, ${oversText(i.balls, per)} overs`, 190], [String(i.runs), 40, 'right']], true);
    if (i.fow.length) doc.font('Helvetica').fontSize(9).fillColor(quiet).text(`Fall of wickets: ${i.fow.map(w => `${w.runs}-${w.wicket} (${nm(bat, w.out)}, ${oversText(w.balls, per)} ov)`).join(', ')}`, X, doc.y, { width: W });
    doc.moveDown(0.4);
    row([['Bowler', 160], ['O', 45, 'right'], ['M', 35, 'right'], ['R', 45, 'right'], ['W', 35, 'right'], ['Econ', 50, 'right'], ['Wd', 35, 'right'], ['Nb', 35, 'right']], true);
    for (const w of i.bowling) row([[nm(bowl, w.n), 160], [oversText(w.balls, per), 45, 'right'], [String(w.maidens), 35, 'right'], [String(w.runs), 45, 'right'], [String(w.wickets), 35, 'right'], [w.balls ? (w.runs / (w.balls / per)).toFixed(2) : '–', 50, 'right'], [String(w.wd), 35, 'right'], [String(w.nb), 35, 'right']]);
  });
  if (f.referee_notes) { doc.moveDown(0.8).fillColor(accent).font('Helvetica-Bold').fontSize(11).text('Notes', X); doc.font('Helvetica').fontSize(9.5).fillColor(ink).text(f.referee_notes, X, doc.y, { width: W }); }
  doc.moveDown(1).font('Helvetica').fontSize(8).fillColor(quiet).text(`Generated ${fmtDateTime(new Date().toISOString())} from ${tl.filter(e => e.type === 'ball').length} balls recorded by the scorer.`, X, doc.y, { width: W });
  doc.end();
  return done;
}

const SCORE: Record<string, string> = { try: 'Try', conversion: 'Conversion', penalty_goal: 'Penalty goal', drop_goal: 'Drop goal', penalty_try: 'Penalty try', goal: 'Goal', super_shot: 'Super Shot' };
const CARD: Record<string, string> = { yellow: 'Yellow card', red20: '20-minute red card', red: 'Red card', warning: 'Warning', caution: 'Caution', suspension: 'Suspension (2 min)', ordered_off: 'Ordered off' };

/** The match report. `fullNames` is for the league admin; the public copy follows the competition's name setting. */
export function matchReportPdf(id: number, opts: { fullNames?: boolean } = {}): Promise<Buffer> | null {
  const f = getFixture(id);
  if (!f) return null;
  const mode = opts.fullNames ? 'full' : f.public_names;
  const rules = matchRules(f);
  const tl = timeline(f);
  if (rules.sport === 'cricket') return cricketPdf(f, rules, tl, mode);
  const s = summary(f, tl);
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Match report ${f.home} v ${f.away}`, Author: SITE } });
  const chunks: Buffer[] = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise<Buffer>(r => doc.on('end', () => r(Buffer.concat(chunks))));
  const W = doc.page.width - 96, X = 48;
  const nb = rules.sport === 'netball', bb = rules.sport === 'basketball', fb = rules.sport === 'football';
  const sportName = words(rules).sport ?? rules.format;
  const siteTitle = nb ? (process.env.NETBALL_SITE_NAME ?? 'UAE Netball Match Centre') : bb ? (process.env.BASKETBALL_SITE_NAME ?? 'UAE Basketball Match Centre')
    : fb ? (process.env.FOOTBALL_SITE_NAME ?? 'UAE Football Match Centre') : SITE;
  const goals = (t: 'home' | 'away') => `${s[t]} ${s[t] === 1 ? 'goal' : 'goals'}${s.pens ? `  ·  ${s.pens[t]} on penalties` : ''}`;
  const frac = ([m, a]: number[]) => `${m}/${a}`;
  const bbLine = (t: 'home' | 'away') => { const x = shooting(tl, t); return `FG ${frac(x.fg)}  ·  3P ${frac(x.three)}  ·  FT ${frac(x.ft)}`; };
  const tries = (n: number) => `${n} ${n === 1 ? 'try' : 'tries'}`;
  const shots = (made: number, all: number) => all ? `${made}/${all} shots (${Math.round(100 * made / all)}%)` : '';
  const ink = '#1b1f1d', quiet = '#5f6b66', accent = '#0f6b45';

  doc.fillColor(accent).fontSize(9).font('Helvetica-Bold').text(siteTitle.toUpperCase(), X, 48, { characterSpacing: 1 });
  doc.fillColor(ink).fontSize(20).text('Official match report');
  doc.fillColor(quiet).font('Helvetica').fontSize(10)
    .text(`${f.competition} ${f.season}${f.ko ? `  ·  ${f.ko}` : ''}  ·  ${fmtDateTime(f.kickoff)}${f.venue ? `  ·  ${f.venue}` : ''}  ·  ${sportName}, ${rules.periodMinutes}-min ${nb || bb ? 'quarters' : 'halves'}${playedExtraTime(tl, rules) ? bb ? '  ·  after overtime' : `  ·  after extra time (${rules.extraTimeMinutes} min each way)` : ''}${s.pens ? `  ·  penalties ${s.pens.home}–${s.pens.away}` : ''}`)
    .text(`${nb ? 'Umpire' : 'Referee'}: ${f.referee ?? 'not assigned'}${f.ar1 || f.ar2 ? nb ? `  ·  Umpire: ${[f.ar1, f.ar2].filter(Boolean).join(', ')}` : `  ·  AR1: ${f.ar1 ?? '—'}, AR2: ${f.ar2 ?? '—'}` : ''}${f.fourth_official ? `  ·  4th official: ${f.fourth_official}` : ''}${f.fifth_official ? `  ·  5th official: ${f.fifth_official}` : ''}${recorderRole(f) !== 'referee' ? `  ·  Recorded by the ${RECORDER_NAMES[recorderRole(f)]}` : ''}  ·  Report ${f.submitted_at ? `submitted ${fmtDateTime(f.submitted_at)}` : 'not yet submitted (provisional)'}${f.manual_entry ? '  ·  Result entered after the match (no live timeline)' : ''}`);

  // Scoreboard
  const y0 = doc.y + 14;
  doc.roundedRect(X, y0, W, 70, 6).lineWidth(1).strokeColor('#c9d3ce').stroke();
  doc.fillColor(ink).font('Helvetica-Bold').fontSize(13)
    .text(f.home, X + 16, y0 + 18, { width: W / 2 - 70 })
    .text(f.away, X + W / 2 + 54, y0 + 18, { width: W / 2 - 70, align: 'right' });
  doc.fontSize(28).text(`${s.home} – ${s.away}`, X + W / 2 - 60, y0 + 16, { width: 120, align: 'center' });
  doc.font('Helvetica').fontSize(9).fillColor(quiet)
    .text(fb ? goals('home') : bb ? bbLine('home') : nb ? shots(s.homeMade, s.homeShots) : tries(s.homeTries), X + 16, y0 + 52).text(fb ? goals('away') : bb ? bbLine('away') : nb ? shots(s.awayMade, s.awayShots) : tries(s.awayTries), X + W / 2 + 54, y0 + 52, { width: W / 2 - 70, align: 'right' });
  doc.y = y0 + 90;

  const section = (t: string) => { doc.moveDown(0.6).x = X; doc.fillColor(accent).font('Helvetica-Bold').fontSize(11).text(t, X); doc.moveDown(0.3); };
  const row = (cols: [string, number, ('left' | 'right')?][], bold = false) => {
    if (doc.y > doc.page.height - 80) doc.addPage();
    const y = doc.y; let x = X;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(bold ? quiet : ink);
    let h = 0;
    for (const [t, w, a] of cols) { doc.text(t, x, y, { width: w - 6, align: a ?? 'left' }); h = Math.max(h, doc.y - y); x += w; }
    doc.y = y + h + 3;
  };
  const who = (e: (typeof tl)[number]) => { const n = shownName(e.playerName, mode); return n ? `${n} (#${e.player})` : e.player != null ? `#${e.player}` : '–'; };
  const teamOf = (t: string | null) => t === 'home' ? f.home : t === 'away' ? f.away : '';

  // Basketball: a box score per team (points, shooting, fouls by player) instead of every basket.
  if (bb) for (const [t, teamId, name] of [['home', f.home_team_id, f.home], ['away', f.away_team_id, f.away]] as const) {
    section(`Box score: ${name}`);
    row([['#', 30], ['Player', 170], ['PTS', 45, 'right'], ['FG', 55, 'right'], ['3P', 55, 'right'], ['FT', 55, 'right'], ['PF', 40, 'right']], true);
    const players = new Map<number, { pts: number; fg: number[]; three: number[]; ft: number[]; pf: number }>();
    const of = (n: number) => players.get(n) ?? (players.set(n, { pts: 0, fg: [0, 0], three: [0, 0], ft: [0, 0], pf: 0 }), players.get(n)!);
    for (const p of sheet(f.id, teamId)) of(p.shirt);
    for (const e of tl) {
      if (e.team !== t || e.player == null) continue;
      const k = e.type === 'score' ? e.data.kind : e.type === 'shot_missed' ? e.data.shot : null, x = of(e.player), made = e.type === 'score' ? 1 : 0;
      if (e.type === 'score') x.pts += e.points;
      if (k === 'two' || k === 'three') { x.fg[0] += made; x.fg[1]++; }
      if (k === 'three') { x.three[0] += made; x.three[1]++; }
      if (k === 'free_throw' || k === 'ft') { x.ft[0] += made; x.ft[1]++; }
      if (e.type === 'foul') x.pf++;
    }
    const names = new Map(sheet(f.id, teamId).map(p => [p.shirt, shownName(p.player_name, mode) ?? '']));
    for (const [n, x] of [...players].sort((a, b) => a[0] - b[0])) row([[String(n), 30], [names.get(n) ?? '', 170], [String(x.pts), 45, 'right'], [frac(x.fg), 55, 'right'], [frac(x.three), 55, 'right'], [frac(x.ft), 55, 'right'], [String(x.pf), 40, 'right']]);
    const teamFouls = Array.from({ length: Math.max(4, ...tl.map(e => e.period)) }, (_, i) => tl.filter(e => e.type === 'foul' && e.team === t && e.period === i + 1 && e.player != null).length);
    doc.font('Helvetica').fontSize(9).fillColor(quiet).text(`Team fouls by quarter: ${teamFouls.slice(0, 4).join(', ')}${teamFouls.length > 4 ? `; overtime ${teamFouls.slice(4).join(', ')}` : ''}  ·  Timeouts: ${tl.filter(e => e.type === 'timeout' && e.team === t).length}  ·  Points by quarter: ${Array.from({ length: Math.max(4, ...tl.map(e => e.period)) }, (_, i) => tl.filter(e => e.type === 'score' && e.team === t && e.period === i + 1).reduce((a, e) => a + e.points, 0)).join(', ')}`, X, doc.y, { width: W });
  }
  if (!bb) section(nb ? 'Goals and shots' : fb ? 'Goals' : 'Scoring and kicks at goal');
  const MISSED: Record<string, string> = { conversion_missed: 'Conversion missed', penalty_missed: 'Penalty kick missed', drop_missed: 'Drop goal missed', shot_missed: 'Shot missed' };
  const scores = bb ? [] : tl.filter(e => e.type === 'score' || e.type in MISSED);
  if (bb) { /* box scores above */ } else if (!scores.length) doc.font('Helvetica').fontSize(9.5).fillColor(quiet).text('No points scored.');
  else {
    row([['Min', 50], ['Team', 140], ['Score', 110], ['Player', 160], ['Pts', 40, 'right']], true);
    let h = 0, a = 0;
    for (const e of scores) {
      if (e.type === 'score') e.team === 'home' ? (h += e.points) : (a += e.points);
      row([[eventMinute(e, rules), 50], [teamOf(e.team), 140], [e.type === 'score' ? (e.data.og ? 'Own goal' : `${SCORE[e.data.kind]}${e.data.pen ? ' (penalty)' : ''}`) : MISSED[e.type], 110], [who(e), 160], [e.type === 'score' ? `${h}–${a}` : '', 40, 'right']]);
    }
  }
  // Football: the penalty shootout, kick by kick.
  const kicks = tl.filter(e => e.type === 'shootout');
  if (kicks.length) {
    section(`Penalty shootout: ${s.pens!.home}–${s.pens!.away}`);
    row([['Kick', 50], ['Team', 140], ['Result', 110], ['Player', 160]], true);
    kicks.forEach((e, i) => row([[String(i + 1), 50], [teamOf(e.team), 140], [e.data.scored ? 'Scored' : 'Missed', 110], [who(e), 160]]));
  }

  section(nb ? 'Sanctions' : bb ? 'Technical, unsportsmanlike and disqualifying fouls' : 'Cards');
  const FOUL: Record<string, string> = { technical: 'Technical', unsportsmanlike: 'Unsportsmanlike', disqualifying: 'Disqualifying' };
  const cards = bb ? tl.filter(e => e.type === 'foul' && e.data.kind in FOUL).map(e => ({ ...e, data: { ...e.data, colour: e.data.kind } })) : tl.filter(e => e.type === 'card');
  if (bb) for (const k of Object.keys(FOUL)) CARD[k] ??= FOUL[k];
  if (!cards.length) doc.font('Helvetica').fontSize(9.5).fillColor(quiet).text(nb ? 'No sanctions.' : bb ? 'None.' : 'No cards issued.');
  else {
    row([['Min', 44], ['Team', 126], [nb ? 'Sanction' : bb ? 'Foul' : 'Card', 96], ['Player', 120], ['Reason', W - 386]], true);
    for (const e of cards) row([[eventMinute(e, rules), 44], [teamOf(e.team), 126], [CARD[e.data.colour] ?? e.data.colour, 96], [who(e), 120], [String(e.data.reason ?? ''), W - 386]]);
  }

  if (!bb) section(fb ? 'Substitutions' : 'Replacements');
  const subs = bb ? [] : tl.filter(e => e.type === 'sub');
  if (bb) { /* basketball substitutions are free: not listed */ } else if (!subs.length) doc.font('Helvetica').fontSize(9.5).fillColor(quiet).text('No replacements recorded.');
  else {
    row([['Min', 50], ['Team', 140], ['Type', 110], ['On / off', 200]], true);
    for (const e of subs) row([[eventMinute(e, rules), 50], [teamOf(e.team), 140], [fb && e.data.kind === 'tactical' ? 'Substitution' : ({ tactical: 'Tactical', injury: 'Injury', hia: 'HIA', blood: 'Blood', return: 'Return', front_row: 'Front row' } as Record<string, string>)[e.data.kind] ?? 'Tactical', 110], [e.data.notReplaced ? `#${e.data.off ?? '?'} off, not replaced` : `#${e.data.on ?? '?'} on, #${e.data.off ?? '?'} off${e.data.pos ? ` (${e.data.pos})` : ''}`, 200]]);
  }

  section(recorderRole(f) !== 'referee' ? 'Match notes' : nb ? "Umpire's notes" : "Referee's notes");
  doc.font('Helvetica').fontSize(9.5).fillColor(f.referee_notes ? ink : quiet).text(f.referee_notes || 'None.', X, doc.y, { width: W });

  // The two team sheets sit side by side, so they must start on the same page.
  // If both won't fit below the notes, start them together on a new page.
  const rows = Math.max(sheet(f.id, f.home_team_id).length, sheet(f.id, f.away_team_id).length, 1);
  doc.font('Helvetica').fontSize(9);
  const needed = 40 + (rows + 1) * doc.currentLineHeight(true);
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom) { doc.addPage(); doc.y = doc.page.margins.top; }
  section('Team sheets');
  const colY = doc.y;
  const list = (teamId: number, name: string, x: number) => {
    doc.y = colY; doc.font('Helvetica-Bold').fontSize(9.5).fillColor(ink).text(name, x, doc.y, { width: W / 2 - 12 });
    const ps = sheet(f.id, teamId);
    doc.font('Helvetica').fontSize(9).fillColor(ps.length ? ink : quiet);
    if (!ps.length) doc.text('No team sheet submitted.', x);
    for (const p of ps) doc.text(`${String(p.shirt).padStart(2, ' ')}  ${shownName(p.player_name, mode) ?? ''}${p.starter ? '' : '  (bench)'}`, x, doc.y, { width: W / 2 - 12 });
    return doc.y;
  };
  const end = Math.max(list(f.home_team_id, f.home, X), list(f.away_team_id, f.away, X + W / 2 + 12));
  doc.y = end + 16;

  if (doc.y > doc.page.height - 90) doc.addPage();
  doc.font('Helvetica').fontSize(8).fillColor(quiet).text(
    `Generated ${fmtDateTime(new Date().toISOString())} from ${tl.length} recorded match events. Match times are cumulative minutes; "40+2" is the 2nd minute of added time.`,
    X, doc.y, { width: W });
  doc.end();
  return done;
}
