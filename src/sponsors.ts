// Sponsors of an event. Each has a name, an optional link, a tier (headline or partner) and a logo (PNG, JPEG or
// WebP, up to 400 KB, stored in the database so it is backed up with everything else). They show on the public
// tournament page, the venue big screen (a footer strip and a panel of their own) and, when asked, the stream overlay.
import { all, one, run, nowIso } from './db.ts';
import { html, raw, type Raw } from './html.ts';
import { getSetting, setSetting } from './viewers.ts';

export const MAX_LOGO = 800 * 1024;
export const TIERS: [string, string][] = [['headline', 'Headline sponsor'], ['partner', 'Partner']];
export interface Sponsor { id: number; event: string; name: string; url: string | null; tier: string; sort: number; share: number | null }

export const sponsorsOf = (event: string) =>
  all<Sponsor>(`SELECT id, event, name, url, tier, sort, share FROM sponsors WHERE event = ? ORDER BY CASE tier WHEN 'headline' THEN 0 ELSE 1 END, sort, id`, event);
export const logoOf = (id: number) => one<{ logo: Uint8Array; logo_type: string; event: string }>('SELECT logo, logo_type, event FROM sponsors WHERE id = ?', id);
export const logoUrl = (s: { id: number }) => `/sponsors/${s.id}/logo`;

/** The picture's real type from its first bytes: only PNG, JPEG and WebP (no SVG: it can carry script). */
function imageType(b: Buffer) {
  if (b.length > 8 && b[0] === 0x89 && b.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const cleanUrl = (v: unknown) => {
  const u = String(v ?? '').trim();
  if (!u) return null;
  const full = /^https?:\/\//i.test(u) ? u : `https://${u}`;
  try { const x = new URL(full); return x.protocol === 'https:' || x.protocol === 'http:' ? x.toString().slice(0, 300) : null; } catch { throw new Error("The link doesn't look like a web address."); }
};

/** b.logo = a data URL from the form (the page reads the chosen file in the browser). */
export function addSponsor(event: string, b: any) {
  const name = String(b.name ?? '').trim().slice(0, 80);
  if (!name) throw new Error('Give the sponsor a name.');
  const m = /^data:[\w/+.-]+;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.logo ?? ''));
  if (!m) throw new Error('Choose a logo file (PNG, JPEG or WebP).');
  const bytes = Buffer.from(m[1], 'base64');
  if (bytes.length > MAX_LOGO) throw new Error('The logo is too big: up to 800 KB.');
  const type = imageType(bytes);
  if (!type) throw new Error('The logo must be a PNG, JPEG or WebP picture.');
  const tier = TIERS.some(([k]) => k === b.tier) ? b.tier : 'partner';
  resetToEqual(event);   // a new sponsor: air time back to equal shares until set again
  const sort = (one<{ n: number }>('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM sponsors WHERE event = ?', event)?.n) ?? 1;
  return Number(run('INSERT INTO sponsors (event, name, url, tier, logo, logo_type, sort, created_at) VALUES (?,?,?,?,?,?,?,?)',
    event, name, cleanUrl(b.url), tier, bytes, type, sort, nowIso()).lastInsertRowid);
}
export function updateSponsor(event: string, id: number, b: any) {
  const s = one('SELECT id FROM sponsors WHERE id = ? AND event = ?', id, event);
  if (!s) throw new Error('No such sponsor.');
  const name = String(b.name ?? '').trim().slice(0, 80);
  if (!name) throw new Error('Give the sponsor a name.');
  run('UPDATE sponsors SET name = ?, url = ?, tier = ? WHERE id = ?', name, cleanUrl(b.url), TIERS.some(([k]) => k === b.tier) ? b.tier : 'partner', id);
}
export function moveSponsor(event: string, id: number, dir: number) {
  const list = sponsorsOf(event), i = list.findIndex(s => s.id === id), j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((s, k) => run('UPDATE sponsors SET sort = ? WHERE id = ?', k + 1, s.id));
}
export const deleteSponsor = (event: string, id: number) => { run('DELETE FROM sponsors WHERE id = ? AND event = ?', id, event); resetToEqual(event); };
function resetToEqual(event: string) {
  const o = overlaySettings(event);
  if (!o.equal) setSetting(key(event), JSON.stringify({ ...o, equal: true }));
}

// ---------- Where they show ----------
const tile = (s: Sponsor, cls = '') => {
  const img = html`<img src="${logoUrl(s)}" alt="${s.name}" loading="lazy">`;
  return s.url ? html`<a class="sp-tile ${cls}" href="${s.url}" target="_blank" rel="noopener sponsored" title="${s.name}">${img}</a>` : html`<span class="sp-tile ${cls}" title="${s.name}">${img}</span>`;
};
/** Tournament page: headline sponsors large, partners in a row. */
export function sponsorStrip(event: string): Raw {
  const list = sponsorsOf(event);
  if (!list.length) return html``;
  const head = list.filter(s => s.tier === 'headline'), rest = list.filter(s => s.tier !== 'headline');
  return html`<section class="sponsors" aria-label="Sponsors">
    ${head.length ? html`<p class="sp-label">${head.length === 1 ? 'Headline sponsor' : 'Headline sponsors'}</p><div class="sp-row big">${head.map(s => tile(s, 'big'))}</div>` : ''}
    ${rest.length ? html`<p class="sp-label">Partners</p><div class="sp-row">${rest.map(s => tile(s))}</div>` : ''}</section>`;
}
/** Big screen: a strip for the footer, and a panel of its own in the rotation. */
export const screenStrip = (event: string): Raw => {
  const list = sponsorsOf(event);
  return list.length ? html`<span class="sc-sponsors">${list.slice(0, 6).map(s => html`<span class="sp-tile"><img src="${logoUrl(s)}" alt="${s.name}"></span>`)}</span>` : html``;
};
export const screenPanel = (event: string): Raw | null => {
  const list = sponsorsOf(event);
  if (!list.length) return null;
  const head = list.filter(s => s.tier === 'headline'), rest = list.filter(s => s.tier !== 'headline');
  // The logos share the whole panel: a grid per tier sized to how many there are; headline sponsors get the bigger row.
  const cols = (n: number, max: number) => n <= max ? n : Math.ceil(n / Math.ceil(n / max));
  const group = (l: Sponsor[], max: number, cls: string) => {
    const c = cols(l.length, max), r = Math.ceil(l.length / c);
    return html`<div class="sc-sp-group ${cls}" style="grid-template-columns:repeat(${c},1fr);grid-template-rows:repeat(${r},1fr)">${l.map(s => html`<div class="sc-sp-tile"><img src="${logoUrl(s)}" alt="${s.name}"></div>`)}</div>`;
  };
  return html`<div class="sc-spons" style="grid-template-rows:${head.length && rest.length ? '3fr 2fr' : '1fr'}">
    ${head.length ? group(head, 3, 'sp-head') : ''}${rest.length ? group(rest, 4, 'sp-rest') : ''}</div>`;
};

/** Admin box on the event schedule page. */
export function sponsorBox(event: string, editable: boolean): Raw {
  const list = sponsorsOf(event), q = `?event=${encodeURIComponent(event)}`;
  const tierSel = (v: string) => html`<select name="tier">${TIERS.map(([k, l]) => html`<option value="${k}"${raw(k === v ? ' selected' : '')}>${l}</option>`)}</select>`;
  return html`<section class="card form media-sec" id="sponsors"><h2>Sponsors</h2>
    <p class="note">Shown on the tournament page, on the big screen (a strip at the bottom and a panel of their own) and on the stream overlay (settings below). Headline sponsors show larger.</p>
    ${list.length ? html`<table class="tbl stack sponsors-admin"><tbody>${list.map((s, i) => html`<tr>
      <td class="l" data-label="Logo"><span><img class="sp-thumb" src="${logoUrl(s)}" alt=""></span></td>
      <td class="l" data-label="Sponsor"><span>${editable ? html`<form method="post" action="/admin/schedule/sponsors/${s.id}${q}" class="inline sp-edit"><input name="name" value="${s.name}" aria-label="Name" required>
          <input name="url" value="${s.url ?? ''}" placeholder="Link (optional)" aria-label="Link">${tierSel(s.tier)}<button class="small secondary">Save</button></form>`
        : html`<b>${s.name}</b> <small>${TIERS.find(([k]) => k === s.tier)?.[1]}</small>`}</span></td>
      <td class="r" data-label=""><span>${editable ? html`${i ? html`<form method="post" action="/admin/schedule/sponsors/${s.id}/up${q}" class="inline"><button class="link" aria-label="Move up">↑</button></form>` : ''}
        ${i < list.length - 1 ? html`<form method="post" action="/admin/schedule/sponsors/${s.id}/down${q}" class="inline"><button class="link" aria-label="Move down">↓</button></form>` : ''}
        <form method="post" action="/admin/schedule/sponsors/${s.id}/delete${q}" class="inline" onsubmit="return confirm('Remove this sponsor?')"><button class="link">Remove</button></form>` : ''}</span></td></tr>`)}</tbody></table>`
      : html`<p class="empty">No sponsors yet.</p>`}
    ${editable ? overlayForm(event) : ''}
    ${editable ? html`<form method="post" action="/admin/schedule/sponsors${q}" class="sp-add"><div class="formgrid">
      <label>Name<input name="name" required placeholder="Sponsor name"></label>
      <label>Link (optional)<input name="url" placeholder="e.g. www.example.com"></label>
      <label>Tier${tierSel('partner')}</label>
      <label>Logo (PNG, JPEG or WebP, up to 800 KB; at least 1600 px wide for the big screen)<input type="file" accept="image/png,image/jpeg,image/webp" required data-logo></label></div>
      <input type="hidden" name="logo"><p class="note sp-msg" hidden></p><button>Add sponsor</button></form>
    <script>
    document.querySelectorAll('form.sp-add').forEach(f => {
      const file = f.querySelector('[data-logo]'), out = f.querySelector('[name=logo]'), msg = f.querySelector('.sp-msg');
      file.addEventListener('change', () => { const x = file.files[0]; out.value = ''; msg.hidden = true; if (!x) return;
        if (x.size > ${MAX_LOGO}) { msg.textContent = 'That file is ' + Math.round(x.size / 1024) + ' KB; the limit is 800 KB. Save it as WebP or a smaller PNG.'; msg.hidden = false; file.value = ''; return; }
        const r = new FileReader(); r.onload = () => { out.value = r.result;
          // Warn about small logos: on a TV a single logo fills about 1500 px.
          const im = new Image(); im.onload = () => { if (im.naturalWidth < 1200) { msg.textContent = 'This logo is only ' + im.naturalWidth + ' × ' + im.naturalHeight + ' px: it will look soft on the big screen. Ask the sponsor for one at least 1600 px wide. You can still add it.'; msg.hidden = false; } }; im.src = r.result; };
        r.readAsDataURL(x); });
      f.addEventListener('submit', e => { if (!out.value) { e.preventDefault(); msg.textContent = 'Choose the logo file first.'; msg.hidden = false; } });
    });
    </script>` : ''}
  </section>`;
}

// ---------- Sponsors on the stream overlay ----------
// The overlay shows one logo at a time in the top corner (opposite the scorebug). showPct = the share of the
// stream time a logo is on screen (e.g. 50% = 10 s on, 10 s off with 10-second logos). Air time is split equally,
// or by hand-set shares that add up to 100%.
export interface OverlaySettings { on: boolean; showPct: number; seconds: number; equal: boolean }
const DEFAULT_OVERLAY: OverlaySettings = { on: true, showPct: 50, seconds: 10, equal: true };
const key = (event: string) => `sponsor_overlay:${event}`;
export function overlaySettings(event: string): OverlaySettings {
  try { return { ...DEFAULT_OVERLAY, ...JSON.parse(getSetting(key(event)) ?? '{}') }; } catch { return DEFAULT_OVERLAY; }
}
/** Each sponsor's share of the air time, in %, adding up to 100. */
export function airShares(event: string): Map<number, number> {
  const list = sponsorsOf(event), o = overlaySettings(event);
  if (!list.length) return new Map();
  if (o.equal || list.some(s => s.share == null)) return new Map(list.map(s => [s.id, 100 / list.length]));
  return new Map(list.map(s => [s.id, s.share!]));
}
export function saveOverlaySettings(event: string, b: any) {
  const num = (v: unknown, lo: number, hi: number, name: string) => { const n = Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be between ${lo} and ${hi}.`); return n; };
  const o: OverlaySettings = { on: !!b.on, showPct: Math.round(num(b.showPct, 0, 100, 'The time on screen')), seconds: Math.round(num(b.seconds, 3, 60, 'Seconds per logo')), equal: b.equal !== 'custom' };
  const list = sponsorsOf(event);
  if (!o.equal) {
    const shares = list.map(s => ({ id: s.id, v: num(b[`share_${s.id}`], 0, 100, 'Each share') }));
    const total = shares.reduce((a, x) => a + x.v, 0);
    if (Math.abs(total - 100) > 0.5) throw new Error(`The shares add up to ${Math.round(total * 10) / 10}%: they must add up to 100%.`);
    for (const x of shares) run('UPDATE sponsors SET share = ? WHERE id = ? AND event = ?', x.v, x.id, event);
  }
  setSetting(key(event), JSON.stringify(o));
}
/** For the overlay: the settings, and each logo with its air-time weight. */
export function overlayFeed(event: string, base: string) {
  const o = overlaySettings(event), shares = airShares(event);
  return { ...o, sponsors: sponsorsOf(event).map(s => ({ name: s.name, tier: s.tier, url: s.url, logo: `${base}${logoUrl(s)}`, share: Math.round((shares.get(s.id) ?? 0) * 10) / 10 })) };
}
export function overlayForm(event: string): Raw {
  const list = sponsorsOf(event), o = overlaySettings(event), shares = airShares(event), q = `?event=${encodeURIComponent(event)}`;
  if (!list.length) return html``;
  const perHour = (id: number) => Math.round(60 * (o.on ? o.showPct / 100 : 0) * (shares.get(id) ?? 0) / 100 * 10) / 10;
  return html`<form method="post" action="/admin/schedule/sponsors/overlay${q}" class="sp-overlay" id="sp-overlay"><h3>On the stream overlay</h3>
    <p class="note">One logo at a time in the top corner, opposite the scorebug.</p>
    <label class="check"><input type="checkbox" name="on" value="1"${raw(o.on ? ' checked' : '')}> Show sponsor logos on the overlay</label>
    <div class="formgrid"><label>Logos on screen (% of the time)<input type="number" name="showPct" min="0" max="100" step="5" value="${o.showPct}" required></label>
      <label>Each logo stays (seconds)<input type="number" name="seconds" min="3" max="60" value="${o.seconds}" required></label></div>
    <fieldset><legend>Air time between sponsors</legend>
      <label class="check"><input type="radio" name="equal" value="equal"${raw(o.equal ? ' checked' : '')}> Equal for every sponsor</label>
      <label class="check"><input type="radio" name="equal" value="custom"${raw(!o.equal ? ' checked' : '')}> Set a share for each (total 100%)</label>
      <table class="tbl sp-shares"><tbody>${list.map(s => html`<tr><td class="l">${s.name}</td>
        <td><input type="number" name="share_${s.id}" min="0" max="100" step="0.5" value="${Math.round((shares.get(s.id) ?? 0) * 10) / 10}" aria-label="Share for ${s.name}" data-share> %</td>
        <td class="r note" data-perhour="${s.id}">≈ ${perHour(s.id)} min per hour</td></tr>`)}</tbody>
        <tfoot><tr><td class="l"><b>Total</b></td><td><b data-total>100</b> %</td><td></td></tr></tfoot></table></fieldset>
    <p class="note sp-err" hidden></p><button>Save overlay settings</button></form>
    <script>
    (() => {
      const f = document.getElementById('sp-overlay'), shares = [...f.querySelectorAll('[data-share]')], n = ${list.length};
      const sync = () => {
        const equal = f.querySelector('[name=equal][value=equal]').checked, on = f.querySelector('[name=on]').checked, pct = Number(f.showPct.value) || 0;
        shares.forEach(i => { i.disabled = equal; if (equal) i.value = Math.round(1000 / n) / 10; });
        const total = shares.reduce((a, i) => a + (Number(i.value) || 0), 0);
        f.querySelector('[data-total]').textContent = Math.round(total * 10) / 10;
        f.querySelector('[data-total]').style.color = equal || Math.abs(total - 100) <= 0.5 ? '' : '#c0392b';
        shares.forEach(i => { const id = i.name.slice(6), share = equal ? 100 / n : Number(i.value) || 0;
          f.querySelector('[data-perhour="' + id + '"]').textContent = '≈ ' + Math.round(60 * (on ? pct : 0) / 100 * share / 100 * 10) / 10 + ' min per hour'; });
        return equal || Math.abs(total - 100) <= 0.5 ? '' : 'The shares add up to ' + Math.round(total * 10) / 10 + '%: they must add up to 100%.';
      };
      f.addEventListener('input', sync); sync();
      f.addEventListener('submit', e => { const err = sync(), box = f.querySelector('.sp-err'); box.hidden = !err; box.textContent = err; if (err) { e.preventDefault(); return; } shares.forEach(i => i.disabled = false); });
    })();
    </script>`;
}
