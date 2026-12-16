import { enterSport, siteSport } from './sport.ts';
import * as dashboard from './dashboard.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import formbody from '@fastify/formbody';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { one, run, all, tx, nowIso } from './db.ts';
import { checkPin, createSession, lookupSession, revokeSession, createPairCode, claimPairCode } from './auth.ts';
import { validateEvent, PRESETS, JERSEY_COLOURS, type MatchEvent } from './ruleset.ts';
import { getFixture, listFixtures, rulesOf, sheet, summary, timeline, recorderRole, recorderId, type FixtureRow, isKnockout } from './derive.ts';
import { homePage, tablePage, bracketPage, disciplinePage, refereesPage, refereePage, matchPage, notFound } from './pages.ts';
import { refFrame, refLoginPage, refReportsPage, refReportPage, adminDisciplinePage, adminReportPage, saveReport, returnReport, reportPdf, reportsDue, cardById, type CardInfo } from './discipline.ts';
import { html, raw, fmtDateTime } from './html.ts';
import { advance } from './knockout.ts';
import { schedulePage, defaultSettings, settingsFromForm, applySchedule, eventComps, events as scheduleEvents, type Settings } from './schedule.ts';
import { saveQuickMatch, listQuick, quickRow, quickTimeline, quickTable, quickPageBody } from './quick.ts';
import { adminPage, withdrawalsBox, keyLoginPage, forbiddenPage, Forbidden, canSeeFixture, adminFixtures, adminFixture, adminCompetitions, adminCompetition, adminClubs, adminClub,
  adminPlayers, adminPlayer, adminTeams, adminTeam, adminReferees, adminReferee, adminBodies, adminPeople, adminPerson, actions } from './admin.ts';
import { requestMemberLink, useMemberLink, memberFor, endMemberSession, staffTeams, teamRole, answer, answerSelection, createAnnouncement, remindTeam, cancelAnnouncement,
  checkHia, addStandDown, clearStandDown, saveRoster, roster, entriesOf, clubTeam, addTeamStaff, removeTeamStaff, saveClubTeamSettings, matchCtx, askAvailability, saveSelection, startFromLast, publishTeam, sendMatchday, setShare, postMessage, type MatchCtx } from './community.ts';
import { teamLayout, flash, memberSignin, memberCheck, memberConfirm, memberProblem, memberHome, staffHome, teamPage, playerPage, idPage, matchPage as teamMatchPage, SW_JS, PUSH_JS, MANIFEST } from './teampages.ts';
import { pushPublicKey, savePush, dropPush } from './push.ts';
import { saveFitness, fitnessOf, fitnessTotals } from './fitness.ts';
import { type Who, canCast, usesCast, castOnly, homeFor, usesAdmin, AUTHORITY_KEY, whoForUser, hasAnyRole, userForSession, login as staffLogin, logout as staffLogout, SESSION_DAYS, emailPasswordLink, setPassword,
  ensureUser, grantRole, canGrant, removeRole, manageableComps, canComp, runsComps, loginPage, forgotPage, passwordPage, top, grantSports, refSports, sportOfComp, sportsOf, inSports, canOfficial, sportsOfOfficial, officialSportSql } from './staff.ts';
import { matchReportPdf } from './pdf.ts';
import { gateOn, setSetting, requestLink, useLink, viewerFor, endViewerSession, safeNext, signinPage, checkEmailPage, confirmLinkPage, linkProblemPage,
  adminContactsPage, contactsCsv, setBlocked, adminSettingsPage, saveLead, confirmLead, notifyLead } from './viewers.ts';
import { termsPage, privacyPage, deleteDataPage, contactEmail } from './legal.ts';
import { sendMatchReport } from './notify.ts';
import { startBackups } from './backup.ts';
import * as docs from './docs.ts';
import { createStreamKey, streamKeys, revokeStreamKey, keyEvent, liveState, pitchFixture, eventPitches, fixtureForEvent, eventState, overlayPage, providerLinks } from './live.ts';
import { expensesBody, officialExpensesBody, settingsBody as expenseSettingsBody, saveFeeRules, saveVenues, recordPayment, deletePayment, csv as expensesCsv, myDues, venueAddress, profileOf, saveProfile } from './expenses.ts';
import { voiceReady, voiceOn, setVoice, newHubKey, hubKeyOk, officialMode, joinInfo, canSwitchVoice, canListen, saveClip, clipFile, MAX_CLIP, type VoiceMode } from './voice.ts';
import { castHome, castSetup, castCrew, streamKit, castForbidden, castPage, setVideo, renewOverlayKey, fixtureOfKey, crewScopes, parseCrewScope, overlayKey, pitchMatch, noPitchMatch, camPage, castSigns, signsPrint } from './broadcast.ts';
import { canAppointStats } from './matchstats.ts';
import { addCamera, stopMyCamera, removeCamera, myCamera, screensVersion, startLiveCamera, liveBeat, watchInfo, liveReady } from './cameras.ts';
import { canStats, statsMatches, saveStats, deleteStat, statSummary, statsPayload, statsCsv } from './stats.ts';
import { overlaySettings } from './sponsors.ts';
import { sponsorsOf, sponsorBox, addSponsor, updateSponsor, moveSponsor, deleteSponsor, logoOf, logoUrl, saveOverlaySettings, overlayFeed } from './sponsors.ts';
import { saveHearing, recordOutcome, cancelHearing, notifyHearing, hearingBox, hearingChip, hearingsByEvent } from './hearings.ts';
import * as refdev from './refdev.ts';
import * as off from './officiating.ts';
import { recordsBody, recordBody, usesRecords } from './records.ts';
import { seasonLabel, siteSeasonStart, setSiteSeasonStart, currentSeason, seasonSpan, monthSelect } from './season.ts';
import { reportsBody, readFilter, canSeeReports, reportRolesForm, saveReportRoles } from './reports.ts';
import { unavailableDays, setUnavailable, AppointedError, notifyWithdrawal } from './availability.ts';
import { eventBySlug, tournamentPage, screenPage, screenKeyOk, screenKey, newScreenKey, slugOf } from './tournament.ts';
import { parseScope, itemsOf, daysOf, officials, withChoices, autoFill, saveAppointments, emailReferees, readOptions, appointmentsBody, type Scope } from './appointments.ts';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const ADMIN_KEY = process.env.ADMIN_KEY ?? 'change-me-admin';
if (process.env.NODE_ENV === 'production' && (ADMIN_KEY === 'change-me-admin' || ADMIN_KEY.length < 16)) {
  console.error('Refusing to start: set ADMIN_KEY in .env to a long random value (16+ characters) before running live.');
  process.exit(1);
}
if (ADMIN_KEY === 'change-me-admin') console.warn('ADMIN_KEY not set: using the default. Set it before going live.');

export const app = Fastify({ bodyLimit: 1_200_000, routerOptions: { ignoreDuplicateSlashes: true }, logger: { level: process.env.LOG_LEVEL ?? 'info' }, trustProxy: true });

// ---------- The installed Sport101 Officials app (iPhone/Android) ----------
// Its pages come from inside the app (capacitor://localhost on iPhone, https://localhost on Android) and call this
// server's /api. Sign-in is a bearer token, never a cookie, so allowing these origins exposes nothing else.
const APP_ORIGINS = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost', 'ionic://localhost']);
// Which sport the public site shows for this request: netball.sport101.ae shows netball, other addresses rugby.
app.addHook('onRequest', (req, _reply, done) => { enterSport(req.headers['x-forwarded-host'] as string ?? req.headers.host); done(); });
app.addHook('onRequest', (req, reply, done) => {
  const o = req.headers.origin;
  if (o && APP_ORIGINS.has(o) && req.url.startsWith('/api/')) {
    reply.header('Access-Control-Allow-Origin', o).header('Vary', 'Origin')
      .header('Access-Control-Allow-Headers', 'Authorization, Content-Type').header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS').header('Access-Control-Max-Age', '600');
  }
  done();
});
app.options('/api/*', (_req, reply) => reply.code(204).send());

await app.register(formbody);
await app.register(fastifyStatic, { root: join(root, 'static'), prefix: '/static/' });
await app.register(fastifyStatic, { root: join(root, 'ref'), prefix: '/ref/', decorateReply: false });
await app.register(fastifyStatic, { root: join(root, 'voice'), prefix: '/voice/', decorateReply: false });
await app.register(fastifyStatic, { root: join(root, 'stats'), prefix: '/stats/', decorateReply: false });
// The 4th official app: the referee app's files under /fourth/, with its own name, so it installs as a separate app.
{
  const refDir = join(root, 'ref');
  const types: Record<string, string> = { 'app.js': 'text/javascript', 'netball.js': 'text/javascript', 'basketball.js': 'text/javascript', 'football.js': 'text/javascript', 'cricket.js': 'text/javascript', 'app.css': 'text/css', 'icon.svg': 'image/svg+xml', 'sw.js': 'text/javascript' };
  const index = () => readFileSync(join(refDir, 'index.html'), 'utf8').replace('<title>Ref · Match Centre</title>', '<title>4th Official · Match Centre</title>');
  app.get('/fourth', (_req, reply) => reply.redirect('/fourth/'));
  app.get('/fourth/', (_req, reply) => reply.type('text/html').header('Cache-Control', 'no-cache').send(index()));
  app.get('/fourth/index.html', (_req, reply) => reply.type('text/html').header('Cache-Control', 'no-cache').send(index()));
  app.get('/fourth/manifest.webmanifest', (_req, reply) => reply.type('application/manifest+json').send({
    name: 'Rugby Match Centre – 4th Official', short_name: '4th Official', start_url: '/fourth/', scope: '/fourth/', display: 'standalone',
    orientation: 'any', background_color: '#0b1210', theme_color: '#0b1210', icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }] }));
  app.get<{ Params: { file: string } }>('/fourth/:file', (req, reply) => {
    const type = types[req.params.file];
    if (!type) return reply.code(404).send('Not found');
    return reply.type(type).header('Cache-Control', 'no-cache').send(readFileSync(join(refDir, req.params.file)));
  });
}

app.addHook('onSend', async (req, reply, payload) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'same-origin');
  // The overlay can be previewed inside the stream kit (our own page); everything else is never framed.
  reply.header('X-Frame-Options', req.url.startsWith('/overlay') ? 'SAMEORIGIN' : 'DENY');
  return payload;
});

const sendHtml = (reply: any, body: string | null, code = 200) =>
  body === null ? reply.code(404).type('text/html').send(notFound()) : reply.code(code).type('text/html').send(body);

// ---------- Who can see the public site ----------
// When email sign-in is switched on (Admin → Settings), the public pages need a signed-in viewer.
// The referee app, watches, referee reports and admin have their own sign-in and are never blocked here.
const GATED = /^\/($|t\/|table|bracket|discipline|referees|matches|api\/version|api\/fixtures\/\d+\/summary)/;
app.addHook('onRequest', async (req, reply) => {
  const path = req.url.split('?')[0];
  if (!GATED.test(path) || !gateOn()) return;
  // Match pages (and their short links and live updates) are open to anyone, so shared links work for everyone.
  if (/^\/(matches|m)\/\d+$/.test(path) || (path === '/api/version' && (req.query as any)?.f)) return;
  // A venue TV opens the big screen with its secret link instead of signing in.
  const q = req.query as any;
  const screen = /^\/t\/([^/]+)\/screen$/.exec(path);
  if (screen && screenKeyOk(eventBySlug(screen[1]), q?.k)) return;
  if (path === '/api/version' && q?.e && screenKeyOk(String(q.e), q?.k)) return;
  if (viewerFor(cookie(req, 'viewer')) || isAdmin(req) || isStaff(req)) return;
  if (path.startsWith('/api/')) return reply.code(401).send({ error: 'sign_in' });
  return reply.redirect(`/signin?next=${encodeURIComponent(req.url)}`);
});

// ---------- Public site ----------
app.get('/', (req, reply) => sendHtml(reply, homePage(req.query)));
app.get('/table', (req, reply) => sendHtml(reply, tablePage(req.query)));
app.get('/schools', (req, reply) => sendHtml(reply, dashboard.dashboardPage(req.query)));
app.get('/bracket', (req, reply) => sendHtml(reply, bracketPage(req.query)));
app.get<{ Params: { slug: string } }>('/t/:slug', (req, reply) => { const e = eventBySlug(req.params.slug); sendHtml(reply, e ? tournamentPage(e) : null); });
app.get<{ Params: { slug: string }; Querystring: any }>('/t/:slug/screen', (req, reply) => {
  const e = eventBySlug(req.params.slug);
  reply.header('Cache-Control', 'no-store');
  sendHtml(reply, e ? screenPage(e, req.query as any) : null);
});
app.get('/discipline', (req, reply) => sendHtml(reply, disciplinePage(req.query)));
app.get('/referees', (_req, reply) => sendHtml(reply, refereesPage()));
app.get<{ Params: { id: string } }>('/referees/:id', (req, reply) => sendHtml(reply, refereePage(Number(req.params.id))));
app.get<{ Params: { id: string } }>('/matches/:id', (req, reply) => sendHtml(reply, matchPage(Number(req.params.id))));
// Short link for sharing: the match page itself (so link previews read its title and score).
app.get<{ Params: { id: string } }>('/m/:id', (req, reply) => sendHtml(reply, matchPage(Number(req.params.id))));
app.get<{ Params: { id: string } }>('/matches/:id/report.pdf', async (req, reply) => {
  const f = getFixture(Number(req.params.id));
  if (!f) return sendHtml(reply, null);
  const pdf = await matchReportPdf(f.id)!;
  const name = `${f.kickoff.slice(0, 10)} ${f.home} v ${f.away}.pdf`.replace(/[^\w .-]/g, '');
  return reply.type('application/pdf').header('Content-Disposition', `inline; filename="${name}"`).send(pdf);
});
app.get<{ Params: { id: string } }>('/api/fixtures/:id/summary', (req, reply) => {
  const f = getFixture(Number(req.params.id));
  if (!f) return reply.code(404).send({ error: 'not_found' });
  const s = summary(f);
  return { id: f.id, status: f.status, home: f.home, away: f.away, score: [s.home, s.away], tries: [s.homeTries, s.awayTries] };
});
app.get('/healthz', () => ({ ok: true }));
app.get('/terms', (_req, reply) => sendHtml(reply, termsPage()));
app.get('/privacy', (_req, reply) => sendHtml(reply, privacyPage()));
app.get('/delete-data', (_req, reply) => sendHtml(reply, deleteDataPage()));

// ---------- Email sign-in for viewers ----------
const hits = new Map<string, number[]>();
/** Simple rate limit: at most `max` attempts per key in the window. */
function limited(key: string, max: number, windowMs: number) {
  const now = Date.now(), recent = (hits.get(key) ?? []).filter(t => now - t < windowMs);
  recent.push(now); hits.set(key, recent);
  return recent.length > max;
}
const baseUrl = (req: any) => process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : `${req.protocol}://${req.headers.host}`);
app.get<{ Querystring: { next?: string } }>('/signin', (req, reply) => {
  if (viewerFor(cookie(req, 'viewer'))) return reply.redirect(safeNext(req.query.next));
  return sendHtml(reply, signinPage({ next: req.query.next }));
});
app.post<{ Body: Record<string, string> }>('/signin', async (req, reply) => {
  const b = req.body ?? {}, email = String(b.email ?? '').trim().toLowerCase();
  const again = (error: string, code = 400) => sendHtml(reply, signinPage({ next: b.next, error, email, role: b.role }), code);
  // Generous per network (a whole stadium may share one), strict per email address.
  if (limited(`signin|${req.ip}`, 60, 15 * 60_000) || limited(`signin|${email}`, 5, 15 * 60_000)) return again('Too many attempts. Please wait a few minutes and try again.', 429);
  try { await requestLink(b, baseUrl(req)); }
  catch (e: any) {
    if (e?.$metadata || (e?.name && e.name !== 'Error')) { req.log.error(e); return again("We couldn't send the email just now. Please try again in a minute.", 503); }
    return again(e.message);
  }
  return sendHtml(reply, checkEmailPage(email));
});
app.get<{ Querystring: { t?: string } }>('/signin/link', (req, reply) => sendHtml(reply, confirmLinkPage(String(req.query.t ?? ''))));
app.post<{ Body: { t?: string } }>('/signin/link', (req, reply) => {
  try {
    const { session, next } = useLink(String(req.body?.t ?? ''));
    reply.header('Set-Cookie', `viewer=${session}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${180 * 86400}${secure}`);
    return reply.redirect(safeNext(next));
  } catch (e: any) { return sendHtml(reply, linkProblemPage(e.message), 400); }
});
app.post('/signout', (req, reply) => {
  const t = cookie(req, 'viewer'); if (t) endViewerSession(t);
  reply.header('Set-Cookie', 'viewer=; Path=/; Max-Age=0'); return reply.redirect('/signin');
});

// Enquiries from the marketing site (sport101.net). A plain form post, then back to its thank-you page.
const MARKETING = process.env.MARKETING_URL ?? 'https://sport101.net';
app.post<{ Body: Record<string, string> }>('/interest', (req, reply) => {
  if (limited(`interest|${req.ip}`, 10, 60 * 60_000)) return reply.redirect(`${MARKETING}/?error=busy#contact`);
  // Spam checks, with no puzzle for people: a hidden field only bots fill in, a form sent within 3 seconds of opening
  // (the page's script stamps when it opened), and limits per network. Bots are shown the thank-you page but nothing is kept.
  const opened = Number(req.body?.t), stamped = Number.isFinite(opened) && opened > 0;
  if (stamped && Date.now() - opened < 3000) return reply.redirect(`${MARKETING}/thanks.html`);
  try {
    const lead = saveLead(req.body);
    if (lead) {
      // The thank-you email goes only when the page's script ran and to each address at most twice a day, so the form can't be used to email strangers.
      if (stamped && !limited(`lead-mail|${lead.email}`, 2, 24 * 3600_000)) confirmLead(lead).catch(e => console.error('Enquiry thank-you email failed:', e));
      notifyLead(lead, baseUrl(req)).catch(e => console.error('Enquiry notice email failed:', e));
    }
    return reply.redirect(`${MARKETING}/thanks.html`);
  } catch { return reply.redirect(`${MARKETING}/?error=email#contact`); }
});
// A fingerprint of what the public pages show; changes whenever the referee records or submits anything.
app.get<{ Querystring: { f?: string; c?: string; e?: string } }>('/api/version', (req, reply) => {
  reply.header('Cache-Control', 'no-store');
  const where = req.query.f ? 'f.id = ?' : req.query.e ? 'f.competition_id IN (SELECT id FROM competitions WHERE event = ?)' : 'f.competition_id = ?';
  const id = req.query.e ? String(req.query.e) : Number(req.query.f ?? req.query.c ?? 0);
  const r = one(`SELECT COUNT(e.id) AS n, MAX(e.received_at) AS last,
      (SELECT GROUP_CONCAT(f2.id || f2.status || COALESCE(f2.submitted_at, '') || f2.kickoff) FROM fixtures f2
        WHERE ${where.replace('f.', 'f2.')}) AS fx
    FROM fixtures f LEFT JOIN match_events e ON e.fixture_id = f.id WHERE ${where}`, id, id);
  return { v: `${r?.n}|${r?.last}|${r?.fx}${req.query.f ? `|${screensVersion(Number(req.query.f))}|${one(`SELECT COUNT(*) || ':' || COALESCE(MAX(received_at), '') AS v FROM match_stats WHERE fixture_id = ? AND deleted_at IS NULL`, Number(req.query.f))?.v}` : ''}` };
});

// ---------- Referee API (phone app + watch) ----------
const bearer = (req: any) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || undefined;
function official(req: any, reply: any) {
  const s = lookupSession(bearer(req));
  if (!s?.officialId) { reply.code(401).send({ error: 'unauthorised' }); return undefined; }
  return s.officialId;
}

const attempts = new Map<string, number[]>();
function throttled(key: string) {
  const now = Date.now(), recent = (attempts.get(key) ?? []).filter(t => now - t < 15 * 60_000);
  attempts.set(key, recent);
  return recent.length >= 6;
}

app.post<{ Body: { email?: string; pin?: string } }>('/api/login', (req, reply) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const key = `${email}|${req.ip}`;
  if (throttled(key)) return reply.code(429).send({ error: 'too_many_attempts' });
  const o = one('SELECT * FROM officials WHERE email = ?', email);
  if (!o || !checkPin(String(req.body?.pin ?? ''), o.pin_hash)) {
    attempts.get(key)!.push(Date.now());
    return reply.code(401).send({ error: 'bad_credentials' });
  }
  const { token, expires } = createSession({ officialId: o.id, label: 'phone', days: 90 });
  return { token, expires, official: { id: o.id, name: o.name } };
});
app.post('/api/logout', (req) => { const t = bearer(req); if (t) revokeSession(t); return { ok: true }; });
app.get('/api/me', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  return one('SELECT id, name, email, grade FROM officials WHERE id = ?', id);
});
app.post('/api/pair', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  return { code: createPairCode(id), expiresInSeconds: 600 };
});
app.post<{ Body: { code?: string } }>('/api/pair/claim', (req, reply) => {
  if (throttled(`pair|${req.ip}`)) return reply.code(429).send({ error: 'too_many_attempts' });
  const s = claimPairCode(String(req.body?.code ?? ''));
  if (!s) { attempts.get(`pair|${req.ip}`)!.push(Date.now()); return reply.code(401).send({ error: 'bad_code' }); }
  const o = one('SELECT id, name FROM officials WHERE id = ?', s.officialId);
  return { token: s.token, expires: s.expires, official: o };
});

// Everything a device needs to run a match offline.
// The referee app lists the matches you referee; the 4th official app (?as=fourth) those where you are 4th official.
// A watch only gets matches the referee records: when a 4th official records, the watch stays out of it.
app.get<{ Querystring: { as?: string } }>('/api/fixtures', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  const watch = lookupSession(bearer(req))?.label === 'watch';
  const since = new Date(Date.now() - 3 * 86400_000).toISOString();
  const fourth = req.query.as === 'fourth';
  // The phone also lists matches where you are an assistant referee (for information: the referee or 4th official records).
  // The 4th official app lists matches where you are 4th or 5th official; the watch only those the referee records.
  const refRecords = `COALESCE(f.recorded_by, CASE WHEN f.fourth_official_id IS NOT NULL THEN 'fourth' ELSE 'referee' END) = 'referee'`;
  // Watches only know rugby: netball matches are recorded on the phone app.
  const who = fourth ? '(f.fourth_official_id = ? OR f.fifth_official_id = ?)' : watch ? `f.referee_id = ? AND ${refRecords} AND c.sport = 'rugby'` : '(f.referee_id = ? OR f.ar1_id = ? OR f.ar2_id = ? OR f.coach_id = ?)';
  const ids = watch ? [id] : fourth ? [id, id] : [id, id, id, id];
  return listFixtures(`${who} AND (f.status != 'submitted' OR f.kickoff >= ?)`, ...ids, since).map(f => ({
    id: f.id, kickoff: f.kickoff, venue: f.venue, ...(watch ? {} : { venueAddress: venueAddress(f.venue), voice: !!(f as any).voice_on && voiceReady() }), status: f.status, competition: `${f.competition} ${f.season}`,
    role: fourth ? (f.fourth_official_id === id ? 'fourth' : 'fifth') : f.referee_id === id ? 'referee' : f.ar1_id === id ? 'ar1' : f.ar2_id === id ? 'ar2' : 'coach',
    recordedBy: recorderRole(f), recorderName: [f.referee, f.fourth_official, f.fifth_official].at(['referee', 'fourth', 'fifth'].indexOf(recorderRole(f))),
    referee: f.referee, fourthOfficial: f.fourth_official, fifthOfficial: f.fifth_official, ar1: f.ar1, ar2: f.ar2, coach: f.coach,
    home: { name: f.home, short: f.home_short, colour: f.home_colour, sheet: sheet(f.id, f.home_team_id).map(p => ({ shirt: p.shirt, name: p.player_name, starter: !!p.starter })) },
    away: { name: f.away, short: f.away_short, colour: f.away_colour, sheet: sheet(f.id, f.away_team_id).map(p => ({ shirt: p.shirt, name: p.player_name, starter: !!p.starter })) },
    rules: rulesOf(f), knockout: isKnockout(f),   // extra time and golden try only in knockout matches
    presets: PRESETS,
    colours: JERSEY_COLOURS.map(([name, hex]) => ({ name, hex })),
    recorder: f.recorder_device,   // device recording this match, if any; others are refused
    eventsOnServer: (one<{ n: number }>('SELECT COUNT(*) AS n FROM match_events WHERE fixture_id = ?', f.id)!.n),
    ...(watch ? {} : { answer: off.answerOf(f, id), gamePlan: refdev.planStatus(f.id, id), reviewShared: f.referee_id === id && !!f.coach_id && !!refdev.reviewOf(f.id, f.coach_id)?.shared_at }),
  }));
});

// Garmin watches (Connect IQ): little memory, and every request goes through the phone's Garmin Connect app, so the
// answer must be a small JSON object. The matches the referee records, without team sheets (fetched per match: /sheet).
const slimRules = (r: any) => ({ format: r.format, periods: r.periods, periodMinutes: r.periodMinutes, conversionSeconds: r.conversionSeconds,
  penaltyKickSeconds: r.penaltyKickSeconds ?? 60, extraTimeMinutes: r.extraTimeMinutes ?? (r.format === '7s' ? 5 : 10), scoring: r.scoring,
  hiaMinutes: r.hiaMinutes ?? 12, bloodMinutes: r.bloodMinutes ?? 15,
  cards: Object.fromEntries(Object.entries(r.cards ?? {}).map(([k, c]: [string, any]) => [k, { label: c.label, minutes: c.minutes ?? null }])) });
app.get('/api/watch/fixtures', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  const since = new Date(Date.now() - 3 * 86400_000).toISOString();
  const refRecords = `COALESCE(f.recorded_by, CASE WHEN f.fourth_official_id IS NOT NULL THEN 'fourth' ELSE 'referee' END) = 'referee'`;
  const list = listFixtures(`f.referee_id = ? AND ${refRecords} AND c.sport = 'rugby' AND f.status != 'submitted' AND f.kickoff >= ?`, id, since).slice(0, 12);
  const o = one('SELECT name FROM officials WHERE id = ?', id);
  return { official: o?.name ?? '', presets: { '15s': slimRules(PRESETS['15s']), '7s': slimRules(PRESETS['7s']) }, fixtures: list.map(f => ({
    id: f.id, kickoff: f.kickoff, venue: f.venue ?? '', status: f.status, competition: f.competition,
    home: { name: f.home, short: f.home_short ?? '', colour: f.home_colour ?? '' }, away: { name: f.away, short: f.away_short ?? '', colour: f.away_colour ?? '' },
    rules: slimRules(rulesOf(f)), recorder: f.recorder_device ?? '', ko: isKnockout(f) })) };   // ko: extra time only in knockout matches
});

// A Garmin's team sheets, fetched once per match when it is opened (kept out of the match list to save memory):
// [shirt, short name, 1 = starter] per team, e.g. [10, "A. Kassem", 1].
app.get<{ Params: { id: string } }>('/api/watch/fixtures/:id/sheet', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  const f = getFixture(Number(req.params.id));
  if (!f || f.referee_id !== oid) return reply.code(404).send({ error: 'not_found' });
  const short = (n: string) => { const w = String(n ?? '').trim().split(/\s+/); return (w.length > 1 ? `${w[0][0]}. ${w.at(-1)}` : w[0] ?? '').slice(0, 16); };
  const side = (team: number) => sheet(f.id, team).map(p => [p.shirt, short(p.player_name), p.starter ? 1 : 0]);
  return { home: side(f.home_team_id), away: side(f.away_team_id) };
});

/** Who records a match: the 4th official when one is appointed, otherwise the referee. */
const recorderOf = (f: FixtureRow) => recorderId(f);
/** The 4th official while the 5th official records: they enter replacements only. */
const repsOfficial = (f: FixtureRow) => recorderRole(f) === 'fifth' && f.fourth_official_id ? f.fourth_official_id : null;

// The match as the server has it, for an official who doesn't record it (the 4th official in replacements mode):
// the clock, and the scores, cards and replacements entered by others.
app.get<{ Params: { id: string } }>('/api/fixtures/:id/state', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  const f = getFixture(Number(req.params.id));
  if (!f || ![f.referee_id, f.ar1_id, f.ar2_id, f.fourth_official_id, f.fifth_official_id, f.coach_id].includes(oid)) return reply.code(404).send({ error: 'not_found' });
  const tl = timeline(f), last = tl.at(-1);
  const marker = [...tl].reverse().find(e => ['period_start', 'clock_resume', 'clock_pause', 'period_end', 'match_end'].includes(e.type));
  const mine = new Set(all('SELECT id FROM match_events WHERE fixture_id = ? AND official_id = ?', f.id, oid).map(r => r.id));
  const periodLens: number[] = [];
  for (const e of tl) if (e.type === 'period_end') periodLens[e.period - 1] = e.clockMs;
  return { status: f.status, period: last?.period ?? 0, ms: last?.clockMs ?? 0, at: last?.at ?? null,
    running: f.status === 'live' && !!marker && ['period_start', 'clock_resume'].includes(marker.type), ended: tl.some(e => e.type === 'match_end'), periodLens,
    events: tl.filter(e => ['score', 'card', 'sub'].includes(e.type) && !mine.has(e.id)).map(e => ({ id: e.id, type: e.type, team: e.team, player: e.player, data: e.data, period: e.period, clockMs: e.clockMs, at: e.at })) };
});

// What the official is owed: this season's fees, all-time balance, payments.
app.get('/api/dues', (req, reply) => { const id = official(req, reply); if (!id) return; return myDues(id); });
// The referee's fitness for a match, from their watch after full time (sending again replaces it).
app.post<{ Params: { id: string } }>('/api/fixtures/:id/fitness', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  try { saveFitness(id, Number(req.params.id), req.body); return { ok: true }; }
  catch (e: any) { return reply.code(e.status ?? 400).send({ error: e.message }); }
});
app.get('/api/fitness', (req, reply) => { const id = official(req, reply); if (!id) return; const rows = fitnessOf(id); return { matches: rows, totals: fitnessTotals(rows) }; });
// My profile: the official keeps their own contact details and home address (the home emirate sets in/out-of-Emirate fees).
app.get('/api/profile', (req, reply) => { const id = official(req, reply); if (!id) return; return { ...profileOf(id), certs: docs.certsDue(id) }; });
app.post('/api/profile', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  try { return saveProfile(id, req.body); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
});

// Availability: the referee marks the days they can't referee (every other day they are available).
app.get<{ Querystring: { from?: string; to?: string } }>('/api/availability', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  return { unavailable: unavailableDays(id, req.query.from, req.query.to) };
});
// Marking time that clashes with an appointment answers 409 with the matches; resending with confirm: true
// takes the official off those matches and emails the referee managers.
app.post<{ Body: { from?: string; to?: string; unavailable?: boolean; note?: string; fromTime?: string; toTime?: string; confirm?: boolean } }>('/api/availability', (req, reply) => {
  const id = official(req, reply); if (!id) return;
  const b = req.body ?? {};
  try {
    const r = setUnavailable(id, String(b.from ?? ''), String(b.to || b.from || ''), { unavailable: b.unavailable !== false, note: b.note,
      fromTime: b.fromTime || undefined, toTime: b.toTime || undefined, confirm: !!b.confirm, by: 'official' });
    if (r.withdrawn.length) setImmediate(() => notifyWithdrawal(id, r.withdrawn, String(b.note ?? '').trim() || null, baseUrl(req), e => req.log.error(e)));
    return { ok: true, unavailable: unavailableDays(id), withdrawn: r.withdrawn.length };
  } catch (e: any) {
    if (e instanceof AppointedError) return reply.code(409).send({ error: 'appointed', clashes: e.clashes.map(c => ({ kickoff: new Date(c.start).toISOString(), label: c.label, role: c.role })) });
    return reply.code(400).send({ error: e.message });
  }
});

// Idempotent batch upload: a device may resend anything it is unsure about.
app.post<{ Params: { id: string }; Body: { events?: MatchEvent[] } }>('/api/fixtures/:id/events', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  const f = getFixture(Number(req.params.id));
  if (!f) return reply.code(404).send({ error: 'not_found' });
  // Replacements mode: when the 5th official records, the 4th official enters replacements (and undoes their own).
  const repsOnly = repsOfficial(f) === oid;
  if (recorderOf(f) !== oid && !repsOnly) return reply.code(403).send({ error: [f.referee_id, f.fourth_official_id, f.fifth_official_id].includes(oid) ? `recorded_by_${recorderRole(f)}${recorderRole(f) === 'referee' ? '' : '_official'}` : 'not_your_fixture' });
  const events = Array.isArray(req.body?.events) ? req.body!.events!.slice(0, 500) : [];
  const rules = rulesOf(f);
  const accepted: string[] = [], rejected: { id: string; reason: string }[] = [];
  if (f.status === 'submitted') {
    // Already-stored events are still acknowledged so the device can clear its queue.
    for (const e of events) {
      const known = e?.id && one('SELECT 1 AS k FROM match_events WHERE id = ? AND fixture_id = ?', e.id, f.id);
      known ? accepted.push(e.id) : rejected.push({ id: String(e?.id), reason: 'match_submitted' });
    }
    return { accepted, rejected, status: f.status };
  }
  const received = nowIso();
  let recorder = f.recorder_device;
  tx(() => {
    for (const e of events) {
      const bad = validateEvent({ ...e, data: e?.data ?? {} }, rules);
      if (bad) { rejected.push({ id: String(e?.id), reason: `invalid_${bad}` }); continue; }
      const device = String(e.deviceId ?? 'unknown').slice(0, 64);
      if (repsOnly) {
        const own = (e.type === 'void' || e.type === 'retime') && one('SELECT 1 AS k FROM match_events WHERE id = ? AND fixture_id = ? AND official_id = ? AND type = ?', String(e.data?.target), f.id, oid, 'sub');
        if (e.type !== 'sub' && !(e.type === 'note' && e.data?.kind === 'uncontested') && !own) { rejected.push({ id: String(e?.id), reason: 'replacements_only' }); continue; }
      }
      // One recorder per match: the first device to record owns it; others would double-count.
      else if (!recorder) { recorder = device; run('UPDATE fixtures SET recorder_device = ? WHERE id = ?', device, f.id); }
      else if (device !== recorder) { rejected.push({ id: String(e?.id), reason: 'other_device' }); continue; }
      // A changed time: only for a scoring or match event of this match (not the clock's own events), and the old time is kept in the log.
      let data = e.data ?? {};
      if (e.type === 'retime') {
        const t = one('SELECT type, clock_ms FROM match_events WHERE id = ? AND fixture_id = ?', String(data.target), f.id);
        if (t && ['setup', 'period_start', 'period_end', 'clock_pause', 'clock_resume', 'void', 'retime', 'match_end'].includes(t.type)) { rejected.push({ id: String(e?.id), reason: 'cannot_retime' }); continue; }
        if (t) data = { ...data, from: t.clock_ms };
      }
      const ins = run(`INSERT OR IGNORE INTO match_events (id, fixture_id, seq, type, team, player, data, period, clock_ms, at, device_id, official_id, received_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        e.id, f.id, e.seq, e.type, e.team ?? null, e.player ?? null, JSON.stringify(data), e.period, Math.round(e.clockMs),
        e.at, String(e.deviceId ?? 'unknown').slice(0, 64), oid, received);
      // Apply the new time to the stored event (every page and report reads it); a retime that arrived first applies when its target does.
      if (ins.changes) {
        if (e.type === 'retime') run('UPDATE match_events SET clock_ms = ? WHERE id = ? AND fixture_id = ?', Math.round(Number(data.clockMs)), String(data.target), f.id);
        else { const r = one(`SELECT data FROM match_events WHERE fixture_id = ? AND type = 'retime' AND json_extract(data, '$.target') = ? ORDER BY seq DESC LIMIT 1`, f.id, e.id);
          if (r) run('UPDATE match_events SET clock_ms = ? WHERE id = ?', Math.round(Number(JSON.parse(r.data).clockMs)), e.id); }
      }
      accepted.push(e.id);
    }
    if (accepted.length && f.status === 'scheduled' && !repsOnly) run(`UPDATE fixtures SET status = 'live' WHERE id = ?`, f.id);
  });
  const s = summary(getFixture(f.id)!);
  return { accepted, rejected, status: f.status === 'scheduled' && accepted.length ? 'live' : f.status, score: [s.home, s.away], recorder };
});

// Unscheduled matches: recorded on the watch with no fixture, uploaded whole at full time. Private to the referee.
app.post<{ Body: any }>('/api/quick-matches', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  const r = saveQuickMatch(oid, req.body ?? {});
  if ('error' in r) return reply.code(400).send(r);
  return { ok: true, id: r.id };
});
app.get('/api/quick-matches', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  return listQuick(oid).map(({ official_id, referee, ...q }: any) => q);
});
app.get<{ Params: { id: string } }>('/api/quick-matches/:id', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  const q = quickRow(Number(req.params.id));
  if (!q || q.official_id !== oid) return reply.code(404).send({ error: 'not_found' });
  const { official_id, referee, ...rest } = q;
  return { ...rest, timeline: quickTimeline(q.id) };
});

app.post<{ Params: { id: string }; Body: { notes?: string; expectedEvents?: number; manual?: boolean } }>('/api/fixtures/:id/submit', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  const f = getFixture(Number(req.params.id));
  if (!f) return reply.code(404).send({ error: 'not_found' });
  if (recorderOf(f) !== oid) return reply.code(403).send({ error: [f.referee_id, f.fourth_official_id, f.fifth_official_id].includes(oid) ? `recorded_by_${recorderRole(f)}${recorderRole(f) === 'referee' ? '' : '_official'}` : 'not_your_fixture' });
  const stored = one<{ n: number }>('SELECT COUNT(*) AS n FROM match_events WHERE fixture_id = ?', f.id)!.n;
  const expected = Number(req.body?.expectedEvents ?? 0);
  if (expected > stored) return reply.code(409).send({ error: 'events_missing', stored, expected });
  // A result entered after the match (no live timeline) is marked so the match page and PDF say so.
  const manual = !!req.body?.manual || one(`SELECT 1 AS k FROM match_events WHERE fixture_id = ? AND type = 'setup' AND json_extract(data, '$.manual') = 1`, f.id) != null;
  run(`UPDATE fixtures SET status = 'submitted', submitted_at = ?, referee_notes = ?, manual_entry = ? WHERE id = ?`,
    nowIso(), String(req.body?.notes ?? '').slice(0, 4000) || null, manual ? 1 : 0, f.id);
  const s = summary(getFixture(f.id)!);
  // Email the report to the team, club, league and referee managers, without holding up the referee.
  try { advance(f.competition_id); } catch (e) { req.log.error(e); }   // knockout matches waiting on this result
  setImmediate(() => { sendMatchReport(f.id, baseUrl(req), e => req.log.error(e)); });
  return { ok: true, score: [s.home, s.away], reportUrl: `/matches/${f.id}/report.pdf` };
});

// ---------- Admin ----------
const cookie = (req: any, name: string) =>
  String(req.headers.cookie ?? '').split(/;\s*/).map((c: string) => c.split('=')).find(([k]: string[]) => k === name)?.[1];
const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
const isAdmin = (req: any) => !!lookupSession(cookie(req, 'admin'))?.admin;
/** Who is signed in to the admin: the admin key (authority), or a staff account with roles. */
function whoFor(req: any): Who | undefined {
  if (isAdmin(req)) return AUTHORITY_KEY;
  const uid = userForSession(cookie(req, 'staff'));
  return uid ? whoForUser(uid) : undefined;
}
const isStaff = (req: any) => !!whoFor(req);
function guard(req: any, reply: any): Who | undefined {
  const w = whoFor(req);
  if (w && hasAnyRole(w)) return w;
  reply.redirect(w ? `/login?msg=${encodeURIComponent('Your account has no roles yet. Ask whoever invited you to add one.')}` : `/login?next=${encodeURIComponent(req.url)}`);
  return undefined;
}
const framed = (w: Who) => (t: string, a: string, b: any, m?: string) => adminPage(t, a, b, m, w);

// Staff sign-in: email and password.
// After signing in: back to the admin page or app that sent them here (only our own pages).
const staffNext = (n: unknown) => { const s = safeNext(n); return /^\/(admin|stats|broadcast|team)(\/|$|\?)/.test(s) ? s : '/admin'; };
/** Where someone lands after signing in with no page to go back to: Broadcast for the broadcast crew, else the admin. */
const landing = (uid: number | undefined) => { const w = uid ? whoForUser(uid) : undefined; return w ? homeFor(w) : '/admin'; };
app.get<{ Querystring: { msg?: string; next?: string } }>('/login', (req, reply) => sendHtml(reply, loginPage(req.query.msg, '', req.query.next ? staffNext(req.query.next) : '')));
app.post<{ Body: { email?: string; password?: string; next?: string } }>('/login', (req, reply) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (limited(`login|${email}`, 6, 15 * 60_000) || limited(`login|${req.ip}`, 30, 15 * 60_000)) return sendHtml(reply, loginPage('Too many attempts. Try again in 15 minutes.', email, req.body?.next ? staffNext(req.body.next) : ''), 429);
  const token = staffLogin(email, String(req.body?.password ?? ''));
  if (!token) return sendHtml(reply, loginPage('Email or password not recognised.', email, req.body?.next ? staffNext(req.body.next) : ''), 401);
  reply.header('Set-Cookie', `staff=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  return reply.redirect(req.body?.next ? staffNext(req.body.next) : landing(userForSession(token)));
});
app.get('/login/forgot', (_req, reply) => sendHtml(reply, forgotPage()));
app.post<{ Body: { email?: string } }>('/login/forgot', async (req, reply) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!limited(`forgot|${email}`, 3, 60 * 60_000) && !limited(`forgot|${req.ip}`, 20, 60 * 60_000)) {
    const u = one('SELECT id FROM users WHERE email = ? AND active = 1', email);
    if (u) { const r = await emailPasswordLink(u.id, 'reset', baseUrl(req)); if (!r.sent) req.log.error(r.error); }
  }
  return sendHtml(reply, forgotPage(true));   // same answer either way: doesn't reveal who has an account
});
app.get<{ Querystring: { t?: string } }>('/password', (req, reply) => sendHtml(reply, passwordPage(String(req.query.t ?? ''))));
app.post<{ Body: Record<string, string> }>('/password', (req, reply) => {
  const t = String(req.body?.t ?? '');
  try {
    const uid = setPassword(t, req.body?.password, req.body?.confirm);
    const u = one('SELECT email FROM users WHERE id = ?', uid);
    const token = staffLogin(u.email, req.body.password)!;
    reply.header('Set-Cookie', `staff=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
    return reply.redirect(landing(uid));
  } catch (e: any) { return sendHtml(reply, passwordPage(t, e.message), 400); }
});

app.get('/admin/login', (_req, reply) => sendHtml(reply, keyLoginPage()));
app.post<{ Body: { key?: string } }>('/admin/login', (req, reply) => {
  if (throttled(`admin|${req.ip}`)) return sendHtml(reply, keyLoginPage('Too many attempts. Try again in 15 minutes.'), 429);
  if (req.body?.key !== ADMIN_KEY) { attempts.get(`admin|${req.ip}`)!.push(Date.now()); return sendHtml(reply, keyLoginPage('That key is not right.'), 401); }
  const { token } = createSession({ admin: true, label: 'admin', days: 7 });
  reply.header('Set-Cookie', `admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${7 * 86400}${secure}`);
  return reply.redirect('/admin');
});
app.post('/admin/logout', (req, reply) => {
  const a = cookie(req, 'admin'); if (a) revokeSession(a);
  const s = cookie(req, 'staff'); if (s) staffLogout(s);
  reply.header('Set-Cookie', 'admin=; Path=/; Max-Age=0'); reply.header('Set-Cookie', 'staff=; Path=/; Max-Age=0');
  return reply.redirect('/');
});
app.get('/admin', (req, reply) => { const w = guard(req, reply); if (w) { const h = homeFor(w); reply.redirect(h === '/admin' ? '/admin/fixtures' : h); } });

// The full-names match report: for anyone managing either team or the competition.
app.get<{ Params: { id: string } }>('/admin/fixtures/:id/report.pdf', async (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const f = getFixture(Number(req.params.id));
  if (!f) return sendHtml(reply, null);
  if (!canSeeFixture(w, f) || !canSeeReports(w)) return sendHtml(reply, forbiddenPage(w), 403);
  const pdf = await matchReportPdf(f.id, { fullNames: true })!;
  const name = `${f.kickoff.slice(0, 10)} ${f.home} v ${f.away} (full names).pdf`.replace(/[^\w .()-]/g, '');
  return reply.type('application/pdf').header('Content-Disposition', `inline; filename="${name}"`).header('Cache-Control', 'no-store').send(pdf);
});

// Admin pages. Each checks the person's role; "only" limits a page to certain roles.
type Q = { Querystring: Record<string, string>; Params: { id: string; cid: string } };
const league = (w: Who) => top(w) || w.leagueOrgs.length > 0;
const comps = (w: Who) => runsComps(w);
function view(path: string, render: (req: any, w: Who) => string | null, only?: (w: Who) => boolean) {
  app.get<Q>(path, (req, reply) => {
    const w = guard(req, reply); if (!w) return;
    if (only && !only(w)) return sendHtml(reply, forbiddenPage(w), 403);
    sendHtml(reply, render(req, w));
  });
}
/** Which cards this person may see in Discipline. */
function cardFilter(w: Who) {
  if (w.authority) return () => true;
  const refSp = w.refManager ? refSports(w) : [];   // referee managers: every card in their sport(s)
  if (refSp === null) return () => true;
  const comps = manageableComps(w);
  const bySport = (c: CardInfo) => refSp.length > 0 && refSp.includes(sportOfComp(c.fixture.competition_id));
  // League bodies: every card in their competitions. Club administrators: cards in their club's matches.
  // Team managers: cards shown to their own players.
  return (c: CardInfo) => bySport(c) || comps.includes(c.fixture.competition_id) || [c.fixture.home_team_id, c.fixture.away_team_id].some(e => w.clubs.includes(one('SELECT club_id FROM teams WHERE id = ?', e)?.club_id))
    || (w.teamIds.length > 0 && w.teamIds.includes(one('SELECT club_team_id FROM teams WHERE id = ?', c.teamId)?.club_team_id));
}
const disciplineOk = (w: Who) => league(w) || w.refManager || w.clubs.length > 0 || w.teamIds.length > 0;
const hearingCol = (w: Who) => { const hs = hearingsByEvent(); return { label: 'Hearing', cell: (c: CardInfo) => hearingChip(c, hs.get(c.eventId)) }; };
view('/admin/fixtures', (r, w) => adminFixtures(w, r.query));
view('/admin/fixtures/:id', (r, w) => adminFixture(w, Number(r.params.id), r.query.msg));
view('/admin/competitions', (r, w) => adminCompetitions(w, r.query.msg), comps);
view('/admin/competitions/:id', (r, w) => adminCompetition(w, Number(r.params.id), r.query.msg), comps);
// Event schedule: all competitions of one event on shared pitches. Preview renders; Apply saves.
const scheduleView = (w: Who, event: string | undefined, settings: Settings | null, preview: boolean, msg?: string) => {
  if (!event) return adminPage('Event schedules', '/admin/schedule', html`<p class="crumb"><a href="/admin/competitions">← Competitions</a></p><h1>Event schedules</h1>
    <p class="note">Schedule every competition of an event together on shared pitches. Give competitions an event name (e.g. "Dubai 7s Youth 2027") on their edit page first.</p>
    ${scheduleEvents().length ? html`<ul class="links">${scheduleEvents().map(e => html`<li><a href="/admin/schedule?event=${encodeURIComponent(e.event)}">${e.event}</a> <small>${e.n} competitions</small></li>`)}</ul>` : html`<p class="empty">No events yet.</p>`}`, msg, w);
  const comps = eventComps(event);
  if (!comps.length) return null;
  if (!comps.some(c => canComp(w, c.id))) return forbiddenPage(w);
  const editable = comps.every(c => canComp(w, c.id));
  return adminPage(`Schedule: ${event}`, '/admin/schedule', html`<p class="crumb"><a href="/admin/schedule">← Event schedules</a></p>
    <div class="head"><h1>Schedule <small>${event}</small></h1><span class="btns"><a class="btn small secondary" href="/admin/media?event=${encodeURIComponent(event)}">Media: big screen, stream, sponsors</a>
      ${w.refManager || league(w) ? html`<a class="btn small secondary" href="/admin/appointments?scope=${encodeURIComponent(`e:${event}`)}">Appoint referees</a>` : ''}</span></div>
    ${editable ? '' : html`<p class="note">You can preview this schedule. Applying it needs rights over every competition in the event.</p>`}
    ${schedulePage(event, settings ?? defaultSettings(event), preview || !!settings, editable)}`, msg, w);
};
// ---------- Media: everything an event shows on screens and streams, in one place ----------
const mediaView = (w: Who, event: string | undefined, msg?: string) => {
  if (!event) return adminPage('Media', '/admin/media', html`<h1>Media</h1>
    <p class="note">For each event: the big screen at the venue, the score overlay for live streams, and sponsors.</p>
    ${scheduleEvents().length ? html`<ul class="links">${scheduleEvents().map(e => html`<li><a href="/admin/media?event=${encodeURIComponent(e.event)}">${e.event}</a> <small>${e.n} competitions · ${sponsorsOf(e.event).length} sponsors</small></li>`)}</ul>` : html`<p class="empty">No events yet. Give competitions an event name on their edit page first.</p>`}`, msg, w);
  const cs = eventComps(event);
  if (!cs.length) return null;
  if (!cs.some(c => canComp(w, c.id))) return forbiddenPage(w);
  const editable = cs.every(c => canComp(w, c.id)), q = encodeURIComponent(event);
  const keys = streamKeys(event).filter(k => !k.revoked_at), sp = sponsorsOf(event), ov = overlaySettings(event), slug = slugOf(event);
  const tile = (href: string, title: string, line: string, state: string) => html`<a class="media-tile" href="${href}"><b>${title}</b><span>${line}</span><small>${state}</small></a>`;
  return adminPage(`Media: ${event}`, '/admin/media', html`<p class="crumb"><a href="/admin/media">← Media</a> · <a href="/admin/schedule?event=${q}">Schedule</a></p>
    <div class="head"><h1>Media <small>${event}</small></h1><a class="btn small secondary" href="/t/${slug}" target="_blank">Tournament page</a></div>
    <nav class="media-tiles">
      ${tile('#screen', 'Big screen', 'TV at the venue: live, next, tables, results, sponsors', screenKey(event) || !gateOn() ? 'Ready' : 'Needs a screen link')}
      ${tile('#stream', 'Stream overlay', 'Score graphics for YouTube and other streams', keys.length ? `${keys.length} active key${keys.length === 1 ? '' : 's'}` : 'No key yet')}
      ${tile('#sponsors', 'Sponsors', 'Logos on the tournament page, big screen and overlay', sp.length ? `${sp.length} sponsor${sp.length === 1 ? '' : 's'} · overlay ${ov.on && ov.showPct ? `${ov.showPct}% of the time` : 'off'}` : 'None yet')}
    </nav>
    ${editable ? '' : html`<p class="note">You can see these settings. Changing them needs rights over every competition in the event.</p>`}
    ${screenBox(event, editable)}
    ${streamBox(event, editable)}
    ${sponsorBox(event, editable)}`, msg, w);
};
view('/admin/media', (r, w) => mediaView(w, r.query.event, r.query.msg), comps);

/** Links to the public tournament page and the venue big screen (with its secret link when the site needs sign-in). */
/** Streaming: API keys for the event's stream providers, and the links to give them. A new key is shown once. */
let freshKey: { event: string; key: string; base: string } | null = null;
function streamBox(event: string, editable: boolean) {
  const keys = streamKeys(event), shown = freshKey?.event === event ? freshKey : null; freshKey = null;
  const links = shown ? providerLinks(shown.base, event, shown.key) : null;
  return html`<section class="card form media-sec" id="stream"><h2>Stream overlay</h2>
    <p class="note">Make a key for whoever streams (you on an iPad with PRISM, or a production company). It gives an overlay link per pitch: add it as a web/browser source over the camera. Withdraw keys after the event.</p>
    ${shown && links ? html`<div class="ok"><b>Key for ${streamKeys(event)[0]?.label}:</b> <code>${shown.key}</code><br><small>Copy it now: it is shown only once. Send the provider these links:</small>
      <ul class="plain">${links.overlayPerPitch.map(l => html`<li>Overlay, ${l.pitch}: <code>${l.url}</code></li>`)}
      <li>Whole event (JSON): <code>${links.eventJson}</code></li><li>One pitch (JSON): <code>${links.pitchJson}</code></li></ul>
      <small>Add <code>&amp;delay=20</code> to an overlay link to hold it back 20 seconds, to line up with the stream's delay; <code>&amp;position=top-right</code> (or bottom-left, bottom-right) to move it. Browser source size 1920 × 1080. A push stream of changes for one match: <code>/api/live/match/&lt;id&gt;/stream?k=…</code></small></div>` : ''}
    ${keys.length ? html`<table class="tbl"><thead><tr><th class="l">Provider</th><th class="l">Key ends</th><th class="l">Last used</th><th></th></tr></thead><tbody>${keys.map(k => html`<tr><td class="l">${k.label}${k.revoked_at ? html` <span class="badge muted">withdrawn</span>` : ''}</td><td class="l"><code>…${k.key_hint}</code></td>
      <td class="l">${k.last_used ? fmtDateTime(k.last_used) : 'never'}</td><td class="r">${editable && !k.revoked_at ? html`<form method="post" action="/admin/schedule/stream-key/${k.id}/revoke?event=${encodeURIComponent(event)}" class="inline" onsubmit="return confirm('Withdraw this key? The provider overlay and feed stop working.')"><button class="link">Withdraw</button></form>` : ''}</td></tr>`)}</tbody></table>` : ''}
    ${editable ? html`<form method="post" action="/admin/schedule/stream-key?event=${encodeURIComponent(event)}" class="inline-form"><label>Who is it for<input name="label" maxlength="60" placeholder="e.g. iPad camera, or Gulf Sports Media" required></label><button class="small">Make a key</button></form>` : ''}
    <details><summary class="note">For production companies</summary><p class="note">The overlay works in OBS, vMix, Streamlabs and Singular as a 1920 × 1080 browser source. Live JSON for their own graphics: <code>/api/live/event?k=…</code>, <code>/api/live/pitch?pitch=…&amp;k=…</code>, a push stream per match <code>/api/live/match/&lt;id&gt;/stream?k=…</code>, and sponsors <code>/api/live/sponsors?k=…</code>.</p></details>
  </section>`;
}
app.post<Q>('/admin/schedule/stream-key', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const ev = String((req.query as any).event ?? '');
  if (!eventComps(ev).length || !eventComps(ev).every(c => canComp(w, c.id))) return sendHtml(reply, forbiddenPage(w), 403);
  try { freshKey = { event: ev, key: createStreamKey(ev, (req.body as any)?.label), base: baseUrl(req) }; }
  catch (e: any) { return reply.redirect(`/admin/media?event=${encodeURIComponent(ev)}&msg=${encodeURIComponent(`Not saved: ${e.message}`)}#stream`); }
  return sendHtml(reply, mediaView(w, ev, 'Key made. Copy it below: it is shown only once.'));
});
// ---------- Voice comms (prototype) ----------
app.addContentTypeParser(/^audio\//, { parseAs: 'buffer', bodyLimit: MAX_CLIP }, (_req: any, body: Buffer, done: any) => done(null, body));
const voiceFixture = (req: any, reply: any) => {
  const f = getFixture(Number(req.params.id));
  if (!f) { reply.code(404).send({ error: 'not_found' }); return undefined; }
  if (!voiceReady()) { reply.code(503).send({ error: 'voice_not_set_up' }); return undefined; }
  if (!voiceOn(f.id)) { reply.code(409).send({ error: 'voice_off' }); return undefined; }
  return f;
};
const teamsOf = (f: FixtureRow) => ({ home: f.home, away: f.away, kickoff: f.kickoff, venue: f.venue });
// An appointed official joins with what their role allows: referee open mic, AR1/AR2/4th push-to-talk, others listen.
app.get<{ Params: { id: string } }>('/api/voice/:id/join', (req, reply) => {
  const oid = official(req, reply); if (!oid) return;
  const f = voiceFixture(req, reply); if (!f) return;
  const m = officialMode(f, oid);
  if (!m) return reply.code(404).send({ error: 'not_your_fixture' });
  const o = one('SELECT name FROM officials WHERE id = ?', oid);
  return { ...joinInfo(f.id, `official-${oid}`, `${o.name} (${m.role})`, m.mode, m.role), match: teamsOf(f) };
});
// The pitch hub phone: the referee's lapel mic, sent from the side of the pitch. Signed in by its secret link.
app.get<{ Params: { id: string }; Querystring: { k?: string } }>('/api/voice/:id/hub', (req, reply) => {
  const f = voiceFixture(req, reply); if (!f) return;
  if (!hubKeyOk(f.id, req.query.k)) return reply.code(401).send({ error: 'bad_link' });
  return { ...joinInfo(f.id, `hub-${f.id}`, `${f.referee ?? 'Referee'} (lapel mic)`, 'open', 'Referee'), match: teamsOf(f) };
});
// Listen only: referee managers and league administrators (staff sign-in), or the event's stream provider (its key).
app.get<{ Params: { id: string }; Querystring: { k?: string } }>('/api/voice/:id/listen', (req, reply) => {
  const f = voiceFixture(req, reply); if (!f) return;
  if (req.query.k) {
    const mf = fixtureOfKey(req.query.k), r = mf ? null : keyEvent(req.query.k);
    if (mf ? mf !== f.id : !r || 'error' in r || !fixtureForEvent(r.event, f.id)) return reply.code(401).send({ error: 'bad_key' });
    return { ...joinInfo(f.id, `stream-${randomUUID().slice(0, 8)}`, 'Stream', 'listen', 'Stream'), match: teamsOf(f) };
  }
  const w = whoFor(req);
  if (!w || !canListen(w, f.competition_id)) return reply.code(401).send({ error: 'sign_in' });
  return { ...joinInfo(f.id, `staff-${w.userId ?? 'admin'}-${randomUUID().slice(0, 6)}`, w.name, 'listen', 'Listener'), match: teamsOf(f) };
});
// Recordings: the open mic in pieces (hub or referee's phone) and each push-to-talk turn.
app.post<{ Params: { id: string }; Querystring: { k?: string; kind?: string; ms?: string; started?: string } }>('/api/voice/:id/clips', (req, reply) => {
  const f = voiceFixture(req, reply); if (!f) return;
  let speaker: string, role: string, mode: VoiceMode;
  if (req.query.k) {
    if (!hubKeyOk(f.id, req.query.k)) return reply.code(401).send({ error: 'bad_link' });
    speaker = f.referee ?? 'Referee'; role = 'Referee'; mode = 'open';
  } else {
    const oid = official(req, reply); if (!oid) return;
    const m = officialMode(f, oid);
    if (!m || m.mode === 'listen') return reply.code(403).send({ error: 'listen_only' });
    speaker = one('SELECT name FROM officials WHERE id = ?', oid).name; role = m.role; mode = m.mode;
  }
  if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: 'no_audio' });
  try { return { ok: true, id: saveClip(f.id, String(req.headers['content-type']), req.body, { kind: mode === 'open' ? 'open' : 'ptt', speaker, role, startedAt: req.query.started, ms: Number(req.query.ms) }) }; }
  catch (e: any) { return reply.code(400).send({ error: e.message }); }
});
app.get<{ Params: { id: string } }>('/admin/voice/clips/:id', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const c = clipFile(Number(req.params.id));
  const f = c && getFixture(c.fixtureId);
  if (!c || !f || !canListen(w, f.competition_id)) return sendHtml(reply, null);
  return reply.type(c.type).header('Cache-Control', 'private, max-age=3600').send(c.bytes);
});
post('/admin/fixtures/:id/voice', (r, w) => { const f = getFixture(id(r)); only(!!f && canSwitchVoice(w, f.competition_id)); setVoice(id(r), !!r.body?.on); },
  r => `/admin/fixtures/${id(r)}#voice`, (_x: any) => 'Match Comms updated.');
app.post<{ Params: { id: string } }>('/admin/fixtures/:id/voice/hub', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const f = getFixture(Number(req.params.id));
  if (!f || !canSwitchVoice(w, f.competition_id) || !voiceOn(f.id)) return sendHtml(reply, forbiddenPage(w), 403);
  const link = `${baseUrl(req)}/voice/hub.html?f=${f.id}&k=${newHubKey(f.id)}`;
  return sendHtml(reply, adminFixture(w, f.id, 'Hub link made. Copy it now: it is shown only once.', link));
});

// The match stats official: appointed per match by the competition's organisers (invited by email if new).
app.post<{ Params: { id: string }; Body: Record<string, string> }>('/admin/fixtures/:id/stats-official', async (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const f = getFixture(Number(req.params.id));
  if (!f || !canAppointStats(w, f)) return sendHtml(reply, forbiddenPage(w), 403);
  if (req.body?.remove) { run('UPDATE fixtures SET stats_user_id = NULL WHERE id = ?', f.id); return sendHtml(reply, adminFixture(w, f.id, 'Match stats official removed.')); }
  try {
    const u = ensureUser(req.body?.email, req.body?.name);
    run('UPDATE fixtures SET stats_user_id = ? WHERE id = ?', u.id, f.id);
    if (!u.isNew) return sendHtml(reply, adminFixture(w, f.id, `${one('SELECT name FROM users WHERE id = ?', u.id)?.name} appointed as match stats official. They sign in at the stats app with their account.`));
    const r = await emailPasswordLink(u.id, 'invite', baseUrl(req), w.name);
    return sendHtml(reply, adminFixture(w, f.id, r.sent ? 'Appointed and invited by email (the invite link is also below).' : `Appointed, but the invite email could not be sent (${r.error}). Send them the link below.`, undefined, r.link));
  } catch (e: any) { return sendHtml(reply, adminFixture(w, f.id, `Not saved: ${e.message}`)); }
});

// ---------- Broadcast (/broadcast): streaming matches with the score overlay; its own pages and crew role ----------
function castGuard(req: any, reply: any): Who | undefined {
  const w = whoFor(req);
  if (!w) { reply.redirect(`/login?next=${encodeURIComponent(req.url)}`); return undefined; }
  if (!usesCast(w)) { sendHtml(reply, castPage('No access', '', html`<h1>No access</h1><p>Broadcast is for the broadcast crew, league and competition administrators and club administrators. Ask whoever invited you to add you to the crew.</p>`, w), 403); return undefined; }
  return w;
}
const castMatch = (req: any, reply: any, w: Who) => {
  const f = getFixture(Number(req.params.id));
  if (!f) { sendHtml(reply, null); return undefined; }
  if (!canCast(w, f)) { sendHtml(reply, castForbidden(w), 403); return undefined; }
  return f;
};
const castBack = (reply: any, path: string, m: string, hash = '') => reply.redirect(`${path}?msg=${encodeURIComponent(m)}${hash}`);
app.get<Q>('/broadcast', (req, reply) => { const w = castGuard(req, reply); if (w) sendHtml(reply, castHome(w, req.query.msg)); });
app.get('/broadcast/', (_req, reply) => reply.redirect('/broadcast'));
app.get<Q>('/broadcast/setup', (req, reply) => { const w = castGuard(req, reply); if (w) sendHtml(reply, castSetup(w)); });
app.get<Q>('/broadcast/match/:id', (req, reply) => {
  const w = castGuard(req, reply); if (!w) return; const f = castMatch(req, reply, w); if (!f) return;
  reply.header('Cache-Control', 'no-store');
  sendHtml(reply, streamKit(w, f, baseUrl(req), req.query.msg));
});
app.post<Q & { Body: Record<string, string> }>('/broadcast/match/:id/video', (req, reply) => {
  const w = castGuard(req, reply); if (!w) return; const f = castMatch(req, reply, w); if (!f) return;
  try { setVideo(f.id, req.body?.url, w.email ?? w.name); }
  catch (e: any) { return castBack(reply, `/broadcast/match/${f.id}`, `Not saved: ${e.message}`, '#video'); }
  return castBack(reply, `/broadcast/match/${f.id}`, req.body?.url ? 'Video link saved: it shows on the public match page.' : 'Video link removed from the match page.', '#video');
});
app.post<Q>('/broadcast/match/:id/newlink', (req, reply) => {
  const w = castGuard(req, reply); if (!w) return; const f = castMatch(req, reply, w); if (!f) return;
  renewOverlayKey(f.id, w.email ?? w.name);
  return castBack(reply, `/broadcast/match/${f.id}`, 'New overlay link made. The old one has stopped: put the new one in the streaming app.');
});
app.get<Q>('/broadcast/crew', (req, reply) => {
  const w = castGuard(req, reply); if (!w) return;
  if (!crewScopes(w).length) return sendHtml(reply, castForbidden(w), 403);
  sendHtml(reply, castCrew(w, req.query.msg, req.query.link));
});
app.post<Q & { Body: Record<string, string> }>('/broadcast/crew', async (req, reply) => {
  const w = castGuard(req, reply); if (!w) return;
  const back = (m: string, link?: string) => reply.redirect(`/broadcast/crew?msg=${encodeURIComponent(m)}${link ? `&link=${encodeURIComponent(link)}` : ''}`);
  try {
    const sc = parseCrewScope(req.body?.scope);
    const sp = req.body?.sport || (grantSports(w)?.length === 1 ? grantSports(w)![0] : null);
    if (!canGrant(w, 'broadcaster', sc.kind, sc.id, sp)) return sendHtml(reply, castForbidden(w), 403);
    const u = ensureUser(req.body?.email, req.body?.name);
    grantRole(w, u.id, 'broadcaster', sc.kind, sc.id, sp);
    if (!u.isNew) return back('Added to the crew. They see Broadcast next time they sign in.');
    const r = await emailPasswordLink(u.id, 'invite', baseUrl(req), w.name);
    return back(r.sent ? 'Added and invited by email. The invite link is also below.' : `Added, but the invite email could not be sent (${r.error}). Send them the link below.`, r.link);
  } catch (e: any) { return back(`Not saved: ${e.message}`); }
});
app.post<Q>('/broadcast/crew/:id/remove', (req, reply) => {
  const w = castGuard(req, reply); if (!w) return;
  const r = one("SELECT * FROM user_roles WHERE id = ? AND role = 'broadcaster'", Number(req.params.id));
  try { if (r) removeRole(w, r.id); } catch (e: any) { return castBack(reply, '/broadcast/crew', `Not removed: ${e.message}`); }
  return castBack(reply, '/broadcast/crew', 'Removed from the crew.');
});

// ---------- Be the camera: QR sign at the pitch → the match's camera page; parents add their live video ----------
const camToken = (req: any, reply: any) => {
  let t = cookie(req, 'cam');
  if (!t || !/^[\w-]{20,60}$/.test(t)) { t = randomUUID().replace(/-/g, '') + randomUUID().slice(0, 8); reply.header('Set-Cookie', `cam=${t}; HttpOnly; SameSite=Lax; Path=/cam; Max-Age=${180 * 86400}${secure}`); }
  return t;
};
/** May take a camera off a match page: whoever may stream it, and the team managers of either team. */
const canCut = (w: Who | undefined, f: FixtureRow) => !!w && (canCast(w, f) || [f.home_team_id, f.away_team_id].some(e => { const ct = one('SELECT club_team_id FROM teams WHERE id = ?', e)?.club_team_id; return ct != null && w.teamIds.includes(ct); }));
app.get<{ Querystring: { p?: string; e?: string } }>('/cam', (req, reply) => {
  const f = pitchMatch(String(req.query.p ?? ''), req.query.e ? String(req.query.e) : undefined);
  return f ? reply.redirect(`/cam/${f.id}`) : sendHtml(reply, noPitchMatch(String(req.query.p ?? '')));
});
app.get<{ Params: { id: string }; Querystring: { msg?: string } }>('/cam/:id', (req, reply) => {
  const f = getFixture(Number(req.params.id)); if (!f) return sendHtml(reply, null);
  const t = cookie(req, 'cam'), mine = myCamera(f.id, t), w = whoFor(req);
  reply.header('Cache-Control', 'no-store');
  return sendHtml(reply, camPage(f, { mine, msg: req.query.msg, canCut: canCut(w, f), by: w?.name, live: liveReady(),
    overlay: `${baseUrl(req)}/overlay?match=${f.id}&k=${encodeURIComponent(overlayKey(f.id, 'camera page'))}` }));
});
const camBack = (reply: any, id: number, m: string) => reply.redirect(`/cam/${id}?msg=${encodeURIComponent(m)}`);
app.post<{ Params: { id: string }; Body: Record<string, string> }>('/cam/:id', (req, reply) => {
  const f = getFixture(Number(req.params.id)); if (!f) return sendHtml(reply, null);
  if (limited(`cam|${req.ip}`, 12, 60 * 60_000)) return camBack(reply, f.id, 'Not saved: too many tries. Wait a little and try again.');
  try { addCamera(f, req.body ?? {}, camToken(req, reply), req.ip); }
  catch (e: any) { return camBack(reply, f.id, `Not saved: ${e.message}`); }
  return camBack(reply, f.id, 'Your camera is on the match page. Thank you for filming!');
});
// Filming from the camera page: start (a place and a token to send video), heartbeat, and watching on the match page.
app.post<{ Params: { id: string }; Body: { name?: string; agree?: boolean } }>('/cam/:id/live', (req, reply) => {
  const f = getFixture(Number(req.params.id)); if (!f) return reply.code(404).send({ error: 'not_found' });
  if (limited(`camlive|${req.ip}`, 20, 60 * 60_000)) return reply.code(429).send({ error: 'Too many tries. Wait a little and try again.' });
  try { return { ok: true, ...startLiveCamera(f, req.body ?? {}, camToken(req, reply), req.ip) }; }
  catch (e: any) { const m = String(e.message); return reply.code(400).send({ error: m.charAt(0).toUpperCase() + m.slice(1) }); }
});
app.post<{ Params: { id: string } }>('/cam/:id/live/beat', (req, reply) => { reply.header('Cache-Control', 'no-store'); return liveBeat(Number(req.params.id), cookie(req, 'cam')); });
app.get<{ Params: { id: string } }>('/cam/:id/watch', (req, reply) => {
  reply.header('Cache-Control', 'no-store');
  if (!liveReady()) return reply.code(503).send({ error: 'not_set_up' });
  if (limited(`camwatch|${req.ip}`, 60, 10 * 60_000)) return reply.code(429).send({ error: 'rate_limited' });
  const f = getFixture(Number(req.params.id)); if (!f) return reply.code(404).send({ error: 'not_found' });
  return watchInfo(f.id);
});
app.post<{ Params: { id: string } }>('/cam/:id/stop', (req, reply) => {
  const f = getFixture(Number(req.params.id)); if (!f) return sendHtml(reply, null);
  const t = cookie(req, 'cam'); if (t) stopMyCamera(f.id, t);
  return camBack(reply, f.id, 'Your camera is off the match page. Thank you for filming!');
});
app.post<{ Params: { id: string; cid: string }; Body: { back?: string } }>('/cam/:id/remove/:cid', (req, reply) => {
  const f = getFixture(Number(req.params.id)); if (!f) return sendHtml(reply, null);
  const w = whoFor(req);
  if (!w) return reply.redirect(`/login?next=${encodeURIComponent(`/broadcast/match/${f.id}`)}`);
  if (!canCut(w, f)) return sendHtml(reply, castForbidden(w), 403);
  removeCamera(f.id, Number(req.params.cid), w.email ?? w.name);
  return req.body?.back === 'kit' ? reply.redirect(`/broadcast/match/${f.id}?msg=${encodeURIComponent('Camera removed from the match page.')}#cameras`) : camBack(reply, f.id, 'Camera removed from the match page.');
});
app.get<Q>('/broadcast/signs', (req, reply) => { const w = castGuard(req, reply); if (w) sendHtml(reply, castSigns(w)); });
app.get<Q>('/broadcast/signs/print', (req, reply) => { const w = castGuard(req, reply); if (w) reply.type('text/html').send(signsPrint(w, req.query as any, baseUrl(req))); });

// ---------- Stats app (/stats/): staff sign-in; coaches and analysts chart team stats ----------
app.get('/stats', (_req, reply) => reply.redirect('/stats/'));
function statsWho(req: any, reply: any) {
  const w = whoFor(req);
  if (!w || !hasAnyRole(w)) { reply.code(401).send({ error: 'sign_in' }); return undefined; }
  return w;
}
function statsFixture(req: any, reply: any, w: Who) {
  const f = getFixture(Number(req.params.id));
  if (!f || !canStats(w, f)) { reply.code(404).send({ error: 'not_found' }); return undefined; }
  return f;
}
app.get('/api/stats/me', (req, reply) => { const w = statsWho(req, reply); if (!w) return; return { name: w.name, home: homeFor(w), matches: statsMatches(w) }; });
app.get<{ Params: { id: string } }>('/api/stats/:id.csv', (req, reply) => {
  const w = whoFor(req); if (!w) return reply.redirect(`/login?next=${encodeURIComponent(req.url)}`);
  const f = getFixture(Number(req.params.id));
  if (!f || !canStats(w, f)) return sendHtml(reply, null);
  return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="stats-${f.kickoff.slice(0, 10)}-${f.id}.csv"`).send(statsCsv(f));
});
app.get<{ Params: { id: string } }>('/api/stats/:id', (req, reply) => { const w = statsWho(req, reply); if (!w) return; const f = statsFixture(req, reply, w); if (!f) return; return statsPayload(f, w); });
app.post<{ Params: { id: string }; Body: { entries?: any[]; device?: string } }>('/api/stats/:id', (req, reply) => {
  const w = statsWho(req, reply); if (!w) return; const f = statsFixture(req, reply, w); if (!f) return;
  const r = saveStats(w, f, Array.isArray(req.body?.entries) ? req.body!.entries! : [], String(req.body?.device ?? ''));
  return { ...r, summary: statSummary(f.id) };
});
app.post<{ Params: { id: string }; Body: { ids?: string[] } }>('/api/stats/:id/delete', (req, reply) => {
  const w = statsWho(req, reply); if (!w) return; const f = statsFixture(req, reply, w); if (!f) return;
  for (const x of (req.body?.ids ?? []).slice(0, 100)) deleteStat(f, String(x));
  return { ok: true, summary: statSummary(f.id) };
});

// Sponsors of the event: same rights as the schedule.
const eventOk = (req: any, w: Who) => { const ev = String(req.query.event ?? ''); only(eventComps(ev).length > 0 && eventComps(ev).every(c => canComp(w, c.id))); return ev; };
const sponsorsBack = (req: any) => `/admin/media?event=${encodeURIComponent(String(req.query.event ?? ''))}#sponsors`;
post('/admin/schedule/sponsors', (req, w) => { addSponsor(eventOk(req, w), req.body ?? {}); }, sponsorsBack, 'Sponsor added.');
post('/admin/schedule/sponsors/overlay', (req, w) => { saveOverlaySettings(eventOk(req, w), req.body ?? {}); }, sponsorsBack, 'Overlay settings saved.');
post('/admin/schedule/sponsors/:id', (req, w) => { updateSponsor(eventOk(req, w), id(req), req.body ?? {}); }, sponsorsBack, 'Sponsor saved.');
post('/admin/schedule/sponsors/:id/up', (req, w) => { moveSponsor(eventOk(req, w), id(req), -1); }, sponsorsBack, 'Moved.');
post('/admin/schedule/sponsors/:id/down', (req, w) => { moveSponsor(eventOk(req, w), id(req), 1); }, sponsorsBack, 'Moved.');
post('/admin/schedule/sponsors/:id/delete', (req, w) => { deleteSponsor(eventOk(req, w), id(req)); }, sponsorsBack, 'Sponsor removed.');
// Logos are public (they are on public pages and the stream) and cached for a day.
app.get<{ Params: { id: string } }>('/sponsors/:id/logo', (req, reply) => {
  const l = logoOf(Number(req.params.id));
  if (!l) return reply.code(404).send('Not found');
  return reply.type(l.logo_type).header('Cache-Control', 'public, max-age=86400').header('Access-Control-Allow-Origin', '*').header('X-Content-Type-Options', 'nosniff').send(Buffer.from(l.logo));
});
post('/admin/schedule/stream-key/:id/revoke', (req, w) => { const ev = String(req.query.event ?? ''); only(eventComps(ev).length > 0 && eventComps(ev).every(c => canComp(w, c.id))); revokeStreamKey(ev, id(req)); },
  req => `/admin/media?event=${encodeURIComponent(String(req.query.event ?? ''))}#stream`, 'Key withdrawn: that provider\'s overlay and feed have stopped.');

// Live data for streaming providers: key per event; open to other sites (their graphics run in a browser).
const liveSponsors = (ev: string, base: string) => sponsorsOf(ev).map(s => ({ name: s.name, tier: s.tier, url: s.url, logo: `${base}${logoUrl(s)}` }));
// Two kinds of key: an event's provider key (every match of the event), or one match's overlay key from its stream kit.
interface LiveKey { event: string | null; fixtureId: number | null }
const matchKeyHits = new Map<string, { n: number; t: number }>();
const liveAccess = (req: any, reply: any): LiveKey | null => {
  reply.header('Access-Control-Allow-Origin', '*').header('Cache-Control', 'no-store');
  const k = req.query.k ?? req.headers['x-api-key'];
  const mf = fixtureOfKey(k);
  if (mf) {
    const now = Date.now(), h = matchKeyHits.get(k);
    if (!h || now - h.t > 60_000) matchKeyHits.set(k, { n: 1, t: now }); else if (++h.n > 600) { reply.code(429).send({ error: 'rate_limited' }); return null; }
    const f = getFixture(mf);
    return { event: (f && one('SELECT event FROM competitions WHERE id = ?', f.competition_id)?.event) ?? null, fixtureId: mf };
  }
  const r = keyEvent(k);
  if ('error' in r) { reply.code(r.status).send({ error: r.error }); return null; }
  return { event: r.event, fixtureId: null };
};
/** The match this key may see: its own match, or any match of its event. */
const liveFixture = (a: LiveKey, id: number) => a.fixtureId != null ? (a.fixtureId === id ? getFixture(id) : null) : fixtureForEvent(a.event!, id);
/** Whole-event feeds need the event's provider key. */
const eventKey = (a: LiveKey, reply: any) => { if (a.fixtureId == null) return a.event!; reply.code(403).send({ error: 'match_key_only' }); return null; };
app.get('/overlay', (req, reply) => reply.type('text/html').header('Cache-Control', 'no-store').send(overlayPage(req.query as any)));
app.get<{ Params: { id: string } }>('/api/live/match/:id', (req, reply) => {
  const a = liveAccess(req, reply); if (!a) return;
  const f = liveFixture(a, Number(req.params.id));
  return f ? liveState(f) : reply.code(404).send({ error: 'not_in_this_event' });
});
app.get<{ Querystring: { pitch?: string } }>('/api/live/pitch', (req, reply) => {
  const a = liveAccess(req, reply); if (!a) return; const ev = eventKey(a, reply); if (!ev) return;
  const f = pitchFixture(ev, String(req.query.pitch ?? ''));
  return f ? liveState(f) : reply.code(404).send({ error: 'no_match_on_this_pitch', pitches: eventPitches(ev) });
});
app.get('/api/live/event', (req, reply) => { const a = liveAccess(req, reply); if (!a) return; const ev = eventKey(a, reply); if (!ev) return; return { ...eventState(ev), sponsors: liveSponsors(ev, baseUrl(req)) }; });
app.get('/api/live/sponsors', (req, reply) => { const a = liveAccess(req, reply); if (!a) return;
  // A match outside an event has no sponsors (yet): the overlay shows none.
  return a.event ? { event: a.event, ...overlayFeed(a.event, baseUrl(req)) } : { event: null, on: false, showPct: 0, seconds: 8, equal: true, sponsors: [] }; });
// Push stream (server-sent events): the state whenever it changes, and a comment every 20 seconds to keep the line open.
app.get<{ Params: { id: string } }>('/api/live/match/:id/stream', (req, reply) => {
  const a = liveAccess(req, reply); if (!a) return;
  const f0 = liveFixture(a, Number(req.params.id));
  if (!f0) return reply.code(404).send({ error: 'not_in_this_event' });
  reply.hijack();
  reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*', 'X-Accel-Buffering': 'no' });
  let last = '', beat = 0;
  const send = () => {
    const f = getFixture(f0.id); if (!f) return;
    const st = liveState(f);
    if (st.version !== last) { last = st.version; reply.raw.write(`event: state\ndata: ${JSON.stringify(st)}\n\n`); }
    else if (++beat % 10 === 0) reply.raw.write(': keep-alive\n\n');
  };
  send();
  const t = setInterval(send, 2000);
  req.raw.on('close', () => clearInterval(t));
});

function screenBox(event: string, editable: boolean) {
  const slug = slugOf(event), key = screenKey(event);
  const screenUrl = `/t/${slug}/screen${key ? `?k=${key}` : ''}`;
  return html`<section class="card form media-sec" id="screen"><h2>Big screen</h2>
    <p class="note">Open the link on the TV's browser. Double-click (or F11) for full screen.</p>
    <p>Public tournament page: <a href="/t/${slug}" target="_blank">/t/${slug}</a></p>
    <p>Big screen: ${key || !gateOn() ? html`<a href="${screenUrl}" target="_blank"><code>${screenUrl}</code></a>` : html`<span class="note">needs a screen link while viewer sign-in is on</span>`}</p>
    <details><summary class="note">Options</summary><p class="note">The screen rotates between live and next matches, pool tables, knockouts, results and sponsors, and refreshes itself. Pitch-side screen with only live and next matches: <code>${screenUrl}${key ? '&' : '?'}p=now</code>. Seconds per panel: add <code>s=20</code> the same way (15 by default).
      ${gateOn() ? ' Viewer sign-in is on: the screen link works without signing in, so share it only with the venue team.' : ''}</p></details>
    ${editable ? html`<form method="post" action="/admin/schedule/screen?event=${encodeURIComponent(event)}"><button class="small secondary"${raw(key ? ` onclick="return confirm('Make a new screen link? The current one stops working.')"` : '')}>${key ? 'Make a new screen link' : 'Make a screen link'}</button></form>` : ''}
  </section>`;
}
post('/admin/schedule/screen', (req, w) => { const ev = String(req.query.event ?? ''); only(eventComps(ev).length > 0 && eventComps(ev).every(c => canComp(w, c.id))); newScreenKey(ev); },
  req => `/admin/media?event=${encodeURIComponent(String(req.query.event ?? ''))}#screen`, 'Screen link made. Any older link has stopped working.');
view('/admin/schedule', (r, w) => scheduleView(w, r.query.event, null, false, r.query.msg), comps);
app.post<Q>('/admin/schedule', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  if (!comps(w)) return sendHtml(reply, forbiddenPage(w), 403);
  const event = String((req.query as any).event ?? '');
  const b = (req.body ?? {}) as Record<string, string>;
  let settings: Settings;
  try { settings = settingsFromForm(event, b); }
  catch (e: any) { return sendHtml(reply, scheduleView(w, event, null, false, `Not saved: ${e.message}`)); }
  if (b.do === 'apply') {
    if (!eventComps(event).every(c => canComp(w, c.id))) return sendHtml(reply, forbiddenPage(w), 403);
    try {
      const r = applySchedule(event, settings);
      return reply.redirect(`/admin/schedule?event=${encodeURIComponent(event)}&msg=${encodeURIComponent(`Schedule applied: ${r.placed} matches timed${r.unplaced ? `, ${r.unplaced} did not fit` : ''}.`)}`);
    } catch (e: any) { return sendHtml(reply, scheduleView(w, event, settings, true, `Not saved: ${e.message}`)); }
  }
  return sendHtml(reply, scheduleView(w, event, settings, true));
});
// Bulk referee appointments: referee managers for every competition, league administrators for their own.
const apptOk = (w: Who) => w.refManager || league(w) || !!w.tourEvents?.length;   // tournament referee managers: knockouts of their tournaments   // not competition managers: appointing officials is the referee managers' job
function apptDay(w: Who, s: Scope | null, q: any) {
  if (!s) return '';
  if (q.day !== undefined) return String(q.day);
  const days = daysOf(w, s);
  return days.find(d => itemsOf(w, s, d).some(i => !i.referee && i.editable)) ?? days[0] ?? '';
}
let apptCrew = false;   // set per request: show assistant referees and 4th officials
const apptPage = (w: Who, s: Scope | null, day: string, items: any[], st: any, msg?: string) =>
  adminPage('Appointments', '/admin/appointments', html`${withdrawalsBox(w)}${appointmentsBody(w, s, day, items, { crew: apptCrew, ...st })}`, msg, w);
view('/admin/appointments', (r, w) => {
  const s = parseScope(r.query.scope), day = apptDay(w, s, r.query);
  const items = s ? itemsOf(w, s, day) : [];
  const pool = [...new Set(items.map(i => i.referee).filter(Boolean))] as number[];
  return apptPage(w, s, day, items, { rest: 20, max: null, pool, proposed: new Set(), crew: !!r.query.crew }, r.query.msg);
}, apptOk);
app.post<Q>('/admin/appointments', async (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  if (!apptOk(w)) return sendHtml(reply, forbiddenPage(w), 403);
  const q = req.query as any, b = (req.body ?? {}) as Record<string, string>;
  const s = parseScope(q.scope), day = String(q.day ?? '');
  apptCrew = !!q.crew;
  if (!s) return reply.redirect('/admin/appointments');
  const back = (m: string) => reply.redirect(`/admin/appointments?scope=${encodeURIComponent(q.scope)}&day=${encodeURIComponent(day)}${q.crew ? '&crew=1' : ''}&msg=${encodeURIComponent(m)}`);
  const saved = itemsOf(w, s, day);
  if (b.do === 'email') {
    try {
      const r = await emailReferees(saved, s, day, b.who !== 'all', baseUrl(req));
      return back(r.sent ? `Emails sent to ${r.sent} referee${r.sent === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} unchanged, not sent)` : ''}.` : r.skipped ? `No emails sent: no referee's list has changed since their last email.` : 'No emails sent: no matches have a referee yet.');
    } catch (e: any) { return back(`Not sent: ${e.message}`); }
  }
  let opts;
  try { opts = readOptions(b, officials()); }
  catch (e: any) { return sendHtml(reply, apptPage(w, s, day, withChoices(saved, b), { rest: 20, max: null, pool: [], proposed: new Set() }, `Not saved: ${e.message}`)); }
  if (b.do === 'save') {
    try { const n = saveAppointments(w, saved, b); return back(n ? `Saved: ${n} appointment${n === 1 ? '' : 's'} changed.` : 'Nothing changed.'); }
    catch (e: any) { return sendHtml(reply, apptPage(w, s, day, withChoices(saved, b), { ...opts, proposed: new Set() }, `Not saved: ${e.message}`)); }
  }
  const chosen = withChoices(saved, b);
  if (b.do === 'auto') {
    if (!opts.pool.length) return sendHtml(reply, apptPage(w, s, day, chosen, { ...opts, proposed: new Set() }, 'Not filled: tick the referees who are available first.'));
    const r = autoFill(chosen, opts.pool, day, opts.rest, opts.max);
    const proposed = new Set(r.items.filter((i, k) => i.referee !== chosen[k].referee).map(i => i.key));
    return sendHtml(reply, apptPage(w, s, day, r.items, { ...opts, proposed, empty: r.empty },
      proposed.size ? `Proposal ready: ${proposed.size} matches filled${r.empty ? `, ${r.empty} could not be filled with the referees ticked` : ''}. Review, then Save appointments.` : 'Not filled: no ticked referee is free for the empty matches.'));
  }
  return sendHtml(reply, apptPage(w, s, day, chosen, { ...opts, label: 'Changed', proposed: new Set(chosen.filter((i, k) => i.referee !== saved[k].referee).map(i => i.key)) }));
});
// Weekly referee ranking (referee managers).
view('/admin/rankings', (r, w) => adminPage('Referee ranking', '/admin/rankings', off.rankingsBody(w, /^\d{4}-\d{2}-\d{2}$/.test(r.query.week ?? '') ? off.weekOf(new Date(`${r.query.week}T12:00:00+04:00`)) : off.weekOf(), r.query.sport), r.query.msg, w), w => w.refManager);
post('/admin/rankings', (r, w) => off.saveRanking(w, String(r.query.week ?? off.weekOf()), String(r.query.sport ?? off.rankSports(w)[0] ?? 'rugby'), r.body ?? {}), r => `/admin/rankings?week=${encodeURIComponent(String(r.query.week ?? ''))}&sport=${encodeURIComponent(String(r.query.sport ?? ''))}`, (m: string) => m);
// Tournaments: officials accept once; tournament referee managers appoint the knockouts.
const tourOk = (w: Who) => w.refManager || !!w.tourEvents?.length;
view('/admin/tournaments', (r, w) => {
  const ev = r.query.event ? String(r.query.event) : undefined;
  const b = off.tournamentBody(w, ev, r.query.sport ? String(r.query.sport) : undefined);
  if (ev && !b) return forbiddenPage(w);
  return b ? adminPage('Tournaments', '/admin/tournaments', b, r.query.msg, w) : null;
}, tourOk);
const tourBack = (r: any) => off.tourUrl(String(r.query.event ?? ''), String(r.query.sport ?? ''));
const tourSport = (r: any) => String(r.query.sport ?? 'rugby');
post('/admin/tournaments/invite', (r, w) => { only(w.refManager); return off.inviteToTournament(w, String(r.query.event ?? ''), tourSport(r), Object.keys(r.body ?? {}).filter(k => /^o_\d+$/.test(k)).map(k => Number(k.slice(2))), baseUrl(r), e => app.log.error(e)); },
  tourBack, (n: number) => n ? `${n} invitation${n === 1 ? '' : 's'} sent.` : 'Nobody chosen.');
post('/admin/tournaments/remove', (r, w) => { only(w.refManager); off.removeFromTournament(w, String(r.query.event ?? ''), tourSport(r), Number(r.body?.official_id)); }, tourBack, 'Removed from the list.');
post('/admin/tournaments/manager', (r, w) => off.addTourManager(w, String(r.query.event ?? ''), tourSport(r), String(r.body?.email ?? ''), String(r.body?.name ?? ''), baseUrl(r), e => app.log.error(e)), tourBack, (m: string) => m);
post('/admin/tournaments/manager/remove', (r, w) => off.removeTourManager(w, String(r.query.event ?? ''), tourSport(r), Number(r.body?.user_id)), tourBack, 'Removed.');
app.get<Q>('/admin/clubs', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  if (!league(w) && !w.clubs.length && !w.managerClubs.length) return sendHtml(reply, forbiddenPage(w), 403);
  const page = adminClubs(w, req.query.msg);
  if (page === null) return reply.redirect(`/admin/clubs/${[...w.clubs, ...w.managerClubs][0]}${req.query.msg ? `?msg=${encodeURIComponent(req.query.msg)}` : ''}`);
  sendHtml(reply, page);
});
view('/admin/clubs/:id', (r, w) => adminClub(w, Number(r.params.id), r.query.msg));
view('/admin/clubs/:id/players', (r, w) => adminPlayers(w, Number(r.params.id), r.query));
view('/admin/players/:id', (r, w) => adminPlayer(w, Number(r.params.id), r.query.msg));
// Player records: playing time and discipline per season (club and team staff, league administrators).
view('/admin/players', (r, w) => adminPage('Player records', '/admin/players', recordsBody(w, r.query), r.query.msg, w), usesRecords);
view('/admin/players/:id/record', (r, w) => { const b = recordBody(w, Number(r.params.id), Number(r.query.season) || undefined); return b === undefined ? forbiddenPage(w) : b && adminPage('Player record', '/admin/players', b, r.query.msg, w); }, usesRecords);
view('/admin/teams', (r, w) => adminTeams(w, r.query), comps);
view('/admin/teams/:id', (r, w) => adminTeam(w, Number(r.params.id), r.query.msg), comps);
// Expenses: referee managers (and the authority), one sport at a time: each sport has its own fees and payments.
const feeSports = (w: Who) => off.rankSports(w).length ? off.rankSports(w) : (refSports(w) ?? ['rugby']);
const feeSport = (r: any, w: Who) => { const sp = String(r.query.sport ?? feeSports(w)[0]); only(feeSports(w).includes(sp)); return sp; };
view('/admin/expenses', (r, w) => adminPage('Expenses', '/admin/expenses', expensesBody(r.query, feeSports(w)), r.query.msg, w), w => w.refManager);
view('/admin/expenses/settings', (r, w) => adminPage('Fees and venues', '/admin/expenses', expenseSettingsBody(r.query, feeSports(w), officialSportSql(refSports(w))), r.query.msg, w), w => w.refManager);
view('/admin/expenses/official/:id', (r, w) => { if (!canOfficial(w, Number(r.params.id))) return forbiddenPage(w); const b = officialExpensesBody(Number(r.params.id), r.query, feeSports(w).filter(sp => sportsOfOfficial(Number(r.params.id)).includes(sp))); return b ? adminPage('Expenses', '/admin/expenses', b, r.query.msg, w) : null; }, w => w.refManager);
app.get('/admin/expenses.csv', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  if (!w.refManager) return sendHtml(reply, forbiddenPage(w), 403);
  reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="expenses.csv"').send(expensesCsv(req.query, feeSports(w)));
});
post('/admin/expenses/settings', (r, w) => { only(w.refManager); saveFeeRules(r.body ?? {}, feeSport(r, w)); }, r => `/admin/expenses/settings?sport=${encodeURIComponent(String(r.query.sport ?? ''))}`, 'Fees saved. Every total now uses them.');
post('/admin/expenses/venues', (r, w) => { only(w.refManager); return saveVenues(r.body ?? {}); }, () => '/admin/expenses/settings', (n: number) => `Venues saved (${n}).`);
post('/admin/expenses/official/:id/pay', (r, w) => { only(w.refManager && canOfficial(w, id(r))); recordPayment(id(r), r.body ?? {}, w.name, feeSport(r, w)); }, r => `/admin/expenses/official/${id(r)}?sport=${encodeURIComponent(String(r.query.sport ?? ''))}`, 'Payment recorded.');
post('/admin/expenses/payments/:id/delete', (r, w) => { only(w.refManager); deletePayment(id(r), refSports(w)); }, r => `/admin/expenses/official/${Number(r.query.official) || ''}?sport=${encodeURIComponent(String(r.query.sport ?? ''))}`, 'Payment deleted.');
view('/admin/reports', (r, w) => adminPage('Reports', '/admin/reports', reportsBody(w, readFilter(r.query)), r.query.msg, w), canSeeReports);
view('/admin/referees', (r, w) => adminReferees(w, r.query.msg), w => w.refManager);
view('/admin/unscheduled', (r, w) => adminPage('Unscheduled matches', '/admin/unscheduled', html`<p class="crumb"><a href="/admin/referees">← Referees</a></p>
  <h1>Unscheduled matches</h1><p class="note">Matches referees started on the watch without a fixture (friendlies, training). Only referees and referee managers see these.</p>
  ${quickTable(listQuick(), true)}`, r.query.msg, w), w => w.refManager && inSports(refSports(w), 'rugby'));   // watch matches: rugby only
view('/admin/unscheduled/:id', (r, w) => { const b = quickPageBody(Number(r.params.id)); return b ? adminPage('Unscheduled match', '/admin/unscheduled', b, r.query.msg, w) : null; }, w => w.refManager && inSports(refSports(w), 'rugby'));   // watch matches: rugby only
view('/admin/referees/:id', (r, w) => adminReferee(w, Number(r.params.id), r.query.msg), w => w.refManager);   // their sports' officials only (checked on the page)
view('/admin/people', (r, w) => adminPeople(w, r.query), w => league(w) || w.clubs.length > 0);
view('/admin/people/:id', (r, w) => adminPerson(w, Number(r.params.id), r.query), w => league(w) || w.clubs.length > 0);
view('/admin/bodies', (r, w) => adminBodies(w, r.query.msg), w => top(w));
view('/admin/discipline', (r, w) => adminDisciplinePage(framed(w), r.query.msg, cardFilter(w), hearingCol(w)), disciplineOk);
view('/admin/discipline/:id', (r, w) => { const c = cardById(r.params.id); return c && cardFilter(w)(c) ? adminReportPage(framed(w), r.params.id, r.query.msg, { canReturn: league(w) || w.refManager, aside: c => hearingBox(c, w) }) : null; }, disciplineOk);
view('/admin/contacts', (r, w) => adminContactsPage(framed(w), r.query), w => w.authority);
view('/admin/settings', (r, w) => adminSettingsPage(framed(w), r.query.msg, html`${seasonForm()}${reportRolesForm()}`), w => w.authority);
const seasonForm = () => html`<form class="card form" method="post" action="/admin/settings/season"><h2>Season</h2>
  <p class="note">When this sport's season starts: September for a northern-hemisphere season (shown as ${seasonLabel(2026, 9)}), January for one that follows the calendar year (${seasonLabel(2026, 1)}). Referee fees and membership, and referees' season plans, follow it. Each governing body can set its own for its competitions (Governing bodies).</p>
  <label>Season starts in${monthSelect('month', siteSeasonStart())}</label>
  <p class="note">Now: season ${currentSeason()} (${seasonSpan()}).</p><button>Save</button></form>`;
app.get<{ Querystring: { news?: string } }>('/admin/contacts.csv', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  if (!w.authority) return sendHtml(reply, forbiddenPage(w), 403);
  return reply.type('text/csv; charset=utf-8').header('Cache-Control', 'no-store')
    .header('Content-Disposition', `attachment; filename="sport101-contacts${req.query.news ? '-news' : ''}-${new Date().toISOString().slice(0, 10)}.csv"`).send(contactsCsv(!!req.query.news));
});
app.post<{ Body: { email?: string } }>('/admin/settings/test-email', async (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  if (!w.authority) return sendHtml(reply, forbiddenPage(w), 403);
  try { await requestLink({ email: req.body?.email, role: 'other', terms: 'yes' }, baseUrl(req)); return reply.redirect(`/admin/settings?msg=${encodeURIComponent('Test email sent. Check the inbox (and junk folder).')}`); }
  catch (e: any) { req.log.error(e); return reply.redirect(`/admin/settings?msg=${encodeURIComponent(`Not sent: ${e.message}`)}`); }
});
app.get<{ Params: { id: string } }>('/admin/discipline/:id/report.pdf', async (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const c = cardById(req.params.id);
  if (!c || !cardFilter(w)(c)) return sendHtml(reply, null);
  const pdf = reportPdf(req.params.id);
  if (!pdf) return sendHtml(reply, null);
  return reply.type('application/pdf').header('Cache-Control', 'no-store').header('Content-Disposition', 'inline; filename="disciplinary-report.pdf"').send(await pdf);
});

/** A form post: check the role, do it, then go back with a message. Errors are shown, never lost. */
function post(path: string, fn: (req: any, w: Who) => unknown, back: (req: any) => string, msg: string | ((result: any) => string), failed = 'Not saved') {
  app.post(path, async (req, reply) => {
    const w = guard(req, reply); if (!w) return;
    const to = (m: string) => {
      const [u, hash] = back(req).split('#');
      return reply.redirect(`${u}${u.includes('?') ? '&' : '?'}msg=${encodeURIComponent(m)}${hash ? `#${hash}` : ''}`);
    };
    try { const r = await fn(req, w); return to(typeof msg === 'function' ? msg(r) : msg); }
    catch (e: any) { if (e instanceof Forbidden) return sendHtml(reply, forbiddenPage(w), 403); return to(`${failed}: ${e.message}`); }
  });
}
const id = (r: any) => Number(r.params.id);
const only = (ok: boolean) => { if (!ok) throw new Forbidden(); };
post('/admin/referees/:id/certificates/:cid/check', (r, w) => { only(w.refManager && canOfficial(w, id(r))); docs.markCertChecked(Number(r.params.cid), w.name); }, r => `/admin/referees/${id(r)}#certificates`, 'Marked as checked.');
post('/admin/clubs/:id/colours', (r, w) => { only(w.authority || w.clubs.includes(id(r))); return docs.saveClubColours(id(r), r.body); }, r => `/admin/clubs/${id(r)}#colours`, m => m);
post('/admin/clubs/:id/country', (r, w) => { only(w.authority || w.clubs.includes(id(r))); if (/^[A-Z]{3}$/.test(String(r.body?.country))) run('UPDATE clubs SET country = ? WHERE id = ?', String(r.body.country), id(r)); }, r => `/admin/clubs/${id(r)}#ids`, 'Country saved.');
post('/admin/bodies/:id/ids', (r, w) => { only(top(w) || w.leagueOrgs.includes(id(r))); run('UPDATE organisations SET id_required = ? WHERE id = ?', r.body?.id_required === 'on' ? 1 : 0, id(r)); }, () => '/admin/bodies', 'Saved.');
post('/admin/fixtures', (r, w) => actions.createFixture(w, r.body), r => `/admin/fixtures${r.body?.competition_id ? `?c=${r.body.competition_id}` : ''}`, 'Fixture added.');
post('/admin/fixtures/:id', (r, w) => actions.updateFixture(w, id(r), r.body), r => `/admin/fixtures/${id(r)}`, 'Saved.');
post('/admin/fixtures/:id/referee', (r, w) => actions.appointReferee(w, id(r), r.body), r => `/admin/fixtures/${id(r)}`, 'Referee appointment saved.');
post('/admin/fixtures/:id/sheet/:side', (r, w) => actions.saveSheet(w, id(r), r.params.side, r.body), r => `/admin/fixtures/${id(r)}`, 'Team sheet saved.');
post('/admin/fixtures/:id/sheets', (r, w) => actions.saveSheets(w, id(r), r.body), r => `/admin/fixtures/${id(r)}`, 'Team sheets saved.');
post('/admin/fixtures/:id/copy-sheets', (r, w) => actions.copySheets(w, id(r)), r => `/admin/fixtures/${id(r)}`, 'Copied the previous team sheets. Check them and save if you change anything.', 'Not copied');
post('/admin/fixtures/:id/release', (r, w) => actions.releaseRecorder(w, id(r)), r => `/admin/fixtures/${id(r)}`, 'Released. The next device to record this match becomes its recorder.');
post('/admin/fixtures/:id/reopen', (r, w) => actions.reopen(w, id(r)), r => `/admin/fixtures/${id(r)}`, 'Reopened. The referee can correct and resubmit.');
post('/admin/fixtures/:id/delete', (r, w) => actions.deleteFixture(w, id(r)), () => '/admin/fixtures', 'Fixture deleted.', 'Not deleted');
post('/admin/competitions', (r, w) => actions.createCompetition(w, r.body), () => '/admin/competitions', 'Competition added.');
post('/admin/competitions/:id', (r, w) => actions.updateCompetition(w, id(r), r.body), r => `/admin/competitions/${id(r)}`, 'Competition saved.');
post('/admin/competitions/:id/placings', (r, w) => { only(canComp(w, id(r))); return dashboard.savePlacings(id(r), r.body ?? {}, w.name); }, r => `/admin/competitions/${id(r)}#placings`, 'Placings saved.');
post('/admin/competitions/:id/division', (r, w) => actions.addDivision(w, id(r), r.body), r => `/admin/competitions/${id(r)}`, 'Division added. Find it under Competitions.');
post('/admin/competitions/:id/pools', (r, w) => actions.setUpPools(w, id(r), r.body), r => `/admin/competitions/${id(r)}#pools`, 'Pools set up.');
post('/admin/competitions/:id/pools/assign', (r, w) => actions.assignPools(w, id(r), r.body), r => `/admin/competitions/${id(r)}#pools`, 'Seeds and pools saved.');
post('/admin/competitions/:id/pools/spread', (r, w) => actions.spreadPools(w, id(r), r.body), r => `/admin/competitions/${id(r)}#pools`, 'Teams spread across the pools by seed.', 'Not spread');
post('/admin/competitions/:id/pools/schedule', (r, w) => actions.schedulePools(w, id(r), r.body), r => `/admin/competitions/${id(r)}#pools`, 'Pool matches created. Check times and appoint referees in Fixtures.', 'Not created');
post('/admin/competitions/:id/pools/:pool', (r, w) => actions.renamePool(w, id(r), Number((r.params as any).pool), r.body), r => `/admin/competitions/${id(r)}#pools`, 'Pool renamed.');
post('/admin/competitions/:id/pools/:pool/delete', (r, w) => actions.deletePool(w, id(r), Number((r.params as any).pool)), r => `/admin/competitions/${id(r)}#pools`, 'Pool deleted.', 'Not deleted');
post('/admin/competitions/:id/knockouts', (r, w) => actions.createKnockouts(w, id(r), r.body), r => `/admin/competitions/${id(r)}#knockouts`, 'Knockout matches planned.', 'Not created');
post('/admin/competitions/:id/knockouts/delete', (r, w) => actions.deleteKnockouts(w, id(r)), r => `/admin/competitions/${id(r)}#knockouts`, 'Knockout plan deleted.', 'Not deleted');
post('/admin/knockouts/:id', (r, w) => actions.updateKnockout(w, id(r), r.body), r => `/admin/competitions/${one('SELECT competition_id AS c FROM ko_matches WHERE id = ?', id(r))?.c ?? ''}#knockouts`, 'Knockout match saved.');
post('/admin/competitions/:id/delete', (r, w) => actions.deleteCompetition(w, id(r)), () => '/admin/competitions', 'Competition deleted.', 'Not deleted');
post('/admin/clubs', (r, w) => actions.createClub(w, r.body), () => '/admin/clubs', 'Added.');
post('/admin/clubs/:id', (r, w) => actions.updateClub(w, id(r), r.body), r => `/admin/clubs/${id(r)}`, 'Saved.');
post('/admin/clubs/:id/approve', (r, w) => actions.approveClub(w, id(r)), r => `/admin/clubs/${id(r)}`, 'Approved. Its teams can now be entered into competitions.');
post('/admin/clubs/:id/delete', (r, w) => actions.deleteClub(w, id(r)), () => '/admin/clubs', 'Deleted.', 'Not deleted');
post('/admin/clubs/:id/groups', (r, w) => actions.addAgeGroup(w, id(r), r.body), r => `/admin/clubs/${id(r)}`, 'Age group added.');
post('/admin/clubs/:id/groups/:cid/delete', (r, w) => actions.deleteAgeGroup(w, id(r), Number(r.params.cid)), r => `/admin/clubs/${id(r)}`, 'Age group removed.', 'Not removed');
post('/admin/clubs/:id/teams', (r, w) => actions.addClubTeam(w, id(r), r.body), r => `/admin/clubs/${id(r)}`, 'Team added.');
post('/admin/clubs/:id/teams/:cid', (r, w) => actions.setClubTeamGroup(w, id(r), Number(r.params.cid), r.body), r => `/admin/clubs/${id(r)}`, 'Age group saved.');
post('/admin/clubs/:id/teams/:cid/delete', (r, w) => actions.deleteClubTeam(w, id(r), Number(r.params.cid)), r => `/admin/clubs/${id(r)}`, 'Team removed.', 'Not removed');
post('/admin/clubs/:id/players', (r, w) => actions.addPlayer(w, id(r), r.body), r => `/admin/clubs/${id(r)}/players`, 'Player added.');
post('/admin/clubs/:id/players/bulk', (r, w) => actions.addPlayers(w, id(r), r.body), r => `/admin/clubs/${id(r)}/players`, 'Players added.');
post('/admin/players/:id', (r, w) => actions.updatePlayer(w, id(r), r.body), r => `/admin/players/${id(r)}`, 'Player saved.');
app.post<Q>('/admin/players/:id/remove', (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  try { const club = actions.removePlayer(w, Number(req.params.id)); return reply.redirect(`/admin/clubs/${club}/players?msg=${encodeURIComponent('Player removed from the list.')}`); }
  catch (e: any) { return e instanceof Forbidden ? sendHtml(reply, forbiddenPage(w), 403) : reply.redirect(`/admin/players/${req.params.id}?msg=${encodeURIComponent(`Not removed: ${e.message}`)}`); }
});
post('/admin/teams', (r, w) => actions.createTeam(w, r.body), r => `/admin/teams${r.body?.competition_id ? `?c=${r.body.competition_id}` : ''}`, 'Team entered.');
post('/admin/teams/:id', (r, w) => actions.updateTeam(w, id(r), r.body), r => `/admin/teams/${id(r)}`, 'Entry saved.');
post('/admin/teams/:id/delete', (r, w) => actions.deleteTeam(w, id(r)), () => '/admin/teams', 'Entry deleted.', 'Not deleted');
post('/admin/referees', (r, w) => actions.createOfficial(w, r.body), () => '/admin/referees', (m: string) => m);
post('/admin/officials', (r, w) => actions.createOfficial(w, r.body), () => '/admin/referees', (m: string) => m);   // older form address
post('/admin/referees/:id', (r, w) => actions.updateOfficial(w, id(r), r.body), r => `/admin/referees/${id(r)}`, 'Referee saved.');
post('/admin/referees/:id/availability', (r, w) => {
  return actions.setAvailability(w, id(r), r.body);   // the referee manager did it: no email to themselves
}, r => `/admin/referees/${id(r)}`, (res: any) => res.withdrawn.length ? `Availability saved. Taken off ${res.withdrawn.length} match${res.withdrawn.length === 1 ? '' : 'es'}: see Referees → New appointments needed.` : 'Availability saved.');
post('/admin/referees/:id/delete', (r, w) => actions.deleteOfficial(w, id(r)), () => '/admin/referees', (m: string) => m, 'Not deleted');
post('/admin/bodies', (r, w) => actions.createBody(w, r.body), () => '/admin/bodies', (k: string) => k === 'federation' ? 'Federation added. Now add its administrators.' : 'League body added. Now add its administrators.');
post('/admin/bodies/:id/sports', (r, w) => actions.setFederationSports(w, id(r), r.body ?? {}), () => '/admin/bodies', "Federation's sports saved.");
post('/admin/bodies/:id/season', (r, w) => { only(top(w)); const m = Number(r.body?.month); run('UPDATE organisations SET season_start = ? WHERE id = ?', Number.isInteger(m) && m >= 1 && m <= 12 ? m : null, id(r)); }, () => '/admin/bodies', 'Season saved.');
// Red-card hearings: arranged by the league (or UAERF); everyone named with an email is told.
post('/admin/discipline/:id/hearing', async (r, w) => { saveHearing(w, r.params.id, r.body ?? {}); return r.body?.notify ? notifyHearing(r.params.id, baseUrl(r), 'scheduled', e => r.log.error(e)) : -1; },
  r => `/admin/discipline/${r.params.id}#hearing`, (n: number) => n < 0 ? 'Hearing saved. Nobody was emailed.' : `Hearing saved and ${n} ${n === 1 ? 'person' : 'people'} emailed.`);
post('/admin/discipline/:id/hearing/outcome', async (r, w) => { recordOutcome(w, r.params.id, r.body ?? {}); if (r.body?.notify) await notifyHearing(r.params.id, baseUrl(r), 'outcome', e => r.log.error(e)); },
  r => `/admin/discipline/${r.params.id}#hearing`, 'Outcome recorded.');
post('/admin/discipline/:id/hearing/cancel', async (r, w) => { cancelHearing(w, r.params.id); await notifyHearing(r.params.id, baseUrl(r), 'cancelled', e => r.log.error(e)); },
  r => `/admin/discipline/${r.params.id}#hearing`, 'Hearing cancelled and everyone told.');
post('/admin/discipline/:id/return', (r, w) => { only(league(w) || w.refManager); const c = cardById(r.params.id); only(!!c && cardFilter(w)(c)); returnReport(r.params.id, r.body?.note); },
  r => `/admin/discipline/${r.params.id}`, 'Returned. The referee will see your note and can resubmit.', 'Not returned');
post('/admin/contacts/:id/block', (r, w) => { only(w.authority); setBlocked(id(r), true); }, () => '/admin/contacts', 'Blocked. They are signed out and cannot sign in again.');
post('/admin/contacts/:id/unblock', (r, w) => { only(w.authority); setBlocked(id(r), false); }, () => '/admin/contacts', 'Unblocked.');
post('/admin/settings/access', (r, w) => {
  only(w.authority);
  if (r.body?.gate === 'on' && !contactEmail()) throw new Error('add a contact email first (it appears in the terms).');
  setSetting('viewer_gate', r.body?.gate === 'on' ? 'on' : 'off');
}, () => '/admin/settings', 'Saved.');
post('/admin/settings/season', (r, w) => { only(w.authority); setSiteSeasonStart(r.body?.month); }, () => '/admin/settings', 'Season saved.');
post('/admin/settings/reports', (r, w) => { only(w.authority); saveReportRoles(r.body ?? {}); }, () => '/admin/settings', 'Saved who can see match reports.');
post('/admin/settings/contact', (r, w) => {
  only(w.authority);
  const e = String(r.body?.email ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) throw new Error('that is not an email address.');
  setSetting('contact_email', e);
}, () => '/admin/settings', 'Contact email saved.');

// People: add a role (creating the account and inviting them if new), remove roles, resend links.
app.post<Q & { Body: Record<string, string> }>('/admin/people', async (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const back = (m: string, link?: string) => reply.redirect(`/admin/people?msg=${encodeURIComponent(m)}${link ? `&link=${encodeURIComponent(link)}` : ''}`);
  try {
    const [role, kind, scope] = String(req.body?.role ?? '').split('|');
    if (!role) throw new Error('choose a role.');
    if (!canGrant(w, role, kind || null, scope ? Number(scope) : null, req.body?.sport || null) && !canGrant(w, role, kind || null, scope ? Number(scope) : null, grantSports(w)?.[0] ?? null)) throw new Forbidden();
    const u = ensureUser(req.body?.email, req.body?.name);
    grantRole(w, u.id, role, kind || null, scope ? Number(scope) : null, req.body?.sport || null);
    if (!u.isNew) return back('Role added. They will see it next time they sign in.');
    const r = await emailPasswordLink(u.id, 'invite', baseUrl(req), w.name);
    return back(r.sent ? 'Added and invited by email. The invite link is also below.' : `Added, but the invite email could not be sent (${r.error}). Send them the link below.`, r.link);
  } catch (e: any) { return e instanceof Forbidden ? sendHtml(reply, forbiddenPage(w), 403) : back(`Not saved: ${e.message}`); }
});
post('/admin/people/:id/roles/:cid/delete', (r, w) => removeRole(w, Number(r.params.cid)), r => `/admin/people/${id(r)}`, 'Role removed.', 'Not removed');
app.post<Q>('/admin/people/:id/link', async (req, reply) => {
  const w = guard(req, reply); if (!w) return;
  const u = one('SELECT * FROM users WHERE id = ?', Number(req.params.id));
  if (!u || !(league(w) || w.clubs.length)) return sendHtml(reply, forbiddenPage(w), 403);
  const r = await emailPasswordLink(u.id, u.password_hash ? 'reset' : 'invite', baseUrl(req), w.name);
  return reply.redirect(`/admin/people/${u.id}?msg=${encodeURIComponent(r.sent ? 'Sent by email. The link is also below.' : `Not sent by email (${r.error}). Send them the link below.`)}&link=${encodeURIComponent(r.link)}`);
});
post('/admin/people/:id/deactivate', (r, w) => { only(w.authority); run('UPDATE users SET active = 0 WHERE id = ?', id(r)); run('DELETE FROM staff_sessions WHERE user_id = ?', id(r)); }, r => `/admin/people/${id(r)}`, 'Access turned off.');
post('/admin/people/:id/activate', (r, w) => { only(w.authority); run('UPDATE users SET active = 1 WHERE id = ?', id(r)); }, r => `/admin/people/${id(r)}`, 'Access turned back on.');

// ---------- Referee reports (any browser: phone, tablet or computer) ----------
const refSession = (req: any) => { const s = lookupSession(cookie(req, 'ref')); return s?.officialId ?? undefined; };
const setRefCookie = (reply: any, token: string) => reply.header('Set-Cookie', `ref=${token}; HttpOnly; SameSite=Lax; Path=/reports; Max-Age=${30 * 86400}${secure}`);
app.get<{ Querystring: { msg?: string } }>('/reports', (req, reply) => {
  const id = refSession(req);
  return sendHtml(reply, withAppBack(req, id ? refReportsPage(id, req.query.msg) : refLoginPage()));
});
app.post<{ Body: { email?: string; pin?: string } }>('/reports/login', (req, reply) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const key = `${email}|${req.ip}`;
  if (throttled(key)) return sendHtml(reply, refLoginPage('Too many attempts. Try again in 15 minutes.'), 429);
  const o = one('SELECT * FROM officials WHERE email = ?', email);
  if (!o || !checkPin(String(req.body?.pin ?? ''), o.pin_hash)) { attempts.get(key)!.push(Date.now()); return sendHtml(reply, refLoginPage('Email or PIN not recognised.'), 401); }
  setRefCookie(reply, createSession({ officialId: o.id, label: 'web', days: 30 }).token);
  return reply.redirect('/reports');
});
// From the phone app: its sign-in opens the reports pages without typing the PIN again.
// Inside the installed Sport101 Officials app the reports open in the app; "back" is the app page to return to.
const APP_BACK = /^(capacitor|https?):\/\/localhost(:\d+)?\/[\w./-]*$/;
app.post<{ Body: { token?: string; back?: string; next?: string } }>('/reports/handoff', (req, reply) => {
  const s = lookupSession(String(req.body?.token ?? ''));
  if (!s?.officialId) return reply.redirect('/reports');
  setRefCookie(reply, createSession({ officialId: s.officialId, label: 'web', days: 30 }).token);
  const back = String(req.body?.back ?? '');
  if (APP_BACK.test(back)) reply.header('Set-Cookie', [reply.getHeader('Set-Cookie'), `appback=${encodeURIComponent(back)}; Path=/reports; SameSite=Lax; Max-Age=86400${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`].flat().filter(Boolean) as string[]);
  const next = String(req.body?.next ?? '');
  return reply.redirect(/^\/reports\/[\w/?=&%.-]*$/.test(next) ? next : '/reports');
});
/** Inside the app: a bar at the top of the reports pages leading back to it. */
const withAppBack = (req: any, page: string | null) => {
  const b = decodeURIComponent(cookie(req, 'appback') ?? '');
  return page && APP_BACK.test(b) ? page.replace('<body>', `<body><a href="${b.replace(/"/g, '')}" style="display:block;padding:12px 16px;background:#0b1210;color:#fff;font-weight:700;text-decoration:none">‹ Back to the app</a>`) : page;
};
app.post('/reports/logout', (req, reply) => {
  const t = cookie(req, 'ref'); if (t) revokeSession(t);
  reply.header('Set-Cookie', 'ref=; Path=/reports; Max-Age=0'); return reply.redirect('/reports');
});
app.get<{ Params: { id: string }; Querystring: { msg?: string } }>('/reports/:id', (req, reply) => {
  const id = refSession(req); if (!id) return reply.redirect('/reports');
  return sendHtml(reply, withAppBack(req, refReportPage(id, req.params.id, req.query.msg)));
});
app.post<{ Params: { id: string }; Body: Record<string, string> }>('/reports/:id', (req, reply) => {
  const id = refSession(req); if (!id) return reply.redirect('/reports');
  const submit = !!req.body?.submit && !req.body?.save;
  try {
    saveReport(req.params.id, id, req.body, submit);
    return reply.redirect(submit ? `/reports?msg=${encodeURIComponent('Report submitted. Thank you.')}` : `/reports/${req.params.id}?msg=${encodeURIComponent('Draft saved.')}`);
  } catch (e: any) {
    // Keep what they typed: save it as a draft, then show what's missing.
    if (submit) { try { saveReport(req.params.id, id, req.body, false); } catch { /* not theirs */ } }
    return reply.redirect(`/reports/${req.params.id}?msg=${encodeURIComponent(e.message)}`);
  }
});
// Game plans, coach reviews and the season plan (refdev.ts).
const refGo = (reply: any, path: string, msg: string) => reply.redirect(`${path}${path.includes('?') ? '&' : '?'}msg=${encodeURIComponent(msg)}`);
const refPost = (path: string, fn: (id: number, req: any) => unknown, to: (req: any) => string, ok: string) =>
  app.post<{ Params: Record<string, string>; Body: Record<string, string> }>(path, async (req, reply) => {
    const id = refSession(req); if (!id) return reply.redirect('/reports');
    try { const m = await fn(id, req); return refGo(reply, to(req), typeof m === 'string' ? m : ok); }
    catch (e: any) { return refGo(reply, to(req), e.message); }
  });
const refGet = (path: string, fn: (id: number, req: any) => string | null) =>
  app.get<{ Params: Record<string, string>; Querystring: Record<string, string> }>(path, (req, reply) => {
    const id = refSession(req); if (!id) return reply.redirect('/reports');
    const pg = fn(id, req); if (!pg) return reply.code(404).send('Not found');
    return sendHtml(reply, withAppBack(req, pg));
  });
refGet('/reports/matches', (id, r) => refdev.matchesPage(id, r.query.msg));
// Accept or decline appointments (league matches one by one, tournaments once) and the coaches' feedback.
const refName = (id: number) => one('SELECT name FROM officials WHERE id = ?', id)?.name ?? '';
refGet('/reports/appointments', (id, r) => refFrame(refName(id), off.myAppointmentsBody(id), r.query.msg, '/reports/appointments'));
refGet('/reports/feedback', (id, r) => refFrame(refName(id), off.myFeedbackBody(id), r.query.msg, '/reports/feedback'));
refPost('/reports/appointments/tournament', (id, r) => off.answerTournament(id, String(r.query.event ?? ''), String(r.query.sport ?? 'rugby'), r.body?.accept === '1', String(r.body?.note ?? ''), baseUrl(r), e => app.log.error(e)), () => '/reports/appointments', 'Saved.');
refPost('/reports/appointments/:fid', (id, r) => r.body?.accept === '1' ? off.acceptAppointment(id, Number(r.params.fid), r.body?.note)
  : off.declineAppointment(id, Number(r.params.fid), String(r.body?.note ?? ''), baseUrl(r), e => app.log.error(e)), () => '/reports/appointments', 'Saved.');
refGet('/reports/game-plan/:fid', (id, r) => refdev.gamePlanPage(id, Number(r.params.fid), r.query.msg));
refPost('/reports/game-plan/:fid', (id, r) => refdev.saveGamePlan(id, Number(r.params.fid), r.body), r => `/reports/game-plan/${Number(r.params.fid)}`, 'Game plan saved.');
refGet('/reports/review/:fid', (id, r) => refdev.reviewPage(id, Number(r.params.fid), r.query.msg));
const rvPath = (r: any) => `/reports/review/${Number(r.params.fid)}`;
refPost('/reports/review/:fid/header', (id, r) => refdev.saveReviewHeader(id, Number(r.params.fid), r.body), rvPath, 'Saved.');
refPost('/reports/review/:fid/event', (id, r) => refdev.addReviewEvent(id, Number(r.params.fid), r.body), rvPath, 'Line added.');
refPost('/reports/review/:fid/event/:eid', (id, r) => refdev.updateReviewEvent(id, Number(r.params.fid), Number(r.params.eid), r.body), rvPath, 'Line saved.');
refPost('/reports/review/:fid/share', (id, r) => refdev.shareReview(id, Number(r.params.fid), baseUrl(r)), rvPath, 'Shared with the referee. They have been emailed.');
refPost('/reports/review/:fid/reflect/:eid', (id, r) => refdev.reflect(id, Number(r.params.fid), Number(r.params.eid), r.body), rvPath, 'Reflection saved.');
refGet('/reports/plan', (id, r) => r.query.season ? refdev.oldPlanPage(id, String(r.query.season)) : refdev.devPlanPage(id, r.query.msg));
// World Rugby certificates: the referee's own (docs.ts).
refGet('/reports/certificates', (id, r) => docs.certificatesPage(id, r.query.msg));
app.post<{ Body: Record<string, string> }>('/reports/certificates', { bodyLimit: 8_000_000 }, (req, reply) => {
  const id = refSession(req); if (!id) return reply.redirect('/reports');
  try { return refGo(reply, '/reports/certificates', docs.addCert(id, req.body ?? {})); } catch (e: any) { return refGo(reply, '/reports/certificates', e.message); }
});
refPost('/reports/certificates/:cid/remove', (id, r) => docs.removeCert(id, Number(r.params.cid)), () => '/reports/certificates', 'Removed.');
const sendCert = (reply: any, c: ReturnType<typeof docs.certFile>) => !c?.file ? reply.code(404).send('Not found')
  : reply.type(c.file_type!).header('Content-Disposition', `inline; filename="${(c.file_name ?? 'certificate').replace(/"/g, '')}"`).header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff').send(Buffer.from(c.file));
app.get<{ Params: { cid: string } }>('/reports/certificates/:cid/file', (req, reply) => {
  const id = refSession(req); if (!id) return reply.redirect('/reports');
  const c = docs.certFile(Number(req.params.cid)); if (!c || c.official_id !== id) return reply.code(404).send('Not found');
  return sendCert(reply, c);
});
app.get<{ Params: { id: string; cid: string } }>('/admin/referees/:id/certificates/:cid/file', (req, reply) => {
  const w = guard(req, reply); if (!w) return; if (!w.refManager) return sendHtml(reply, forbiddenPage(w), 403);
  const c = docs.certFile(Number(req.params.cid)); if (!c || c.official_id !== Number(req.params.id)) return reply.code(404).send('Not found');
  return sendCert(reply, c);
});
refPost('/reports/plan', (id, r) => refdev.saveDevPlan(id, r.body), () => '/reports/plan', 'Your season plan is saved.');
app.get('/api/reports/due', (req, reply) => { const id = official(req, reply); if (!id) return; return { due: reportsDue(id), answers: off.answersDue(id) }; });

// ---------- Team page: players, parents and team staff (/team) ----------
const memberOf = (req: any) => memberFor(cookie(req, 'member'));
const teamStaffOf = (req: any) => { const w = whoFor(req); return w && staffTeams(w).length ? w : undefined; };
const back = (path: string, m?: { msg?: string; err?: string }) => `${path}${path.includes('?') ? '&' : '?'}${m?.msg ? `msg=${encodeURIComponent(m.msg)}` : `err=${encodeURIComponent(m?.err ?? '')}`}`;
const teamLog = (e: unknown) => app.log.error(e);
type TQ = { Querystring: { msg?: string; err?: string; tab?: string; staff?: string } };
app.get<TQ>('/team', (req, reply) => {
  const email = memberOf(req), w = teamStaffOf(req);
  if (w && (!email || req.query.staff)) return sendHtml(reply, staffHome(w, !!email));
  if (email) return sendHtml(reply, memberHome(email, req.query.msg, req.query.err, !!w));
  return sendHtml(reply, memberSignin(req.query.err));
});
app.get('/team/', (_req, reply) => reply.redirect('/team'));
app.post<{ Body: { email?: string; terms?: string } }>('/team/signin', async (req, reply) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (limited(`team|${email}`, 5, 15 * 60_000) || limited(`team|${req.ip}`, 30, 15 * 60_000)) return sendHtml(reply, memberSignin('Too many requests. Try again in 15 minutes.', email), 429);
  try { await requestMemberLink(req.body, baseUrl(req)); } catch (e: any) { return sendHtml(reply, memberSignin(e.message, email), 400); }
  return sendHtml(reply, memberCheck());
});
// The emailed link opens a button (so mail scanners that open links don't use it up).
app.get<{ Querystring: { t?: string } }>('/team/link', (req, reply) => sendHtml(reply, memberConfirm(String(req.query.t ?? ''))));
app.post<{ Body: { t?: string } }>('/team/link', (req, reply) => {
  try {
    const s = useMemberLink(String(req.body?.t ?? ''));
    reply.header('Set-Cookie', `member=${s}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${180 * 86400}${secure}`);
    return reply.redirect('/team');
  } catch (e: any) { return sendHtml(reply, memberProblem(e.message), 400); }
});
app.post('/team/signout', (req, reply) => {
  const t = cookie(req, 'member'); if (t) endMemberSession(t);
  reply.header('Set-Cookie', 'member=; Path=/; Max-Age=0'); return reply.redirect('/team');
});
app.post<{ Body: { a?: string; p?: string; ans?: string; note?: string } }>('/team/answer', (req, reply) => {
  const email = memberOf(req); if (!email) return reply.redirect('/team');
  try { answer(email, Number(req.body?.a), Number(req.body?.p), String(req.body?.ans), req.body?.note); return reply.redirect(`/team?msg=${encodeURIComponent('Thanks, answer saved.')}#a${Number(req.body?.a)}`); }
  catch (e: any) { return reply.redirect(back('/team', { err: e.message })); }
});
app.post<{ Body: { f?: string; p?: string; a?: string } }>('/team/confirm', async (req, reply) => {
  const email = memberOf(req); if (!email) return reply.redirect('/team');
  try { await answerSelection(email, Number(req.body?.f), Number(req.body?.p), String(req.body?.a), baseUrl(req), teamLog); return reply.redirect(`/team?msg=${encodeURIComponent(req.body?.a === 'accepted' ? 'Accepted. See you there!' : 'Thanks for letting the coach know.')}#f${Number(req.body?.f)}`); }
  catch (e: any) { return reply.redirect(back('/team', { err: e.message })); }
});
// Installable page, notifications
app.get('/team/sw.js', (_req, reply) => reply.type('application/javascript').header('Cache-Control', 'no-cache').header('Service-Worker-Allowed', '/team').send(SW_JS));
app.get('/team/push.js', (_req, reply) => reply.type('application/javascript').header('Cache-Control', 'no-cache').send(PUSH_JS));
app.get('/team/manifest.webmanifest', (_req, reply) => reply.type('application/manifest+json').send(MANIFEST));
app.get('/team/push-key', (_req, reply) => reply.type('text/plain').send(pushPublicKey()));
app.post('/team/push', (req, reply) => {
  const email = memberOf(req), w = whoFor(req);
  const who = email ? `m:${email}` : w?.userId ? `u:${w.userId}` : null;
  if (!who) return reply.code(401).send({ error: 'sign_in' });
  try { savePush(who, req.body); return { ok: true }; } catch (e: any) { return reply.code(400).send({ error: e.message }); }
});
app.post<{ Body: { endpoint?: string } }>('/team/push/off', (req) => { dropPush(String(req.body?.endpoint ?? '')); return { ok: true }; });

// Team staff
function teamGuard(req: any, reply: any, teamId: number) {
  const w = whoFor(req);
  if (!w) { reply.redirect(`/login?next=${encodeURIComponent(req.url)}`); return undefined; }
  if (!teamRole(w, teamId)) { sendHtml(reply, null); return undefined; }
  return w;
}
app.get<TQ & { Params: { id: string } }>('/team/t/:id', (req, reply) => {
  const id = Number(req.params.id); const w = teamGuard(req, reply, id); if (!w) return;
  return sendHtml(reply, teamPage(w, id, String(req.query.tab ?? ''), req.query.msg, req.query.err, Number((req.query as any).season) || undefined));
});
// A player's minutes, cards and medical record: the team's staff, for players in the team or picked by it.
app.get<{ Params: { id: string; pid: string }; Querystring: { season?: string } }>('/team/t/:id/p/:pid', (req, reply) => {
  const id = Number(req.params.id); const w = teamGuard(req, reply, id); if (!w) return;
  const pid = Number(req.params.pid);
  const p = roster(id).find(x => x.id === pid) ?? (entriesOf(id).length ? one(`SELECT * FROM players WHERE id = ? AND id IN (SELECT player_id FROM team_sheets WHERE team_id IN (${entriesOf(id).map(Number).join(',')}))`, pid) : undefined);
  if (!p) return sendHtml(reply, null);
  return sendHtml(reply, playerPage(w, id, p, Number(req.query.season) || undefined));
});
const teamAction = (path: string, fn: (w: Who, id: number, req: any) => Promise<string | void> | string | void, after = (id: number, req: any) => `/team/t/${id}${req.query?.tab ? `?tab=${req.query.tab}` : ''}`) =>
  app.post<{ Params: { id: string; x?: string }; Body: any }>(path, async (req, reply) => {
    const id = Number(req.params.id); const w = teamGuard(req, reply, id); if (!w) return;
    try { const m = await fn(w, id, req); return reply.redirect(back(after(id, req), { msg: m || 'Saved.' })); }
    catch (e: any) { return reply.redirect(back(after(id, req), { err: e.message })); }
  });
// Coaches rate the referee after the match (within 48 hours): a to-do on their Team page.
app.get<{ Params: { f: string; t: string }; Querystring: { msg?: string; err?: string } }>('/team/rate/:f/:t', (req, reply) => {
  const t = Number(req.params.t); const w = teamGuard(req, reply, t); if (!w) return;
  const r = off.ratingForm(w, Number(req.params.f), t);
  if (!r) return sendHtml(reply, null);
  return sendHtml(reply, teamLayout(r.title, html`${flash(req.query.msg, req.query.err)}${r.body}`, { back: `/team/t/${t}`, home: homeFor(w), signout: '/admin/logout' }));
});
app.post<{ Params: { f: string; t: string }; Body: Record<string, string> }>('/team/rate/:f/:t', async (req, reply) => {
  const t = Number(req.params.t); const w = teamGuard(req, reply, t); if (!w) return;
  try { const m = await off.rateReferee(w, Number(req.params.f), t, req.body ?? {}, baseUrl(req), e => app.log.error(e)); return reply.redirect(back(`/team/t/${t}`, { msg: m })); }
  catch (e: any) { return reply.redirect(back(`/team/rate/${Number(req.params.f)}/${t}`, { err: e.message })); }
});
teamAction('/team/t/:id/announce', async (w, id, req) => { await createAnnouncement(w, id, req.body, baseUrl(req), teamLog); return 'Sent to the team.'; }, id => `/team/t/${id}`);
teamAction('/team/t/:id/remind/:x', async (w, id, req) => { const r = await remindTeam(w, id, Number(req.params.x), baseUrl(req), teamLog); return `Reminder sent (${r.pushed} by notification, ${r.emailed} by email).`; });
teamAction('/team/t/:id/cancel/:x', (w, id, req) => { cancelAnnouncement(w, id, Number(req.params.x)); return 'Cancelled.'; });
teamAction('/team/t/:id/hia/:x', (w, id, req) => { checkHia(w, id, String(req.params.x), String(req.body?.outcome)); return req.body?.outcome === 'failed' ? 'Failed HIA recorded: the player is stood down.' : 'HIA passed recorded.'; }, id => `/team/t/${id}?tab=players`);
teamAction('/team/t/:id/standdown', (w, id, req) => { addStandDown(w, id, req.body); return 'Player stood down.'; }, id => `/team/t/${id}?tab=players`);
teamAction('/team/t/:id/standdown/:x/clear', (w, id, req) => { clearStandDown(w, id, Number(req.params.x)); return 'Stand-down cleared.'; }, id => `/team/t/${id}?tab=players`);
teamAction('/team/t/:id/roster', (w, id, req) => saveRoster(w, id, req.body), id => `/team/t/${id}?tab=players`);
teamAction('/team/t/:id/staff', (w, id, req) => addTeamStaff(w, id, req.body, baseUrl(req)), id => `/team/t/${id}?tab=players`);
teamAction('/team/t/:id/staff/:x/remove', (w, id, req) => removeTeamStaff(w, id, Number(req.params.x)), id => `/team/t/${id}?tab=players`);
teamAction('/team/t/:id/club', (w, id, req) => saveClubTeamSettings(w, id, req.body), id => `/team/t/${id}?tab=players`);

teamAction('/team/t/:id/colours', (w, id, req) => { const t = clubTeam(id)!; if (!(w.authority || w.clubs.includes(t.club_id))) throw new Error('Only a club administrator can change the club colours.'); return docs.saveClubColours(t.club_id, req.body); }, id => `/team/t/${id}?tab=players`);

// ---------- Documents: players' national IDs, referees' certificates, phone hand-off (docs.ts) ----------
type IdWho = { p: { id: number; first_name: string; last_name: string; club_id: number }; staff: boolean; full?: boolean; by: string; back: string; nav: { home?: string; signout?: string } };
function idAccess(req: any, pid: number): IdWho | null {
  const p = one<{ id: number; first_name: string; last_name: string; club_id: number; club_team_id: number | null; age_group_id: number | null }>(
    'SELECT id, first_name, last_name, club_id, club_team_id, age_group_id FROM players WHERE id = ? AND active = 1', pid);
  if (!p) return null;
  const email = memberOf(req);
  if (email && docs.memberOwns(email, pid)) return { p, staff: false, by: email, back: '/team', nav: { signout: '/team/signout' } };
  const w = whoFor(req); const t = Number(req.query?.t) || 0;
  if (w && (w.authority || w.clubs.includes(p.club_id) || (p.club_team_id != null && w.teamIds.includes(p.club_team_id)) || (p.age_group_id != null && w.groups.includes(p.age_group_id))
    || (t && teamRole(w, t) === 'manager' && roster(t).some(x => x.id === pid))))
    return { p, staff: true, full: w.authority || w.clubs.includes(p.club_id), by: w.name, back: t ? `/team/t/${t}?tab=players` : Number(req.query?.c) ? `/admin/clubs/${Number(req.query.c)}` : '/team?staff=1', nav: { home: homeFor(w), signout: '/admin/logout' } };
  return null;
}
app.get<{ Params: { pid: string }; Querystring: { t?: string; c?: string; msg?: string; err?: string } }>('/team/id/:pid', (req, reply) => {
  const a = idAccess(req, Number(req.params.pid));
  if (!a) return memberOf(req) || whoFor(req) ? sendHtml(reply, null) : reply.redirect('/team');
  return sendHtml(reply, idPage(a.p, { back: a.back, nav: a.nav, msg: req.query.msg, err: req.query.err, staff: !!a.full, q: a.staff ? (req.query.t ? `t=${Number(req.query.t)}` : (req.query as any).c ? `c=${Number((req.query as any).c)}` : '') : '' }));
});
app.post<{ Params: { pid: string }; Querystring: { t?: string }; Body: Record<string, string> }>('/team/id/:pid', (req, reply) => {
  const a = idAccess(req, Number(req.params.pid)); if (!a) return reply.redirect('/team');
  const self = `/team/id/${a.p.id}?${req.query.t ? `t=${Number(req.query.t)}&` : ''}`;
  try { const m = docs.saveId(a.p.id, req.body ?? {}, a.by); return reply.redirect(`${a.back}${a.back.includes('?') ? '&' : '?'}msg=${encodeURIComponent(m)}`); }
  catch (e: any) { return reply.redirect(`${self}err=${encodeURIComponent(e.message)}`); }
});
// Phone hand-off: the computer asks for a code, the phone reads the document and sends the details back.
// Certificates start from the referee pages (their sign-in cookie belongs to /reports), IDs from the Team page.
for (const path of ['/scan/new', '/reports/scan/new']) app.post<{ Body: { kind?: string; subject?: string } }>(path, (req, reply) => {
  const kind = req.body?.kind === 'cert' ? 'cert' : 'id';
  if (kind === 'cert') {
    const oid = refSession(req); if (!oid) return reply.code(401).send({ error: 'Sign in again.' });
    return docs.newScan('cert', `official:${oid}`, one<{ name: string }>('SELECT name FROM officials WHERE id = ?', oid)!.name);
  }
  const pid = Number(String(req.body?.subject ?? '').split(':')[1]); const a = idAccess(req, pid);
  if (!a) return reply.code(403).send({ error: 'Not allowed.' });
  return docs.newScan('id', `player:${pid}`, `${a.p.first_name} ${a.p.last_name}`);
});
app.get<{ Params: { token: string } }>('/scan/:token', (req, reply) => reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').send(docs.scanPhonePage(req.params.token)));
app.post<{ Params: { token: string } }>('/scan/:token', { bodyLimit: 8_000_000 }, (req, reply) => {
  try { docs.scanPut(req.params.token, req.body); return { ok: true }; } catch (e: any) { return reply.code(400).send({ error: e.message }); }
});
app.get<{ Params: { token: string }; Querystring: { key?: string } }>('/scan/:token/result', (req, reply) => reply.header('Cache-Control', 'no-store').send(docs.scanTake(req.params.token, String(req.query.key ?? ''))));

// One match of a team
function matchGuard(req: any, reply: any) {
  const w = whoFor(req);
  if (!w) { reply.redirect(`/login?next=${encodeURIComponent(req.url)}`); return undefined; }
  const c = matchCtx(w, Number(req.params.f), Number(req.params.e));
  if (!c || !c.role) { sendHtml(reply, null); return undefined; }
  return { w, c };
}
app.get<TQ & { Params: { f: string; e: string } }>('/team/m/:f/:e', (req, reply) => {
  const g = matchGuard(req, reply); if (!g) return;
  return sendHtml(reply, teamMatchPage(g.w, g.c, req.query.msg, req.query.err, String(req.query.tab ?? '')));
});
const matchAction = (path: string, tab: string, fn: (w: Who, c: MatchCtx, req: any) => Promise<string> | string) =>
  app.post<{ Params: { f: string; e: string }; Body: any }>(path, async (req, reply) => {
    const g = matchGuard(req, reply); if (!g) return;
    const to = `/team/m/${g.c.f.id}/${g.c.entryId}?tab=${tab}`;
    try { return reply.redirect(back(to, { msg: await fn(g.w, g.c, req) })); } catch (e: any) { return reply.redirect(back(to, { err: e.message })); }
  });
matchAction('/team/m/:f/:e/ask', 'team', async (w, c, req) => { await askAvailability(w, c.f.id, c.entryId, baseUrl(req), teamLog); return 'Asked the players who haven\'t answered.'; });
matchAction('/team/m/:f/:e/select', 'team', (w, c, req) => `Team saved: ${saveSelection(w, c, req.body)} players.`);
matchAction('/team/m/:f/:e/last', 'team', (w, c) => { const r = startFromLast(w, c); return `Started from the last team: ${r.kept} players.${r.left.length ? ` Left out: ${r.left.join('; ')}.` : ''}`; });
matchAction('/team/m/:f/:e/publish', 'team', async (w, c, req) => { const r = await publishTeam(w, c, baseUrl(req), teamLog); return (r.told ? `Told ${r.told} player${r.told === 1 ? '' : 's'}: they accept or decline on the Team page.` : 'Everyone picked has already been told.') + (r.skipped ? ` ${r.skipped} suspended or stood-down player${r.skipped === 1 ? ' was' : 's were'} not told: take them out of the team.` : ''); });
matchAction('/team/m/:f/:e/matchday', 'day', async (w, c, req) => { const r = await sendMatchday(w, c, req.body, baseUrl(req), teamLog); return `Match-day details sent (${r.pushed} by notification, ${r.emailed} by email).`; });
matchAction('/team/m/:f/:e/share', 'stats', (w, c, req) => { setShare(w, c, !!req.body?.on); return req.body?.on ? `Shared with ${c.opp}.` : 'Not shared.'; });
matchAction('/team/m/:f/:e/chat', 'chat', async (w, c, req) => { await postMessage(w, c, req.body?.body, baseUrl(req), teamLog); return 'Sent.'; });

app.setNotFoundHandler((_req, reply) => sendHtml(reply, null));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startBackups();
  off.startOfficiatingNotices(() => process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae'));
  docs.startExpiryNotices(() => process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae'));
  const port = Number(process.env.PORT ?? 3000);
  await app.listen({ port, host: '0.0.0.0' });
}
export { all, timeline };
