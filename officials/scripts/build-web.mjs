// Builds the app's web files (www/) from the website's own files, so the installed app and the website always run
// the same code: the referee app (public/ref), the voice client and the pitch hub (public/voice).
//   SPORT101_API=https://app.sport101.ae node scripts/build-web.mjs      (the default server)
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..', '..'), www = join(here, '..', 'www');
const API = (process.env.SPORT101_API || 'https://app.sport101.ae').replace(/\/$/, '');
rmSync(www, { recursive: true, force: true });
mkdirSync(join(www, 'voice'), { recursive: true });
for (const f of ['app.js', 'netball.js', 'basketball.js', 'football.js', 'cricket.js', 'app.css', 'icon.svg']) copyFileSync(join(root, 'public/ref', f), join(www, f));
for (const f of ['voice.js', 'voice.css', 'livekit-client.umd.js']) copyFileSync(join(root, 'public/voice', f), join(www, 'voice', f));

const config = mode => `<script>window.SPORT101_APP = ${JSON.stringify({ api: API, mode })};</script>`;
// The referee and 4th official apps: the website's page, told which app it is and where the server is.
const ref = readFileSync(join(root, 'public/ref/index.html'), 'utf8')
  .replace(/<link rel="manifest"[^>]*>\n?/, '').replace('<script src="netball.js"></script><script src="basketball.js"></script><script src="football.js"></script><script src="cricket.js"></script><script src="app.js"></script>', '<script src="remember.js"></script><script src="netball.js"></script><script src="basketball.js"></script><script src="football.js"></script><script src="cricket.js"></script><script src="app.js"></script>');
writeFileSync(join(www, 'referee.html'), ref.replace('<title>Ref · Match Centre</title>', `<title>Referee</title>${config('referee')}`));
writeFileSync(join(www, 'fourth.html'), ref.replace('<title>Ref · Match Centre</title>', `<title>4th official</title>${config('fourth')}`));
// The pitch hub: the website's hub page, with its files next to it.
const hub = readFileSync(join(root, 'public/voice/hub.html'), 'utf8')
  .replace('href="voice.css"', 'href="voice/voice.css"').replace('<script src="voice.js"></script>', '<script src="remember.js"></script><script src="voice/voice.js"></script>');
writeFileSync(join(www, 'hub.html'), hub.replace('<title>Pitch hub · Voice</title>', `<title>Pitch hub</title>${config('hub')}`));
// Remembers which app was chosen, so the next start opens it directly.
writeFileSync(join(www, 'remember.js'), `try { localStorage.setItem('s101:mode', location.pathname.split('/').pop()); } catch {}\n`);
// Start screen: choose the app (once).
writeFileSync(join(www, 'index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no">
<meta name="theme-color" content="#0b1210"><title>Sport101 Officials</title>
<script>try {
  // Opens the last app chosen, except when the person came back here (Android's Back button): then they want to choose again.
  const back = (performance.getEntriesByType('navigation')[0] || {}).type === 'back_forward';
  if (back) localStorage.removeItem('s101:mode');
  const m = localStorage.getItem('s101:mode'); if (m && /^(referee|fourth|hub)\\.html$/.test(m)) location.replace(m);
} catch {}</script>
<style>
:root{--bg:#0b1210;--panel:#141e1a;--line:#24322c;--ink:#f2f6f4;--quiet:#94a59d;--accent:#3fbf86}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{padding:calc(env(safe-area-inset-top) + 24px) 20px 24px;max-width:520px;margin:0 auto}
h1{margin:.2em 0 .1em;font-size:1.6em}p{color:var(--quiet);margin:0 0 1.4em}
a.pick{display:block;padding:18px 18px;margin-bottom:12px;border:1px solid var(--line);border-radius:16px;background:var(--panel);color:inherit;text-decoration:none}
a.pick b{display:block;font-size:1.15em}a.pick span{color:var(--quiet);font-size:.92em}a.pick:active{border-color:var(--accent)}
</style></head><body><main>
<img src="icon.svg" alt="" width="56" height="56"><h1>Sport101 Officials</h1><p>Choose how you're using this phone today. You can switch later from the menu.</p>
<a class="pick" href="referee.html"><b>Referee or assistant referee</b><span>Your matches, recording on the phone or watch, reports, availability, dues</span></a>
<a class="pick" href="fourth.html"><b>4th or 5th official</b><span>Record the match for the referee, or enter replacements</span></a>
<a class="pick" href="hub.html"><b>Pitch hub</b><span>The phone at halfway with the referee's lapel mic receiver</span></a>
</main></body></html>
`);
console.log(`www/ built for ${API}`);
