// Staff accounts (email + password) and what each person may manage.
//   platform_admin   the Sport101 administrator: everything, every sport (also the admin key)
//   federation_admin a federation (e.g. UAERF, the UAE Rugby Federation): everything in the federation's sports,
//                    which the Sport101 administrator sets (organisation_sports)
//   league_admin     a league body (RCM, DASSA): its competitions, fixtures and entries, and proposing clubs
//   competition_manager  sets up competitions (rules, formats, entries, pools, knockouts) and schedules matches
//                    on pitches: for one league body, or for all competitions. No referee appointments, no clubs.
//   referee_manager  referees and appointments, everywhere
//   club_admin       a club or school: age groups, teams, players, team managers
//   team_manager     a club team or a whole age group: team sheets
//   stats_analyst    charts team stats (line-outs, scrums, rucks, tackles) in the stats app: one club's matches, or all
//   broadcaster      broadcast crew: streams matches with the score overlay (/broadcast): all matches, one league
//                    body's competitions, or one club's matches
import { randomBytes, createHash } from 'node:crypto';
import { sportKey, sportLabel, SITE_SPORTS, OTHER_SPORTS } from './sport.ts';
import { all, one, run, tx, nowIso } from './db.ts';
import { hashPin, checkPin } from './auth.ts';
import { html, page, SITE } from './html.ts';
import { sendMail } from './mail.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const SESSION_DAYS = 14;
export const MIN_PASSWORD = 10;

export const ROLE_NAMES: Record<string, string> = {
  platform_admin: 'Sport101 administrator', federation_admin: 'Federation administrator', authority: 'Sport101 administrator', league_admin: 'League administrator', competition_manager: 'Competition manager', referee_manager: 'Referee manager',
  club_admin: 'Club administrator', team_manager: 'Team manager', coach: 'Coach', medic: 'Medic / first aid', stats_analyst: 'Stats analyst', broadcaster: 'Broadcast crew',
};

/** Who is using the admin, and what they may touch. Built once per request. */
export interface Who {
  authority: boolean;
  userId?: number; name: string; email?: string;
  leagueOrgs: number[];     // league_admin: organisation ids
  compAll: boolean;         // competition_manager for every competition
  compOrgs: number[];       // competition_manager: organisation ids
  refManager: boolean;
  clubs: number[];          // club_admin: club ids
  teamIds: number[];        // team_manager: club team ids (including every team in a managed age group)
  groups: number[];         // team_manager: age group ids
  managerClubs: number[];   // clubs where they manage a team or age group
  statsAll?: boolean;       // stats_analyst for every match
  statsClubs?: number[];    // stats_analyst: club ids
  castAll?: boolean;        // broadcaster for every match
  castOrgs?: number[];      // broadcaster: league body ids
  castClubs?: number[];     // broadcaster: club ids
  statsMatches?: number[];  // match stats official: the fixtures they are appointed to (from 3 days ago on)
  coachTeams?: number[];    // coach: club team ids
  medicTeams?: number[];    // medic / first aid: club team ids
  fedOrgs?: number[];       // federation administrator: the federations
  fedSports?: string[];     // …and their sports (a federation runs everything in these sports)
  tourEvents?: string[];    // tournament referee manager: the tournaments (events) whose knockout officials they appoint ("event|sport")
  grants?: Grant[];         // every role with its scope and sport (sport null = every sport)
}
/** One role held: its scope (organisation, club, team, age group or none) and its sport (null = every sport). */
export interface Grant { role: string; kind: string | null; id: number | null; sport: string | null }
export const AUTHORITY_KEY: Who = { authority: true, name: 'Sport101 administrator', leagueOrgs: [], compAll: false, compOrgs: [], refManager: true, clubs: [], teamIds: [], groups: [], managerClubs: [] };
export const hasAnyRole = (w: Who) => w.authority || !!w.fedSports?.length || w.refManager || w.leagueOrgs.length > 0 || w.compAll || w.compOrgs.length > 0 || !!w.statsAll || !!w.statsClubs?.length || !!w.castAll || !!w.castOrgs?.length || !!w.castClubs?.length || !!w.statsMatches?.length || w.clubs.length > 0 || w.teamIds.length > 0 || !!w.coachTeams?.length || !!w.medicTeams?.length || !!w.tourEvents?.length;

export function whoForUser(userId: number): Who | undefined {
  const u = one('SELECT * FROM users WHERE id = ? AND active = 1', userId);
  if (!u) return undefined;
  const roles = all('SELECT * FROM user_roles WHERE user_id = ?', userId);
  const ids = (role: string, kind?: string) => roles.filter(r => r.role === role && (!kind || r.scope_kind === kind)).map(r => r.scope_id as number);
  const groups = ids('team_manager', 'group');
  const teamIds = [...new Set([...ids('team_manager', 'team'),
    ...(groups.length ? all(`SELECT id FROM club_teams WHERE age_group_id IN (${groups.map(() => '?').join(',')})`, ...groups).map(t => t.id) : [])])];
  const managerClubs = teamIds.length ? all(`SELECT DISTINCT club_id FROM club_teams WHERE id IN (${teamIds.map(() => '?').join(',')})`, ...teamIds).map(t => t.club_id) : [];
  const authority = roles.some(r => r.role === 'platform_admin' || r.role === 'authority');
  // A federation administrator holds, in each of the federation's sports, the referee manager's, competition
  // manager's, stats analyst's and broadcast crew's roles for every competition and match of that sport.
  const fedOrgs = roles.filter(r => r.role === 'federation_admin' && r.scope_id != null).map(r => r.scope_id as number);
  const fedSports = [...new Set(roles.filter(r => r.role === 'federation_admin' && r.scope_id != null).flatMap(r => r.sport ? [r.sport] : federationSports(r.scope_id)))];
  for (const sp of fedSports) for (const role of ['referee_manager', 'competition_manager', 'stats_analyst', 'broadcaster'])
    roles.push({ role, scope_kind: null, scope_id: null, sport: sp, synthetic: 1 });
  // Age-group team managers manage only the teams of their sport in that age group.
  const groupSport = new Map(roles.filter(r => r.role === 'team_manager' && r.scope_kind === 'group').map(r => [r.scope_id, r.sport]));
  if (groups.length) for (const t of all(`SELECT id, age_group_id, sport FROM club_teams WHERE age_group_id IN (${groups.map(() => '?').join(',')})`, ...groups)) {
    const sp = groupSport.get(t.age_group_id);
    if (sp && sp !== t.sport) teamIds.splice(teamIds.indexOf(t.id), 1);
  }
  const cm = roles.filter(r => r.role === 'competition_manager');
  const mClubs = teamIds.length ? all(`SELECT DISTINCT club_id FROM club_teams WHERE id IN (${teamIds.map(() => '?').join(',')})`, ...teamIds).map(t => t.club_id) : [];
  managerClubs.splice(0, managerClubs.length, ...mClubs);
  return { authority, userId: u.id, name: u.name, email: u.email, leagueOrgs: ids('league_admin'),
    grants: roles.map(r => ({ role: r.role, kind: r.scope_kind ?? null, id: r.scope_id ?? null, sport: r.sport ?? null })), fedOrgs, fedSports,
    compAll: cm.some(r => r.scope_id == null), compOrgs: cm.filter(r => r.scope_id != null).map(r => r.scope_id),
    statsAll: roles.some(r => r.role === 'stats_analyst' && r.scope_id == null), statsClubs: ids('stats_analyst', 'club'),
    castAll: roles.some(r => r.role === 'broadcaster' && r.scope_id == null), castOrgs: ids('broadcaster', 'org'), castClubs: ids('broadcaster', 'club'), refManager: authority || roles.some(r => r.role === 'referee_manager'),
    clubs: ids('club_admin'), teamIds, groups, managerClubs, coachTeams: ids('coach', 'team'), medicTeams: ids('medic', 'team'),
    statsMatches: all('SELECT id FROM fixtures WHERE stats_user_id = ? AND kickoff >= ?', userId, new Date(Date.now() - 3 * 86400_000).toISOString()).map(r => r.id as number),
    tourEvents: all('SELECT event, sport FROM tournament_managers WHERE user_id = ?', userId).map(r => `${r.event}|${r.sport}`) };
}

// ---------- Sports ----------
/** The sport of a competition (rugby, netball… or a placings-only sport by name). */
export const sportOfComp = (compId: number) => { const c = one('SELECT sport, sport_name FROM competitions WHERE id = ?', compId); return c ? sportKey(c) : 'rugby'; };
const sportOk = (g: Grant, sport: string) => g.sport == null || g.sport === sport;
const grantsOf = (w: Who) => w.grants ?? [];
/** The sports a federation covers (set by the Sport101 administrator). */
export const federationSports = (orgId: number) => all('SELECT sport FROM organisation_sports WHERE organisation_id = ? ORDER BY sport', orgId).map(r => r.sport as string);
/** A federation administrator (of any federation). */
export const fed = (w: Who) => !!w.fedSports?.length;
/** Sport101, or a federation administrator: runs the platform, or everything in some sports (clubs, bodies, people). */
export const top = (w: Who) => w.authority || fed(w);
/** A federation administrator for this sport (or Sport101). */
export const fedFor = (w: Who, sport: string) => w.authority || !!w.fedSports?.includes(sport);
/** The sports a role (or any of several) covers for this person: null = every sport. */
export function roleSports(w: Who, roles: string[]): string[] | null {
  if (w.authority) return null;
  const gs = grantsOf(w).filter(g => roles.includes(g.role));
  if (!w.grants) return roles.includes('referee_manager') && w.refManager ? null : [];   // built by hand (tests, scripts): every sport
  if (gs.some(g => g.sport == null)) {
    // A body-wide role covers the sports that body runs; others with no sport cover everything.
    const orgs = gs.filter(g => g.sport == null);
    if (orgs.every(g => g.kind === 'org' && g.id != null)) return [...new Set([...gs.filter(g => g.sport).map(g => g.sport!), ...orgs.flatMap(g => orgSports(g.id!))])];
    return null;
  }
  return [...new Set(gs.map(g => g.sport!))];
}
/** Sports a league body runs (its competitions). */
export const orgSports = (org: number) => [...new Set(all('SELECT sport, sport_name FROM competitions WHERE organisation_id = ?', org).map(c => sportKey(c)))];
/** The sports a referee manager looks after (null = all: UAERF). */
export const refSports = (w: Who) => roleSports(w, ['referee_manager']);
/** The sports whose officials this person may see and appoint: referee managers, and league administrators for their bodies' sports. */
export const officialSports = (w: Who) => roleSports(w, ['referee_manager', 'league_admin']);
/** Every sport this person works in (null = all). Team staff: their teams' sports. */
export function sportsOf(w: Who): string[] | null {
  const s = roleSports(w, ['referee_manager', 'league_admin', 'competition_manager', 'stats_analyst', 'broadcaster']);
  if (s === null) return null;
  const teams = [...w.teamIds, ...(w.coachTeams ?? []), ...(w.medicTeams ?? []),
    ...(w.clubs.length ? all(`SELECT id FROM club_teams WHERE club_id IN (${w.clubs.map(Number).join(',')})`).map(r => r.id as number) : [])];
  const ts = teams.length ? all(`SELECT DISTINCT sport FROM club_teams WHERE id IN (${teams.map(Number).join(',')})`).map(r => r.sport as string) : [];
  return [...new Set([...s, ...ts])];
}
export const inSports = (list: string[] | null, sport: string) => list === null || list.includes(sport);
/** SQL: officials (alias o) who officiate one of these sports. Officials with no sport recorded count as rugby. */
export function officialSportSql(list: string[] | null, alias = 'o') {
  if (list === null) return '1=1';
  if (!list.length) return '0=1';
  const q = list.map(s => `'${s.replace(/'/g, "''")}'`).join(',');
  return `(${alias}.id IN (SELECT official_id FROM official_sports WHERE sport IN (${q}))${list.includes('rugby') ? ` OR NOT EXISTS (SELECT 1 FROM official_sports x WHERE x.official_id = ${alias}.id)` : ''})`;
}
/** SQL: competitions (alias c) of these sports. */
export function compSportSql(list: string[] | null, alias = 'c') {
  if (list === null) return '1=1';
  if (!list.length) return '0=1';
  const q = list.map(s => `'${s.replace(/'/g, "''")}'`).join(',');
  return `(CASE WHEN ${alias}.sport = 'other' THEN replace(lower(trim(COALESCE(${alias}.sport_name, 'other'))), ' ', '-') ELSE ${alias}.sport END) IN (${q})`;
}
/** The sports of an official (rugby when none recorded). */
export const sportsOfOfficial = (id: number) => { const r = all('SELECT sport FROM official_sports WHERE official_id = ? ORDER BY sport', id).map(x => x.sport as string); return r.length ? r : ['rugby']; };
/** May this person manage this official (a sport in common)? */
export const canOfficial = (w: Who, officialId: number) => { const s = officialSports(w); return s === null || sportsOfOfficial(officialId).some(x => s.includes(x)); };
/** Sports offered in the forms: the five scored sports, placings-only sports in use, athletics and swimming. */
export function knownSports(): string[] {
  const other = all(`SELECT DISTINCT sport_name FROM competitions WHERE sport = 'other' AND sport_name IS NOT NULL`).map(r => sportKey({ sport: 'other', sport_name: r.sport_name }));
  return [...new Set([...SITE_SPORTS, ...OTHER_SPORTS, ...other])];
}

// ---------- What each person may do ----------
/** League bodies whose competitions this person runs (league administrators and competition managers). */
const compOrgsOf = (w: Who) => [...new Set([...w.leagueOrgs, ...w.compOrgs])];
/** Runs competitions somewhere: sees Competitions, Entries and Event schedules. */
export const runsComps = (w: Who) => w.authority || w.compAll || compOrgsOf(w).length > 0;
/** May set up competitions for this league body (null = UAERF's own). */
export const canOrg = (w: Who, org: number | null, sport?: string) => {
  if (w.authority) return true;
  if (!w.grants) return w.compAll || (org != null && compOrgsOf(w).includes(org));
  return grantsOf(w).some(g => (g.role === 'competition_manager' && (g.id == null || g.id === org) || g.role === 'league_admin' && org != null && g.id === org) && (sport == null || sportOk(g, sport)));
};
/** May manage this competition (its settings, fixtures and entries): in their body and their sport. */
export const canComp = (w: Who, compId: number) => {
  if (w.authority) return true;
  const c = one('SELECT organisation_id, sport, sport_name FROM competitions WHERE id = ?', compId);
  if (!c) return false;
  if (!w.grants) return w.compAll || compOrgsOf(w).includes(c.organisation_id);
  const sp = sportKey(c);
  return grantsOf(w).some(g => sportOk(g, sp) && (g.role === 'competition_manager' && (g.id == null || g.id === c.organisation_id) || g.role === 'league_admin' && g.id === c.organisation_id));
};
/** May appoint match officials here: referee managers of the sport, league administrators in their own competitions. Not competition managers. */
export const canAppoint = (w: Who, compId: number) => {
  if (w.authority) return true;
  const c = one('SELECT organisation_id, sport, sport_name FROM competitions WHERE id = ?', compId);
  if (!c) return false;
  if (!w.grants) return w.refManager || w.leagueOrgs.includes(c.organisation_id);
  const sp = sportKey(c);
  return grantsOf(w).some(g => sportOk(g, sp) && (g.role === 'referee_manager' || g.role === 'league_admin' && g.id === c.organisation_id));
};
/** The tournament a competition belongs to (its event, or its own name when it has none). */
export const tourKeyOf = (c: { event: string | null; name: string }) => c.event ?? c.name;
/** Tournament referee managers: may appoint the knockout officials of their tournaments (not pool matches). */
export function canAppointKo(w: Who, compId: number) {
  if (canAppoint(w, compId)) return true;
  if (!w.tourEvents?.length) return false;
  const c = one('SELECT event, name, sport, sport_name FROM competitions WHERE id = ?', compId);
  return !!c && w.tourEvents.includes(`${tourKeyOf(c)}|${sportKey(c)}`);
}
/** Competitions this person can manage (all for the authority). */
export const manageableComps = (w: Who): number[] => {
  if (w.authority) return all('SELECT id FROM competitions').map(c => c.id);
  if (!w.compAll && !compOrgsOf(w).length) return [];
  return all('SELECT id FROM competitions').map(c => c.id as number).filter(id => canComp(w, id));
};
/** Broadcast: may stream this match with the score overlay (its stream kit and video link). League bodies and
 *  competition managers for their competitions, club administrators for their club's matches, and the broadcast crew. */
export function canCast(w: Who, f: { competition_id: number; home_team_id: number; away_team_id: number }) {
  if (w.authority || canComp(w, f.competition_id)) return true;
  const sp = sportOfComp(f.competition_id), org = one('SELECT organisation_id FROM competitions WHERE id = ?', f.competition_id)?.organisation_id;
  if (w.grants) {
    if (grantsOf(w).some(g => g.role === 'broadcaster' && sportOk(g, sp) && (g.id == null || g.kind === 'org' && g.id === org))) return true;
  } else if (w.castAll || w.castOrgs?.includes(org)) return true;
  const castClubs = w.grants ? grantsOf(w).filter(g => g.role === 'broadcaster' && g.kind === 'club' && sportOk(g, sp)).map(g => g.id!) : (w.castClubs ?? []);
  const clubs = [...w.clubs, ...castClubs];
  return clubs.length > 0 && [f.home_team_id, f.away_team_id].some(e => clubs.includes(one('SELECT club_id FROM teams WHERE id = ?', e)?.club_id));
}
/** Anyone who can open the Broadcast area at all. */
export const usesCast = (w: Who) => w.authority || !!w.castAll || !!w.castOrgs?.length || !!w.castClubs?.length || runsComps(w) || w.clubs.length > 0;
/** Broadcast crew and nothing else: after signing in they go straight to Broadcast. */
export const castOnly = (w: Who) => usesCast(w) && !w.authority && !w.refManager && !w.leagueOrgs.length && !w.compAll && !w.compOrgs.length && !w.clubs.length && !w.teamIds.length && !w.statsAll && !w.statsClubs?.length;
/** Each role's home page: match stats officials go to the Stats app, coaches and medics to their teams, the broadcast crew to Broadcast, everyone else to Admin. */
export function homeFor(w: Who | undefined): string {
  if (!w) return '/login';
  if (w.statsMatches?.length && !hasAnyRole({ ...w, statsMatches: [] })) return '/stats/';
  if ((w.coachTeams?.length || w.medicTeams?.length) && !hasAnyRole({ ...w, coachTeams: [], medicTeams: [] })) return '/team?staff=1';
  return castOnly(w) ? '/broadcast' : '/admin';
}
/** True when the person has admin pages of their own (not only stats, a team, or broadcast). */
export const usesAdmin = (w: Who) => homeFor(w) === '/admin';
/** May change this club's structure, players and team managers. */
export const canClub = (w: Who, clubId: number) => w.authority || w.clubs.includes(clubId);
/** May see this club's players (club admins and its team managers). */
export const canSeePlayers = (w: Who, clubId: number) => canClub(w, clubId) || w.managerClubs.includes(clubId);
/** May fill in the team sheet for this competition entry. */
export function canSheet(w: Who, entryId: number) {
  const t = one('SELECT club_id, competition_id, club_team_id FROM teams WHERE id = ?', entryId);
  if (!t) return false;
  return canComp(w, t.competition_id) || w.clubs.includes(t.club_id) || (t.club_team_id != null && w.teamIds.includes(t.club_team_id));
}
/** Competition entries this person can see fixtures for (null = all). */
export function visibleEntries(w: Who): number[] | null {
  if (w.authority) return null;
  // Referee managers and stats analysts for every match: every competition of their sports.
  const wide = [...(w.refManager ? refSports(w) ?? ['*'] : []), ...(w.statsAll ? roleSports(w, ['stats_analyst']) ?? ['*'] : [])];
  if (wide.includes('*')) return null;
  const comps = new Set(manageableComps(w));
  const rows = all(`SELECT t.id, t.club_id, t.competition_id, t.club_team_id, c.sport, c.sport_name FROM teams t JOIN competitions c ON c.id = t.competition_id`);
  const statsClubs = w.grants ? grantsOf(w).filter(g => g.role === 'stats_analyst' && g.kind === 'club') : (w.statsClubs ?? []).map(id => ({ id, sport: null }) as any);
  return rows.filter(t => { const sp = sportKey(t);
    return wide.includes(sp) || comps.has(t.competition_id) || w.clubs.includes(t.club_id) || statsClubs.some((g: any) => g.id === t.club_id && (g.sport == null || g.sport === sp)) || (t.club_team_id != null && w.teamIds.includes(t.club_team_id)); }).map(t => t.id);
}

// ---------- Sign-in ----------
export function login(email: string, password: string) {
  const u = one('SELECT * FROM users WHERE email = ? AND active = 1', String(email ?? '').trim().toLowerCase());
  if (!u?.password_hash || !checkPin(String(password ?? ''), u.password_hash)) return undefined;
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO staff_sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)', sha(token), u.id, nowIso(), new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString());
  run('UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), u.id);
  return token;
}
export function userForSession(token: string | undefined): number | undefined {
  if (!token) return undefined;
  return one('SELECT s.user_id FROM staff_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1', sha(token), nowIso())?.user_id;
}
export const logout = (token: string) => run('DELETE FROM staff_sessions WHERE token_hash = ?', sha(token));

/** A one-time link to set a password: for a new account (7 days) or a reset (1 hour). */
export function passwordLink(userId: number, purpose: 'invite' | 'reset', baseUrl: string) {
  const token = randomBytes(32).toString('base64url');
  const hours = purpose === 'invite' ? 7 * 24 : 1;
  run('DELETE FROM password_tokens WHERE user_id = ? AND purpose = ? AND used_at IS NULL', userId, purpose);
  run('INSERT INTO password_tokens (token_hash, user_id, purpose, created_at, expires_at) VALUES (?,?,?,?,?)',
    sha(token), userId, purpose, nowIso(), new Date(Date.now() + hours * 3600_000).toISOString());
  return `${baseUrl}/password?t=${token}`;
}
export function checkPasswordToken(token: string) {
  const t = one('SELECT * FROM password_tokens WHERE token_hash = ?', sha(String(token ?? '')));
  if (!t || t.used_at || t.expires_at < nowIso()) return undefined;
  return { userId: t.user_id as number, purpose: t.purpose as string, user: one('SELECT name, email FROM users WHERE id = ?', t.user_id) };
}
export function setPassword(token: string, password: string, confirm: string) {
  const t = checkPasswordToken(token);
  if (!t) throw new Error('This link has expired or has already been used. Ask for a new one.');
  if (String(password ?? '').length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
  if (password !== confirm) throw new Error("The two passwords don't match.");
  tx(() => {
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPin(password), t.userId);
    run('UPDATE password_tokens SET used_at = ? WHERE token_hash = ?', nowIso(), sha(token));
    run('DELETE FROM staff_sessions WHERE user_id = ?', t.userId);   // sign out everywhere else
  });
  return t.userId;
}

export async function emailPasswordLink(userId: number, purpose: 'invite' | 'reset', baseUrl: string, invitedBy?: string) {
  const u = one('SELECT * FROM users WHERE id = ?', userId);
  const link = passwordLink(userId, purpose, baseUrl);
  const roles = all('SELECT role FROM user_roles WHERE user_id = ?', userId).map(r => ROLE_NAMES[r.role]).filter(Boolean);
  const intro = purpose === 'invite'
    ? `${invitedBy ? `${invitedBy} has given you` : 'You have been given'} access to the ${SITE}${roles.length ? ` as ${[...new Set(roles)].join(' and ')}` : ''}. Choose a password to get started. The link works for 7 days.`
    : `Someone asked to reset the password for your ${SITE} account. Choose a new password with this link. It works for 1 hour. If you didn't ask, ignore this email: your password stays the same.`;
  const button = purpose === 'invite' ? 'Choose your password' : 'Reset your password';
  try {
    await sendMail({ to: u.email, subject: purpose === 'invite' ? `You're invited to the ${SITE}` : `Reset your ${SITE} password`,
      text: `Hello ${u.name},\n\n${intro}\n\n${link}\n\nYour sign-in email is ${u.email}.\n\n--\n${SITE}, run by Polaris Altair.\n`,
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:480px">
        <p style="font-weight:700;color:#0f6b45">${SITE}</p><p>Hello ${u.name.replace(/[<>&]/g, '')},</p><p>${intro}</p>
        <p><a href="${link}" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">${button}</a></p>
        <p style="font-size:13px;color:#5d6a63">Or copy this link into your browser:<br>${link}</p><p style="font-size:13px;color:#5d6a63">Your sign-in email is ${u.email}.</p></div>` });
    return { link, sent: true };
  } catch (e) {
    return { link, sent: false, error: (e as Error).message };
  }
}

// ---------- People and roles ----------
const validEmail = (e: string) => /^[^\s@<>]{1,64}@[^\s@<>]+\.[a-z]{2,}$/i.test(e);

/** Finds or creates the account for this email. */
export function ensureUser(email: string, name: string) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!validEmail(e)) throw new Error('Please enter a valid email address.');
  const existing = one('SELECT * FROM users WHERE email = ?', e);
  if (existing) return { id: existing.id as number, isNew: !existing.password_hash };
  const n = String(name ?? '').trim().slice(0, 100);
  if (!n) throw new Error('Please enter their name.');
  return { id: Number(run('INSERT INTO users (email, name, created_at) VALUES (?,?,?)', e, n, nowIso()).lastInsertRowid), isNew: true };
}

/** Which roles this person may give to others, and for what. */
export function grantable(w: Who): { role: string; kind: string | null; scopes: [number, string][] }[] {
  const out: { role: string; kind: string | null; scopes: [number, string][] }[] = [];
  if (top(w)) {
    // Sport101: federation administrators of any federation. A federation's administrators: of their own federation.
    const feds = all(`SELECT id, name FROM organisations WHERE kind = 'federation' ORDER BY name`).filter(o => w.authority || w.fedOrgs?.includes(o.id)).map(o => [o.id, o.name] as [number, string]);
    if (w.authority) out.push({ role: 'platform_admin', kind: null, scopes: [] });
    if (feds.length) out.push({ role: 'federation_admin', kind: 'org', scopes: feds });
    out.push({ role: 'referee_manager', kind: null, scopes: [] });
    const orgs = all(`SELECT id, name FROM organisations WHERE kind = 'league' ORDER BY name`).map(o => [o.id, o.name] as [number, string]);
    out.push({ role: 'league_admin', kind: 'org', scopes: orgs });
    out.push({ role: 'competition_manager', kind: null, scopes: [] }, { role: 'competition_manager', kind: 'org', scopes: orgs });
  }
  // League admins can appoint administrators for clubs in their competitions.
  const clubIds = top(w) ? all('SELECT id FROM clubs').map(c => c.id)
    : [...new Set([...w.clubs, ...(w.leagueOrgs.length ? all(`SELECT DISTINCT t.club_id FROM teams t JOIN competitions c ON c.id = t.competition_id WHERE c.organisation_id IN (${w.leagueOrgs.map(() => '?').join(',')})`, ...w.leagueOrgs).map(r => r.club_id) : [])])];
  const clubs = clubIds.length ? all(`SELECT id, name FROM clubs WHERE id IN (${clubIds.map(() => '?').join(',')}) ORDER BY name`, ...clubIds) : [];
  if (top(w) || w.leagueOrgs.length) out.push({ role: 'club_admin', kind: 'club', scopes: clubs.map(c => [c.id, c.name]) });
  // Stats analysts: Sport101 or a federation for every match or any club; a club admin for their own club.
  if (top(w)) out.push({ role: 'stats_analyst', kind: null, scopes: [] });
  const statClubs = top(w) ? clubs : clubs.filter(c => w.clubs.includes(c.id));
  if (statClubs.length) out.push({ role: 'stats_analyst', kind: 'club', scopes: statClubs.map(c => [c.id, c.name]) });
  // Broadcast crew: UAERF for every match, a league body or a club; league administrators for their league body;
  // club administrators for their own club's matches.
  if (top(w)) out.push({ role: 'broadcaster', kind: null, scopes: [] });
  const castOrgs = top(w) ? all(`SELECT id, name FROM organisations WHERE kind = 'league' ORDER BY name`).map(o => [o.id, o.name] as [number, string])
    : w.leagueOrgs.length ? all(`SELECT id, name FROM organisations WHERE id IN (${w.leagueOrgs.map(() => '?').join(',')}) ORDER BY name`, ...w.leagueOrgs).map(o => [o.id, o.name] as [number, string]) : [];
  if (castOrgs.length) out.push({ role: 'broadcaster', kind: 'org', scopes: castOrgs });
  const castClubs = top(w) ? clubs : clubs.filter(c => w.clubs.includes(c.id));
  if (castClubs.length) out.push({ role: 'broadcaster', kind: 'club', scopes: castClubs.map(c => [c.id, c.name]) });
  // Club admins appoint team managers for their club's teams or age groups.
  const tmClubs = w.authority ? clubIds : w.clubs;
  if (tmClubs.length) {
    const q = (sql: string) => all(sql.replace('%', tmClubs.map(() => '?').join(',')), ...tmClubs);
    out.push({ role: 'team_manager', kind: 'group', scopes: q(`SELECT g.id, c.short || ' ' || g.name AS name FROM age_groups g JOIN clubs c ON c.id = g.club_id WHERE g.club_id IN (%) ORDER BY c.name, g.name`).map(g => [g.id, `${g.name} (whole age group)`]) });
    out.push({ role: 'team_manager', kind: 'team', scopes: q(`SELECT t.id, c.short || ' ' || t.name AS name FROM club_teams t JOIN clubs c ON c.id = t.club_id WHERE t.club_id IN (%) ORDER BY c.name, t.name`).map(t => [t.id, t.name]) });
  }
  // Coaches and medics of a team: the club's admins, and the team's managers.
  const staffTeams = [...new Set([...(tmClubs.length ? all(`SELECT id FROM club_teams WHERE club_id IN (${tmClubs.map(() => '?').join(',')})`, ...tmClubs).map(t => t.id as number) : []), ...w.teamIds])];
  if (staffTeams.length) {
    const teams = all(`SELECT t.id, c.short || ' ' || t.name AS name FROM club_teams t JOIN clubs c ON c.id = t.club_id WHERE t.id IN (${staffTeams.map(() => '?').join(',')}) ORDER BY c.name, t.name`, ...staffTeams).map(t => [t.id, t.name] as [number, string]);
    out.push({ role: 'coach', kind: 'team', scopes: teams }, { role: 'medic', kind: 'team', scopes: teams });
  }
  return out;
}
/** Roles that belong to one sport. Club administrators, team staff (their team has a sport) and UAERF don't. */
export const sportRole = (role: string, kind: string | null) => ['referee_manager', 'league_admin', 'competition_manager', 'stats_analyst', 'broadcaster'].includes(role) || (role === 'team_manager' && kind === 'group');
/** "Every sport" may be given only by UAERF, and for a league body's administrator (a multi-sport body) by a body-wide administrator. */
const mayGiveAllSports = (w: Who, role: string, kind: string | null, scopeId: number | null) =>
  w.authority || (role === 'league_admin' && kind === 'org' && (w.grants ?? []).some(g => g.role === 'league_admin' && g.id === scopeId && g.sport == null));
/** The sports this person may give a role in (null = any). */
export const grantSports = (w: Who) => w.authority ? null : sportsOf(w);
/** May give the role, in this sport (null = every sport). */
export function canGrant(w: Who, role: string, kind: string | null, scopeId: number | null, sport: string | null = null) {
  if (!grantable(w).some(g => g.role === role && g.kind === kind && (kind === null || g.scopes.some(([id]) => id === scopeId)))) return false;
  if (!sportRole(role, kind)) return true;
  if (sport == null) return mayGiveAllSports(w, role, kind, scopeId);
  return inSports(grantSports(w), sport);
}
export function grantRole(w: Who, userId: number, role: string, kind: string | null, scopeId: number | null, sport: string | null = null) {
  if (!sportRole(role, kind)) sport = null;
  else if (sport == null && !mayGiveAllSports(w, role, kind, scopeId)) {
    // Only one sport to choose from: that one.
    const mine = grantSports(w);
    if (mine?.length === 1) sport = mine[0]; else throw new Error('choose the sport for this role.');
  }
  if (!canGrant(w, role, kind, scopeId, sport)) throw new Error(sport ? `You can't give that role in ${sportLabel(sport).toLowerCase()}.` : "You can't give that role.");
  if (one(`SELECT 1 AS k FROM user_roles WHERE user_id = ? AND role = ? AND COALESCE(scope_kind, '') = ? AND COALESCE(scope_id, 0) = ? AND COALESCE(sport, '') = ?`, userId, role, kind ?? '', scopeId ?? 0, sport ?? '')) return;
  run('INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at, created_by, sport) VALUES (?,?,?,?,?,?,?)', userId, role, scopeId, kind, nowIso(), w.email ?? w.name, sport);
}
export function removeRole(w: Who, roleId: number) {
  const r = one('SELECT * FROM user_roles WHERE id = ?', roleId);
  if (!r) return;
  if (!canGrant(w, r.role, r.scope_kind, r.scope_id, r.sport ?? null)) throw new Error("You can't remove that role.");
  run('DELETE FROM user_roles WHERE id = ?', roleId);
}
/** Plain-English label for a role row, e.g. "Team manager: DESS U14 Boys". */
export function roleLabel(r: any) {
  const scope = r.scope_kind === 'org' ? one('SELECT name FROM organisations WHERE id = ?', r.scope_id)?.name
    : r.scope_kind === 'club' ? one('SELECT name FROM clubs WHERE id = ?', r.scope_id)?.name
    : r.scope_kind === 'group' ? (o => o && `${o.short} ${o.name} (age group)`)(one('SELECT c.short, g.name FROM age_groups g JOIN clubs c ON c.id = g.club_id WHERE g.id = ?', r.scope_id))
    : r.scope_kind === 'team' ? (o => o && `${o.short} ${o.name}`)(one('SELECT c.short, t.name FROM club_teams t JOIN clubs c ON c.id = t.club_id WHERE t.id = ?', r.scope_id))
    : null;
  const sp = sportRole(r.role, r.scope_kind) ? ` (${r.sport ? sportLabel(r.sport) : r.role === 'league_admin' ? "all the body's sports" : 'all sports'})` : '';
  return `${ROLE_NAMES[r.role] ?? r.role}${scope ? `: ${scope}` : r.role === 'competition_manager' ? ': all competitions' : r.role === 'stats_analyst' || r.role === 'broadcaster' ? ': all matches' : ''}${sp}`;
}

// ---------- Sign-in pages ----------
export function loginPage(error = '', email = '', next = '') {
  return page('Sign in', html`<div class="signin">
    <h1>Sign in to manage</h1>
    <p>For league, club, team and referee managers.</p>
    <form class="card form" method="post" action="/login">
      ${error ? html`<p class="errbox">${error}</p>` : ''}
      ${next ? html`<input type="hidden" name="next" value="${next}">` : ''}
      <label>Email<input type="email" name="email" autocomplete="username" required autofocus value="${email}"></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
      <button>Sign in</button>
    </form>
    <p class="note"><a href="/login/forgot">Forgot your password?</a> · <a href="/admin/login">Sign in with the admin key</a></p></div>`, { active: '/admin' });
}
export const forgotPage = (sent = false) => page('Reset password', html`<div class="signin">
  <h1>Reset your password</h1>
  ${sent ? html`<p>If that email has an account, a reset link is on its way. It works for 1 hour.</p><p><a href="/login">Back to sign in</a></p>`
  : html`<form class="card form" method="post" action="/login/forgot"><label>Email<input type="email" name="email" required autofocus></label><button>Email me a reset link</button></form>`}
  </div>`, { active: '/admin' });
export function passwordPage(token: string, error = '') {
  const t = checkPasswordToken(token);
  if (!t) return page('Choose a password', html`<div class="signin"><h1>That link didn't work</h1><p>It has expired or has already been used.</p><p><a class="btn" href="/login/forgot">Get a new link</a></p></div>`);
  return page('Choose a password', html`<div class="signin">
    <h1>${t.purpose === 'invite' ? `Welcome, ${t.user.name}` : 'Choose a new password'}</h1>
    <p>Your sign-in email is <b>${t.user.email}</b>.</p>
    <form class="card form" method="post" action="/password">
      ${error ? html`<p class="errbox">${error}</p>` : ''}
      <input type="hidden" name="t" value="${token}">
      <label>Password (at least ${MIN_PASSWORD} characters)<input type="password" name="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required autofocus></label>
      <label>Same password again<input type="password" name="confirm" autocomplete="new-password" minlength="${MIN_PASSWORD}" required></label>
      <button>Save password and sign in</button>
    </form></div>`);
}

/** Demo and seed data: each official gets the sports of the matches they are appointed to (and rugby when none). */
export function syncOfficialSports() {
  const now = nowIso();
  for (const c of ['referee_id', 'ar1_id', 'ar2_id', 'fourth_official_id', 'fifth_official_id', 'coach_id'])
    run(`INSERT OR IGNORE INTO official_sports (official_id, sport, grade, created_at)
      SELECT DISTINCT f.${c}, CASE WHEN c.sport = 'other' THEN replace(lower(trim(COALESCE(c.sport_name, 'other'))), ' ', '-') ELSE c.sport END, NULL, ?
      FROM fixtures f JOIN competitions c ON c.id = f.competition_id WHERE f.${c} IS NOT NULL`, now);
  run(`INSERT OR IGNORE INTO official_sports (official_id, sport, grade, created_at) SELECT id, 'rugby', grade, ? FROM officials o WHERE NOT EXISTS (SELECT 1 FROM official_sports x WHERE x.official_id = o.id)`, now);
  run(`UPDATE official_sports SET grade = (SELECT grade FROM officials WHERE id = official_sports.official_id) WHERE sport = 'rugby' AND grade IS NULL`);
}
