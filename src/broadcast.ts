// Broadcast: streaming matches with Sport101's live score graphics, in its own area (/broadcast) with its own
// crew role. For each match the stream kit gives:
//   - an overlay link for that match (scorebug, cards, sin bins, replacements, sponsors), with a key of its own so
//     a club or crew can stream one match without the event's provider key; a new link stops the old one
//   - setup steps for an iPad or phone (PRISM) and a laptop (OBS)
//   - the video link (YouTube, or any other site), shown on the public match page
// Who may stream a match: see canCast (staff.ts).
import { randomBytes } from 'node:crypto';
import { all, one, run, nowIso } from './db.ts';
import { html, raw, page, badge, esc, fmtDate, fmtTime, fmtDateTime, type Raw } from './html.ts';
import { getFixture, listFixtures, summary, fullTimeBlown, type FixtureRow } from './derive.ts';
import { type Who, canCast, usesCast, grantable, canGrant, roleLabel, ROLE_NAMES, grantSports, knownSports } from './staff.ts';
import { sportLabel } from './sport.ts';
import { venueAddress } from './expenses.ts';
import { youtubeId, activeCameras, screensOf, freeSlots, MAX_SCREENS, PLATFORM_NAMES, shareBar } from './cameras.ts';
export { youtubeId };

// ---------- Records ----------
export interface Broadcast { fixture_id: number; overlay_key: string | null; video_url: string | null; updated_at: string; updated_by: string | null }
export const broadcastOf = (fixtureId: number) => one<Broadcast>('SELECT * FROM broadcasts WHERE fixture_id = ?', fixtureId) ?? null;
const newKey = () => `s101m_${randomBytes(18).toString('base64url')}`;
function upsert(fixtureId: number, by: string, set: Partial<Pick<Broadcast, 'overlay_key' | 'video_url'>>) {
  const b = broadcastOf(fixtureId);
  if (!b) run('INSERT INTO broadcasts (fixture_id, overlay_key, video_url, updated_at, updated_by) VALUES (?,?,?,?,?)',
    fixtureId, set.overlay_key ?? null, set.video_url ?? null, nowIso(), by);
  else run('UPDATE broadcasts SET overlay_key = ?, video_url = ?, updated_at = ?, updated_by = ? WHERE fixture_id = ?',
    set.overlay_key !== undefined ? set.overlay_key : b.overlay_key, set.video_url !== undefined ? set.video_url : b.video_url, nowIso(), by, fixtureId);
}
/** The match's overlay key, made the first time the stream kit is opened. */
export function overlayKey(fixtureId: number, by: string) {
  const b = broadcastOf(fixtureId);
  if (b?.overlay_key) return b.overlay_key;
  const k = newKey(); upsert(fixtureId, by, { overlay_key: k }); return k;
}
/** A new overlay link: the old one stops working at once. */
export function renewOverlayKey(fixtureId: number, by: string) { const k = newKey(); upsert(fixtureId, by, { overlay_key: k }); return k; }
/** Which match an overlay key opens, or null. */
export function fixtureOfKey(key: unknown): number | null {
  if (typeof key !== 'string' || !key.startsWith('s101m_') || key.length > 80) return null;
  return one<{ fixture_id: number }>('SELECT fixture_id FROM broadcasts WHERE overlay_key = ?', key)?.fixture_id ?? null;
}

// ---------- The video link ----------
export function setVideo(fixtureId: number, url: unknown, by: string) {
  const s = String(url ?? '').trim();
  if (!s) { upsert(fixtureId, by, { video_url: null }); return; }
  let u: URL; try { u = new URL(s); } catch { throw new Error('that is not a link. Paste the whole address, starting https://'); }
  if (u.protocol !== 'https:') throw new Error('use an https:// link.');
  if (s.length > 500) throw new Error('that link is too long.');
  if (/(^|\.)youtube\.com$/.test(u.hostname) && u.pathname.startsWith('/channel')) throw new Error('that is the channel, not the video. Open the live video and copy its link (Share → Copy link).');
  upsert(fixtureId, by, { video_url: u.toString() });
}
// ---------- Matches ----------
/** Matches for the Broadcast home: two days back to three weeks ahead, live ones first. */
export function castMatches(w: Who) {
  const from = new Date(Date.now() - 2 * 86400_000).toISOString(), to = new Date(Date.now() + 21 * 86400_000).toISOString();
  return listFixtures('f.kickoff >= ? AND f.kickoff <= ?', from, to).filter(f => canCast(w, f)).slice(0, 400);
}
const STATUS: Record<string, string> = { scheduled: 'Upcoming', live: 'Live', submitted: 'Finished' };

// ---------- Pages ----------
const NAVS: [string, string][] = [['/broadcast', 'Matches'], ['/broadcast/signs', 'Pitch QR signs'], ['/broadcast/setup', 'Setup guide'], ['/broadcast/crew', 'Crew']];
/** The Broadcast area's frame: its own menu, apart from the admin. */
export function castPage(title: string, active: string, body: Raw, w: Who, msg?: string) {
  const navs = NAVS.filter(([h]) => h !== '/broadcast/crew' || crewScopes(w).length > 0);
  const admin = w.authority || w.refManager || w.leagueOrgs.length || w.compAll || w.compOrgs.length || w.clubs.length || w.teamIds.length;
  return page(title, html`
    <nav class="subnav" aria-label="Broadcast">${navs.map(([h, l]) => html`<a href="${h}"${raw(active === h ? ' aria-current="page"' : '')}>${l}</a>`)}</nav>
    ${msg ? html`<p class="${/^Not [a-z]+:/.test(msg) ? 'errbox' : 'ok'}">${msg}</p>` : ''}
    ${body}`, { active: '/admin', wide: true, admin: { name: w.name, links: [['/', 'Public site'], ...(admin ? [['/admin', 'Admin'] as [string, string]] : [])] } });
}
export const castForbidden = (w: Who) => castPage('No access', '', html`<h1>No access</h1><p>Your role doesn't cover this match. <a href="/broadcast">Back to Broadcast</a></p>`, w);

export function castHome(w: Who, msg?: string) {
  const list = castMatches(w);
  const live = list.filter(f => f.status === 'live');
  const next = list.filter(f => f.status === 'scheduled');
  const done = list.filter(f => f.status === 'submitted').reverse();
  const screens = (id: number) => screensOf(id).length;
  const row = (f: FixtureRow) => {
    const s = f.status === 'scheduled' ? null : summary(f);
    return html`<tr>
      <td class="l" data-label="When"><span>${f.status === 'live' ? html`<span class="badge live">Live</span>` : fmtTime(f.kickoff)}</span></td>
      <td class="l" data-label="Match"><span><b>${f.home}</b> v <b>${f.away}</b>${s ? html` <small>${s.home}–${s.away}</small>` : ''}<br><small>${f.competition}${f.venue ? ` · ${f.venue}` : ''}</small></span></td>
      <td class="l" data-label="Video"><span>${(n => n ? html`<span class="badge">${n} screen${n === 1 ? '' : 's'} on match page</span>` : html`<small class="note">No video yet</small>`)(screens(f.id))}</span></td>
      <td class="r"><a class="btn small${f.status === 'live' ? '' : ' secondary'}" href="/broadcast/match/${f.id}">Stream kit</a></td></tr>`;
  };
  const byDay = (fs: FixtureRow[]) => {
    const days = new Map<string, FixtureRow[]>();
    for (const f of fs) { const d = fmtDate(f.kickoff); days.set(d, [...(days.get(d) ?? []), f]); }
    return [...days].map(([d, fx]) => html`<h3>${d}</h3><table class="tbl stack"><tbody>${fx.map(row)}</tbody></table>`);
  };
  return castPage('Broadcast', '/broadcast', html`
    <div class="head"><h1>Broadcast</h1><a class="btn small secondary" href="/broadcast/setup">Setup guide</a></div>
    <p class="note">Stream a match with live scores on screen. Open a match's stream kit for its overlay link and the steps; after kick-off, add the video link so it shows on the public match page.</p>
    ${!list.length ? html`<p class="empty">No matches you can stream in the next three weeks.</p>` : ''}
    ${live.length ? html`<section><h2>Live now</h2><table class="tbl stack"><tbody>${live.map(row)}</tbody></table></section>` : ''}
    ${next.length ? html`<section><h2>Coming up</h2>${byDay(next)}</section>` : ''}
    ${done.length ? html`<section><h2>Finished (last two days)</h2><table class="tbl stack"><tbody>${done.map(row)}</tbody></table></section>` : ''}`, w, msg);
}

/** The stream kit for one match. */
export function streamKit(w: Who, f: FixtureRow, base: string, msg?: string) {
  const by = w.email ?? w.name;
  const key = overlayKey(f.id, by), b = broadcastOf(f.id)!;
  const link = `${base}/overlay?match=${f.id}&k=${encodeURIComponent(key)}`;
  const event = one<{ event: string | null }>('SELECT event FROM competitions WHERE id = ?', f.competition_id)?.event ?? null;
  const addr = f.venue ? venueAddress(f.venue) : null;
  const yt = b.video_url ? youtubeId(b.video_url) : null, cams = activeCameras(f.id);
  return castPage(`Stream kit: ${f.home} v ${f.away}`, '/broadcast', html`
    <p class="crumb"><a href="/broadcast">← Broadcast</a> · <a href="/matches/${f.id}" target="_blank">Public match page</a></p>
    <div class="head"><h1>${f.home} v ${f.away} <small>${STATUS[f.status] ?? f.status}</small></h1></div>
    <p class="meta">${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''}${addr ? html` · <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}" target="_blank" rel="noopener">${addr}</a>` : ''} · ${f.competition}</p>
    <div class="grid2 kit">
      <section>
        <section class="card form" id="overlay"><h2>1. Overlay link</h2>
          <p class="note">Add this as a web (browser) layer over the camera. It shows the score, clock, cards, sin bins and replacements as the referee records them${event ? ', and the event\u2019s sponsors' : ''}.</p>
          <div class="kit-opts">
            <label>Scorebug corner<select id="o-pos"><option value="">Top left</option><option value="top-right">Top right</option><option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option></select></label>
            <label>Hold back (seconds)<input id="o-delay" type="number" min="0" max="120" step="1" value="0"></label>
            <label class="check"><input id="o-sp" type="checkbox" checked> Sponsor logos</label>
            <label class="check"><input id="o-ms" type="checkbox" checked> Match stats at half time and full time</label>
          </div>
          <div class="kit-link"><input id="o-link" readonly value="${link}" aria-label="Overlay link" onclick="this.select()"><button type="button" class="small" id="o-copy">Copy</button></div>
          <p class="note small">Hold back: if the stream runs behind the pitch, the score can change on screen before the try is seen. Set the same delay as the stream (often 5 to 20 seconds).</p>
          <div class="kit-qr"><div id="o-qr" aria-label="QR code of the overlay link"></div><p class="note">On the iPad or phone: scan this with the camera to open the link, then copy it into the streaming app. Or send yourself the link.</p></div>
          <h3>Preview</h3>
          <div class="kit-preview"><iframe id="o-prev" title="Overlay preview" src="${link}" loading="lazy"></iframe></div>
          <p class="note small">The overlay is see-through: here it sits on a dark background. Before kick-off it shows the teams and kick-off time.</p>
          <form method="post" action="/broadcast/match/${f.id}/newlink" onsubmit="return confirm('Make a new overlay link? The current link stops working at once, also on a stream that is live.')"><button class="small secondary">Make a new link (stops the old one)</button></form>
        </section>
        <section class="card form" id="video"><h2>3. Video link</h2>
          <p class="note">Once the stream is set up, paste its link here (on YouTube: Share → Copy link). It shows on the <a href="/matches/${f.id}" target="_blank">public match page</a> under the live score, and stays there after the match.</p>
          <form method="post" action="/broadcast/match/${f.id}/video"><label>Video link<input name="url" type="url" inputmode="url" placeholder="https://youtube.com/live/…" value="${b.video_url ?? ''}"></label>
            <button>${b.video_url ? 'Save' : 'Add to match page'}</button>${b.video_url ? html` <button class="secondary" name="url" value="">Remove</button>` : ''}</form>
          ${b.video_url ? html`<p class="note">${yt ? 'YouTube video: plays on the match page.' : 'Not a YouTube link: the match page shows a "Watch the stream" button.'}</p>` : ''}
        </section>
        <section class="card form" id="cameras"><h2>Supporters' cameras</h2>
          <p class="note">Parents and supporters can add up to ${MAX_SCREENS} screens in all (with the official stream) from the match's camera page, by the QR sign at the pitch or this link: <a href="/cam/${f.id}" target="_blank">/cam/${f.id}</a>. A camera shows at once; remove one here and it goes off the match page straight away, and that phone can't add another to this match.</p>
          ${cams.length ? html`<table class="tbl"><tbody>${cams.map(c => html`<tr><td class="l"><b>${c.name}</b> <small>${c.kind === 'live' ? '' : PLATFORM_NAMES[c.platform] ?? ''} · added ${fmtTime(c.created_at)}</small><br>${c.kind === 'live' ? html`<small>Filming from the camera page (live here)</small>` : html`<a href="${c.url}" target="_blank" rel="noopener"><small>${c.url}</small></a>`}</td>
            <td class="r"><form method="post" action="/cam/${f.id}/remove/${c.id}" class="inline" onsubmit="return confirm('Take this camera off the match page?')"><input type="hidden" name="back" value="kit"><button class="link">Remove</button></form></td></tr>`)}</tbody></table>`
            : html`<p class="empty">No supporters' cameras yet. ${freeSlots(f.id)} free.</p>`}
          <p><a class="btn small secondary" href="/broadcast/signs">Print pitch QR signs</a></p>
        </section>
        <section class="card form"><h2>Share the match page</h2>${shareBar(`/m/${f.id}`, `${f.home} v ${f.away}: live scores and video`)}</section>
      </section>
      <aside>
        <section class="card form" id="steps"><h2>2. Set up the stream</h2>
          <details open><summary><b>iPad or phone (PRISM Live Studio)</b></summary><ol class="steps">
            <li>Open PRISM, choose <b>Live</b>, landscape, 1080p. Connect YouTube (or <b>Custom RTMP</b> with the stream URL and key from YouTube Studio). First time? See the <a href="/broadcast/setup#youtube">setup guide</a>.</li>
            <li>Tap <b>Widget</b> → <b>Web</b> and paste the overlay link.</li>
            <li>Stretch the web layer to fill the whole picture, corner to corner. Then lock the layer so it can't be moved by a stray tap.</li>
            <li>Set the title, e.g. "${f.home} v ${f.away} · ${f.competition}", and visibility <b>Unlisted</b> for a test.</li>
            <li>Go live 10 minutes before kick-off. Check the overlay shows the teams, then copy the video link into step 3.</li>
          </ol></details>
          <details><summary><b>Laptop (OBS Studio, vMix)</b></summary><ol class="steps">
            <li>Add a <b>Browser</b> source with the overlay link, width 1920, height 1080.</li>
            <li>Put it above the camera in the source list. It is see-through, so no chroma key is needed.</li>
            <li>Stream to YouTube with the stream key from YouTube Studio.</li>
          </ol></details>
          <h3>Before kick-off</h3>
          <ul class="checks">
            <li>Power bank or mains for the iPad, and a 5G or venue connection (not the venue's guest Wi-Fi if it's busy)</li>
            <li>Tripod high enough to see over people at halfway</li>
            <li>A short unlisted test stream, watched on another phone</li>
            <li>For youth matches: the teams' filming consent is in place (<a href="/broadcast/setup#consent">guide</a>)</li>
          </ul>
        </section>
        <section class="card form"><h2>For production companies</h2>
          <p class="note">The same key gives this match's live data as JSON: <code>${base}/api/live/match/${f.id}?k=…</code>, and a push stream of changes: <code>${base}/api/live/match/${f.id}/stream?k=…</code>. Use the key from the overlay link.</p>
        </section>
      </aside>
    </div>
    <script src="/static/qrcode.js"></script>
    <script>
    (() => {
      const base = ${raw(JSON.stringify(`${base}/overlay?match=${f.id}&k=${encodeURIComponent(key)}`))};
      const $ = id => document.getElementById(id), pos = $('o-pos'), delay = $('o-delay'), sp = $('o-sp'), ms = $('o-ms'), out = $('o-link');
      function build() {
        const d = Math.max(0, Math.min(120, Math.round(Number(delay.value) || 0)));
        const url = base + (pos.value ? '&position=' + pos.value : '') + (d ? '&delay=' + d : '') + (sp.checked ? '' : '&sponsors=0') + (ms.checked ? '' : '&stats=0');
        out.value = url;
        try { const q = qrcode(0, 'M'); q.addData(url); q.make(); $('o-qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch {}
        return url;
      }
      let t; const changed = () => { const u = build(); clearTimeout(t); t = setTimeout(() => { $('o-prev').src = u; }, 600); };
      [pos, delay, sp, ms].forEach(el => el.addEventListener('input', changed));
      $('o-copy').onclick = async () => { try { await navigator.clipboard.writeText(out.value); $('o-copy').textContent = 'Copied'; } catch { out.select(); document.execCommand('copy'); $('o-copy').textContent = 'Copied'; } setTimeout(() => $('o-copy').textContent = 'Copy', 2000); };
      build();
    })();
    </script>`, w, msg);
}

/** The setup guide: everything to do once, before the first stream. */
export function castSetup(w: Who) {
  return castPage('Broadcast setup guide', '/broadcast/setup', html`<h1>Setup guide</h1>
    <p class="note">Do these once, a few days before your first stream. Each match then has its own <a href="/broadcast">stream kit</a> with the overlay link.</p>
    <div class="grid2 guide"><section>
      <section class="card form" id="youtube"><h2>YouTube channel</h2><ol class="steps">
        <li>In <b>YouTube Studio</b> on a computer, choose <b>Create → Go live</b>. YouTube asks to verify the channel with a phone number.</li>
        <li><b>The first time takes up to 24 hours</b> before streaming is switched on. Do it well before match day.</li>
        <li>Going live from the YouTube phone app needs a minimum number of subscribers. Streaming with a <b>stream key</b> doesn't: PRISM or OBS send the video, YouTube shows it.</li>
        <li>Stream key: YouTube Studio → <b>Go live → Stream</b>. Copy the stream URL (<code>rtmp://a.rtmp.youtube.com/live2</code>) and the key into PRISM (<b>Custom RTMP</b>) or OBS. Treat the key like a password: anyone with it can stream to your channel.</li>
        <li>Set the default visibility to <b>Unlisted</b> while testing, <b>Public</b> on match day.</li>
      </ol></section>
      <section class="card form" id="kit"><h2>Equipment</h2>
        <h3>Basic: one camera</h3><ul class="checks"><li>iPad or recent iPhone with PRISM Live Studio (free)</li><li>Tripod, 2 m or higher</li><li>5G SIM or a reliable venue connection; about 6 Mbps upload for 1080p</li><li>Power bank (a stream drains a battery in about 2 hours)</li></ul>
        <h3>Better: two cameras and commentary</h3><ul class="checks"><li>Laptop with OBS Studio (free) switching between two phones or cameras</li><li>A commentary microphone</li><li>Someone to run it, apart from the camera</li></ul>
      </section>
    </section><aside>
      <section class="card form" id="consent"><h2>Permission and consent</h2><ul class="checks">
        <li><b>Permission to stream:</b> agree with the competition's organiser (and UAERF for its competitions) who may stream its matches.</li>
        <li><b>Youth matches:</b> under-18 players need their parents' consent to be filmed. Ask the team managers before the day; if a team hasn't got consent, don't stream that match.</li>
        <li><b>Names on screen:</b> the overlay follows the competition's setting for player names (full names, initials or shirt numbers only). Don't add youth players' full names in titles or descriptions.</li>
        <li><b>Sponsors:</b> logos on the overlay come from the event's sponsors in the admin (Matches → Media). Check sponsor categories are suitable for youth streams.</li>
      </ul></section>
      <section class="card form" id="help"><h2>If something goes wrong</h2><ul class="checks">
        <li><b>Only the clock shows, or the overlay is cut off:</b> the web layer isn't covering the whole picture. Stretch it corner to corner.</li>
        <li><b>Nothing shows:</b> the link was cut short when copying. Copy it again from the stream kit; it ends with a long key.</li>
        <li><b>The score changes before the try is seen:</b> set "Hold back" in the stream kit to the stream's delay and use the new link.</li>
        <li><b>The score doesn't change:</b> the referee's app is offline. It sends everything once it's back on signal; the overlay catches up by itself.</li>
        <li><b>The link was shared by mistake:</b> make a new link in the stream kit. The old one stops at once.</li>
      </ul></section>
    </aside></div>`, w);
}

// ---------- Crew ----------
/** The broadcast scopes this person may give (and take away). */
export const crewScopes = (w: Who) => grantable(w).filter(g => g.role === 'broadcaster');
export function crewOptions(w: Who): [string, string][] {
  const out: [string, string][] = [];
  for (const g of crewScopes(w)) {
    if (g.kind === null) out.push(['all', 'All matches']);
    for (const [id, name] of g.scopes) out.push([`${g.kind}|${id}`, `${g.kind === 'org' ? 'League' : 'Club'}: ${name}`]);
  }
  return out;
}
export function crewList(w: Who) {
  return all<{ id: number; user_id: number; scope_kind: string | null; scope_id: number | null; role: string; name: string; email: string; password_hash: string | null; last_login_at: string | null }>(
    `SELECT r.*, u.name, u.email, u.password_hash, u.last_login_at FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role = 'broadcaster' ORDER BY u.name`)
    .filter(r => canGrant(w, 'broadcaster', r.scope_kind, r.scope_id));
}
export function castCrew(w: Who, msg?: string, link?: string) {
  const opts = crewOptions(w), list = crewList(w);
  return castPage('Broadcast crew', '/broadcast/crew', html`<h1>Crew</h1>
    <p class="note">The people who stream matches. They sign in with their email and see only Broadcast: the matches they may stream, their stream kits and this guide. League administrators, competition managers and club administrators can stream their own matches without being added here.</p>
    ${link ? html`<div class="card form invite"><h2>Invite link</h2><p class="note">Send this to them (for example on WhatsApp). It works once, for 7 days.</p><input readonly value="${link}" onclick="this.select()" aria-label="Invite link"></div>` : ''}
    <div class="grid2"><section>
      ${list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Name</th><th class="l">Streams</th><th class="l">Last signed in</th><th></th></tr></thead><tbody>
        ${list.map(r => html`<tr><td class="l" data-label="Name"><span><b>${r.name}</b>${r.password_hash ? '' : html` <span class="badge muted">Invited</span>`}<br><small>${r.email}</small></span></td>
          <td class="l" data-label="Streams"><span>${roleLabel(r).replace(`${ROLE_NAMES.broadcaster}: `, '')}</span></td>
          <td class="l" data-label="Last signed in"><span>${r.last_login_at ? fmtDateTime(r.last_login_at) : 'never'}</span></td>
          <td class="r"><form method="post" action="/broadcast/crew/${r.id}/remove" class="inline" onsubmit="return confirm('Take ${r.name.replace(/['"\\]/g, '')} off the crew for this?')"><button class="link">Remove</button></form></td></tr>`)}
      </tbody></table>` : html`<p class="empty">Nobody on the crew yet.</p>`}
    </section><aside>
      <form class="card form" method="post" action="/broadcast/crew"><h2>Add to the crew</h2>
        <label>Name<input name="name" placeholder="Their full name"></label>
        <label>Email<input type="email" name="email" required></label>
        <label>Streams<select name="scope" required>${opts.length > 1 ? html`<option value="">Choose…</option>` : ''}${opts.map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select></label>
        ${(() => { const gs = grantSports(w), list = gs ?? knownSports(); return list.length > 1 || gs === null ? html`<label>Sport<select name="sport">${gs === null ? html`<option value="">All sports</option>` : ''}${list.map(x => html`<option value="${x}">${sportLabel(x)}</option>`)}</select></label>` : ''; })()}
        <p class="note">New people get an email to choose a password. If they already have an account, Broadcast is added to it.</p>
        <button>Add and send invite</button></form>
    </aside></div>`, w, msg);
}
/** "all" | "org|3" | "club|7" → role scope. */
export function parseCrewScope(v: unknown): { kind: string | null; id: number | null } {
  const s = String(v ?? '');
  if (s === 'all') return { kind: null, id: null };
  const [kind, id] = s.split('|');
  if ((kind === 'org' || kind === 'club') && Number(id) > 0) return { kind, id: Number(id) };
  throw new Error('choose which matches they stream.');
}
export { usesCast, canCast, getFixture };

// ---------- Be the camera: the public camera page, and the QR signs at each pitch ----------
/** The match a pitch's QR sign opens now: live there; else the next to start (from an hour ago); else the last finished today. */
export function pitchMatch(pitch: string, eventSlug?: string): FixtureRow | null {
  const p = String(pitch ?? '').trim();
  if (!p) return null;
  const from = new Date(Date.now() - 14 * 3600_000).toISOString(), to = new Date(Date.now() + 30 * 86400_000).toISOString();
  let fx = listFixtures('LOWER(TRIM(f.venue)) = LOWER(?) AND f.kickoff >= ? AND f.kickoff <= ?', p, from, to);
  if (eventSlug) fx = fx.filter(f => slugOfEvent(one('SELECT event FROM competitions WHERE id = ?', f.competition_id)?.event) === eventSlug);
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  return fx.find(f => f.status === 'live')
    ?? fx.filter(f => f.status === 'scheduled' && f.kickoff >= hourAgo).sort((a, b) => a.kickoff.localeCompare(b.kickoff))[0]
    ?? fx.filter(f => f.status === 'submitted' && f.kickoff <= new Date().toISOString()).sort((a, b) => b.kickoff.localeCompare(a.kickoff))[0] ?? null;
}
const slugOfEvent = (e: string | null | undefined) => e ? e.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : '';
export const noPitchMatch = (pitch: string) => page('Be the camera', html`<h1>Be the camera</h1><p>No match on <b>${pitch || 'this pitch'}</b> today. Check the sign again on match day, or see <a href="/">fixtures and results</a>.</p>`);

export function camPage(f: FixtureRow, o: { mine: { name: string; url: string; kind: string } | null; msg?: string; canCut: boolean; overlay: string; by?: string; live: boolean }) {
  const ss = screensOf(f.id), free = MAX_SCREENS - ss.length, s = f.status === 'scheduled' ? null : summary(f), done = f.status === 'submitted';
  const err = o.msg && /^Not [a-z]+:/.test(o.msg);
  const form = (m: { name: string; url: string } | null) => html`<form class="card form" method="post" action="/cam/${f.id}">
      <h2>${m ? 'Change your camera' : 'Add your camera'}</h2>
      <label>Name shown under your video<input name="name" maxlength="40" required placeholder="e.g. Sara, Falcons parent" value="${m?.name ?? ''}"></label>
      <label>Link of your live video<input name="url" type="url" inputmode="url" required placeholder="https://www.facebook.com/… or https://youtube.com/live/…" value="${m?.url ?? ''}"></label>
      <label class="check"><input type="checkbox" name="agree" value="1" required${raw(m ? ' checked' : '')}> I'll follow the filming rules below. The organisers can take my camera off the page.</label>
      <button>${m ? 'Save' : 'Add my camera to the match page'}</button></form>`;
  return page(`Be the camera: ${f.home} v ${f.away}`, html`
    <p class="crumb"><a href="/matches/${f.id}">← Match page</a></p>
    <h1>🎥 Be the camera</h1>
    <section class="board small"><div class="side"><span class="nm">${f.home}</span></div>
      <div class="mid">${s ? html`<span class="big">${s.home}<i>–</i>${s.away}</span>` : html`<span class="ko">${fmtTime(f.kickoff)}</span>`}${badge(f.status, fullTimeBlown(f))}</div>
      <div class="side a"><span class="nm">${f.away}</span></div></section>
    <p class="meta center">${fmtDateTime(f.kickoff)}${f.venue ? ` · ${f.venue}` : ''} · ${f.competition}</p>
    ${o.msg ? html`<p class="${err ? 'errbox' : 'ok'}">${o.msg}</p>` : ''}
    <div class="grid2 cam"><section>
      ${o.mine && o.mine.kind !== 'live' ? html`<section class="card form mine"><h2>You're camera ${ss.findIndex(x => x.url === o.mine!.url) + 1 || ''} on the match page</h2>
          <p><b>${o.mine.name}</b> · <a href="${o.mine.url}" target="_blank" rel="noopener">your video</a></p>
          <p class="note">Keep filming from the side of the pitch. When you finish, stop your camera so someone else can take the place.</p>
          <form method="post" action="/cam/${f.id}/stop" onsubmit="return confirm('Take your camera off the match page?')"><button class="secondary">Stop my camera</button></form>
          <details><summary>Change the name or link</summary>${form(o.mine)}</details></section>`
        : done ? html`<p class="empty">This match has finished. Thank you to everyone who filmed it.</p>`
        : free <= 0 && !o.mine ? html`<p class="empty">All ${MAX_SCREENS} cameras are taken for this match. <a href="/matches/${f.id}">Watch them on the match page</a>.</p>`
        : o.live ? html`<section class="card form livecam" id="live" data-f="${f.id}">
            <h2>Film from this phone</h2>
            <div id="lc-setup">
              <p>Your phone's camera goes live on the <a href="/matches/${f.id}">match page</a>, with the live score. No app or account needed. ${o.mine ? html`<b>Your camera stopped when the page closed: start again to carry on.</b>` : html`<b>${free} of ${MAX_SCREENS}</b> cameras free.`}</p>
              <label>Name shown under your video<input id="lc-name" maxlength="40" required placeholder="e.g. Sara, Falcons parent" value="${o.mine?.name ?? ''}"></label>
              <label class="check"><input type="checkbox" id="lc-agree"${raw(o.mine ? ' checked' : '')}> I'll follow the filming rules. The organisers can take my camera off the page.</label>
              <button type="button" class="big" id="lc-start">🎥 Start camera</button>
              <p class="note small">Turn the phone sideways and keep this page open while you film. Plugged in or a power bank is best: filming uses the battery quickly.</p>
            </div>
            <div id="lc-on" hidden>
              <div class="lc-preview"><video id="lc-me" playsinline autoplay muted></video><span class="livetag">● LIVE</span></div>
              <p class="lc-status" id="lc-status">Connecting…</p>
              <div class="lc-btns"><button type="button" class="secondary" id="lc-flip">Switch camera</button><button type="button" class="secondary" id="lc-mic">🔇 Turn sound off</button><button type="button" class="warn" id="lc-stop">Stop camera</button></div>
            </div>
            <p class="errbox" id="lc-err" hidden></p>
          </section>
          <details class="card form"><summary><b>Already live on Facebook or YouTube?</b> Add its link instead</summary>
            ${form(null)}<p class="note">Facebook: your live video is a post on your profile; its ⋯ menu has <b>Copy link</b>. It must be <b>Public</b>. YouTube: Share → Copy link. Instagram and TikTok can't play inside the match page, so they show as a button.</p></details>
          ${raw(liveCamScript(f.id))}`
        : html`<p>Film the match live from your phone for the families watching at home. Go live on your own Facebook or YouTube, then add the link here: your video shows on the <a href="/matches/${f.id}">match page</a> with the live score. <b>${free} of ${MAX_SCREENS}</b> cameras free.</p>${form(null)}
      <section class="card form" id="how"><h2>How to go live</h2>
        <details open><summary><b>Facebook</b></summary><ol class="steps">
          <li>In the Facebook app tap <b>Live</b>, set who can see it to <b>Public</b>, turn the phone sideways, and tap <b>Go live</b>.</li>
          <li>Your live video is a post on your profile: open it, tap <b>⋯</b> → <b>Copy link</b>, and paste it above.</li></ol></details>
        <details><summary><b>YouTube</b></summary><ol class="steps">
          <li>Live streaming has to be switched on for your channel first (YouTube Studio → Go live; the first time takes up to 24 hours). The YouTube app needs 50 subscribers to go live from a phone.</li>
          <li>Once live, tap <b>Share</b> → <b>Copy link</b> and paste it above.</li></ol></details>
      </section>`}
      ${!done ? html`<details class="card form"><summary><b>The live score on your own stream</b> (PRISM Live Studio)</summary><ol class="steps">
          <li>In PRISM: <b>Live</b>, connect Facebook or YouTube, landscape.</li>
          <li><b>Widget → Web</b>, paste this link, stretch it to fill the picture: <span class="kit-link"><input readonly value="${o.overlay}" onclick="this.select()" aria-label="Score overlay link"></span></li></ol></details>` : ''}
    </section><aside>
      <section class="card form rules"><h2>Filming rules</h2><ul class="checks">
        <li>Film the play, from the side of the pitch or the stand.</li>
        <li>Many players are under 18: no close-ups of children off the pitch, and never film changing rooms or first aid.</li>
        <li>Keep what can be heard clean: your microphone is live.</li>
        <li>Don't add players' full names to your video's title.</li>
        <li>The organisers can take any camera off the match page.</li></ul></section>
      <section class="card form"><h2>On the match page now</h2>
        ${ss.length ? html`<ul class="plain camlist">${ss.map(x => html`<li><b>${x.name}</b> <small>${PLATFORM_NAMES[x.platform] ?? ''}</small>
          ${o.canCut && x.kind === 'camera' ? html`<form method="post" action="/cam/${f.id}/remove/${x.id}" class="inline" onsubmit="return confirm('Take this camera off the match page?')"><button class="link">Remove</button></form>` : ''}</li>`)}</ul>`
          : html`<p class="empty">No cameras yet. Be the first.</p>`}
        ${o.canCut ? html`<p class="note">You can remove cameras (signed in as ${o.by}).</p>` : ''}
      </section>
      <section class="card form"><h2>Share the match</h2>${shareBar(`/m/${f.id}`, `${f.home} v ${f.away}: watch live`)}</section>
    </aside></div>`, { meta: { path: `/cam/${f.id}`, title: `Be the camera: ${f.home} v ${f.away}`, description: 'Film this match live from your phone for the families watching at home.' } });
}

/** Pitches with matches coming up (that this person may stream), grouped by event, for printing QR signs. */
export function castSigns(w: Who) {
  const from = new Date(Date.now() - 86400_000).toISOString(), to = new Date(Date.now() + 90 * 86400_000).toISOString();
  const fx = listFixtures("f.kickoff >= ? AND f.kickoff <= ? AND f.venue IS NOT NULL AND TRIM(f.venue) != ''", from, to).filter(f => canCast(w, f));
  const groups = new Map<string, Map<string, number>>();
  for (const f of fx) {
    const ev = one('SELECT event FROM competitions WHERE id = ?', f.competition_id)?.event ?? '';
    const g = groups.get(ev) ?? new Map<string, number>(); g.set(f.venue!.trim(), (g.get(f.venue!.trim()) ?? 0) + 1); groups.set(ev, g);
  }
  const link = (ev: string, p?: string) => `/broadcast/signs/print?${new URLSearchParams({ ...(ev ? { e: slugOfEvent(ev) } : {}), ...(p ? { p } : {}) })}`;
  return castPage('Pitch QR signs', '/broadcast/signs', html`<h1>Pitch QR signs</h1>
    <p class="note">Print one for each pitch and put it by the touchline, at eye level. Scanning it opens the camera page of the match on that pitch at that moment: live, or the next one. The same sign works all day and all season.</p>
    ${groups.size ? [...groups].map(([ev, ps]) => html`<section class="card form"><h2>${ev || 'League venues'}</h2>
      <table class="tbl"><tbody>${[...ps].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([p, n]) => html`<tr><td class="l"><b>${p}</b> <small>${n} match${n === 1 ? '' : 'es'} coming up</small></td>
        <td class="r"><a class="btn small secondary" href="${link(ev, p)}" target="_blank">Print sign</a></td></tr>`)}</tbody></table>
      ${ps.size > 1 ? html`<p><a class="btn small" href="${link(ev)}" target="_blank">Print all ${ps.size} signs</a></p>` : ''}</section>`)
      : html`<p class="empty">No matches with a pitch or venue in the next three months.</p>`}`, w);
}
/** A4 signs, one page each, with the pitch's QR code. Event sponsors (headline first) along the bottom. */
export function signsPrint(w: Who, q: { e?: string; p?: string }, base: string) {
  const from = new Date(Date.now() - 86400_000).toISOString(), to = new Date(Date.now() + 90 * 86400_000).toISOString();
  const fx = listFixtures("f.kickoff >= ? AND f.kickoff <= ? AND f.venue IS NOT NULL", from, to).filter(f => canCast(w, f))
    .map(f => ({ f, ev: one('SELECT event FROM competitions WHERE id = ?', f.competition_id)?.event ?? '' }))
    .filter(x => q.e ? slugOfEvent(x.ev) === q.e : !x.ev);
  const pitches = [...new Set(fx.map(x => x.f.venue!.trim()))].filter(p => !q.p || p.toLowerCase() === q.p.toLowerCase()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const ev = fx[0]?.ev ?? '';
  const sp = ev ? all<{ id: number; name: string; tier: string }>('SELECT id, name, tier FROM sponsors WHERE event = ? ORDER BY tier = \'headline\' DESC, sort, id', ev) : [];
  const url = (p: string) => `${base}/cam?${new URLSearchParams({ p, ...(q.e ? { e: q.e } : {}) })}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pitch QR signs</title>
<style>
@page{size:A4;margin:0}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0b1210;background:#e9ece9}
.sheet{width:210mm;height:297mm;margin:10mm auto;background:#fff;padding:16mm 16mm 12mm;display:flex;flex-direction:column;align-items:center;text-align:center;page-break-after:always;break-after:page;overflow:hidden}
.top{width:100%;display:flex;justify-content:space-between;align-items:center;font-weight:800;color:#0f6b45;font-size:15pt}
.pitch{font-size:15pt;font-weight:700;color:#0b1210;background:#e3f1ea;border-radius:8px;padding:2mm 4mm}
h1{font-size:54pt;line-height:1;margin:14mm 0 4mm;letter-spacing:-.02em}
.sub{font-size:17pt;margin:0 0 10mm;color:#33413a;max-width:150mm}
.qr{width:110mm;height:110mm}.qr svg{width:100%;height:100%;display:block}
ol{text-align:left;font-size:15pt;line-height:1.45;margin:10mm 0 0;padding-left:9mm;max-width:160mm}
.url{margin-top:6mm;font-size:11pt;color:#5d6a63;word-break:break-all}
.sp{margin-top:auto;display:flex;gap:8mm;align-items:center;justify-content:center;flex-wrap:wrap;width:100%;border-top:1px solid #dfe5e0;padding-top:5mm}
.sp img{max-height:16mm;max-width:45mm;object-fit:contain}.sp small{width:100%;color:#5d6a63;font-size:9pt;letter-spacing:.08em;text-transform:uppercase}
.bar{position:sticky;top:0;background:#0f6b45;color:#fff;padding:10px 16px;display:flex;gap:12px;align-items:center;font:15px system-ui}
.bar button{font:inherit;padding:8px 14px;border-radius:8px;border:0;background:#fff;color:#0f6b45;font-weight:700;cursor:pointer}
@media print{body{background:#fff}.sheet{margin:0}.bar{display:none}}
</style></head><body>
<div class="bar"><span>${pitches.length} sign${pitches.length === 1 ? '' : 's'}. A4, one per pitch.</span><button onclick="print()">Print</button></div>
${pitches.length ? pitches.map((p, i) => `<section class="sheet"><div class="top"><span>Sport101 · Live</span><span class="pitch">${esc(p)}</span></div>
<h1>Be the camera</h1><p class="sub">Film this match live from your phone, for the families watching at home${ev ? ` · ${esc(ev)}` : ''}</p>
<div class="qr" id="qr${i}" data-url="${esc(url(p))}"></div>
<ol><li>Scan the code with your phone camera</li><li>Go live on Facebook or YouTube</li><li>Paste your link: your video shows on the match page with the live score</li></ol>
<p class="url">${esc(url(p))}</p>
${sp.length ? `<div class="sp"><small>With thanks to</small>${sp.slice(0, 6).map(s => `<img src="/sponsors/${s.id}/logo" alt="${esc(s.name)}">`).join('')}</div>` : ''}</section>`).join('') : '<p style="padding:24px">No pitches found.</p>'}
<script src="/static/qrcode.js"></script>
<script>document.querySelectorAll('.qr').forEach(el => { const q = qrcode(0, 'M'); q.addData(el.dataset.url); q.make(); el.innerHTML = q.createSvgTag({ cellSize: 8, margin: 0, scalable: true }); });</script>
</body></html>`;
}

/** The camera page's "Film from this phone": camera and microphone to the match's camera room, a heartbeat every
 *  20 seconds (the place is freed a minute after the page closes), and the controls. */
function liveCamScript(fixtureId: number) {
  return `<script src="/voice/livekit-client.umd.js"></script><script>(() => {
  const F = ${fixtureId}, $ = id => document.getElementById(id), LK = window.LivekitClient;
  let room = null, beat = null, rate = null, lock = null, front = false, mic = true, ended = false;
  const err = m => { const e = $('lc-err'); e.textContent = m; e.hidden = !m; };
  const status = m => $('lc-status').textContent = m;
  async function post(url, body) { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.statusText); return j; }
  async function end(m) {
    if (ended) return; ended = true; clearInterval(beat); clearInterval(rate);
    try { lock && lock.release(); } catch {} try { room && await room.disconnect(); } catch {}
    $('lc-on').hidden = true; $('lc-setup').hidden = false; $('lc-start').disabled = false; status(''); if (m) err(m);
  }
  $('lc-start').onclick = async () => {
    err(''); const name = $('lc-name').value.trim(), agree = $('lc-agree').checked;
    if (!name) return err('Add a name for your camera.'); if (!agree) return err('Please tick that you will follow the filming rules.');
    $('lc-start').disabled = true; ended = false;
    try {
      const j = await post('/cam/' + F + '/live', { name, agree: true });
      room = new LK.Room({ adaptiveStream: false, dynacast: true,
        videoCaptureDefaults: { resolution: LK.VideoPresets.h720.resolution, facingMode: 'environment' },
        // Sound: no silence suppression (it can send nothing in a quiet moment) and a quality that suits crowd noise.
        publishDefaults: { dtx: false, red: true, audioPreset: LK.AudioPresets.music, videoCodec: 'h264', simulcast: true, videoSimulcastLayers: [LK.VideoPresets.h180, LK.VideoPresets.h360], videoEncoding: { maxBitrate: 1_700_000, maxFramerate: 30 } },
        audioCaptureDefaults: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
      room.on(LK.RoomEvent.Disconnected, reason => end(reason === LK.DisconnectReason.PARTICIPANT_REMOVED ? 'The organisers took your camera off the match page.' : 'Your camera stopped (the connection dropped). Tap Start camera to carry on.'));
      room.on(LK.RoomEvent.Reconnecting, () => status('Connection lost: reconnecting…'));
      room.on(LK.RoomEvent.Reconnected, () => status('Live on the match page'));
      await room.connect(j.url, j.token);
      $('lc-setup').hidden = true; $('lc-on').hidden = false;
      // Camera and microphone in one request: iPhones can drop the microphone when they are asked for one at a time.
      await room.localParticipant.enableCameraAndMicrophone();
      const cam = room.localParticipant.getTrackPublication(LK.Track.Source.Camera);
      if (cam && cam.track) cam.track.attach($('lc-me'));
      status('Live on the match page');
      // What the phone is sending: shows the signal is good enough (and that the camera really is going out).
      rate = setInterval(() => { if (!room || room.state !== 'connected') return;
        const lp = room.localParticipant, v = lp.getTrackPublication(LK.Track.Source.Camera)?.track, a = lp.getTrackPublication(LK.Track.Source.Microphone)?.track;
        const k = v ? Math.round((v.currentBitrate || 0) / 1000) : 0, ka = a ? Math.round((a.currentBitrate || 0) / 1000) : 0;
        const fmt = x => x >= 1000 ? (x / 1000).toFixed(1) + ' Mbps' : x + ' kbps';
        status(!k ? 'Live on the match page · starting…' : 'Live on the match page · sending ' + fmt(k) + (k < 250 ? ' (weak signal)' : '')
          + (!mic ? ' · sound off' : !a ? ' · no microphone' : a.isMuted ? ' · microphone paused by the phone' : ka ? ' · sound ' + ka + ' kbps' : ' · no sound yet')); }, 2000);
      try { lock = await navigator.wakeLock.request('screen'); } catch {}
      beat = setInterval(async () => { try { const b = await post('/cam/' + F + '/live/beat'); if (!b.ok) end(b.state === 'removed' ? 'The organisers took your camera off the match page.' : 'Your camera is off the match page.'); } catch {} }, 20000);
    } catch (e) { await end(); err(e.name === 'NotAllowedError' ? 'The camera is blocked. Allow camera and microphone for this site in your browser settings, then try again.' : (e.message || 'Could not start the camera.')); }
  };
  $('lc-stop').onclick = async () => { if (!confirm('Stop filming? Your camera goes off the match page.')) return; try { await post('/cam/' + F + '/stop'); } catch {} await end(); location.reload(); };
  $('lc-mic').onclick = async () => { mic = !mic; await room.localParticipant.setMicrophoneEnabled(mic); $('lc-mic').textContent = mic ? '🔇 Turn sound off' : '🎙 Turn sound on'; };
  $('lc-flip').onclick = async () => { front = !front; const p = room.localParticipant.getTrackPublication(LK.Track.Source.Camera);
    try { await p.track.restartTrack({ facingMode: front ? 'user' : 'environment', resolution: LK.VideoPresets.h720.resolution }); p.track.attach($('lc-me')); } catch { front = !front; } };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && lock) navigator.wakeLock?.request('screen').then(l => lock = l).catch(() => {}); });
})();</script>`;
}
