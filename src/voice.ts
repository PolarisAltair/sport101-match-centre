// Voice comms (prototype). Each match with voice switched on (major games, by the league administrator) gets a
// room on our own media server (LiveKit, self-hosted). Who can do what in the room:
//   referee        open mic, live all match: sent by the pitch hub (the lapel receiver plugged into a phone at
//                  halfway), or by the referee's own phone when there is no hub; hears everyone in the earpiece
//   AR1, AR2, 4th  push-to-talk (hold the button)
//   everyone else  listen only: 5th official, referee coach, referee managers and assessors, the stream producer
// The media server checks each person's room token, which says whether they may send audio. Push-to-talk is held
// by the app (the microphone is muted unless the button is down). Recordings: the hub and the referee's phone upload
// the open mic in one-minute pieces; each push-to-talk turn uploads as one clip. Transcripts come in the pilot.
import { createHmac, randomBytes, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { all, one, run, nowIso } from './db.ts';
import { html, fmtDateTime, fmtTime, type Raw } from './html.ts';
import { type FixtureRow } from './derive.ts';
import { type Who, canAppoint, fedFor, sportOfComp } from './staff.ts';

export const VOICE = {
  url: process.env.LIVEKIT_URL ?? '',                // what phones connect to, e.g. wss://app.sport101.ae
  key: process.env.LIVEKIT_API_KEY ?? '',
  secret: process.env.LIVEKIT_API_SECRET ?? '',
};
export const voiceReady = () => !!(VOICE.url && VOICE.key && VOICE.secret);
const DIR = process.env.VOICE_DIR ?? (process.env.DB_FILE === ':memory:' ? join(tmpdir(), 'sport101-voice') : join(dirname(process.env.DB_FILE ?? 'data/match-centre.db'), 'voice'));
/** Where match recordings are kept (a folder per match). */
export const voiceDir = () => DIR;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const TOKEN_HOURS = 4;

export type VoiceMode = 'open' | 'ptt' | 'listen';
// ROOM_PREFIX keeps a second copy of the app (the demo) out of the live site's rooms on the shared media server.
export const roomOf = (fixtureId: number) => `${process.env.ROOM_PREFIX ?? ''}match-${fixtureId}`;

/** League administrators of the competition (and UAERF) switch voice on for major games. */
export const canSwitchVoice = (w: Who, compId: number) => fedFor(w, sportOfComp(compId)) || w.leagueOrgs.includes(one('SELECT organisation_id FROM competitions WHERE id = ?', compId)?.organisation_id);
/** May listen live from the admin: UAERF, referee managers, and the competition's league administrators. */
export const canListen = (w: Who, compId: number) => (w.refManager && canAppoint(w, compId)) || canSwitchVoice(w, compId);

/** What an appointed official may do in the match's room. */
export function officialMode(f: FixtureRow, officialId: number): { role: string; mode: VoiceMode } | null {
  if (f.referee_id === officialId) return { role: 'Referee', mode: 'open' };
  if (f.ar1_id === officialId) return { role: 'AR1', mode: 'ptt' };
  if (f.ar2_id === officialId) return { role: 'AR2', mode: 'ptt' };
  if (f.fourth_official_id === officialId) return { role: '4th official', mode: 'ptt' };
  if (f.fifth_official_id === officialId) return { role: '5th official', mode: 'listen' };
  if (f.coach_id === officialId) return { role: 'Referee coach', mode: 'listen' };
  return null;
}

// ---------- Room tokens (LiveKit access tokens: a JWT signed with the server's secret) ----------
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
export function roomToken(fixtureId: number, identity: string, name: string, mode: VoiceMode, role: string) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: VOICE.key, sub: identity, name, nbf: now - 10, exp: now + TOKEN_HOURS * 3600, metadata: JSON.stringify({ role, mode }),
    video: { room: roomOf(fixtureId), roomJoin: true, canSubscribe: true, canPublish: mode !== 'listen', canPublishData: false,
      ...(mode !== 'listen' ? { canPublishSources: ['microphone'] } : {}) } };
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), body = b64(JSON.stringify(claims));
  const sig = createHmac('sha256', VOICE.secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
/** A media server access token for any room (camera rooms too). minutes: how long it may be used to join. */
export function accessToken(room: string, identity: string, name: string, o: { publish: boolean; sources?: string[]; admin?: boolean; minutes?: number; metadata?: object }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: VOICE.key, sub: identity, name, nbf: now - 10, exp: now + (o.minutes ?? 60) * 60, ...(o.metadata ? { metadata: JSON.stringify(o.metadata) } : {}),
    video: { room, roomJoin: !o.admin, ...(o.admin ? { roomAdmin: true } : {}), canSubscribe: !o.admin, canPublish: o.publish, canPublishData: false, ...(o.publish && o.sources ? { canPublishSources: o.sources } : {}) } };
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), body = b64(JSON.stringify(claims));
  return `${head}.${body}.${createHmac('sha256', VOICE.secret).update(`${head}.${body}`).digest('base64url')}`;
}
/** Takes someone out of a room at once (best effort: the media server's API inside Docker). */
export function kickFromRoom(room: string, identity: string) {
  const api = process.env.LIVEKIT_API_URL ?? '';
  if (!api || !voiceReady()) return;
  fetch(`${api}/twirp/livekit.RoomService/RemoveParticipant`, { method: 'POST', signal: AbortSignal.timeout(3000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken(room, 'sport101-server', 'Sport101', { publish: false, admin: true, minutes: 2 })}` },
    body: JSON.stringify({ room, identity }) }).catch(() => {});
}
export const joinInfo = (fixtureId: number, identity: string, name: string, mode: VoiceMode, role: string) =>
  ({ url: VOICE.url, token: roomToken(fixtureId, identity, name, mode, role), room: roomOf(fixtureId), mode, role, name });

// ---------- Switching voice on, and the pitch hub link ----------
export const voiceOn = (fixtureId: number) => !!one('SELECT voice_on FROM fixtures WHERE id = ?', fixtureId)?.voice_on;
export function setVoice(fixtureId: number, on: boolean) {
  run('UPDATE fixtures SET voice_on = ? WHERE id = ?', on ? 1 : 0, fixtureId);
}
/** A secret link for the pitch hub phone. A new one replaces the old. Returns the key (shown once). */
export function newHubKey(fixtureId: number) {
  const key = randomBytes(18).toString('base64url');
  run('UPDATE fixtures SET voice_hub_key = ? WHERE id = ?', sha(key), fixtureId);
  return key;
}
export const hubKeyOk = (fixtureId: number, key: unknown) => {
  const h = one('SELECT voice_hub_key FROM fixtures WHERE id = ?', fixtureId)?.voice_hub_key;
  return !!h && typeof key === 'string' && key.length > 10 && sha(key) === h;
};

// ---------- Recordings ----------
const TYPES: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3' };
export const MAX_CLIP = 8 * 1024 * 1024;
export interface ClipMeta { kind: 'open' | 'ptt'; speaker: string; role: string; startedAt?: string; ms?: number }
export function saveClip(fixtureId: number, type: string, bytes: Buffer, m: ClipMeta) {
  const base = String(type).split(';')[0].trim();
  const ext = TYPES[base];
  if (!ext) throw new Error('unsupported_type');
  if (!bytes.length || bytes.length > MAX_CLIP) throw new Error('bad_size');
  const name = `${Date.now()}-${randomBytes(4).toString('hex')}.${ext}`, dir = join(DIR, String(fixtureId));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
  const started = m.startedAt && !Number.isNaN(Date.parse(m.startedAt)) ? new Date(m.startedAt).toISOString() : nowIso();
  return Number(run('INSERT INTO voice_clips (fixture_id, kind, speaker, role, file, type, bytes, started_at, ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    fixtureId, m.kind === 'ptt' ? 'ptt' : 'open', m.speaker.slice(0, 100), m.role.slice(0, 40), name, base, bytes.length, started,
    Number.isFinite(m.ms) ? Math.max(0, Math.min(3_600_000, Math.round(m.ms!))) : null, nowIso()).lastInsertRowid);
}
export const clipsOf = (fixtureId: number) =>
  all<{ id: number; kind: string; speaker: string; role: string; type: string; bytes: number; started_at: string; ms: number | null }>(
    'SELECT id, kind, speaker, role, type, bytes, started_at, ms FROM voice_clips WHERE fixture_id = ? ORDER BY started_at, id', fixtureId);
export function clipFile(id: number) {
  const c = one('SELECT * FROM voice_clips WHERE id = ?', id);
  if (!c) return null;
  const path = join(DIR, String(c.fixture_id), c.file);
  return existsSync(path) ? { fixtureId: c.fixture_id as number, type: c.type as string, bytes: readFileSync(path) } : null;
}

// ---------- Fixture page box ----------
export function voiceBox(f: FixtureRow, w: Who, hubLink?: string): Raw {
  const sw = canSwitchVoice(w, f.competition_id), on = voiceOn(f.id), clips = on || sw ? clipsOf(f.id) : [];
  if (!on && !sw) return html``;
  const mins = (ms: number | null) => ms ? `${Math.max(1, Math.round(ms / 1000))} s` : '';
  return html`<section class="card form" id="voice"><h2>Match Comms ${on ? html`<span class="badge live">On</span>` : html`<span class="badge muted">Off</span>`}</h2>
    ${!voiceReady() ? html`<p class="warnbox-admin">The voice server isn't set up on this computer yet (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET in .env).</p>` : ''}
    <p class="note">For major games. The referee's lapel mic is live all match; AR1, AR2 and the 4th official hold to talk; everyone else listens.</p>
    ${sw ? html`<form method="post" action="/admin/fixtures/${f.id}/voice" class="inline"><input type="hidden" name="on" value="${on ? '' : '1'}"><button class="small ${on ? 'secondary' : ''}">${on ? 'Switch Match Comms off' : 'Switch Match Comms on for this match'}</button></form>` : ''}
    ${on && sw ? html`<h3>Pitch hub</h3><p class="note">Open the hub link on the phone at halfway, with the lapel mic receiver plugged in. Making a new link stops the old one.</p>
      ${hubLink ? html`<input readonly value="${hubLink}" onclick="this.select()" aria-label="Pitch hub link">` : ''}
      <form method="post" action="/admin/fixtures/${f.id}/voice/hub" class="inline"><button class="small secondary">${hubLink ? 'Make another hub link' : 'Make a hub link (replaces any earlier one)'}</button></form>` : ''}
    ${on && canListen(w, f.competition_id) ? html`<p><a class="btn small" href="/voice/listen.html?f=${f.id}" target="_blank" rel="noopener">Listen live</a></p>` : ''}
    ${clips.length ? html`<h3>Recordings (${clips.length})</h3><ul class="plain voiceclips">${clips.map(c => html`<li><small>${fmtTime(c.started_at)}</small> <b>${c.speaker}</b> <small>${c.role}${c.kind === 'open' ? ' · open mic' : ''} ${mins(c.ms)}</small>
      <audio controls preload="none" src="/admin/voice/clips/${c.id}"></audio></li>`)}</ul>` : on ? html`<p class="note">No recordings yet.</p>` : ''}
  </section>`;
}
export { fmtDateTime };
