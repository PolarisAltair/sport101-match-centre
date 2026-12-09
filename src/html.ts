// Small server-side templating helpers and the shared page shell.

import { siteName, isNetballSite, isCricketSite, umpireSport, siteSport, otherSports, SPORT_NAMES } from './sport.ts';
export const TZ = process.env.DISPLAY_TZ ?? 'Asia/Dubai';
// The name shared by every sport: sign-in, emails, terms and privacy. Each sport's site has its own name in its
// header (src/sport.ts: SITE_NAME for rugby, NETBALL_SITE_NAME for netball).
export const SITE = process.env.MATCH_CENTRE_NAME ?? 'UAE Match Centre';

export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
// Tagged template: interpolations are escaped unless wrapped in raw().
export class Raw { v: string; constructor(v: string) { this.v = v; } }
export const raw = (v: string) => new Raw(v);
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Raw {
  let out = strings[0];
  vals.forEach((v, i) => {
    const s = Array.isArray(v) ? v.map(x => (x instanceof Raw ? x.v : esc(x))).join('')
      : v instanceof Raw ? v.v : v === false || v == null ? '' : esc(v);
    out += s + strings[i + 1];
  });
  return new Raw(out);
}

export const fmtDate = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
export const fmtTime = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const fmtDateTime = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso)}`;

const NAV = () => [
  ['/', 'Fixtures & results'], ['/table', 'Table'], ...(isCricketSite() ? [] : [['/discipline', 'Discipline']]),   // cricket has no cards
  ['/referees', umpireSport() ? 'Umpires' : 'Referees'], ['/schools', 'Schools'], ['/ref/', isCricketSite() ? 'Scorer app' : isNetballSite() ? 'Umpire app' : 'Referee app'], ['/admin', 'Admin'],
];
// The sport switcher: the same site for the other sports.
const sportSwitch = () => otherSports().map(o => `<a class="sportswitch" href="${esc(o.url)}">${esc(SPORT_NAMES[o.sport])} →</a>`).join('');

export function page(title: string, body: Raw, opts: { active?: string; live?: string; wide?: boolean; admin?: { name: string; links?: [string, string][] }; meta?: { title: string; description: string; path: string } } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(siteName())}</title>
<link rel="stylesheet" href="/static/site.css">${opts.meta ? (() => { const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : '');
  return `\n<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(siteName())}"><meta property="og:title" content="${esc(opts.meta.title)}">
<meta property="og:description" content="${esc(opts.meta.description)}"><meta name="description" content="${esc(opts.meta.description)}">
<meta property="og:image" content="${esc(base)}/static/og-match.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">${base ? `<meta property="og:url" content="${esc(base + opts.meta.path)}">` : ''}
<meta name="twitter:card" content="summary_large_image">`; })() : ''}
</head><body class="sport-${siteSport()}">
<header class="top"><div class="wrap${opts.wide ? ' wide' : ''}">
  <a class="brand" href="/"><span class="ball" aria-hidden="true"></span>${esc(siteName())}</a>
  ${opts.admin
    // In the admin: the public site and the apps one click away, and who is signed in. The admin menu sits under it.
    ? `<nav class="adminnav">${(opts.admin.links ?? [['/', 'Public site'], ['/ref/', 'Referee app'], ['/fourth/', '4th official app'], ['/stats/', 'Stats app']]).map(([h, l]) => `<a href="${esc(h)}">${esc(l)}</a>`).join('')}
        <form method="post" action="/admin/logout"><span class="who">${esc(opts.admin.name)}</span><button class="link">Sign out</button></form></nav>`
    : `<nav>${NAV().map(([h, l]) => `<a href="${h}"${opts.active === h ? ' aria-current="page"' : ''}>${l}</a>`).join('')}${sportSwitch()}</nav>`}
</div></header>
<main class="wrap${opts.wide ? ' wide' : ''}">${body.v}</main>
<script>
// iPad/iPhone: after a drop-down or field closes, the browser can leave the page shifted so the top can't be reached. Settle it.
(() => { const vv = window.visualViewport; if (!vv) return;
  document.addEventListener('focusout', () => setTimeout(() => { if (vv.offsetTop > 0 && !document.activeElement?.matches('input,select,textarea')) window.scrollTo(window.scrollX, window.scrollY - vv.offsetTop); }, 150)); })();
</script>
${opts.live ? `<script>
// Live updates: check every 5 seconds whether the referee has recorded anything new; reload if so. With a video
// playing on the page (#watch), only the parts marked data-live are swapped in, so the video keeps playing.
(() => { let v; const url = ${JSON.stringify(opts.live)};
  async function swap() {
    const doc = new DOMParser().parseFromString(await (await fetch(location.href, { cache: 'no-store' })).text(), 'text/html');
    document.querySelectorAll('[data-live]').forEach(el => { const n = doc.getElementById(el.id); if (n) el.replaceWith(n); });
    // The videos change only when a screen is added or removed (then their scripts run again).
    const w = document.getElementById('watch'), nw = doc.getElementById('watch');
    // A camera filming from the pitch started or stopped: reload, which iPads and iPhones need to play it reliably.
    const live = d => [...d.querySelectorAll('.video.live[data-cam]')].map(x => x.dataset.cam).join();
    if (w && nw && w.dataset.v !== nw.dataset.v && live(w) !== live(nw)) { location.reload(); return; }
    if (w && nw && w.dataset.v !== nw.dataset.v) { w.replaceWith(nw); nw.querySelectorAll('script').forEach(o => { const x = document.createElement('script'); if (o.src) x.src = o.src; x.textContent = o.textContent; o.replaceWith(x); }); }
  }
  // Never reload while someone is typing or has changed a field they haven't sent yet: try again on the next check.
  let edited = false; document.addEventListener('input', () => { edited = true; }); document.addEventListener('submit', () => { edited = false; });
  const busy = () => edited || (document.activeElement && document.activeElement.matches('input, textarea, select'));
  async function check() { try { const r = await fetch(url, { cache: 'no-store' }); const j = await r.json();
    if (v !== undefined && j.v !== v && busy() && !document.getElementById('watch')) return;
    if (v !== undefined && j.v !== v) { if (document.getElementById('watch')) await swap(); else location.reload(); } v = j.v; } catch {} }
  check(); setInterval(check, 5000); })();
</script>` : ''}
<footer class="wrap foot${opts.wide ? ' wide' : ''}">Results are generated from the ${isCricketSite() ? 'scorer' : isNetballSite() ? 'umpire' : 'referee'}'s match record. Times shown in ${esc(TZ.replace('_', ' '))}.
  <span class="footlinks"><a href="/terms">Terms of use</a> · <a href="/privacy">Privacy</a></span></footer>
</body></html>`;
}

/** Status of a match. ended: full time has been blown but the referee hasn't submitted the report yet. */
export const badge = (status: string, ended = false) => {
  const map: Record<string, [string, string]> = {
    scheduled: ['Scheduled', 'muted'], live: ['Live', 'live'], submitted: ['Full time', 'done'],
  };
  const [label, cls] = status === 'live' && ended ? ['Full time', 'done'] : map[status] ?? [status, 'muted'];
  return html`<span class="badge ${cls}"${raw(status === 'live' && ended ? ' title="Waiting for the referee to submit the match report"' : '')}>${label}</span>`;
};
