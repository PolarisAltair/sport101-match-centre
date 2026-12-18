// Screens on the public match page: the official stream (from the stream kit) and community cameras. A QR sign at
// the pitch says "Be the camera": a parent or supporter opens the match's camera page, goes live on their own
// account (Facebook, YouTube, Twitch, Instagram, TikTok) and adds the link. Up to 4 screens a match. Anyone with the
// page can add a camera (no sign-in); the broadcast crew, the organisers and either team's managers can remove one at
// once, and that browser can't add another to the match. Links must be to a known video site (no other links).
import { createHash } from 'node:crypto';
import { all, one, run, nowIso } from './db.ts';
import { html, raw, type Raw } from './html.ts';
import { voiceReady, accessToken, kickFromRoom, VOICE } from './voice.ts';

export const MAX_SCREENS = 4;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const HOST = () => { try { return new URL(process.env.PUBLIC_URL ?? `https://${process.env.DOMAIN ?? 'app.sport101.ae'}`).hostname; } catch { return 'app.sport101.ae'; } };

// ---------- Video links ----------
/** A YouTube video's id from any of its link shapes (watch, youtu.be, live, shorts, embed), or null. */
export function youtubeId(url: string): string | null {
  let u: URL; try { u = new URL(url); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  const ok = (id: string | null | undefined) => id && /^[\w-]{11}$/.test(id) ? id : null;
  if (host === 'youtu.be') return ok(u.pathname.slice(1).split('/')[0]);
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  if (u.pathname === '/watch') return ok(u.searchParams.get('v'));
  const m = /^\/(live|shorts|embed)\/([^/?#]+)/.exec(u.pathname);
  return m ? ok(m[2]) : null;
}
export const PLATFORM_NAMES: Record<string, string> = { sport101: 'Live here', youtube: 'YouTube', facebook: 'Facebook', twitch: 'Twitch', instagram: 'Instagram', tiktok: 'TikTok', other: 'Video' };
/** Which site a link is on, and the player to show it in the page (Instagram and TikTok lives can't be shown in a page). */
export function videoOf(url: string): { platform: string; embed: string | null } {
  let u: URL; try { u = new URL(url); } catch { return { platform: 'other', embed: null }; }
  const h = u.hostname.replace(/^(www|m|web|mobile)\./, '');
  const yt = youtubeId(url);
  if (yt) return { platform: 'youtube', embed: `https://www.youtube-nocookie.com/embed/${yt}?rel=0&playsinline=1` };
  if (h === 'youtube.com' || h === 'youtu.be') return { platform: 'youtube', embed: null };
  if (h === 'facebook.com' || h === 'fb.watch') return { platform: 'facebook', embed: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&show_text=false&width=1280` };
  if (h === 'twitch.tv') {
    const v = /^\/videos\/(\d+)/.exec(u.pathname), ch = /^\/([\w]{3,25})\/?$/.exec(u.pathname);
    return { platform: 'twitch', embed: v ? `https://player.twitch.tv/?video=${v[1]}&parent=${HOST()}&autoplay=false` : ch ? `https://player.twitch.tv/?channel=${ch[1]}&parent=${HOST()}&autoplay=false` : null };
  }
  if (h === 'instagram.com') return { platform: 'instagram', embed: null };
  if (h === 'tiktok.com' || h === 'vm.tiktok.com') return { platform: 'tiktok', embed: null };
  return { platform: 'other', embed: null };
}
/** Checks a camera link: https, a known video site, and a video rather than a channel page. */
export function checkCameraUrl(raw: unknown): string {
  const s = String(raw ?? '').trim();
  let u: URL; try { u = new URL(s); } catch { throw new Error('that is not a link. Copy the link of your live video (Share → Copy link) and paste it here.'); }
  if (u.protocol !== 'https:' || s.length > 500) throw new Error('use the https:// link of your live video.');
  const v = videoOf(s);
  if (v.platform === 'other') throw new Error('use a link to YouTube, Facebook, Instagram, TikTok or Twitch.');
  if (v.platform === 'youtube' && !v.embed) throw new Error('that is the YouTube channel, not the video. Once you are live, use Share → Copy link.');
  return u.toString();
}

// ---------- Screens ----------
export interface Screen { key: string; kind: 'official' | 'camera'; id: number | null; name: string; url: string; platform: string; embed: string | null; live: boolean }
export interface Camera { id: number; fixture_id: number; kind: string; name: string; url: string; platform: string; owner_hash: string; created_at: string; last_seen: string | null; stopped_at: string | null; removed_at: string | null }
/** A camera filming from the camera page sends a heartbeat every 20 seconds; after a minute without one it has gone. */
export const LIVE_GONE_MS = 60_000;
const goneBefore = () => new Date(Date.now() - LIVE_GONE_MS).toISOString();
export const activeCameras = (fixtureId: number) =>
  all<Camera>(`SELECT * FROM match_cameras WHERE fixture_id = ? AND stopped_at IS NULL AND removed_at IS NULL AND (kind != 'live' OR last_seen >= ?) ORDER BY created_at, id`, fixtureId, goneBefore());
/** The official stream first, then the community cameras: at most 4. */
export function screensOf(fixtureId: number): Screen[] {
  const official = one<{ video_url: string | null }>('SELECT video_url FROM broadcasts WHERE fixture_id = ?', fixtureId)?.video_url;
  const out: Screen[] = official ? [{ key: 'official', kind: 'official', id: null, name: 'Official stream', url: official, ...videoOf(official), live: false }] : [];
  for (const c of activeCameras(fixtureId)) out.push({ key: `cam-${c.id}`, kind: 'camera', id: c.id, name: c.name, url: c.url, platform: c.platform, embed: c.kind === 'live' ? null : videoOf(c.url).embed, live: c.kind === 'live' });
  return out.slice(0, MAX_SCREENS);
}
export const freeSlots = (fixtureId: number) => Math.max(0, MAX_SCREENS - screensOf(fixtureId).length);
/** Changes when a screen is added, changed or removed (the match page then shows the new set). */
export const screensVersion = (fixtureId: number) => screensOf(fixtureId).map(s => `${s.key}:${s.url}`).join('|');

// ---------- Adding, changing, stopping and removing cameras ----------
export const ownerHash = (token: string) => sha(`cam:${token}`);
/** This browser's camera on the match (a live one may have lapsed: it can start again). */
export const myCamera = (fixtureId: number, token: string | undefined) => token
  ? one<Camera>('SELECT * FROM match_cameras WHERE fixture_id = ? AND owner_hash = ? AND stopped_at IS NULL AND removed_at IS NULL', fixtureId, ownerHash(token)) ?? null : null;
// By browser only, not by network address: parents at a venue share its Wi-Fi or their carrier's address, so
// blocking an address would block everyone there. (The address is kept, for the organisers' records.)
const wasRemoved = (fixtureId: number, owner: string, _ip: string | null) =>
  !!one(`SELECT 1 AS k FROM match_cameras WHERE fixture_id = ? AND removed_at IS NOT NULL AND owner_hash = ?`, fixtureId, owner);
/** Adds this browser's camera, or changes its link. */
export function addCamera(f: { id: number; status: string }, b: { name?: unknown; url?: unknown; agree?: unknown }, token: string, ip: string) {
  if (f.status === 'submitted') throw new Error('this match has finished.');
  const owner = ownerHash(token), ipHash = sha(`ip:${ip}`);
  if (wasRemoved(f.id, owner, ipHash)) throw new Error('the organisers removed a camera from this browser for this match.');
  const name = String(b.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) throw new Error('add a name for your camera, e.g. "Sara, Falcons parent".');
  if (!b.agree) throw new Error('please tick that you will follow the filming rules.');
  const url = checkCameraUrl(b.url);
  const mine = myCamera(f.id, token);
  if (activeCameras(f.id).some(c => c.url === url && c.id !== mine?.id)) throw new Error('that video is already on the match page.');
  if (mine) { run(`UPDATE match_cameras SET name = ?, url = ?, platform = ?, kind = 'link' WHERE id = ?`, name, url, videoOf(url).platform, mine.id); return mine.id; }
  if (!freeSlots(f.id)) throw new Error(`all ${MAX_SCREENS} cameras are taken for this match.`);
  return Number(run('INSERT INTO match_cameras (fixture_id, name, url, platform, owner_hash, ip_hash, created_at) VALUES (?,?,?,?,?,?,?)',
    f.id, name, url, videoOf(url).platform, owner, ipHash, nowIso()).lastInsertRowid);
}
/** The person who added it stops their own camera (they can add one again). */
export function stopMyCamera(fixtureId: number, token: string) {
  const mine = myCamera(fixtureId, token);
  run('UPDATE match_cameras SET stopped_at = ? WHERE fixture_id = ? AND owner_hash = ? AND stopped_at IS NULL AND removed_at IS NULL', nowIso(), fixtureId, ownerHash(token));
  if (mine?.kind === 'live') kickFromRoom(camRoom(fixtureId), `cam-${mine.id}`);
}
/** The organisers take a camera off the match page at once (a live one is also cut off at the media server). */
export function removeCamera(fixtureId: number, cameraId: number, by: string) {
  run('UPDATE match_cameras SET removed_at = ?, removed_by = ? WHERE id = ? AND fixture_id = ? AND removed_at IS NULL', nowIso(), by, cameraId, fixtureId);
  kickFromRoom(camRoom(fixtureId), `cam-${cameraId}`);
}

// ---------- Live from the camera page (our media server) ----------
// The phone's camera and microphone go straight to the match's camera room; the match page plays them. Phones send
// several sizes (simulcast) and each viewer gets the size its screen tile needs, which keeps the bandwidth down.
export const camRoom = (fixtureId: number) => `${process.env.ROOM_PREFIX ?? ''}cams-${fixtureId}`;
export const liveReady = () => voiceReady();
/** Starts (or restarts) this browser's live camera. Returns what the phone needs to join. */
export function startLiveCamera(f: { id: number; status: string }, b: { name?: unknown; agree?: unknown }, token: string, ip: string) {
  if (!liveReady()) throw new Error('filming from this page is not switched on yet.');
  if (f.status === 'submitted') throw new Error('this match has finished.');
  const owner = ownerHash(token), ipHash = sha(`ip:${ip}`);
  if (wasRemoved(f.id, owner, ipHash)) throw new Error('the organisers removed a camera from this browser for this match.');
  const name = String(b.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) throw new Error('add a name for your camera, e.g. "Sara, Falcons parent".');
  if (!b.agree) throw new Error('please tick that you will follow the filming rules.');
  const mine = one<Camera>('SELECT * FROM match_cameras WHERE fixture_id = ? AND owner_hash = ? AND stopped_at IS NULL AND removed_at IS NULL', f.id, owner);
  const live = !!mine && activeCameras(f.id).some(c => c.id === mine.id);
  if (!live && !freeSlots(f.id)) throw new Error(`all ${MAX_SCREENS} cameras are taken for this match.`);
  let id: number;
  if (mine) { id = mine.id; run(`UPDATE match_cameras SET name = ?, kind = 'live', url = '', platform = 'sport101', last_seen = ? WHERE id = ?`, name, nowIso(), id); }
  else id = Number(run(`INSERT INTO match_cameras (fixture_id, kind, name, url, platform, owner_hash, ip_hash, created_at, last_seen) VALUES (?, 'live', ?, '', 'sport101', ?, ?, ?, ?)`,
    f.id, name, owner, ipHash, nowIso(), nowIso()).lastInsertRowid);
  return { id, url: VOICE.url, room: camRoom(f.id), identity: `cam-${id}`,
    token: accessToken(camRoom(f.id), `cam-${id}`, name, { publish: true, sources: ['camera', 'microphone'], minutes: 15, metadata: { camera: id } }) };
}
/** The phone's heartbeat: keeps its place; tells it if it was stopped or removed. */
export function liveBeat(fixtureId: number, token: string | undefined) {
  if (!token) return { ok: false, state: 'gone' };
  const c = one<Camera>(`SELECT * FROM match_cameras WHERE fixture_id = ? AND owner_hash = ? AND kind = 'live' ORDER BY id DESC LIMIT 1`, fixtureId, ownerHash(token));
  if (!c) return { ok: false, state: 'gone' };
  if (c.removed_at) return { ok: false, state: 'removed' };
  if (c.stopped_at) return { ok: false, state: 'stopped' };
  run('UPDATE match_cameras SET last_seen = ? WHERE id = ?', nowIso(), c.id);
  return { ok: true, state: 'live' };
}
/** What the match page needs to watch the live cameras (watch only). */
export const watchInfo = (fixtureId: number) => ({ url: VOICE.url, room: camRoom(fixtureId),
  token: accessToken(camRoom(fixtureId), `v-${Math.random().toString(36).slice(2, 10)}`, 'Viewer', { publish: false, minutes: 240 }),
  cameras: activeCameras(fixtureId).filter(c => c.kind === 'live').map(c => `cam-${c.id}`) });

// ---------- On the match page ----------
/** Up to 4 screens: one fills the width; two side by side; three or four in a 2 × 2 grid. Tap "Bigger" to put one on top. */
export function screensBox(fixtureId: number, status: string): Raw {
  const ss = screensOf(fixtureId), free = MAX_SCREENS - ss.length;
  const invite = status !== 'submitted' && free > 0
    ? html`<p class="cam-invite"><a class="btn small secondary" href="/cam/${fixtureId}">🎥 Be the camera</a> <small>${ss.length ? `${free} of ${MAX_SCREENS} cameras free` : 'Film this match live from your phone'}</small></p>` : '';
  if (!ss.length) return html`<section class="watch" id="watch" data-v="">${invite}</section>`;
  const tile = (s: Screen) => html`<figure class="screen" id="${s.key}">
      ${s.live ? html`<div class="video live" data-cam="${s.key}"><video playsinline autoplay muted></video><span class="wait">Connecting…</span><button type="button" class="sound" hidden>🔊 Turn sound on</button><span class="livetag">● LIVE</span></div>`
        : s.embed ? html`<div class="video"><iframe src="${s.embed}" title="${s.name}" loading="lazy" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`
        : html`<a class="video novid" href="${s.url}" target="_blank" rel="noopener"><span>▶ Watch on ${s.platform === 'other' ? 'the stream site' : PLATFORM_NAMES[s.platform]}</span><small>This site can't be shown inside the page</small></a>`}
      <figcaption><b>${s.kind === 'official' ? 'Official stream' : s.name}</b> <small>${s.live ? 'Filming from the pitch' : PLATFORM_NAMES[s.platform] ?? ''}</small>
        ${ss.length > 1 ? html`<button type="button" class="link" data-big="${s.key}">Bigger</button>` : ''} ${s.live ? '' : html`<a href="${s.url}" target="_blank" rel="noopener">Open</a>`}</figcaption></figure>`;
  return html`<section class="watch" id="watch" data-v="${screensVersion(fixtureId)}">
    <div class="screens n${ss.length}">${ss.map(tile)}</div>
    ${invite || (status !== 'submitted' ? html`<p class="cam-invite"><a href="/cam/${fixtureId}">Cameras</a></p>` : '')}
    ${ss.some(x => x.live) ? raw(liveViewerScript(fixtureId)) : ''}
    ${raw(`<script>document.querySelectorAll('[data-big]').forEach(b => b.onclick = () => { const g = b.closest('.screens'), f = b.closest('.screen'); const on = !f.classList.contains('big'); g.querySelectorAll('.screen').forEach(x => x.classList.remove('big')); if (on) { f.classList.add('big'); g.prepend(f); } });</script>`)}
  </section>`;
}

/** Plays the live cameras in their tiles. Connects once per page; when the set of screens changes (the tiles are
 *  replaced), it attaches the videos to the new tiles. Sound is off until the viewer taps a tile's button. */
function liveViewerScript(fixtureId: number) {
  return `<script>(() => {
  // This script can run again when the screens change (the tiles are swapped in without reloading the page): it
  // loads the player library itself, connects once, and attaches the videos to whatever tiles are on the page.
  // iPhone and iPad (and phones saving battery) may refuse to start video or sound by themselves: then the tile
  // shows "Tap to play", and the tap starts both. ?camdebug on the page address shows what is being received.
  const S = window.S101Cams || (window.S101Cams = { tracks: new Map() });
  const debug = /camdebug/.test(location.search + location.hash);
  const lib = () => window.LivekitClient ? Promise.resolve(window.LivekitClient) : (S.lib ||= new Promise((ok, fail) => {
    const x = document.createElement('script'); x.src = '/voice/livekit-client.umd.js'; x.onload = () => ok(window.LivekitClient); x.onerror = () => { S.lib = null; fail(new Error('library')); }; document.head.append(x); }));
  const tile = id => document.querySelector('.video.live[data-cam="' + id + '"]');
  // iPhone and iPad only start sound or video from a tap if play() is called straight away in the tap (not after
  // waiting for anything), so these run first and the library's own unlock follows.
  function unlock() { document.querySelectorAll('.video.live video').forEach(v => v.play().catch(() => {}));
    S.room?.startVideo().catch(() => {}); S.room?.startAudio().catch(() => {}); }
  function show(id) {
    const el = tile(id); if (!el) return; const v = el.querySelector('video'), t = S.tracks.get(id) || {};
    if (!el.querySelector('.tapplay')) { const b = document.createElement('button'); b.type = 'button'; b.className = 'tapplay'; b.hidden = true; b.textContent = '▶ Tap to play'; b.onclick = () => { unlock(); b.hidden = true; }; el.append(b); }
    if (t.video && v && v.dataset.sid !== t.video.sid) {
      // A tile swapped into the page (a camera started after the page opened) needs these set by hand: iPad and iPhone
      // only play a video by themselves if it is muted and inline.
      v.muted = true; v.defaultMuted = true; v.playsInline = true; v.autoplay = true; v.setAttribute('playsinline', '');
      v.dataset.sid = t.video.sid; t.video.attach(v);
      v.onplaying = () => { el.classList.add('on'); el.querySelector('.tapplay').hidden = true; };
      v.play().catch(() => {});
      setTimeout(() => { if (v.paused || !v.videoWidth) el.querySelector('.tapplay').hidden = false; }, 4000);
    }
    // Sound plays through the tile's own video (iPads and iPhones reliably unmute a playing video from a tap, while
    // a separate sound player often stays silent). Muted until the viewer taps; one tile has sound at a time.
    if (t.audio && v && v.srcObject instanceof MediaStream && v.dataset.aud !== t.audio.sid) {
      v.dataset.aud = t.audio.sid;
      v.srcObject.getAudioTracks().forEach(x => v.srcObject.removeTrack(x));
      v.srcObject.addTrack(t.audio.mediaStreamTrack); v.muted = true;
    }
    if (t.audio) { const b = el.querySelector('.sound'); b.hidden = false;
      b.onclick = () => { const on = v.muted;
        document.querySelectorAll('.video.live video').forEach(x => x.muted = true); document.querySelectorAll('.video.live .sound').forEach(x => x.textContent = '🔊 Turn sound on');
        v.muted = !on; v.volume = 1; v.play().catch(() => {}); b.textContent = on ? '🔇 Turn sound off' : '🔊 Turn sound on'; S.room?.startAudio().catch(() => {}); }; }
  }
  S.showAll = () => document.querySelectorAll('.video.live[data-cam]').forEach(el => show(el.dataset.cam));
  if (debug && !S.dbg) S.dbg = setInterval(() => document.querySelectorAll('.video.live[data-cam]').forEach(el => {
    const t = S.tracks.get(el.dataset.cam) || {}, v = el.querySelector('video'); let d = el.querySelector('.camdebug');
    if (!d) { d = document.createElement('small'); d.className = 'camdebug'; el.append(d); }
    d.textContent = [S.room ? S.room.state : 'no room', 'video ' + (t.video ? Math.round((t.video.currentBitrate || 0) / 1000) + ' kbps ' + (v?.videoWidth || 0) + 'w' + (v?.paused ? ' paused' : '') : 'none'),
      'sound ' + (t.audio ? Math.round((t.audio.currentBitrate || 0) / 1000) + ' kbps' : 'none'), 'can play video ' + S.room?.canPlaybackVideo + ', sound ' + S.room?.canPlaybackAudio].join(' · ');
  }), 2000);
  if (S.room || S.connecting) { S.showAll(); return; }
  (async function connect() {
    S.connecting = true;
    try {
      const LK = await lib();
      const j = await (await fetch('/cam/${fixtureId}/watch', { cache: 'no-store' })).json();
      if (!j.token) throw new Error(j.error || 'no token');
      const room = new LK.Room({ adaptiveStream: true, dynacast: true, webAudioMix: false });
      room.on(LK.RoomEvent.TrackSubscribed, (track, _p, p) => { const t = S.tracks.get(p.identity) || {}; t[track.kind] = track; S.tracks.set(p.identity, t); show(p.identity);
        if (track.kind === 'video') setTimeout(() => show(p.identity), 300); });   // sound may arrive before the picture
      room.on(LK.RoomEvent.TrackUnsubscribed, (track, _p, p) => { const t = S.tracks.get(p.identity) || {}; delete t[track.kind]; track.detach(); const el = tile(p.identity); if (el) { el.classList.remove('on'); const v = el.querySelector('video'); if (v) delete v.dataset.sid; } });
      room.on(LK.RoomEvent.ParticipantDisconnected, p => { S.tracks.delete(p.identity); const el = tile(p.identity); if (el) { el.classList.remove('on'); el.querySelector('.wait').textContent = 'Camera stopped'; } });
      room.on(LK.RoomEvent.VideoPlaybackStatusChanged, () => { if (!room.canPlaybackVideo) document.querySelectorAll('.video.live .tapplay').forEach(b => b.hidden = false); });
      room.on(LK.RoomEvent.Disconnected, () => { S.room = null; setTimeout(connect, 5000); });
      await room.connect(j.url, j.token);
      S.room = room; S.connecting = false; S.showAll();
    } catch (e) {
      console.warn('cameras', e); S.connecting = false;
      document.querySelectorAll('.video.live .wait').forEach(x => x.textContent = 'Connecting to the cameras…');
      setTimeout(connect, 8000);   // try again (e.g. the network was down)
    }
  })();
})();</script>`;
}

// ---------- Sharing ----------
/** Share buttons for a public page: the phone's share sheet, WhatsApp, Facebook, X, and copy link. */
export function shareBar(path: string, text: string): Raw {
  return html`<div class="share" data-path="${path}" data-text="${text}">
    <button type="button" class="small" data-s="native" hidden>Share</button>
    <a class="btn small secondary" data-s="wa" target="_blank" rel="noopener">WhatsApp</a>
    <a class="btn small secondary" data-s="fb" target="_blank" rel="noopener">Facebook</a>
    <a class="btn small secondary" data-s="x" target="_blank" rel="noopener">X</a>
    <button type="button" class="small secondary" data-s="copy">Copy link</button>
    ${raw(`<script>(() => { const el = document.currentScript.parentElement, url = location.origin + el.dataset.path, t = el.dataset.text, e = encodeURIComponent;
      const set = (k, h) => { const a = el.querySelector('[data-s=' + k + ']'); if (a) a.href = h; };
      set('wa', 'https://wa.me/?text=' + e(t + ' ' + url)); set('fb', 'https://www.facebook.com/sharer/sharer.php?u=' + e(url)); set('x', 'https://twitter.com/intent/tweet?text=' + e(t) + '&url=' + e(url));
      const n = el.querySelector('[data-s=native]'); if (navigator.share) { n.hidden = false; n.onclick = () => navigator.share({ title: t, text: t, url }).catch(() => {}); }
      const c = el.querySelector('[data-s=copy]'); c.onclick = async () => { try { await navigator.clipboard.writeText(url); c.textContent = 'Link copied'; } catch { prompt('Copy this link', url); } setTimeout(() => c.textContent = 'Copy link', 2000); };
    })();</script>`)}</div>`;
}
