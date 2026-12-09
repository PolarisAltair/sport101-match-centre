import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const file = process.env.DB_FILE ?? 'data/match-centre.db';
if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });

export const db = new DatabaseSync(file);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS competitions (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, season TEXT NOT NULL, ruleset TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clubs (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, short TEXT NOT NULL, city TEXT
);
CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY, club_id INTEGER NOT NULL REFERENCES clubs(id),
  competition_id INTEGER NOT NULL REFERENCES competitions(id), name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS officials (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL, grade TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, official_id INTEGER REFERENCES officials(id),
  is_admin INTEGER NOT NULL DEFAULT 0, label TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pair_codes (
  code TEXT PRIMARY KEY, official_id INTEGER NOT NULL REFERENCES officials(id), expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fixtures (
  id INTEGER PRIMARY KEY, competition_id INTEGER NOT NULL REFERENCES competitions(id),
  home_team_id INTEGER NOT NULL REFERENCES teams(id), away_team_id INTEGER NOT NULL REFERENCES teams(id),
  kickoff TEXT NOT NULL, venue TEXT, referee_id INTEGER REFERENCES officials(id),
  status TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | live | submitted
  referee_notes TEXT, submitted_at TEXT
);
CREATE TABLE IF NOT EXISTS team_sheets (
  fixture_id INTEGER NOT NULL REFERENCES fixtures(id), team_id INTEGER NOT NULL REFERENCES teams(id),
  shirt INTEGER NOT NULL, player_name TEXT NOT NULL, starter INTEGER NOT NULL,
  PRIMARY KEY (fixture_id, team_id, shirt)
);
-- Append-only. Every score, card and sub on every device lands here once.
CREATE TABLE IF NOT EXISTS match_events (
  id TEXT PRIMARY KEY, fixture_id INTEGER NOT NULL REFERENCES fixtures(id),
  seq INTEGER NOT NULL, type TEXT NOT NULL, team TEXT, player INTEGER,
  data TEXT NOT NULL, period INTEGER NOT NULL, clock_ms INTEGER NOT NULL,
  at TEXT NOT NULL, device_id TEXT NOT NULL, official_id INTEGER, received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_fixture ON match_events(fixture_id, period, clock_ms);
-- People who view the Match Centre (email sign-in), their sign-in links and sessions.
CREATE TABLE IF NOT EXISTS viewers (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, role TEXT, marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  terms_version TEXT NOT NULL, terms_accepted_at TEXT NOT NULL, created_at TEXT NOT NULL,
  last_seen_at TEXT, visits INTEGER NOT NULL DEFAULT 0, signins INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS login_links (
  token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, role TEXT, marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  terms_version TEXT NOT NULL, next TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
);
CREATE TABLE IF NOT EXISTS viewer_sessions (
  token_hash TEXT PRIMARY KEY, viewer_id INTEGER NOT NULL REFERENCES viewers(id), created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
-- Enquiries from the marketing site.
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY, name TEXT, email TEXT NOT NULL, organisation TEXT, role TEXT, country TEXT, message TEXT,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0, source TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Governing and organising bodies: the authority (UAERF) and the league bodies under it (RCM, DASSA).
CREATE TABLE IF NOT EXISTS organisations (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, short TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'league', created_at TEXT NOT NULL
);
-- A club or school's own structure: age groups (U14 Boys) and teams (U14 Boys A), and its players.
CREATE TABLE IF NOT EXISTS age_groups (
  id INTEGER PRIMARY KEY, club_id INTEGER NOT NULL REFERENCES clubs(id), name TEXT NOT NULL, UNIQUE (club_id, name)
);
CREATE TABLE IF NOT EXISTS club_teams (
  id INTEGER PRIMARY KEY, club_id INTEGER NOT NULL REFERENCES clubs(id), age_group_id INTEGER REFERENCES age_groups(id),
  name TEXT NOT NULL, UNIQUE (club_id, name)
);
CREATE TABLE IF NOT EXISTS players (
  id INTEGER PRIMARY KEY, club_id INTEGER NOT NULL REFERENCES clubs(id), age_group_id INTEGER REFERENCES age_groups(id),
  first_name TEXT NOT NULL, last_name TEXT NOT NULL, date_of_birth TEXT, address TEXT,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
-- Staff accounts (email + password) and what each person may manage.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS user_roles (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,          -- authority | league_admin | referee_manager | club_admin | team_manager
  scope_id INTEGER,            -- organisation (league_admin), club (club_admin), club team or age group (team_manager)
  scope_kind TEXT,             -- org | club | team | group
  created_at TEXT NOT NULL, created_by TEXT
);
CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS password_tokens (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), purpose TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
);
-- Pools (groups) inside a competition: each plays a round-robin with its own table.
CREATE TABLE IF NOT EXISTS pools (
  id INTEGER PRIMARY KEY, competition_id INTEGER NOT NULL REFERENCES competitions(id), name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE (competition_id, name)
);
-- Knockout plan: each match names where its teams come from ("pos:<pool>:1", "best:2:1", "table:1",
-- "W:<label>", "L:<label>"). The real fixture is created once both teams are known.
CREATE TABLE IF NOT EXISTS ko_matches (
  id INTEGER PRIMARY KEY, competition_id INTEGER NOT NULL REFERENCES competitions(id),
  label TEXT NOT NULL, cup TEXT NOT NULL, round INTEGER NOT NULL, place INTEGER, sort INTEGER NOT NULL,
  home_src TEXT NOT NULL, away_src TEXT NOT NULL, home_override INTEGER, away_override INTEGER, winner_override INTEGER,
  kickoff TEXT, venue TEXT, referee_id INTEGER REFERENCES officials(id), period_minutes INTEGER,
  fixture_id INTEGER REFERENCES fixtures(id), UNIQUE (competition_id, label)
);
-- Settings of the last schedule built for an event (pitches, days, rest…), so it can be rebuilt.
CREATE TABLE IF NOT EXISTS event_schedules (event TEXT PRIMARY KEY, settings TEXT NOT NULL, updated_at TEXT NOT NULL);
-- Matches a referee started on the watch without a scheduled fixture (training, friendlies).
-- Private: only the referee and referee managers see them. Uploaded whole, once, at full time.
CREATE TABLE IF NOT EXISTS quick_matches (
  id INTEGER PRIMARY KEY, official_id INTEGER NOT NULL REFERENCES officials(id), client_id TEXT NOT NULL,
  device_id TEXT, home TEXT NOT NULL, away TEXT NOT NULL, home_colour TEXT, away_colour TEXT,
  format TEXT NOT NULL, period_minutes INTEGER NOT NULL, started_at TEXT NOT NULL,
  home_score INTEGER NOT NULL, away_score INTEGER NOT NULL, home_tries INTEGER NOT NULL, away_tries INTEGER NOT NULL,
  cards INTEGER NOT NULL DEFAULT 0, notes TEXT, events TEXT NOT NULL, received_at TEXT NOT NULL,
  UNIQUE (official_id, client_id)
);
-- The referee's written report on each card (World Rugby Regulation 17: every card is reported).
CREATE TABLE IF NOT EXISTS discipline_reports (
  event_id TEXT PRIMARY KEY REFERENCES match_events(id), fixture_id INTEGER NOT NULL REFERENCES fixtures(id),
  official_id INTEGER REFERENCES officials(id), data TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | submitted | returned
  return_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, submitted_at TEXT
);
`);

// Streaming providers' API keys, one or more per event (only the hash is kept).
db.exec(`CREATE TABLE IF NOT EXISTS stream_keys (
  id INTEGER PRIMARY KEY, event TEXT NOT NULL, label TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_hint TEXT NOT NULL,
  created_at TEXT NOT NULL, last_used TEXT, revoked_at TEXT
)`);

// Team stats charted by a coach or analyst on a tablet: one row per tap (line-out, scrum, ruck, tackle).
db.exec(`CREATE TABLE IF NOT EXISTS match_stats (
  id TEXT PRIMARY KEY, fixture_id INTEGER NOT NULL REFERENCES fixtures(id), team TEXT NOT NULL, kind TEXT NOT NULL, outcome TEXT NOT NULL,
  period INTEGER NOT NULL DEFAULT 1, player INTEGER, at TEXT NOT NULL, user_id INTEGER, by_name TEXT, device TEXT,
  deleted_at TEXT, received_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS match_stats_fixture ON match_stats(fixture_id)');

// Voice comms: recordings (open mic pieces and push-to-talk turns) of matches with voice switched on.
db.exec(`CREATE TABLE IF NOT EXISTS voice_clips (
  id INTEGER PRIMARY KEY, fixture_id INTEGER NOT NULL REFERENCES fixtures(id), kind TEXT NOT NULL, speaker TEXT NOT NULL, role TEXT NOT NULL,
  file TEXT NOT NULL, type TEXT NOT NULL, bytes INTEGER NOT NULL, started_at TEXT NOT NULL, ms INTEGER, created_at TEXT NOT NULL
)`);

// Sponsors of an event (tournament): logo shown on the tournament page, the big screen and the stream overlay.
db.exec(`CREATE TABLE IF NOT EXISTS sponsors (
  id INTEGER PRIMARY KEY, event TEXT NOT NULL, name TEXT NOT NULL, url TEXT, tier TEXT NOT NULL DEFAULT 'partner',   -- headline | partner
  logo BLOB NOT NULL, logo_type TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
)`);

// Broadcast: per match, the overlay link's key (read-only live score graphics, so kept as it is: the stream kit
// shows it again) and the video link shown on the public match page.
db.exec(`CREATE TABLE IF NOT EXISTS broadcasts (
  fixture_id INTEGER PRIMARY KEY REFERENCES fixtures(id), overlay_key TEXT UNIQUE, video_url TEXT,
  updated_at TEXT NOT NULL, updated_by TEXT
)`);

// Community cameras: parents and supporters who stream a match from their phone (on their own YouTube, Facebook…)
// and add the link; up to 4 screens a match (with the official stream). owner_hash identifies the browser that
// added it (so they can change or stop it); a camera removed by the organisers stays, so the same browser can't re-add.
db.exec(`CREATE TABLE IF NOT EXISTS match_cameras (
  id INTEGER PRIMARY KEY, fixture_id INTEGER NOT NULL REFERENCES fixtures(id), name TEXT NOT NULL, url TEXT NOT NULL, platform TEXT NOT NULL,
  owner_hash TEXT NOT NULL, ip_hash TEXT, created_at TEXT NOT NULL, stopped_at TEXT, removed_at TEXT, removed_by TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS match_cameras_fixture ON match_cameras(fixture_id)');

// Disciplinary hearings for red cards: when and where, who attends, and the outcome.
db.exec(`CREATE TABLE IF NOT EXISTS hearings (
  id INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE REFERENCES match_events(id), fixture_id INTEGER NOT NULL REFERENCES fixtures(id),
  starts_at TEXT NOT NULL, place TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled',   -- scheduled | held | cancelled
  finding TEXT, sanction TEXT, weeks INTEGER, notes TEXT,
  created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, notified_at TEXT
)`);
db.exec(`CREATE TABLE IF NOT EXISTS hearing_people (
  id INTEGER PRIMARY KEY, hearing_id INTEGER NOT NULL REFERENCES hearings(id), role TEXT NOT NULL, name TEXT NOT NULL, email TEXT
)`);

// Expenses: which emirate each venue is in (fixtures keep the venue as text), and payments made to officials.
db.exec(`CREATE TABLE IF NOT EXISTS venues (name TEXT PRIMARY KEY COLLATE NOCASE, emirate TEXT NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS expense_payments (
  id INTEGER PRIMARY KEY, official_id INTEGER NOT NULL REFERENCES officials(id), amount REAL NOT NULL, paid_on TEXT NOT NULL,
  reference TEXT, note TEXT, created_by TEXT, created_at TEXT NOT NULL
)`);

// Days a referee can't be appointed (they are available every other day).
db.exec(`CREATE TABLE IF NOT EXISTS referee_unavailable (
  official_id INTEGER NOT NULL REFERENCES officials(id), day TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (official_id, day)
)`);
// When an official marks time that clashes with their appointments, they are taken off those matches; this records it
// so the referee managers can see which places need a new appointment.
db.exec(`CREATE TABLE IF NOT EXISTS referee_withdrawals (
  id INTEGER PRIMARY KEY, official_id INTEGER NOT NULL REFERENCES officials(id), fixture_id INTEGER REFERENCES fixtures(id), ko_id INTEGER REFERENCES ko_matches(id),
  role_column TEXT NOT NULL, role TEXT NOT NULL, kickoff TEXT NOT NULL, label TEXT NOT NULL, note TEXT, by_whom TEXT NOT NULL, created_at TEXT NOT NULL
)`);

// Columns added after the first release. ALTER fails harmlessly if they already exist.
for (const sql of [
  'ALTER TABLE fixtures ADD COLUMN home_colour TEXT',
  'ALTER TABLE fixtures ADD COLUMN stats_user_id INTEGER REFERENCES users(id)',   // the match stats official (possession, territory)
  "ALTER TABLE match_cameras ADD COLUMN kind TEXT NOT NULL DEFAULT 'link'",  // link (their own Facebook…) | live (this page, our media server)
  'ALTER TABLE match_cameras ADD COLUMN last_seen TEXT',                   // live cameras: last heartbeat from the phone
  'ALTER TABLE fixtures ADD COLUMN away_colour TEXT',
  'ALTER TABLE fixtures ADD COLUMN recorder_device TEXT',  // the one device allowed to record this match
  'ALTER TABLE competitions ADD COLUMN public_names TEXT', // full | initials | numbers: how players appear on the public site
  'ALTER TABLE competitions ADD COLUMN organisation_id INTEGER REFERENCES organisations(id)', // the league body that runs it
  "ALTER TABLE clubs ADD COLUMN status TEXT NOT NULL DEFAULT 'approved'",  // approved | pending (awaiting the authority)
  'ALTER TABLE teams ADD COLUMN club_team_id INTEGER REFERENCES club_teams(id)', // which club team this competition entry is
  'ALTER TABLE team_sheets ADD COLUMN player_id INTEGER REFERENCES players(id)', // picked from the club's player list
  'ALTER TABLE competitions ADD COLUMN event TEXT',      // tournament or season it belongs to, e.g. "Dubai 7s Youth 2027"
  'ALTER TABLE competitions ADD COLUMN age_group TEXT',  // e.g. U16, U19, Men
  'ALTER TABLE competitions ADD COLUMN division TEXT',   // e.g. A, B: several competitions per age group
  'ALTER TABLE teams ADD COLUMN pool_id INTEGER REFERENCES pools(id)',
  'ALTER TABLE teams ADD COLUMN seed INTEGER',           // 1 = strongest; spreads teams across pools
  "ALTER TABLE fixtures ADD COLUMN stage TEXT",          // null/'pool' = pool or league match; 'knockout' later
  'ALTER TABLE fixtures ADD COLUMN period_minutes INTEGER', // this match's half length, e.g. longer finals (null = competition's)
  'ALTER TABLE fixtures ADD COLUMN fourth_official_id INTEGER REFERENCES officials(id)', // when set, the 4th official records the match
  'ALTER TABLE ko_matches ADD COLUMN fourth_official_id INTEGER REFERENCES officials(id)',
  'ALTER TABLE fixtures ADD COLUMN fifth_official_id INTEGER REFERENCES officials(id)',
  'ALTER TABLE ko_matches ADD COLUMN fifth_official_id INTEGER REFERENCES officials(id)',
  'ALTER TABLE fixtures ADD COLUMN recorded_by TEXT',
  'ALTER TABLE fixtures ADD COLUMN manual_entry INTEGER NOT NULL DEFAULT 0',   // result entered after the match, without a live timeline   // 'referee' | 'fourth' | 'fifth'; null = older rows: the 4th official if one is set, else the referee
  'ALTER TABLE ko_matches ADD COLUMN recorded_by TEXT',
  'ALTER TABLE fixtures ADD COLUMN ar1_id INTEGER REFERENCES officials(id)',   // assistant referee 1
  'ALTER TABLE fixtures ADD COLUMN ar2_id INTEGER REFERENCES officials(id)',   // assistant referee 2
  'ALTER TABLE ko_matches ADD COLUMN ar1_id INTEGER REFERENCES officials(id)',
  'ALTER TABLE ko_matches ADD COLUMN ar2_id INTEGER REFERENCES officials(id)',
  'ALTER TABLE referee_unavailable ADD COLUMN from_min INTEGER',   // unavailable only from..to (minutes after midnight); null = all day
  'ALTER TABLE referee_unavailable ADD COLUMN to_min INTEGER',
  'ALTER TABLE officials ADD COLUMN home_emirate TEXT',   // for expenses: in- or out-of-Emirate
  'ALTER TABLE fixtures ADD COLUMN voice_on INTEGER NOT NULL DEFAULT 0',   // voice comms for this match (major games)
  'ALTER TABLE fixtures ADD COLUMN voice_hub_key TEXT',                    // hash of the pitch hub link's secret
  'ALTER TABLE officials ADD COLUMN home_address TEXT',   // filled in by the official in the referee app (My profile)
  'ALTER TABLE officials ADD COLUMN phone TEXT',
  'ALTER TABLE officials ADD COLUMN association_member INTEGER NOT NULL DEFAULT 1',   // UAE Referee Association: pays the season membership
  'ALTER TABLE officials ADD COLUMN profile_updated_at TEXT',
  "ALTER TABLE expense_payments ADD COLUMN kind TEXT NOT NULL DEFAULT 'fees'",   // 'fees' paid to the official | 'membership' received from them
  'ALTER TABLE venues ADD COLUMN address TEXT',
  'ALTER TABLE sponsors ADD COLUMN share REAL',   // % of the overlay sponsor air time, when shares are set by hand
  'ALTER TABLE officials ADD COLUMN is_coach INTEGER NOT NULL DEFAULT 0',      // also works as a referee coach
  'ALTER TABLE officials ADD COLUMN coach_grade TEXT',                          // their coaching level, e.g. "Level 2 coach"
  'ALTER TABLE fixtures ADD COLUMN coach_id INTEGER REFERENCES officials(id)',  // referee coach observing the referee
  'ALTER TABLE ko_matches ADD COLUMN coach_id INTEGER REFERENCES officials(id)',
]) { try { db.exec(sql); } catch { /* already there */ } }

// ---------- Community: players, parents and their team (the Team page at /team) ----------
for (const sql of [
  'ALTER TABLE players ADD COLUMN email TEXT',            // the player's own email (signs in to the Team page)
  'ALTER TABLE players ADD COLUMN parent_email TEXT',     // a parent or guardian
  'ALTER TABLE players ADD COLUMN parent2_email TEXT',    // a second parent or guardian
  'ALTER TABLE players ADD COLUMN club_team_id INTEGER REFERENCES club_teams(id)',   // the team they train and play with
  'ALTER TABLE clubs ADD COLUMN parent_age INTEGER NOT NULL DEFAULT 18',   // below this age, a parent answers for the player
  'ALTER TABLE clubs ADD COLUMN hia_days INTEGER NOT NULL DEFAULT 14',     // stand-down after a confirmed failed HIA
]) { try { db.exec(sql); } catch { /* already there */ } }
db.exec(`CREATE TABLE IF NOT EXISTS members (
  email TEXT PRIMARY KEY, terms_version TEXT NOT NULL, terms_accepted_at TEXT NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT
)`);
db.exec(`CREATE TABLE IF NOT EXISTS member_links (
  token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, terms_version TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
)`);
db.exec(`CREATE TABLE IF NOT EXISTS member_sessions (
  token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
)`);
// A training, a match or a notice for a team; "ask" asks each player Yes / No.
db.exec(`CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY, club_team_id INTEGER NOT NULL REFERENCES club_teams(id), kind TEXT NOT NULL,   -- training | match | notice
  title TEXT NOT NULL, starts_at TEXT, place TEXT, details TEXT, fixture_id INTEGER REFERENCES fixtures(id), entry_id INTEGER REFERENCES teams(id),
  ask INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL, cancelled_at TEXT
)`);
db.exec(`CREATE TABLE IF NOT EXISTS announcement_answers (
  announcement_id INTEGER NOT NULL REFERENCES announcements(id), player_id INTEGER NOT NULL REFERENCES players(id),
  answer TEXT NOT NULL, note TEXT, by_email TEXT, at TEXT NOT NULL, PRIMARY KEY (announcement_id, player_id)
)`);
// The team is out: who was told, and each selected player's answer (accepted | declined; can change until kick-off).
db.exec(`CREATE TABLE IF NOT EXISTS selections (
  fixture_id INTEGER NOT NULL REFERENCES fixtures(id), entry_id INTEGER NOT NULL REFERENCES teams(id),
  published_at TEXT, published_by TEXT, meet_at TEXT, meet_place TEXT, matchday_notes TEXT, matchday_sent_at TEXT, matchday_sent_by TEXT,
  share_stats INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (fixture_id, entry_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS selection_answers (
  fixture_id INTEGER NOT NULL REFERENCES fixtures(id), player_id INTEGER NOT NULL REFERENCES players(id),
  answer TEXT, told_at TEXT, by_email TEXT, at TEXT, PRIMARY KEY (fixture_id, player_id)
)`);
// Players who may not play: a confirmed failed HIA (and any stand-down a medic adds). Cleared early by a medic only.
db.exec(`CREATE TABLE IF NOT EXISTS stand_downs (
  id INTEGER PRIMARY KEY, player_id INTEGER NOT NULL REFERENCES players(id), reason TEXT NOT NULL, fixture_id INTEGER, event_id TEXT,
  starts_on TEXT NOT NULL, until TEXT NOT NULL, note TEXT, created_by TEXT, created_at TEXT NOT NULL, cleared_at TEXT, cleared_by TEXT
)`);
// An HIA replacement who didn't come back on, looked at by the medic: failed (stand-down) or passed.
db.exec(`CREATE TABLE IF NOT EXISTS hia_checks (
  event_id TEXT PRIMARY KEY, fixture_id INTEGER NOT NULL, player_id INTEGER, outcome TEXT NOT NULL, by_name TEXT, at TEXT NOT NULL
)`);
// The two team managers of a match talking to each other.
db.exec(`CREATE TABLE IF NOT EXISTS fixture_messages (
  id INTEGER PRIMARY KEY, fixture_id INTEGER NOT NULL REFERENCES fixtures(id), entry_id INTEGER NOT NULL REFERENCES teams(id),
  user_id INTEGER, name TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS fixture_messages_fx ON fixture_messages(fixture_id, at)');
// Phones and computers that asked for notifications (Web Push).
db.exec(`CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY, who TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL, failed INTEGER NOT NULL DEFAULT 0
)`);   // who: 'm:<email>' for a player or parent, 'u:<user id>' for team staff

// The referee's own fitness for a match (from their watch): private to them and the referee managers.
db.exec(`CREATE TABLE IF NOT EXISTS match_fitness (
  fixture_id INTEGER NOT NULL REFERENCES fixtures(id), official_id INTEGER NOT NULL REFERENCES officials(id),
  started_at TEXT NOT NULL, ended_at TEXT NOT NULL, steps INTEGER, distance_m INTEGER, distance_estimated INTEGER NOT NULL DEFAULT 0, kcal INTEGER,
  hr_min INTEGER, hr_max INTEGER, hr_avg INTEGER, source TEXT, received_at TEXT NOT NULL, PRIMARY KEY (fixture_id, official_id)
)`);

// Referee development: the referee's game plan for a match, the referee coach's performance review (PR report)
// and the referee's own plan for the season.
try { db.exec('ALTER TABLE organisations ADD COLUMN season_start INTEGER'); } catch { /* there */ }   // month 1–12; null = the site's
try { db.exec(`ALTER TABLE competitions ADD COLUMN game_plan TEXT NOT NULL DEFAULT 'optional'`); } catch { /* there */ }   // required | optional
db.exec(`CREATE TABLE IF NOT EXISTS game_plans (
  fixture_id INTEGER NOT NULL REFERENCES fixtures(id), official_id INTEGER NOT NULL REFERENCES officials(id),
  data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (fixture_id, official_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS coach_reviews (
  fixture_id INTEGER NOT NULL REFERENCES fixtures(id), coach_id INTEGER NOT NULL REFERENCES officials(id), referee_id INTEGER REFERENCES officials(id),
  video_link TEXT, tmo TEXT, cmo TEXT, summary TEXT, shared_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (fixture_id, coach_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS review_events (
  id INTEGER PRIMARY KEY, fixture_id INTEGER NOT NULL, coach_id INTEGER NOT NULL, half INTEGER NOT NULL, time TEXT, team TEXT,
  ref_event TEXT, comment TEXT, clip_link TEXT, pr_event TEXT, pr_comment TEXT, reflection TEXT, reflection_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS review_events_fx ON review_events(fixture_id, coach_id)');
db.exec(`CREATE TABLE IF NOT EXISTS dev_plans (
  official_id INTEGER NOT NULL REFERENCES officials(id), season TEXT NOT NULL, data TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (official_id, season)
)`);

export const nowIso = () => new Date().toISOString();

export function all<T = any>(sql: string, ...p: any[]): T[] {
  return db.prepare(sql).all(...p) as T[];
}
export function one<T = any>(sql: string, ...p: any[]): T | undefined {
  return db.prepare(sql).get(...p) as T | undefined;
}
export function run(sql: string, ...p: any[]) {
  return db.prepare(sql).run(...p);
}
export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Documents: referees' World Rugby certificates (file kept), players' national IDs (details only, no photo),
// phone hand-off sessions for scanning, expiry notices sent, and a club's colours for its Team page.
for (const sql of [
  "ALTER TABLE clubs ADD COLUMN country TEXT NOT NULL DEFAULT 'ARE'",   // ISO 3166 alpha-3: which national ID its players hold
  'ALTER TABLE clubs ADD COLUMN colour TEXT',                            // the club's main colour, #rrggbb (Team page)
  'ALTER TABLE clubs ADD COLUMN colour2 TEXT',                           // its second colour (accents)
  'ALTER TABLE organisations ADD COLUMN id_required INTEGER NOT NULL DEFAULT 0',   // players must have a national ID (or passport) on file
]) { try { db.exec(sql); } catch { /* there */ } }
db.exec(`CREATE TABLE IF NOT EXISTS ref_certificates (
  id INTEGER PRIMARY KEY, official_id INTEGER NOT NULL REFERENCES officials(id), qualification TEXT NOT NULL, holder_name TEXT,
  issued_on TEXT, expires_on TEXT, file BLOB, file_type TEXT, file_name TEXT, read_json TEXT, read_ok INTEGER NOT NULL DEFAULT 0, name_ok INTEGER NOT NULL DEFAULT 0,
  checked_by TEXT, checked_at TEXT, created_at TEXT NOT NULL, removed_at TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS ref_certificates_o ON ref_certificates(official_id)');
db.exec(`CREATE TABLE IF NOT EXISTS player_ids (
  id INTEGER PRIMARY KEY, player_id INTEGER NOT NULL REFERENCES players(id), doc_type TEXT NOT NULL, country TEXT, number TEXT NOT NULL,
  surname TEXT, given TEXT, birth_date TEXT, expires_on TEXT, read_ok INTEGER NOT NULL DEFAULT 0, name_ok INTEGER NOT NULL DEFAULT 0,
  by_name TEXT, created_at TEXT NOT NULL, replaced_at TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS player_ids_p ON player_ids(player_id)');
db.exec(`CREATE TABLE IF NOT EXISTS scan_sessions (
  token_hash TEXT PRIMARY KEY, key_hash TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT, name TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  result TEXT, done_at TEXT
)`);
db.exec(`CREATE TABLE IF NOT EXISTS expiry_notices (
  kind TEXT NOT NULL, item_id INTEGER NOT NULL, stage INTEGER NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (kind, item_id, stage)
)`);

// Several sports on one site. Each competition has a sport: rugby and netball are scored match by match;
// "other" (athletics, swimming…) records only the final placings, for the school dashboard.
// Final placings earn points (e.g. 10, 8, 6…) that the dashboard adds up per school or club across sports.
for (const sql of [
  "ALTER TABLE competitions ADD COLUMN sport TEXT NOT NULL DEFAULT 'rugby'",   // rugby | netball | other
  'ALTER TABLE competitions ADD COLUMN sport_name TEXT',                       // for "other": Athletics, Swimming…
  'ALTER TABLE competitions ADD COLUMN placing_points TEXT',                   // JSON array; null = 10, 8, 6, 5, 4, 3, 2, 1
]) { try { db.exec(sql); } catch { /* there */ } }
db.exec(`UPDATE competitions SET sport = 'netball' WHERE sport = 'rugby' AND ruleset LIKE '%"sport":"netball"%'`);
db.exec(`UPDATE competitions SET sport = 'basketball' WHERE sport = 'rugby' AND ruleset LIKE '%"sport":"basketball"%'`);
db.exec(`UPDATE competitions SET sport = 'football' WHERE sport = 'rugby' AND ruleset LIKE '%"sport":"football"%'`);
db.exec(`UPDATE competitions SET sport = 'cricket' WHERE sport = 'rugby' AND ruleset LIKE '%"sport":"cricket"%'`);
db.exec(`CREATE TABLE IF NOT EXISTS placings (
  competition_id INTEGER NOT NULL REFERENCES competitions(id), club_id INTEGER NOT NULL REFERENCES clubs(id), place INTEGER NOT NULL,
  note TEXT, by_whom TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (competition_id, club_id)
)`);

// ---------- Officiating: answers, tournaments, rankings and coach ratings ----------
// League or tournament: in a league the officials accept or decline every match; in a tournament they accept the
// whole tournament once (null = worked out: pools or knockouts make it a tournament).
try { db.exec(`ALTER TABLE competitions ADD COLUMN kind TEXT`); } catch { /* there */ }   // league | tournament
db.exec(`
-- An official's acceptance of a league appointment. No row = waiting for an answer; a decline takes them off the match
-- (recorded in referee_withdrawals). role_column: the role accepted (moved to another role = asked again).
CREATE TABLE IF NOT EXISTS appointment_answers (
  fixture_id INTEGER NOT NULL REFERENCES fixtures(id), official_id INTEGER NOT NULL REFERENCES officials(id),
  role_column TEXT NOT NULL, answer TEXT NOT NULL, note TEXT, at TEXT NOT NULL, PRIMARY KEY (fixture_id, official_id)
);
-- The officials of a tournament (event): invited by the referee manager, accepted once for the whole tournament.
CREATE TABLE IF NOT EXISTS tournament_officials (
  event TEXT NOT NULL, official_id INTEGER NOT NULL REFERENCES officials(id), status TEXT NOT NULL,   -- invited | accepted | declined
  invited_by TEXT, invited_at TEXT NOT NULL, answered_at TEXT, note TEXT, PRIMARY KEY (event, official_id)
);
-- Tournament referee managers: appointed by a referee manager; they appoint the knockout officials of that tournament.
CREATE TABLE IF NOT EXISTS tournament_managers (
  event TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), created_by TEXT, created_at TEXT NOT NULL, PRIMARY KEY (event, user_id)
);
-- The referee manager's weekly ranking. week = that week's Monday (YYYY-MM-DD, UAE time).
CREATE TABLE IF NOT EXISTS referee_rankings (
  week TEXT NOT NULL, official_id INTEGER NOT NULL REFERENCES officials(id), rank INTEGER NOT NULL, note TEXT,
  by_whom TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (week, official_id)
);
-- A team coach's rating of the referee after the match (within 48 hours): 1-5 stars, what was good, what could be better.
CREATE TABLE IF NOT EXISTS referee_ratings (
  id INTEGER PRIMARY KEY, fixture_id INTEGER NOT NULL REFERENCES fixtures(id), club_team_id INTEGER NOT NULL REFERENCES club_teams(id),
  official_id INTEGER NOT NULL REFERENCES officials(id), user_id INTEGER REFERENCES users(id), by_name TEXT,
  stars INTEGER NOT NULL, good TEXT, better TEXT, created_at TEXT NOT NULL, UNIQUE (fixture_id, club_team_id)
);
`);

// ---------- Sports kept apart: staff roles, officials and club teams belong to a sport ----------
// user_roles.sport: the sport the role covers; NULL = every sport (UAERF, a multi-sport body's administrator,
// club administrators). club_teams.sport: the sport the team plays. official_sports: the sports an official
// officiates, each with its own grade; one login (email and PIN) for all of them.
try { db.exec(`ALTER TABLE user_roles ADD COLUMN sport TEXT`); } catch { /* there */ }
try { db.exec(`ALTER TABLE club_teams ADD COLUMN sport TEXT NOT NULL DEFAULT 'rugby'`); } catch { /* there */ }
db.exec(`CREATE TABLE IF NOT EXISTS official_sports (
  official_id INTEGER NOT NULL REFERENCES officials(id), sport TEXT NOT NULL, grade TEXT, created_at TEXT NOT NULL, PRIMARY KEY (official_id, sport)
)`);
/** Rebuilds a table whose key gains the sport (rankings, tournament officials and managers): rows so far are rugby. */
function addSportToKey(table: string, create: string, cols: string) {
  const has = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(c => c.name === 'sport');
  if (has) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(`ALTER TABLE ${table} RENAME TO ${table}_old`);
    db.exec(create);
    db.exec(`INSERT INTO ${table} (${cols}, sport) SELECT ${cols}, 'rugby' FROM ${table}_old`);
    db.exec(`DROP TABLE ${table}_old`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; } finally { db.exec('PRAGMA foreign_keys = ON'); }
}
addSportToKey('referee_rankings', `CREATE TABLE referee_rankings (
  week TEXT NOT NULL, sport TEXT NOT NULL DEFAULT 'rugby', official_id INTEGER NOT NULL REFERENCES officials(id), rank INTEGER NOT NULL, note TEXT,
  by_whom TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (week, sport, official_id))`, 'week, official_id, rank, note, by_whom, updated_at');
addSportToKey('tournament_officials', `CREATE TABLE tournament_officials (
  event TEXT NOT NULL, sport TEXT NOT NULL DEFAULT 'rugby', official_id INTEGER NOT NULL REFERENCES officials(id), status TEXT NOT NULL,
  invited_by TEXT, invited_at TEXT NOT NULL, answered_at TEXT, note TEXT, PRIMARY KEY (event, sport, official_id))`, 'event, official_id, status, invited_by, invited_at, answered_at, note');
addSportToKey('tournament_managers', `CREATE TABLE tournament_managers (
  event TEXT NOT NULL, sport TEXT NOT NULL DEFAULT 'rugby', user_id INTEGER NOT NULL REFERENCES users(id), created_by TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (event, sport, user_id))`, 'event, user_id, created_by, created_at');
// Once: what existed before is rugby. Officials get rugby (their grade) plus every sport they already have matches in;
// club teams take the sport of their competition entries; per-sport staff roles become rugby. League administrators
// stay body-wide (a multi-sport body such as DASSA) and club administrators club-wide.
if (!db.prepare(`SELECT 1 FROM settings WHERE key = 'sport_scope_v1'`).get()) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT OR IGNORE INTO official_sports (official_id, sport, grade, created_at) SELECT id, 'rugby', grade, ? FROM officials`).run(now);
    for (const c of ['referee_id', 'ar1_id', 'ar2_id', 'fourth_official_id', 'fifth_official_id', 'coach_id'])
      db.prepare(`INSERT OR IGNORE INTO official_sports (official_id, sport, grade, created_at)
        SELECT DISTINCT f.${c}, CASE WHEN c.sport = 'other' THEN replace(lower(trim(COALESCE(c.sport_name, 'other'))), ' ', '-') ELSE c.sport END, NULL, ?
        FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.${c} IS NOT NULL`).run(now);
    db.exec(`UPDATE club_teams SET sport = COALESCE((SELECT CASE WHEN c.sport = 'other' THEN replace(lower(trim(COALESCE(c.sport_name, 'other'))), ' ', '-') ELSE c.sport END
      FROM teams t JOIN competitions c ON c.id = t.competition_id WHERE t.club_team_id = club_teams.id ORDER BY t.id DESC LIMIT 1), 'rugby')`);
    db.exec(`UPDATE user_roles SET sport = 'rugby' WHERE sport IS NULL AND role IN ('referee_manager', 'competition_manager', 'stats_analyst', 'broadcaster', 'team_manager')`);
    db.prepare(`INSERT INTO settings (key, value) VALUES ('sport_scope_v1', ?)`).run(now);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
try { db.exec(`ALTER TABLE expense_payments ADD COLUMN sport TEXT NOT NULL DEFAULT 'rugby'`); } catch { /* there */ }

// ---------- Sport101 and the federations ----------
// The Sport101 administrator (the admin key, role platform_admin) runs the platform. Each federation (a governing body
// of kind 'federation', e.g. UAERF, the UAE Rugby Federation) covers the sports the Sport101 administrator gives it
// (organisation_sports); its administrators (role federation_admin) see only those sports.
db.exec(`CREATE TABLE IF NOT EXISTS organisation_sports (
  organisation_id INTEGER NOT NULL REFERENCES organisations(id), sport TEXT NOT NULL, PRIMARY KEY (organisation_id, sport)
)`);
// Once: UAERF becomes a rugby federation and the old "authority" accounts its administrators.
if (!db.prepare(`SELECT 1 FROM settings WHERE key = 'federations_v1'`).get()) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    let fed = db.prepare(`SELECT id FROM organisations WHERE upper(short) = 'UAERF' OR name = 'UAE Rugby Federation'`).get() as { id: number } | undefined;
    if (fed) db.prepare(`UPDATE organisations SET kind = 'federation' WHERE id = ?`).run(fed.id);
    else fed = { id: Number(db.prepare(`INSERT INTO organisations (name, short, kind, created_at) VALUES ('UAE Rugby Federation', 'UAERF', 'federation', ?)`).run(now).lastInsertRowid) };
    db.prepare(`INSERT OR IGNORE INTO organisation_sports (organisation_id, sport) VALUES (?, 'rugby')`).run(fed.id);
    db.prepare(`UPDATE user_roles SET role = 'federation_admin', scope_kind = 'org', scope_id = ?, sport = NULL WHERE role = 'authority'`).run(fed.id);
    db.prepare(`INSERT INTO settings (key, value) VALUES ('federations_v1', ?)`).run(now);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
