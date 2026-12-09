// Sport rules live in data, not code. A competition stores a ruleset; the
// server, the phone app and the watch app all read the same structure.

export type ScoreKind = 'try' | 'conversion' | 'penalty_goal' | 'drop_goal' | 'penalty_try' | 'goal' | 'super_shot' | 'two' | 'three' | 'free_throw';
// Netball sanctions use the same "card" event: warning, caution, suspension (2 minutes of playing time), ordering off.
export type CardColour = 'yellow' | 'red' | 'red20' | 'warning' | 'caution' | 'suspension' | 'ordered_off';

export type Format = '15s' | '7s' | 'netball' | 'basketball' | 'football' | 'cricket';
export type Sport = 'rugby_union' | 'netball' | 'basketball' | 'football' | 'cricket';

export interface Ruleset {
  sport: Sport;
  /** Netball: Super Shot (2 points) from the outer circle in the last superShotMinutes of each quarter, where the competition uses it. */
  superShot?: boolean; superShotMinutes?: number;
  /** Basketball (FIBA): personal fouls before a player fouls out, team fouls a quarter before free throws, timeouts. */
  foulLimit?: number; teamFoulLimit?: number; timeouts?: { firstHalf: number; secondHalf: number; overtime: number };
  /** Cricket: overs per innings and balls per over. */
  overs?: number; ballsPerOver?: number;
  format: Format;
  name: string;
  periods: number;
  periodMinutes: number;
  extraTimeMinutes: number;    // each period of extra time in a drawn knockout match (7s: 5, 15s: 10)
  conversionSeconds: number;   // time allowed for a conversion kick
  penaltyKickSeconds: number;  // time allowed for a penalty kick at goal
  hiaMinutes: number;          // HIA temporary replacement, counted in real (continuous) time
  bloodMinutes: number;        // blood replacement, counted in match time
  scoring: Partial<Record<ScoreKind, number>>;
  cards: Partial<Record<CardColour, { label: string; minutes: number | null; replaceAfter: boolean }>>;
  squad: { starters: number; bench: number };
  league: {
    win: number; draw: number; loss: number;
    tryBonusAt: number; tryBonusPoints: number;
    losingBonusWithin: number; losingBonusPoints: number;
  };
}

// World Rugby 15-a-side defaults. `red20` is the 20-minute red card used in
// some competitions; switch it off by removing it from the ruleset.
export const RUGBY_UNION_15S: Ruleset = {
  sport: 'rugby_union',
  format: '15s',
  name: 'Rugby union 15s',
  periods: 2,
  periodMinutes: 40,
  extraTimeMinutes: 10,
  conversionSeconds: 90,
  penaltyKickSeconds: 60,
  hiaMinutes: 12,
  bloodMinutes: 15,
  scoring: { try: 5, conversion: 2, penalty_goal: 3, drop_goal: 3, penalty_try: 7 },
  cards: {
    yellow: { label: 'Yellow card (sin bin)', minutes: 10, replaceAfter: false },
    red20: { label: '20-minute red card', minutes: 20, replaceAfter: true },
    red: { label: 'Red card', minutes: null, replaceAfter: false },
  },
  squad: { starters: 15, bench: 8 },
  league: {
    win: 4, draw: 2, loss: 0,
    tryBonusAt: 4, tryBonusPoints: 1,
    losingBonusWithin: 7, losingBonusPoints: 1,
  },
};

/** League points: 4 / 2 / 0 with try and losing bonus points (15s leagues). */
export const LEAGUE_POINTS: Ruleset['league'] = { win: 4, draw: 2, loss: 0, tryBonusAt: 4, tryBonusPoints: 1, losingBonusWithin: 7, losingBonusPoints: 1 };
/** Sevens tournament points: 3 / 2 / 1, no bonus points (as in World Rugby Sevens). */
export const SEVENS_TOURNAMENT_POINTS: Ruleset['league'] = { win: 3, draw: 2, loss: 1, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 };
export const POINTS_SYSTEMS = { league: LEAGUE_POINTS, sevens: SEVENS_TOURNAMENT_POINTS, netball: { win: 2, draw: 1, loss: 0, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 }, fiba: { win: 2, draw: 1, loss: 1, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 }, win3: { win: 3, draw: 1, loss: 0, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 } } as const;

// Sevens (World Rugby Law variations for Sevens). Values are a starting
// point: check them against the competition's own regulations.
export const RUGBY_SEVENS: Ruleset = {
  ...RUGBY_UNION_15S,
  format: '7s',
  name: 'Rugby sevens',
  periodMinutes: 7,
  extraTimeMinutes: 5,
  conversionSeconds: 30,
  penaltyKickSeconds: 30,
  cards: {
    yellow: { label: 'Yellow card (sin bin)', minutes: 2, replaceAfter: false },
    red: { label: 'Red card', minutes: null, replaceAfter: false },
  } as Ruleset['cards'],
  squad: { starters: 7, bench: 5 },
  league: SEVENS_TOURNAMENT_POINTS,
};

// Netball (World Netball rules): four quarters, one point a goal. The organiser sets the quarter length
// (e.g. 10 minutes for schools), the table points and whether the Super Shot applies.
export const NETBALL_POINTS: Ruleset['league'] = { win: 2, draw: 1, loss: 0, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 };
export const NETBALL: Ruleset = {
  sport: 'netball',
  format: 'netball',
  name: 'Netball',
  periods: 4,
  periodMinutes: 15,
  extraTimeMinutes: 7,          // a drawn knockout match: two halves of 7 minutes (the app offers extra time period by period)
  conversionSeconds: 0, penaltyKickSeconds: 0, hiaMinutes: 0, bloodMinutes: 0,
  superShot: false, superShotMinutes: 5,
  scoring: { goal: 1, super_shot: 2 } as Ruleset['scoring'],
  cards: {
    warning: { label: 'Warning', minutes: 0, replaceAfter: false },
    caution: { label: 'Caution', minutes: 0, replaceAfter: false },
    suspension: { label: 'Suspension (2 min)', minutes: 2, replaceAfter: false },
    ordered_off: { label: 'Ordered off', minutes: null, replaceAfter: false },
  } as Ruleset['cards'],
  squad: { starters: 7, bench: 5 },
  league: NETBALL_POINTS,
};
// Basketball (FIBA): four quarters (10 minutes; 8 for younger age groups), 5-minute overtimes until there is a winner,
// 2 and 3-point field goals and 1-point free throws. A player fouls out on the 5th foul; from a team's 5th foul in a
// quarter, fouls give free throws. Timeouts: 2 in the first half, 3 in the second, 1 in each overtime.
// FIBA table points: 2 for a win, 1 for a loss.
export const BASKETBALL: Ruleset = {
  sport: 'basketball',
  format: 'basketball',
  name: 'Basketball',
  periods: 4,
  periodMinutes: 10,
  extraTimeMinutes: 5,
  conversionSeconds: 0, penaltyKickSeconds: 0, hiaMinutes: 0, bloodMinutes: 0,
  foulLimit: 5, teamFoulLimit: 4, timeouts: { firstHalf: 2, secondHalf: 3, overtime: 1 },
  scoring: { two: 2, three: 3, free_throw: 1 } as Ruleset['scoring'],
  cards: {} as Ruleset['cards'],
  squad: { starters: 5, bench: 7 },
  league: { win: 2, draw: 1, loss: 1, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 },
};
// Football (IFAB Laws of the Game): two halves (45 minutes; shorter for schools), 1 point a goal. Yellow card = caution,
// red card = sending off (a second yellow is a red). Knockout matches level at full time: extra time (2 × 15) and/or
// kicks from the penalty mark, as the competition's rules say; the referee chooses on the app. Table: 3 / 1 / 0.
export const FOOTBALL: Ruleset = {
  sport: 'football',
  format: 'football',
  name: 'Football',
  periods: 2,
  periodMinutes: 45,
  extraTimeMinutes: 15,
  conversionSeconds: 0, penaltyKickSeconds: 0, hiaMinutes: 0, bloodMinutes: 0,
  scoring: { goal: 1 } as Ruleset['scoring'],
  cards: {
    yellow: { label: 'Yellow card (caution)', minutes: 0, replaceAfter: false },
    red: { label: 'Red card (sending off)', minutes: null, replaceAfter: false },
  } as Ruleset['cards'],
  squad: { starters: 11, bench: 7 },
  league: { win: 3, draw: 1, loss: 0, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 },
};
// Cricket (MCC Laws, limited overs): two innings (periods), one per side; the scorer records every ball. periodMinutes is
// only the time an innings takes, for the schedule (about 4 minutes an over). Table: 2 for a win, 1 for a tie or no result.
export const CRICKET: Ruleset = {
  sport: 'cricket',
  format: 'cricket',
  name: 'Cricket',
  overs: 20, ballsPerOver: 6,
  periods: 2,
  periodMinutes: 80,
  extraTimeMinutes: 0,
  conversionSeconds: 0, penaltyKickSeconds: 0, hiaMinutes: 0, bloodMinutes: 0,
  scoring: {} as Ruleset['scoring'],
  cards: {} as Ruleset['cards'],
  squad: { starters: 11, bench: 4 },
  league: { win: 2, draw: 1, loss: 0, tryBonusAt: 99, tryBonusPoints: 0, losingBonusWithin: -1, losingBonusPoints: 0 },
};
/** Football: the penalty shootout is recorded as period (periods + 3), after the two halves of extra time. */
export const shootoutPeriod = (r: { periods: number }) => r.periods + 3;
export const PRESETS: Record<Format, Ruleset> = { '15s': RUGBY_UNION_15S, '7s': RUGBY_SEVENS, netball: NETBALL, basketball: BASKETBALL, football: FOOTBALL, cricket: CRICKET };
export const isNetball = (r: { sport?: string } | null | undefined) => r?.sport === 'netball';
export const isBasketball = (r: { sport?: string } | null | undefined) => r?.sport === 'basketball';
export const isFootball = (r: { sport?: string } | null | undefined) => r?.sport === 'football';
export const isCricket = (r: { sport?: string } | null | undefined) => r?.sport === 'cricket';
/** Sport key used for the site, the dashboard and the competition list: rugby | netball | basketball | other (placings only). */
export const sportOfRules = (r: { sport?: string }) => isNetball(r) ? 'netball' : isBasketball(r) ? 'basketball' : isFootball(r) ? 'football' : isCricket(r) ? 'cricket' : 'rugby';
/** Basketball fouls (event type "foul"). Technical and unsportsmanlike fouls count towards disqualification. */
export const FOUL_KINDS = ['personal', 'technical', 'unsportsmanlike', 'disqualifying'] as const;

/** Fills in fields added after a competition was created (older stored rulesets). */
export function normaliseRules(r: Partial<Ruleset>): Ruleset {
  const base = PRESETS[(r.format as Format) ?? '15s'] ?? RUGBY_UNION_15S;
  return { ...base, ...r, format: (r.format as Format) ?? base.format, penaltyKickSeconds: r.penaltyKickSeconds ?? base.penaltyKickSeconds,
    hiaMinutes: r.hiaMinutes ?? base.hiaMinutes, bloodMinutes: r.bloodMinutes ?? base.bloodMinutes,
    extraTimeMinutes: r.extraTimeMinutes ?? base.extraTimeMinutes };
}

/** The rules the referee actually used: competition rules, changed by the referee's match setup. */
export function applySetup(rules: Ruleset, setup: { format?: unknown; periodMinutes?: unknown; yellowMinutes?: unknown; red20Minutes?: unknown; overs?: unknown } | null | undefined): Ruleset {
  if (!setup) return rules;
  const fmt = setup.format as Format;
  let r: Ruleset = fmt && PRESETS[fmt] && fmt !== rules.format && PRESETS[fmt].sport === rules.sport ? { ...PRESETS[fmt], league: rules.league } : rules;
  const ok = (v: unknown, max: number) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;
  if (ok(setup.periodMinutes, 60)) r = { ...r, periodMinutes: setup.periodMinutes as number };
  if (r.sport === 'cricket' && ok(setup.overs, 50)) r = { ...r, overs: setup.overs as number };   // overs reduced on the day (weather, light)
  // Card times the referee set for this match (e.g. shorter sin bins in youth rugby).
  const cards = { ...r.cards };
  if (ok(setup.yellowMinutes, 30) && cards.yellow) cards.yellow = { ...cards.yellow, minutes: setup.yellowMinutes as number };
  if (ok(setup.red20Minutes, 30) && cards.red20) cards.red20 = { ...cards.red20, minutes: setup.red20Minutes as number };
  return { ...r, cards };
}

export const JERSEY_COLOURS: [string, string][] = [
  ['Red', '#d32f2f'], ['Maroon', '#7b1f2b'], ['Orange', '#f57c00'], ['Gold', '#f2b705'],
  ['Yellow', '#ffe14d'], ['Green', '#2e7d32'], ['Light green', '#7cc576'], ['Sky blue', '#5aa9ff'],
  ['Blue', '#1e5bd6'], ['Navy', '#1b2a4a'], ['Purple', '#6a3fa0'], ['Pink', '#e75a9b'],
  ['Black', '#111111'], ['Grey', '#8a8f93'], ['White', '#f4f4f4'],
];

// front_row: a player nominated to leave so a front-row replacement can come on after a front-row player is carded (Law 3.19, 3.20).
export const SUB_KINDS = ['tactical', 'injury', 'hia', 'blood', 'return', 'front_row'] as const;

export const EVENT_TYPES = [
  'setup', 'period_start', 'period_end', 'clock_pause', 'clock_resume',
  'score', 'conversion_missed', 'penalty_missed', 'drop_missed', 'shot_missed', 'card', 'sub', 'note', 'void', 'match_end',
  'retime',            // the recorder moves an earlier event to another match time (data.target, data.clockMs), before submitting
  'foul', 'timeout',   // basketball
  'shootout',          // football: one kick from the penalty mark (data.scored)
  'ball',              // cricket: one delivery (see cricket.ts)
] as const;
export type EventType = typeof EVENT_TYPES[number];

export interface MatchEvent {
  id: string;            // client-generated UUID: makes uploads idempotent
  fixtureId: number;
  seq: number;           // order on the recording device
  type: EventType;
  team?: 'home' | 'away' | null;
  player?: number | null; // shirt number
  data: Record<string, unknown>;
  period: number;
  clockMs: number;       // match time within the period, in ms
  at: string;            // device wall-clock time, ISO 8601
  deviceId: string;
  receivedAt?: string;
}

export function validateEvent(e: MatchEvent, rules: Ruleset): string | null {
  if (!e || typeof e.id !== 'string' || e.id.length < 8 || e.id.length > 64) return 'id';
  if (!EVENT_TYPES.includes(e.type)) return 'type';
  if (!Number.isInteger(e.seq) || e.seq < 0) return 'seq';
  if (!Number.isInteger(e.period) || e.period < 0 || e.period > rules.periods + (rules.sport === 'basketball' ? 8 : rules.sport === 'football' ? 3 : 2)) return 'period';
  if (typeof e.clockMs !== 'number' || e.clockMs < 0 || e.clockMs > 4 * 3600_000) return 'clockMs';
  if (typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at))) return 'at';
  const d = e.data ?? {};
  const needsTeam = ['score', 'conversion_missed', 'penalty_missed', 'drop_missed', 'shot_missed', 'card', 'sub', 'foul', 'timeout', 'shootout', 'ball'].includes(e.type);
  if (e.type === 'shootout' && typeof d.scored !== 'boolean') return 'data.scored';
  if (e.type === 'ball') {
    const small = (v: unknown, max = 7) => v == null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max);
    if (!small(d.runs) || d.runs == null) return 'data.runs';
    if (d.extra != null && !['wd', 'nb', 'b', 'lb'].includes(String(d.extra))) return 'data.extra';
    if (!small(d.extraRuns, 8)) return 'data.extraRuns';
    for (const k of ['striker', 'nonStriker', 'bowler'] as const) if (!small(d[k], 99)) return `data.${k}`;
    const w = d.wicket as any;
    if (w != null && (typeof w !== 'object' || !['bowled', 'caught', 'lbw', 'run_out', 'stumped', 'hit_wicket', 'retired', 'obstructing', 'timed_out'].includes(String(w.kind)))) return 'data.wicket';
  }
  if (e.type === 'foul' && !(FOUL_KINDS as readonly string[]).includes(String(d.kind))) return 'data.kind';
  if (needsTeam && e.team !== 'home' && e.team !== 'away') return 'team';
  if (e.player != null && (!Number.isInteger(e.player) || e.player < 0 || e.player > 99)) return 'player';
  if (e.type === 'score' && !(String(d.kind) in rules.scoring)) return 'data.kind';
  const cardTypes = new Set([...Object.keys(rules.cards), ...Object.values(PRESETS).flatMap(p => Object.keys(p.cards))]);
  if (e.type === 'card' && !cardTypes.has(String(d.colour))) return 'data.colour';
  if (e.type === 'setup' && d.format != null && !(String(d.format) in PRESETS)) return 'data.format';
  if (e.type === 'setup' && d.periodMinutes != null && !(Number.isInteger(d.periodMinutes) && (d.periodMinutes as number) >= 1 && (d.periodMinutes as number) <= 60)) return 'data.periodMinutes';
  for (const k of ['yellowMinutes', 'red20Minutes'] as const)
    if (e.type === 'setup' && d[k] != null && !(Number.isInteger(d[k]) && (d[k] as number) >= 1 && (d[k] as number) <= 30)) return `data.${k}`;
  if ((e.type === 'void' || e.type === 'retime') && typeof d.target !== 'string') return 'data.target';
  if (e.type === 'retime' && !(typeof d.clockMs === 'number' && d.clockMs >= 0 && d.clockMs <= 4 * 3600_000)) return 'data.clockMs';
  if (e.type === 'sub' && d.kind != null && !(SUB_KINDS as readonly string[]).includes(String(d.kind))) return 'data.kind';
  return null;
}
